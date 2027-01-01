---
title: Component Patterns & Error Boundaries
summary: The composition patterns senior React Native engineers are expected to know (children and slots, compound components, render props, higher-order components, controlled and uncontrolled components, container and presentational split, headless hooks), how error boundaries catch render errors and what they miss, and how portals work in React Native.
level: advanced
tags: [react, patterns, composition, compound-components, render-props, hoc, error-boundaries, portals, react-native]
checked: 2026-12-23
---

## Overview

React has no inheritance model for UI. You do not subclass a `Button` to make a `PrimaryButton`; you **compose** components: one component renders others, passes them data and callbacks, and accepts elements to place inside itself. Every pattern in this topic is a different answer to the same question: **how does a component let its caller customise what it renders or how it behaves, without the component knowing every use case in advance?**

The patterns interviewers expect a senior engineer to name, implement and compare:

- **Composition with `children` and slots**: pass elements in; the component decides where they go.
- **Compound components**: a family of components (`Tabs`, `Tabs.List`, `Tabs.Panel`) that share implicit state through context.
- **Render props**: pass a function that returns elements; `FlatList`'s `renderItem` is the most used render prop in React Native.
- **Higher-order components (HOCs)**: a function that takes a component and returns an enhanced one; common in older code (`connect` from React Redux, `withTranslation`), largely replaced by hooks.
- **Controlled versus uncontrolled components**: who owns the state, the parent or the component itself; central to `TextInput` and forms.
- **Container and presentational components**, and the modern version: **headless hooks** that own logic while components own rendering.

Then two mechanisms every production app needs:

- **Error boundaries** catch errors thrown while rendering a subtree and show a fallback instead of crashing the app. In a React Native release build, an uncaught JavaScript error usually terminates the app, so boundaries are not optional.
- **Portals** render content somewhere else in the visual hierarchy (above everything, at the root) while keeping it logically owned by its caller. `react-dom` has `createPortal`; React Native relies on `Modal` and libraries.

> [!NOTE]
> **Coming from Flutter or iOS:** composition is how Flutter works too: `child` and `children` parameters are slots, builder callbacks (`itemBuilder`, `builder`) are render props, and `InheritedWidget`-based families like `DefaultTabController` with `TabBar` and `TabBarView` are compound components. SwiftUI's `@ViewBuilder` parameters and `ViewModifier` map to slots and to HOC-like wrapping. Error boundaries have no direct Flutter or SwiftUI equivalent: the closest is Flutter's `ErrorWidget.builder`, but a React boundary is placed per subtree and can recover.

## How it works under the hood

### `children` and slots are just props

JSX between a component's tags is passed as the `children` prop. It is not special: it is a React element (or an array of elements, a string, `null`), created by the **caller** during the caller's render. A component can also accept several element props, often called **slots**: `header`, `footer`, `left`, `right`, `emptyState`.

Two consequences:

- The component decides **where** the elements go, the caller decides **what** they are. That inversion is the core of composition.
- Because the caller created the elements, they keep their identity when the component re-renders for its own reasons, so React skips re-rendering them (the memoisation topic calls this the "same element" bailout). Composition is a performance tool as well as a design tool.

### Compound components use context for implicit wiring

A compound component splits one widget into parts that the caller arranges freely: `<Accordion><Accordion.Item value="a"><Accordion.Header /><Accordion.Content /></Accordion.Item></Accordion>`. The parent owns the shared state (which item is open) and provides it through context; the parts read it. The caller never passes `isOpen` and `onToggle` to each part by hand.

```mermaid
flowchart TD
  A["Accordion: owns openValue, provides context"] --> B["Accordion.Item value=a: provides item context"]
  A --> C["Accordion.Item value=b"]
  B --> D["Accordion.Header: reads both, toggles"]
  B --> E["Accordion.Content: renders if open"]
  C --> F["Accordion.Header"]
  C --> G["Accordion.Content"]
```

The older technique of cloning children with `React.Children.map` and `cloneElement` to inject props is fragile: it only reaches direct children, breaks when the caller wraps a part in a `View` or a fragment, and fights TypeScript. Context reaches any depth and is the modern approach.

### Render props are functions called during render

A render prop is a prop whose value is a function that returns elements. The component calls it during its own render, passing data the caller needs: `renderItem={({ item, index }) => <Row item={item} />}`. The caller controls the markup; the component controls when and with what data it is called.

Render props were the main logic-sharing pattern before hooks (a `<Location>{(coords) => ...}</Location>` component). Today, logic sharing is done with hooks, and render props remain the right tool for **rendering customisation** inside a component's own structure: list items, section headers, empty states, tooltips, virtualised cells.

### Higher-order components wrap a component type

A HOC is a function `withX(Component)` that returns a new component, which renders `Component` with extra props or around extra behaviour. It is decoration at the **component type** level.

Rules that matter:

- **Create HOC results at module level**, never inside render. `const Enhanced = withTheme(Card)` inside a component body creates a new component type on every render, so React unmounts and remounts the subtree each time, losing all state. The compiler-powered `static-components` lint rule flags components created during render.
- Forward refs and static members. In React 19 `ref` is an ordinary prop for function components, so passing `{...props}` through forwards it; before React 19 a HOC needed `forwardRef`.
- Give the wrapper a `displayName` so React DevTools shows `withTheme(Card)` rather than an anonymous component.

### Controlled and uncontrolled

- A **controlled** component gets its value from props and reports changes through a callback: `<TextInput value={text} onChangeText={setText} />`. The parent is the source of truth; the component renders whatever it is told.
- An **uncontrolled** component keeps its own state, optionally initialised from a prop: `<TextInput defaultValue="hello" ref={inputRef} />`. The parent reads the value when needed (through a ref or an `onEndEditing` callback).

For a React Native `TextInput`, the native view really owns the text being edited. In the controlled case, each keystroke goes native to JS (`onChangeText`), the parent sets state, React re-renders, and the new `value` is sent back to the native view. That round trip is why controlled inputs should be cheap to re-render, and why large forms often use uncontrolled inputs or a library such as `react-hook-form` that avoids re-rendering the whole form on each keystroke. The forms topic covers this in depth.

Reusable components often support **both** modes: if the caller passes `value`, the component is controlled; otherwise it manages its own state from `defaultValue`. The rule is never to switch modes during a component's lifetime.

### Container, presentational and headless

The container and presentational split (Dan Abramov popularised it, and later said it was no longer necessary to enforce) separates components that fetch and manage data from components that only render props. Hooks made the container component mostly unnecessary: a **custom hook** now owns data and behaviour, and a component calls it and renders. The pattern lives on in two useful forms:

- **Screen versus view**: a screen component wires navigation, data hooks and analytics; a pure view component renders props. The view is trivial to test, preview in Storybook and reuse.
- **Headless components and hooks**: a hook (`useCombobox`, `useSwipeToDelete`) implements state, accessibility and gestures with no markup, and the caller renders whatever it wants. Design systems use this to share behaviour across visually different components.

### Error boundaries

An error boundary is a **class component** that implements one or both of:

- `static getDerivedStateFromError(error)`: called during render when a descendant throws; returns state that makes the boundary render a fallback.
- `componentDidCatch(error, info)`: called after the commit with the error and `info.componentStack`; used for logging to Sentry, Crashlytics or another reporter.

There is still no hook equivalent in React 19, which is why libraries such as `react-error-boundary` wrap a class and expose function-friendly APIs. When a descendant throws during rendering, React unwinds to the nearest boundary above it, discards the partially rendered subtree, and renders the boundary's fallback in its place. Siblings outside the boundary keep working.

```mermaid
flowchart TD
  A["Error thrown"] --> B{"Where?"}
  B -->|"render, constructor, effect, lifecycle"| C["Nearest error boundary above"]
  B -->|"event handler, timer, promise, native callback"| D["Not caught by boundaries"]
  C --> E{"Boundary found?"}
  E -->|"yes"| F["Fallback replaces subtree, componentDidCatch logs"]
  E -->|"no"| G["Root unmounts, native exceptions manager, release app terminates"]
  D --> H["Global JS error handler, or unhandled promise rejection"]
```

What boundaries **catch**: errors thrown while rendering components below them, in class constructors and lifecycle methods, and in effects (`useEffect`, `useLayoutEffect`) of descendants. Since React 19, also errors thrown by an Action started with `useTransition` or `useActionState`, and a rejected promise read with `use`. (An error thrown inside the standalone `startTransition` has no component to belong to, so React Native only logs it with `console.error`; no boundary and no global error handler sees it.)

What they **do not catch**: errors in event handlers (`onPress`), in timers and promise callbacks that are not read through `use`, in the boundary itself (only boundaries above it can catch those), in native code (a native crash is a native crash), and in a different React root.

In React Native, an error nobody catches ends in the native exceptions manager: errors from event handlers and timers pass the global JavaScript error handler (`ErrorUtils`) first, render and effect errors go there directly. In development you see LogBox's red screen; in a release build the error is fatal and the app terminates, which crash reporters record as a JavaScript crash. A boundary turns that into a degraded screen.

React 19 also cleaned up error reporting: an error caught by a boundary is logged once with its component stack instead of twice, and an uncaught error is reported once rather than being rethrown and logged again.

### Portals in React Native

`react-dom`'s `createPortal(children, domNode)` renders children into a different DOM node while keeping them in the same React tree, so context and event bubbling follow the React tree. React Native has no public `createPortal` API. The options are:

| Option | How it works | Context | Notes |
| --- | --- | --- | --- |
| `Modal` (core) | A native modal window or dialog above the app | Kept, it is in the same React tree | Usually covers the whole screen; a presented view controller on iOS, a dialog with its own window on Android |
| JS portal libraries such as `@gorhom/portal` | A provider at the root keeps a registry; a `Portal` sends its children to a `PortalHost`, which renders them | Children render under the host, so they see the host's providers, not the caller's | Pure JS; place the host inside all providers |
| Native reparenting such as `react-native-teleport` | The element stays in its original React position; its native view is moved under a `PortalHost` | Kept, React position unchanged | Can move a live view without remounting it |
| `FullWindowOverlay` from `react-native-screens` | A native overlay window on iOS above native navigation and modals | Kept | iOS only |

Bottom sheet libraries and toast systems use one of these under the hood, usually a provider plus host at the app root.

## Code examples

### Slots instead of boolean props

A component with ten boolean flags (`showIcon`, `showBadge`, `compact`, `withChevron`) grows forever. Slots move the variation to the caller.

```tsx
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

type ListItemProps = {
  title: string;
  subtitle?: string;
  leading?: ReactNode;     // slot: avatar, icon, checkbox...
  trailing?: ReactNode;    // slot: chevron, switch, badge...
  onPress?: () => void;
};

export function ListItem({ title, subtitle, leading, trailing, onPress }: ListItemProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      // A plain row must not be one accessible element, or screen readers cannot reach
      // a Switch in the trailing slot.
      accessible={onPress !== undefined}
      accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {leading ? <View style={styles.leading}>{leading}</View> : null}
      <View style={styles.texts}>
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {trailing}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  pressed: { opacity: 0.6 },
  leading: { width: 40, alignItems: 'center' },
  texts: { flex: 1 },
  title: { fontSize: 16 },
  subtitle: { fontSize: 13, opacity: 0.7 },
});

// <ListItem title="Notifications" leading={<BellIcon />} trailing={<Switch value={on} onValueChange={setOn} />} />
```

### A compound `SegmentedControl` with context

```tsx
import { createContext, use, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

type SegmentedContextValue = { value: string; select: (v: string) => void };
const SegmentedContext = createContext<SegmentedContextValue | null>(null);

function useSegmented(): SegmentedContextValue {
  const ctx = use(SegmentedContext);
  if (!ctx) throw new Error('SegmentedControl.Option must be inside <SegmentedControl>');
  return ctx;
}

type RootProps = {
  value?: string;                       // controlled if provided
  defaultValue?: string;                // uncontrolled initial value
  onValueChange?: (v: string) => void;
  children: ReactNode;
};

function Root({ value, defaultValue = '', onValueChange, children }: RootProps) {
  // Supports both modes: the caller decides who owns the state.
  const [internal, setInternal] = useState(defaultValue);
  const isControlled = value !== undefined;
  const current = isControlled ? value : internal;

  const select = (next: string) => {
    if (!isControlled) setInternal(next);
    onValueChange?.(next);
  };

  return (
    <SegmentedContext value={{ value: current, select }}>
      <View style={styles.root} accessibilityRole="tablist">
        {children}
      </View>
    </SegmentedContext>
  );
}

function Option({ value, children }: { value: string; children: ReactNode }) {
  const { value: selected, select } = useSegmented();
  const isSelected = selected === value;
  return (
    <Pressable
      onPress={() => select(value)}
      accessibilityRole="tab"
      accessibilityState={{ selected: isSelected }}
      style={[styles.option, isSelected && styles.selected]}
    >
      <Text style={isSelected ? styles.selectedText : undefined}>{children}</Text>
    </Pressable>
  );
}

// Attach parts to the root for the Tabs.List style API.
export const SegmentedControl = Object.assign(Root, { Option });

const styles = StyleSheet.create({
  root: { flexDirection: 'row', borderRadius: 8, backgroundColor: '#E5E5EA', padding: 2 },
  option: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 6 },
  selected: { backgroundColor: '#FFFFFF' },
  selectedText: { fontWeight: '600' },
});

// Usage: the caller can wrap options, add icons, reorder; wiring is implicit.
// <SegmentedControl defaultValue="day" onValueChange={trackRange}>
//   <SegmentedControl.Option value="day">Day</SegmentedControl.Option>
//   <SegmentedControl.Option value="week">Week</SegmentedControl.Option>
// </SegmentedControl>
```

The inline `{ value: current, select }` provider value is fine for a small control whose parts all need both fields and re-render together anyway; with the React Compiler it is memoised automatically.

### Render props: a virtualised list with customisable cells

```tsx
import type { ReactNode } from 'react';
import { FlatList, RefreshControl, Text } from 'react-native';

type PagedListProps<T> = {
  items: T[];
  keyOf: (item: T) => string;
  renderItem: (item: T, index: number) => ReactNode;   // render prop
  renderEmpty?: () => ReactNode;                        // render prop with default
  refreshing: boolean;
  onRefresh: () => void;
  onEndReached: () => void;
};

export function PagedList<T>({ items, keyOf, renderItem, renderEmpty, refreshing, onRefresh, onEndReached }: PagedListProps<T>) {
  return (
    <FlatList
      data={items}
      keyExtractor={keyOf}
      // FlatList's own renderItem is a render prop; we adapt ours to it.
      renderItem={({ item, index }) => <>{renderItem(item, index)}</>}
      ListEmptyComponent={renderEmpty ? <>{renderEmpty()}</> : <Text>No results</Text>}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.5}
    />
  );
}
```

### A HOC and the hook that replaces it

```tsx
import type { ComponentType } from 'react';
import { useNetInfo } from '@react-native-community/netinfo';

// HOC: wraps the type, injects a prop. Created once at module level.
export function withOnlineStatus<P extends { isOnline: boolean }>(Wrapped: ComponentType<P>) {
  function WithOnlineStatus(props: Omit<P, 'isOnline'>) {
    const { isConnected } = useNetInfo();
    // In React 19, ref is a normal prop and is forwarded by the spread.
    // The double cast is the usual price of generic HOC typing: TypeScript cannot
    // prove that Omit<P, 'isOnline'> plus isOnline is exactly P.
    return <Wrapped {...(props as unknown as P)} isOnline={isConnected !== false} />;
  }
  WithOnlineStatus.displayName = `withOnlineStatus(${Wrapped.displayName ?? Wrapped.name ?? 'Component'})`;
  return WithOnlineStatus;
}

// The hook: no wrapper component, explicit data flow, easy to type and compose.
export function useIsOnline(): boolean {
  const { isConnected } = useNetInfo();
  return isConnected !== false;   // null means unknown: treat as online until proven otherwise
}
```

### A production error boundary

```tsx
import { Component, type ErrorInfo, type ReactNode } from 'react';

type FallbackArgs = { error: Error; reset: () => void };

type Props = {
  fallback: (args: FallbackArgs) => ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
  resetKeys?: readonly unknown[];   // reset automatically when any of these change
  children: ReactNode;
};

type State = { error: Error | null };

function keysChanged(a: readonly unknown[] = [], b: readonly unknown[] = []): boolean {
  return a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  // Render phase: switch to the fallback. Must be pure.
  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  // Commit phase: side effects such as logging are allowed here.
  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
  }

  componentDidUpdate(prevProps: Props, prevState: State) {
    // e.g. resetKeys={[route.params.orderId]}: navigating to another order clears the error.
    // prevState check: an error thrown by the very update that changed the keys must stay.
    if (this.state.error && prevState.error && keysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.reset();
    }
  }

  reset = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (error) return this.props.fallback({ error, reset: this.reset });
    return this.props.children;
  }
}
```

Using it per screen, with logging and retry:

```tsx
import type { ReactNode } from 'react';
import { Button, Text, View } from 'react-native';

export function OrderScreenWithBoundary({ orderId }: { orderId: string }) {
  return (
    <ErrorBoundary
      resetKeys={[orderId]}
      onError={(error, info) => crashReporter.recordError(error, { componentStack: info.componentStack ?? '' })}
      fallback={({ reset }) => (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <Text accessibilityRole="header">Something went wrong showing this order.</Text>
          <Button title="Try again" onPress={reset} />
        </View>
      )}
    >
      <OrderScreen orderId={orderId} />
    </ErrorBoundary>
  );
}

declare const crashReporter: { recordError(e: Error, ctx: Record<string, string>): void };
declare function OrderScreen(props: { orderId: string }): ReactNode;
```

### Sending async and event errors to a boundary

Boundaries do not see errors in handlers or promises. `react-error-boundary` provides `useErrorBoundary`, whose `showBoundary(error)` re-throws the error during the next render so the nearest boundary catches it. A minimal home-made version uses the fact that a state updater can throw:

```tsx
import { useCallback, useState } from 'react';

export function useThrowToBoundary() {
  const [, setState] = useState<null>(null);
  return useCallback((error: unknown) => {
    // The updater runs during the next render, so the throw happens in render,
    // where error boundaries can catch it.
    setState(() => {
      throw error instanceof Error ? error : new Error(String(error));
    });
  }, []);
}

// const throwToBoundary = useThrowToBoundary();
// onPress={async () => { try { await openDocument(id); } catch (e) { throwToBoundary(e); } }}
```

Only escalate errors the screen cannot handle locally. A failed save or payment usually deserves an inline message, not a whole-screen fallback.

### A portal for toasts with a JS portal library

```tsx
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Portal, PortalHost, PortalProvider } from '@gorhom/portal';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <PortalProvider>
      {/* Providers the toast content needs must wrap the host, because portalled
          children render under the host, not where <Portal> was declared. */}
      {children}
      <PortalHost name="toasts" />
    </PortalProvider>
  );
}

export function Toast({ message }: { message: string }) {
  return (
    <Portal hostName="toasts">
      <View style={styles.toast} accessibilityLiveRegion="polite" pointerEvents="none">
        <Text style={styles.text}>{message}</Text>
      </View>
    </Portal>
  );
}

const styles = StyleSheet.create({
  toast: { position: 'absolute', bottom: 48, alignSelf: 'center', backgroundColor: '#222', borderRadius: 12, padding: 12 },
  text: { color: '#FFF' },
});
```

## Pitfalls and interview traps

> [!TRAP]
> "Error boundaries catch all errors in their subtree." They catch errors thrown **while rendering**, in constructors, lifecycle methods and effects. Errors in `onPress` handlers, `setTimeout`, promise callbacks and native code are not caught. Handle those locally or forward them with `showBoundary` or a throwing state updater.

> [!TRAP]
> Wrapping JSX in `try`/`catch`: `try { return <Chart data={d} />; } catch { return <Fallback />; }`. Creating an element does not render it, so errors thrown later while rendering `Chart` are not caught here. That is what error boundaries are for; the compiler-powered `error-boundaries` lint rule flags this pattern.

> [!TRAP]
> "I can write an error boundary as a function component with hooks." Not in React 19: boundaries require `getDerivedStateFromError` or `componentDidCatch` on a class. Libraries wrap the class and add hooks such as `useErrorBoundary`; there is no built-in hook boundary.

> [!WARNING]
> One error boundary at the app root only. A crash in a single widget then replaces the entire app with an error screen, which is barely better than terminating. Place boundaries at several levels: root (last resort, with restart), each screen (navigation still works), and around risky widgets (charts, third-party embeds, rich text renderers).

> [!TRAP]
> Defining a component or calling a HOC inside another component's render: `const Row = withTheme(RowView);` inside a list component. A new component type every render means React unmounts and remounts the subtree every time: lost state, lost focus, effects re-running, terrible performance. Define components and HOC results at module level.

> [!TRAP]
> Switching a component between controlled and uncontrolled: starting with `value={undefined}` and later passing a string. The component's internal state and the prop disagree about who owns the value. Pick one mode for the component's lifetime; to reset an uncontrolled component, change its `key`.

> [!WARNING]
> Compound components built with `React.Children.map` and `cloneElement` break as soon as the caller wraps a part in a `View`, a fragment or a custom component. Use context so parts can live at any depth.

> [!TRAP]
> Assuming portalled content keeps the caller's context with a JS portal library. It renders under the host, so it sees the host's providers. Put the host inside all providers, or use `Modal` or a native-reparenting library that keeps the React position.

## Interview questions

### Q1. Why does React favour composition over inheritance?

Because UI variation is mostly about **what goes where**, and composition expresses that directly: a component accepts elements and data and decides where to place them, and the caller decides what they are. Inheritance couples a subclass to its parent's internals, creates deep hierarchies that are hard to change, and cannot combine behaviours from two parents.

In React, function components are plain functions, so the natural reuse tools are functions too: components rendering components, `children` and slot props for structure, hooks for behaviour. The React documentation has long said that, across thousands of components at Meta, the team found no case where it would recommend component inheritance hierarchies. The practical outcome is that a design system exposes small primitives and composable parts rather than a base class with flags.

### Q2. What are slots, and why are they often better than boolean props?

Slots are props that accept React elements, such as `leading`, `trailing`, `header` or `emptyState`, in addition to `children`. The component owns layout and spacing; the caller supplies the content.

Boolean and enum props (`showIcon`, `iconName`, `badgeCount`, `withSwitch`) force the component to know every variation in advance, and each new requirement adds a flag and a branch. Slots invert that: a new requirement is usually handled by the caller passing a different element. They also help performance, because elements created by the caller keep their identity when the component re-renders for its own reasons. The trade-off is less control over consistency, which design systems handle by exporting the approved slot contents (`ListItem.Chevron`, `ListItem.Avatar`).

### Q3. What is a compound component, and how do the parts communicate?

A compound component is a widget split into a family of parts that the caller arranges, such as `Tabs`, `Tabs.List`, `Tabs.Trigger` and `Tabs.Panel`. The root owns the shared state, which tab is active, and provides it through context; each part reads what it needs. The caller never wires `selected` and `onSelect` into each part.

This gives callers flexible structure (they can reorder parts, wrap them in layout views, add icons) while the component keeps control of behaviour and accessibility. The older implementation with `React.Children.map` and `cloneElement` only reached direct children and broke when parts were wrapped, so context is the right mechanism. Good compound components also throw a clear error when a part is used outside its root, and they support controlled and uncontrolled state at the root.

### Q4. What is a render prop? Give a React Native example.

A render prop is a prop whose value is a function that returns elements; the component calls it during its own render with the data the caller needs. The caller controls the markup, the component controls when and with what data.

The best-known example in React Native is `FlatList`'s `renderItem`: `FlatList` decides which items to render based on virtualisation and calls `renderItem({ item, index, separators })` for each. Others are `ListHeaderComponent` and `ListEmptyComponent` (element or component slots), `Pressable`'s function children and function `style`, which receive `{ pressed }`, and `SectionList`'s `renderSectionHeader`. Before hooks, render props were also used to share logic; today hooks do that, and render props are used when the component must control where and when the caller's markup is rendered.

### Q5. What is a higher-order component, and why have hooks mostly replaced them?

A HOC is a function that takes a component and returns a new component, usually rendering the original with extra props or behaviour: `connect(mapState)(Profile)` in React Redux, `withTranslation()(Screen)`, `gestureHandlerRootHOC(App)`. It decorates the component type.

Hooks replaced most HOCs because HOCs have structural costs: each one adds a wrapper component to the tree ("wrapper hell" in DevTools), props are injected implicitly so it is unclear where a prop comes from, two HOCs can collide on a prop name, typing the injected and remaining props is awkward, and refs needed forwarding before React 19. A hook returns values explicitly into the component's scope, composes like a function and adds no tree depth. HOCs are still reasonable for cross-cutting wrapping that must happen at the type level, such as wrapping a screen in a provider or an error boundary for every route in a navigator configuration.

### Q6. What is the difference between a controlled and an uncontrolled `TextInput`?

A controlled `TextInput` receives `value` from React state and reports edits through `onChangeText`; React is the single source of truth, so you can validate, transform (uppercase, mask a card number) or reset the text from code. An uncontrolled one receives at most `defaultValue`; the native view keeps the text, and you read it through a ref or an end-of-editing callback.

The trade-off in React Native: the native view owns the text being edited, so a controlled input means each keystroke crosses from native to JS, re-renders the owner, and sends the value back. That is fine for a few fields with cheap renders, but on a large form where the whole screen re-renders on each keystroke it shows up as input lag on low-end devices. Libraries such as `react-hook-form` register inputs and avoid re-rendering the whole form per keystroke. I use controlled inputs when I need to transform or validate live, and uncontrolled ones, or a form library, for large forms. Never mix the two on one input.

### Q7. How do you build a component that supports both controlled and uncontrolled use?

The component accepts `value`, `defaultValue` and `onValueChange`. It keeps internal state initialised from `defaultValue`. If `value` is not `undefined`, the component is controlled: it renders `value` and only calls `onValueChange` on interaction. Otherwise it renders and updates its internal state, and still calls `onValueChange` so the parent can observe.

Details that make it production quality: decide the mode on first render and warn in development if it switches; never sync props into state with an effect, which causes an extra render and flicker; let callers reset an uncontrolled instance by changing its `key`; and type it so `value` and `defaultValue` are mutually exclusive if you want the compiler to help. Many design systems extract this into a `useControllableState` hook so every component behaves the same way.

### Q8. What does an error boundary catch, and what does it not catch?

It catches errors thrown while React renders the components below it: in function component bodies, class constructors, class lifecycle methods, and in effects such as `useEffect` and `useLayoutEffect`. In React 19 it also catches the error of an Action started with `useTransition` or `useActionState`, and the rejection of a promise read with `use`.

It does not catch errors in event handlers like `onPress`, in timers, in promise callbacks that are not read through `use`, in the boundary's own render (a parent boundary must catch those), in native code, or in another React root. The reason is that boundaries work by intercepting the render process; an event handler runs outside rendering, and React has no rendering to replace when it throws. Those errors must be handled where they happen, or forwarded into rendering with something like `showBoundary`.

### Q9. Why is an error boundary still a class component in React 19?

Because the two APIs a boundary needs, `static getDerivedStateFromError` (to switch to the fallback during the render phase) and `componentDidCatch` (to log after commit with the component stack), exist only on classes. React has not shipped a hook equivalent; catching an error that happened in a child's render is a feature of the reconciler's unwinding, and the React team has not exposed it as a hook.

In practice, you write one boundary class, or use `react-error-boundary`, and use it everywhere as a component. That library adds a function `fallbackRender` or `FallbackComponent`, `resetKeys`, `onReset`, `onError`, and a `useErrorBoundary` hook to forward async errors. Sentry and other reporters ship their own boundary components that also attach the component stack to the report.

### Q10. What happens in a React Native release build when a render error is not caught by any boundary?

React has nowhere to show a fallback, so it unmounts the whole root and hands the error to React Native's native exceptions manager. In development, LogBox shows the red error screen with the stack. In a release build, the error is fatal and the app terminates; crash reporters record it as a JavaScript crash, and with source maps uploaded they show the original TypeScript location.

So the user experience of an uncaught render error in production is a crash. Error boundaries turn it into a fallback for one screen or one widget, while navigation and the rest of the app keep working. A custom global handler (`ErrorUtils.setGlobalHandler`) does not help here: since React 19 it is not even called for render errors, and it could not restore the UI; only a boundary can.

### Q11. What is wrong with this code, and how do you fix it?

```tsx
function ReceiptScreen({ receipt }: { receipt: Receipt }) {
  try {
    return <ReceiptView receipt={receipt} />;
  } catch {
    return <Text>Could not show the receipt.</Text>;
  }
}
```

The `try` block only wraps the creation of an element, which cannot fail in an interesting way. `ReceiptView` renders later, when React processes that element, well after `ReceiptScreen` has returned, so any error inside it escapes this `try`/`catch` and goes to the nearest error boundary, or crashes the app if there is none. The compiler-powered `error-boundaries` lint rule reports this pattern.

The fix is an error boundary around `ReceiptView`, with the fallback text as its fallback: `<ErrorBoundary fallback={() => <Text>Could not show the receipt.</Text>}><ReceiptView receipt={receipt} /></ErrorBoundary>`. If the risk is in data parsing rather than rendering, it is even better to validate the receipt before rendering (for example with a zod schema in the data layer) and render an explicit invalid state.

### Q12. Where do you place error boundaries in a React Native app, and how do users recover?

At three levels. At the root, a last-resort boundary that shows a friendly screen with a "Restart" action, which resets the boundary, remounts the navigation container and, if needed, clears corrupted local state. Around each screen, usually via the navigator's screen layout or a wrapper, so a broken screen shows a fallback with "Try again" and the user can still navigate back. And around risky widgets inside screens (charts, maps, rich text, third-party SDK views), so one widget's failure does not take down the screen.

Recovery is resetting the boundary state so it renders children again, and it only helps if the cause changed. So I combine `reset` with a refetch, use `resetKeys` tied to route params so navigating to another item clears the error, and in the root fallback I avoid an infinite crash loop by counting resets. Every boundary logs through `componentDidCatch` with the component stack and the current route, so the crash reports are actionable.

### Q13. How do you get an error from an `onPress` or a failed promise into an error boundary?

Boundaries only see errors thrown during rendering, so the trick is to re-throw the error **during a render**. `react-error-boundary`'s `useErrorBoundary` returns `showBoundary(error)`, which stores the error in state; the next render throws it, and the nearest boundary catches it. The home-made version calls a state setter with an updater function that throws, because updaters run during the next render.

React 19 adds built-in paths: if a function passed to the `startTransition` from `useTransition` throws, including an async Action, the error goes to the nearest boundary (with the standalone `startTransition` it is only logged), and a rejected promise read with `use` does too. But I only escalate errors that leave the screen unusable. A failed save should normally show an inline error and keep the user's input; replacing the whole screen with a fallback for that is a worse experience.

### Q14. Does React Native have portals? What are the options?

Not as a public API: `react-dom` has `createPortal`, React Native does not expose an equivalent. The options depend on the need. `Modal` renders content in a native modal window above everything; it is part of the same React tree, so context works, but it is full screen and has its own presentation semantics. JS portal libraries such as `@gorhom/portal` keep a registry at the root: a `Portal` sends its children to a `PortalHost`, which renders them, so the content is rendered under the host and sees the host's providers. Native-reparenting libraries such as `react-native-teleport` keep the element in its original React position, so context is preserved, and move the native view under a host, which also allows moving a live view, such as a playing video, without remounting it. On iOS, `react-native-screens` offers `FullWindowOverlay` to draw above native navigation and modals.

For toasts and bottom sheets I use a provider and host at the root, placed inside all app providers; for video picture-in-picture-style moves I would consider native reparenting.

### Q15. What is the container and presentational pattern, and is it still relevant with hooks?

The original idea split components into containers, which fetch data and hold state, and presentational components, which render props and hold no business logic. It made UI components reusable and easy to test.

Hooks removed the need for container **components**: a custom hook now owns the data and behaviour, and a component calls it. The idea survives in two forms I use. The screen versus view split: a screen wires navigation params, data hooks, analytics and permissions, then renders a pure view that takes props, which can be rendered in Storybook and tested without mocks. And headless hooks: behaviour without markup, such as `useSwipeToDelete` or `useCombobox`, used by several visually different components. What I avoid is enforcing the split dogmatically for tiny components, where it only adds indirection.

### Q16. What does this code do on every keystroke, and why?

```tsx
function SearchScreen() {
  const [query, setQuery] = useState('');
  const Header = () => <TextInput value={query} onChangeText={setQuery} autoFocus />;
  return (
    <FlatList data={results(query)} ListHeaderComponent={Header} renderItem={renderRow} />
  );
}
```

On every keystroke, `SearchScreen` re-renders and creates a new `Header` function, which is a new component type. React sees a different type at that position, so it unmounts the old `TextInput` and mounts a new one. The input loses focus and the keyboard may dismiss after each character, or `autoFocus` refocuses it with a flicker; any internal state is lost.

The fix is to never define components inside render. Pass an element instead of a component, `ListHeaderComponent={<TextInput value={query} onChangeText={setQuery} />}`, which React reconciles as the same type, or define `SearchHeader` at module level and pass it props. The compiler-powered `static-components` lint rule reports this when the component is rendered as `<Header />`, but it misses this case, where the component is passed as a prop.

### Q17. How would you design the API of a shared `Card` component for a design system used by ten teams?

I would start from composition: a `Card` root that owns surface styling, elevation and accessibility, with parts as a compound API, `Card.Header`, `Card.Media`, `Card.Body`, `Card.Actions`, communicating through context where they need shared state such as a variant or a pressed state. Slots and children rather than flags, so new layouts do not require changes to the component. Variants limited to a small typed set (`'elevated' | 'outlined' | 'filled'`) mapped to design tokens.

Then the engineering contract: support both controlled and uncontrolled for anything stateful (an expandable card), accept `style` only on the root or not at all to protect consistency, forward `ref` (a plain prop in React 19) so callers can measure or focus, ship accessibility defaults (a pressable card is a single accessible element with a label), document with Storybook stories, and test the parts with React Native Testing Library. Versioning matters at ten teams: semantic versioning, codemods for breaking changes, and deprecation warnings for one minor release before removal. The design systems topic covers tokens and theming.

### Q18. Your app's crash-free rate dropped after a release, and most crashes are JavaScript render errors in one screen. What do you do in the next hour and the next sprint?

In the next hour: confirm in the crash reporter that the errors share a stack and a screen, and check whether the release was an over-the-air update or a binary. If it was an OTA update, roll it back immediately, since that is the fastest mitigation; if it is a binary, check whether a remote feature flag can disable the feature or route users away from the screen. Then reproduce with the reported data, often a field the backend now returns as `null`.

In the next sprint: add screen-level error boundaries, so a future render error degrades one screen instead of crashing the app; validate API responses at the data layer boundary with a schema so unexpected shapes become handled errors; add the failing payload as a test fixture; make sure source maps are uploaded for every release, including OTA updates, so stacks point to TypeScript; and add an alert on crash-free sessions per release. I would also present the incident with numbers in a blameless review, and the follow-up, such as boundaries plus schema validation, as the systemic fix rather than the one-line null check.

## Problem solving

### Problem 1: A compound `Accordion` supporting single and multiple open items

Build `Accordion`, `Accordion.Item`, `Accordion.Trigger` and `Accordion.Content` so that items can be wrapped in arbitrary views, `type="single"` allows one open item and `type="multiple"` allows many, and the root works controlled (`value`, `onValueChange`) or uncontrolled (`defaultValue`).

#### Solution

```tsx
import { createContext, use, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

type RootCtx = { open: ReadonlySet<string>; toggle: (v: string) => void };
const RootContext = createContext<RootCtx | null>(null);
const ItemContext = createContext<string | null>(null);

function useRoot(): RootCtx {
  const ctx = use(RootContext);
  if (!ctx) throw new Error('Accordion parts must be inside <Accordion>');
  return ctx;
}
function useItemValue(): string {
  const v = use(ItemContext);
  if (v === null) throw new Error('Accordion.Trigger and Accordion.Content must be inside <Accordion.Item>');
  return v;
}

type RootProps = {
  type: 'single' | 'multiple';
  value?: string[];                       // controlled
  defaultValue?: string[];                // uncontrolled
  onValueChange?: (value: string[]) => void;
  children: ReactNode;
};

function Root({ type, value, defaultValue = [], onValueChange, children }: RootProps) {
  const [internal, setInternal] = useState<string[]>(defaultValue);
  const current = value ?? internal;

  const toggle = (v: string) => {
    const isOpen = current.includes(v);
    const next = isOpen
      ? current.filter((x) => x !== v)
      : type === 'single'
        ? [v]
        : [...current, v];
    if (value === undefined) setInternal(next);
    onValueChange?.(next);
  };

  return <RootContext value={{ open: new Set(current), toggle }}>{children}</RootContext>;
}

function Item({ value, children }: { value: string; children: ReactNode }) {
  return <ItemContext value={value}>{children}</ItemContext>;
}

function Trigger({ children }: { children: ReactNode }) {
  const { open, toggle } = useRoot();
  const value = useItemValue();
  const expanded = open.has(value);
  return (
    <Pressable onPress={() => toggle(value)} accessibilityRole="button" accessibilityState={{ expanded }}>
      <Text>{children}</Text>
    </Pressable>
  );
}

function Content({ children }: { children: ReactNode }) {
  const { open } = useRoot();
  const value = useItemValue();
  return open.has(value) ? <View>{children}</View> : null;
}

export const Accordion = Object.assign(Root, { Item, Trigger, Content });
```

Points to mention: parts work at any depth thanks to context; the item value travels through a second, per-item context; `accessibilityState.expanded` makes screen readers announce state; the controlled and uncontrolled split lives only in the root; and in a large accordion you could split the root context per item or use a selector store so toggling one item does not re-render every trigger, which matters only with dozens of items.

### Problem 2: Convert a HOC stack to hooks

A screen is exported as `export default withAnalytics(withTheme(withAuth(ProfileScreen)));`. Each HOC injects `track`, `theme` and `user` props. Explain the problems and refactor.

#### Solution

Problems: three wrapper components in the tree; props appear from nowhere, so readers of `ProfileScreen` cannot tell where `user` comes from; the injected prop names could collide with real props; the TypeScript types of the wrapped component need careful `Omit` gymnastics; and testing `ProfileScreen` requires either the HOCs' providers or exporting the unwrapped component separately.

```tsx
import { Text, View } from 'react-native';
import { useEffect } from 'react';

export default function ProfileScreen() {
  const user = useAuthUser();          // explicit: comes from the auth context
  const theme = useTheme();            // explicit: comes from the theme context
  const analytics = useAnalytics();    // explicit: comes from the DI context

  useEffect(() => {
    analytics.track('profile_viewed');
  }, [analytics]);                     // analytics client is stable, so this runs once per mount

  if (!user) return <SignInPrompt />;
  return (
    <View style={{ backgroundColor: theme.background, flex: 1 }}>
      <Text style={{ color: theme.text }}>{user.name}</Text>
    </View>
  );
}

declare function useAuthUser(): { name: string } | null;
declare function useTheme(): { background: string; text: string };
declare function useAnalytics(): { track(event: string): void };
declare function SignInPrompt(): import('react').ReactNode;
```

The hooks read the same contexts the HOCs used, so the migration is incremental: add the hooks next to the HOCs, move screens one by one, then delete the HOCs. Tests render the screen inside providers with fakes, which the context topic describes.

### Problem 3: Error boundary behaviour puzzle

Which text does the user see in each case, and does the app crash in a release build?

```tsx
function Bomb({ when }: { when: 'render' | 'effect' | 'press' | 'timeout' }) {
  if (when === 'render') throw new Error('render');
  useEffect(() => {
    if (when === 'effect') throw new Error('effect');
    if (when === 'timeout') setTimeout(() => { throw new Error('timeout'); }, 0);
  }, [when]);
  return <Button title="Go" onPress={() => { if (when === 'press') throw new Error('press'); }} />;
}

<ErrorBoundary fallback={() => <Text>Fallback</Text>}>
  <Bomb when={/* each case */} />
</ErrorBoundary>
```

#### Solution

- `render`: the boundary catches it; the user sees "Fallback". No crash. (Also note the component calls `useEffect` after a conditional throw; that is acceptable only because throwing aborts the render, and `rules-of-hooks` does not flag it for that reason, but it is still a smell.)
- `effect`: errors thrown in effects of descendants are caught too; after the commit runs the effect, React renders the boundary's fallback. The user briefly has the button committed, then sees "Fallback". No crash.
- `press`: the button renders normally. Pressing it throws inside an event handler, which boundaries do not catch. The error reaches React Native's global error handler: LogBox in development, and with the default handler in a release build the app terminates. Catch it in the handler.
- `timeout`: the error is thrown from a timer callback, outside React. Not caught by the boundary; it goes to the global handler, with the same result as `press`.

A related trap: a **rejected promise** that nobody handles (an `async` press handler whose `await` throws) is not an uncaught exception. It is reported as an unhandled promise rejection: an "Uncaught (in promise)" error in LogBox in development, and nothing at all in a release build unless your crash reporter captures rejections. It does not reach boundaries either.

The takeaway: boundaries protect rendering and effects; everything asynchronous or event-driven needs local `try`/`catch` (or a `.catch` on promises), plus forwarding to a boundary or a reporter when the screen cannot continue.

## Recap

- Composition is React's reuse model: `children` and slot props for structure, hooks for behaviour, no inheritance.
- Slots beat growing lists of boolean props; caller-created elements also keep their identity, which helps performance.
- Compound components share implicit state through context so parts can sit at any depth; avoid `cloneElement` wiring.
- Render props let a component call the caller's rendering function; `FlatList`'s `renderItem` is the canonical React Native example.
- HOCs wrap component types; hooks replaced most of them. Never create components or HOC results during render.
- Controlled components take `value` from the parent; uncontrolled keep their own state. Support both via `value` versus `defaultValue`, never switch modes, reset with `key`.
- Error boundaries are classes (`getDerivedStateFromError`, `componentDidCatch`); they catch render, lifecycle and effect errors, plus `useTransition` and `useActionState` Actions and `use` rejections in React 19, but not handlers, timers, promises or native errors.
- In a React Native release build an uncaught render error usually terminates the app; place boundaries at root, screen and risky widget level, with logging and reset.
- React Native has no public `createPortal`: use `Modal`, a JS portal library (host inside providers) or native reparenting.
