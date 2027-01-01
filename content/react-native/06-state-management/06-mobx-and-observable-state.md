---
title: MobX & Observable State
summary: "Transparent reactive state with MobX 7 and 6 on React Native: observables, actions, computed values and reactions, how observer components track reads, MobX-State-Tree, Legend State, and the traps with FlatList, async code and the React Compiler."
level: advanced
tags: [react-native, state-management, mobx, mobx-state-tree, legend-state, observables, reactivity]
checked: 2026-12-23
---

## Overview

Redux, Zustand and Context are **immutable, snapshot-based**: you produce a new state object and React compares references to decide what to re-render. **MobX** takes the opposite approach. State is **mutable and observable**: you change `store.todo.done = true` directly, and MobX knows exactly which computed values and which components read `todo.done`, so it updates exactly those. Nobody writes selectors, memoised derived data or `shallow` comparisons. The library's motto is "anything that can be derived from the application state should be derived, automatically".

This model is called **transparent functional reactive programming** (TFRP): reactive because changes propagate, transparent because dependencies are discovered by observing what code reads, not declared by hand. It is the same idea as SwiftUI's Observation framework, Vue's reactivity, Solid's signals, and the `mobx` package for Dart.

Versions matter in 2026:

- **MobX 7** (2026) is the current major, with **mobx-react-lite 5** and **mobx-react 10**. It is described by the maintainers as a cleanup release: observables are always Proxy-based, legacy decorators are gone (Stage 3 decorators only), namespaced annotations became named exports (`observable.ref` is now `observableRef`, `comparer.structural` is now `compareStructural`), `trace` was removed, and the React bindings dropped `Provider`/`inject`, `useLocalStore` and the batching imports. The bindings require React 18 or later.
- **MobX 6** is still what most production React Native codebases run. The concepts and `makeAutoObservable` are the same; the differences are mostly names and decorators.
- **MobX-State-Tree** (MST, version 9 in late 2026) adds a typed, snapshot-able tree on top of MobX.
- **Legend State** is a newer signal-style observable library tuned for React Native performance and sync. Its version 3 is still published as a beta.

Interviewers ask about MobX to see whether you understand **dependency tracking at runtime**, **why mutation is safe here but not in Redux**, and the classic integration traps: components not wrapped in `observer`, destructuring that loses reactivity, `FlatList` not updating, async code mutating outside actions, and, new in the React Compiler era, interior mutability breaking memoisation.

> [!NOTE]
> **Coming from Flutter or iOS:** MobX's `observer` component is almost exactly SwiftUI's `@Observable` model plus a `View` whose `body` reads it: the Observation framework records which properties `body` accessed and invalidates only views that read a changed property. MobX `computed` is a cached derived property, which SwiftUI does not give you (an `@Observable` computed property is recomputed on every access, though its reads are tracked). In Flutter, the `mobx` and `flutter_mobx` packages are a direct port: `@observable`, `@action`, `@computed` and the `Observer` widget behave like their JavaScript originals. Compared with `ChangeNotifier` or `ObservableObject` with `@Published`, MobX is finer-grained: it tracks individual properties, not "the object changed".

## How it works under the hood

### The three kinds of things

MobX has three concepts, and every API maps to one of them:

| Concept | What it is | APIs |
| --- | --- | --- |
| **Observable state** | Values whose reads and writes MobX intercepts | `observable`, `makeObservable`, `makeAutoObservable`, `observableRef`, observable arrays, maps, sets |
| **Derivations: computed** | Pure values derived from state, cached while observed | `computed`, getters on observable objects |
| **Derivations: reactions** | Side effects that re-run when what they read changes | `autorun`, `reaction`, `when`, and `observer` components |

**Actions** are the fourth piece: functions that modify state. MobX batches everything inside an action into one transaction.

### Proxies intercept reads and writes

`makeAutoObservable(this)` or `observable({...})` turns plain properties into observables. `observable({...})` objects and all observable arrays are **Proxies**; `makeAutoObservable(target)` keeps the target itself and replaces its fields with getters and setters; observable maps and sets are MobX's own classes. (MobX 6 could fall back to an ES5 mode without Proxy; that fallback and the `useProxies` option are removed in 7.) Hermes supports Proxy, so this is not a concern on current React Native.

Every observable property is backed by an internal **atom** with two operations:

- `reportObserved()`: called on read. If a derivation is currently running, the atom is added to that derivation's dependency list.
- `reportChanged()`: called on write. Every derivation that depends on the atom is marked stale.

### Dependency tracking: a global "current derivation"

When MobX runs a derivation (a computed getter, an `autorun` body, or an `observer` component's render), it pushes it onto a global tracking context. Every observable read during that run calls `reportObserved`, which records the dependency. When the run finishes, MobX diffs the new dependency set against the old one and subscribes or unsubscribes accordingly. Dependencies are therefore **dynamic**: if a render reads `user.nickname` only when `user.hasNickname` is true, it depends on `nickname` only while that branch runs.

Two consequences that matter in interviews:

1. Only reads **during** the tracked run count. A read inside a `setTimeout` callback, a promise `.then`, or a child component's render (which is a separate derivation) is not tracked by the parent.
2. What is tracked is the **property access**, not the value. `const { title } = todo` at the top of a non-observer function reads `title` outside any derivation, so nothing tracks it.

```mermaid
flowchart LR
  A["todos observable array"] --> C["remainingCount computed"]
  B["filter observable"] --> D["visibleTodos computed"]
  A --> D
  C --> E["Header observer render"]
  D --> F["TodoList observer render"]
  A --> G["autorun persist"]
```

### Propagation is synchronous and glitch-free

When an action writes to observables:

1. Each write calls `reportChanged`. Direct dependents are marked **stale**; their dependents are marked **possibly stale**.
2. Because the write is inside an action (a **batch**), reactions do not run yet.
3. When the outermost action ends, MobX runs the pending reactions. Before a reaction runs, it asks each possibly-stale computed to bring itself up to date; a computed recomputes only if one of its own dependencies actually changed, and if its new value is equal to the old one (by default `Object.is`, or a structural comparer), its dependents are not invalidated.
4. Each reaction runs **at most once per batch**, and always sees a consistent state, never a half-applied update (no "glitches").

```mermaid
sequenceDiagram
  participant A as Action toggle
  participant O as Observables
  participant C as Computed values
  participant R as Reactions
  A->>O: write todo.done and filter
  O->>C: mark stale or possibly stale
  Note over A,R: batch still open, no reaction runs
  A->>R: outermost action ends
  R->>C: read remainingCount
  C-->>R: recompute only if inputs changed
  R-->>R: observer components schedule re-render
```

### Computed values are cached only while observed

A `computed` caches its value **as long as something observes it** (a reaction or an observer component). If nothing observes it, MobX suspends it and drops the cache, so reading it from a plain event handler recomputes it every time. This keeps memory bounded automatically. `computed(fn, { keepAlive: true })` keeps it cached, but the observables it read then hold on to it, so it can leak when they live longer.

### Actions and `enforceActions`

An **action** wraps a function in a batch (and in `untracked`, so reads inside actions do not create dependencies). MobX's default configuration, `enforceActions: "observed"`, warns when you modify an observable that something observes outside an action. This is the guard rail that keeps changes intentional and batched.

The async trap follows from this: in `async function load() { const data = await api.get(); this.items = data; }`, the code after `await` runs in a later microtask, **outside** the action that started it. Wrap the post-await mutation in `runInAction`, or write the method as a generator `flow`, where each step after a `yield` is automatically an action.

### How `observer` connects MobX to React

`observer(Component)` from `mobx-react-lite` wraps the component's render in a MobX **Reaction**. During render, every observable read is tracked. When any tracked observable changes, the reaction is invalidated and the component is scheduled to re-render. The bindings subscribe through React's external store contract (`useSyncExternalStore`), so updates are consistent with concurrent rendering, and React 18 and later batch the resulting re-renders automatically, which is why MobX 7 removed the old `observerBatching` imports.

`observer` also applies `React.memo`, so an observer component re-renders when its props change shallowly or when observables it read change, and not because its parent re-rendered.

The key rule: **observer tracks only its own render**. Children rendered by it are separate components with separate tracking. If a child is not an observer and reads observables, its reads are invisible to MobX.

### Observation versus MobX, precisely

| | MobX `observer` | SwiftUI `@Observable` (iOS 17+) |
| --- | --- | --- |
| Tracking granularity | Per property; an array as a whole; maps per key | Per stored property |
| Tracking scope | The component's render | The view's `body` evaluation |
| Subscription | Persistent until disposed, re-tracked each render | One-shot `withObservationTracking`, re-registered each evaluation |
| Cached derived values | `computed`, cached while observed | No; computed properties re-run, their reads are tracked |
| Batching | Explicit actions, plus React batching | Updates coalesced into the next render pass |
| Writes outside a transaction | Warned by `enforceActions` | Allowed; main-actor isolation is the guard |

## Code examples

### A store with MobX 7 and `makeAutoObservable`

```typescript
// features/todos/TodoStore.ts
import { makeAutoObservable, runInAction } from 'mobx';
import type { TodoApi, TodoDto } from './TodoApi';

export class Todo {
  id: string;
  title: string;
  done = false;

  constructor(dto: TodoDto, private readonly store: TodoStore) {
    this.id = dto.id;
    this.title = dto.title;
    this.done = dto.done;
    // Fields become observable, getters computed, methods actions.
    // `false` keeps the back-reference a plain field: it never changes, so there is nothing to track.
    // The type arguments are needed because `store` is private.
    makeAutoObservable<Todo, 'store'>(this, { store: false }, { autoBind: true });
  }

  toggle() {
    this.done = !this.done;                 // mutation is fine: it is inside an action
    this.store.saveLater(this);
  }
}

type Filter = 'all' | 'active' | 'done';

export class TodoStore {
  todos: Todo[] = [];
  filter: Filter = 'all';
  status: 'idle' | 'loading' | 'error' = 'idle';

  constructor(private readonly api: TodoApi) {
    makeAutoObservable<TodoStore, 'api'>(this, { api: false }, { autoBind: true });
  }

  // Computed: cached while observed, recomputed only when todos, a todo's done, or filter change.
  get visibleTodos(): Todo[] {
    if (this.filter === 'all') return this.todos;
    return this.todos.filter((t) => (this.filter === 'done' ? t.done : !t.done));
  }

  get remainingCount(): number {
    return this.todos.filter((t) => !t.done).length;
  }

  setFilter(filter: Filter) {
    this.filter = filter;
  }

  // Option 1: async/await with runInAction for each post-await mutation.
  async load() {
    this.status = 'loading';
    try {
      const dtos = await this.api.list();
      runInAction(() => {                    // after await we are outside the original action
        this.todos = dtos.map((d) => new Todo(d, this));
        this.status = 'idle';
      });
    } catch {
      runInAction(() => {
        this.status = 'error';
      });
    }
  }

  // Option 2: a generator method. makeAutoObservable infers it as a flow: every step
  // after a yield runs as an action. Call it as flowResult(store.refresh()) to get a
  // typed promise that also has a cancel() method.
  *refresh() {
    const dtos: TodoDto[] = yield this.api.list();
    this.todos = dtos.map((d) => new Todo(d, this));
  }

  saveLater(todo: Todo) {
    // Kept simple: if the save fails, reload to show what the server really has.
    this.api.update(todo.id, { done: todo.done }).catch(() => this.load());
  }
}
```

> [!NOTE]
> In MobX 6 the same code works unchanged. What changes in MobX 7 is mainly naming in explicit annotation maps (`observable.ref` became `observableRef`, `computed.struct` became `computedStruct`, `action.bound` became `actionBound`) and decorators: MobX 7 supports only Stage 3 decorators, written as `@observable accessor title = ''`, with no `makeObservable(this)` call. On React Native, where decorators need extra Babel configuration, `makeAutoObservable` avoids the question entirely.

### Providing stores without `Provider`/`inject`

```tsx
// app/RootStore.tsx
import { createContext, use, useState, type ReactNode } from 'react';
import { TodoStore } from '@/features/todos/TodoStore';
import { SessionStore } from '@/features/session/SessionStore';
import { createTodoApi } from '@/features/todos/TodoApi';

export class RootStore {
  readonly session = new SessionStore();
  readonly todos = new TodoStore(createTodoApi(() => this.session.token));
}

const RootStoreContext = createContext<RootStore | null>(null);

export function RootStoreProvider({ children, store }: { children: ReactNode; store?: RootStore }) {
  // Created once. The context value never changes: components react to observables,
  // not to context updates, so no consumer re-renders because of the provider.
  const [root] = useState(() => store ?? new RootStore());
  return <RootStoreContext value={root}>{children}</RootStoreContext>; // React 19: context as provider
}

export function useStores(): RootStore {
  const root = use(RootStoreContext);
  if (!root) throw new Error('useStores must be used inside RootStoreProvider');
  return root;
}
```

`Provider` and `inject` from `mobx-react` were removed in mobx-react 10 (MobX 7); plain React context, as above, was already the recommended pattern in MobX 6.

### Observer components and a `FlatList` that actually updates

```tsx
// features/todos/TodoScreen.tsx
import { useEffect } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { observer } from 'mobx-react-lite';
import { useStores } from '@/app/RootStore';
import type { Todo } from './TodoStore';

// Each row is an observer and receives the observable Todo object, not primitives.
// Toggling one todo re-renders exactly one row.
const TodoRow = observer(function TodoRow({ todo }: { todo: Todo }) {
  return (
    <Pressable onPress={todo.toggle} style={{ flexDirection: 'row', padding: 12 }}>
      <Text style={{ textDecorationLine: todo.done ? 'line-through' : 'none' }}>{todo.title}</Text>
    </Pressable>
  );
});

const Header = observer(function Header() {
  const { todos } = useStores();
  return <Text>{todos.remainingCount} remaining</Text>; // tracks only the computed
});

export const TodoScreen = observer(function TodoScreen() {
  const { todos } = useStores();

  useEffect(() => {
    void todos.load();
  }, [todos]);

  return (
    <View style={{ flex: 1 }}>
      <Header />
      <FlatList
        // FlatList is not an observer and iterates `data` in its own code.
        // slice() reads the array's contents inside THIS render, so adding or removing a todo
        // re-renders TodoScreen and hands FlatList a new array reference.
        data={todos.visibleTodos.slice()}
        keyExtractor={(t) => t.id}
        renderItem={({ item }) => <TodoRow todo={item} />}
      />
    </View>
  );
});
```

### Reactions: `autorun`, `reaction`, `when`

```typescript
// app/setupReactions.ts
import { autorun, reaction, when, compareStructural } from 'mobx'; // MobX 6: comparer.structural
import type { RootStore } from './RootStore';
import { kv } from '@/storage/kv';
import { analytics } from '@/services/analytics';

export function setupReactions(root: RootStore): () => void {
  // autorun: runs immediately, then whenever anything it read changes.
  const disposeLog = autorun(() => {
    console.log('remaining', root.todos.remainingCount);
  });

  // reaction: separates what to track (data function) from the effect.
  // The effect is NOT tracked, so reads inside it do not add dependencies.
  const disposePersist = reaction(
    () => root.todos.todos.map((t) => ({ id: t.id, title: t.title, done: t.done })),
    (snapshot) => kv.setString('todos', JSON.stringify(snapshot)),
    { delay: 500, equals: compareStructural }, // throttle: at most one write per 500 ms; skip structurally equal snapshots
  );

  // when: runs once when the predicate becomes true, then disposes itself.
  const disposeWhen = when(
    () => root.session.isLoggedIn,
    () => analytics.identify(root.session.userId!),
  );

  // Always return disposers: reactions live until disposed, and leak otherwise.
  return () => {
    disposeLog();
    disposePersist();
    disposeWhen();
  };
}
```

### Local component state with `useLocalObservable`

```tsx
import { observer, useLocalObservable } from 'mobx-react-lite';
import { Button, Text, TextInput, View } from 'react-native';

export const PromoCodeForm = observer(function PromoCodeForm({ onApply }: { onApply: (code: string) => Promise<boolean> }) {
  // A per-instance observable, like a tiny view model owned by the component.
  const form = useLocalObservable(() => ({
    code: '',
    submitting: false,
    error: null as string | null,
    get canSubmit() {
      return this.code.trim().length >= 4 && !this.submitting;
    },
    setCode(value: string) {
      this.code = value.toUpperCase();
      this.error = null;
    },
  }));

  const submit = async () => {
    form.submitting = true; // methods and plain assignments; see the trap below about actions
    const ok = await onApply(form.code);
    form.submitting = false;
    form.error = ok ? null : 'Code not valid';
  };

  return (
    <View>
      <TextInput value={form.code} onChangeText={form.setCode} autoCapitalize="characters" />
      {form.error ? <Text>{form.error}</Text> : null}
      <Button title="Apply" disabled={!form.canSubmit} onPress={submit} />
    </View>
  );
});
```

> [!WARNING]
> The `submit` function above mutates `form` outside an action. Because `form.submitting` is observed by this component, MobX warns under the default `enforceActions: "observed"`. In production code, make `submit` a method on the local observable (methods returned by `useLocalObservable` are auto-annotated as actions) and wrap post-await writes in `runInAction`, as the store example does. It also needs a `catch`: if `onApply` rejects, `submitting` stays `true` and the button stays disabled. It is shown here because it is one of the most common review comments on MobX code.

### MobX-State-Tree: typed models, snapshots and persistence

```typescript
// features/cart/CartModel.ts
import { types, flow, onSnapshot, applySnapshot, getSnapshot, type Instance, type SnapshotIn } from 'mobx-state-tree';
import { kv } from '@/storage/kv';

const CartItem = types
  .model('CartItem', {
    id: types.identifier,
    title: types.string,
    unitPriceCents: types.integer, // money as integer minor units
    quantity: types.optional(types.integer, 1),
  })
  .views((self) => ({
    get lineTotal() {
      return self.unitPriceCents * self.quantity;
    },
  }))
  .actions((self) => ({
    increment() {
      self.quantity += 1;
    },
  }));

export const Cart = types
  .model('Cart', {
    items: types.array(CartItem),
    promoCode: types.maybeNull(types.string),
  })
  .views((self) => ({
    get total() {
      return self.items.reduce((sum, i) => sum + i.lineTotal, 0);
    },
  }))
  .actions((self) => ({
    add(item: SnapshotIn<typeof CartItem>) {
      const existing = self.items.find((i) => i.id === item.id);
      if (existing) existing.quantity += item.quantity ?? 1;
      else self.items.push(item);
    },
    // flow inside MST: each step after yield is a protected action.
    applyPromo: flow(function* (code: string) {
      // A network failure rejects the promise that applyPromo returns: the caller must handle it.
      const ok: boolean = yield fetch(`https://api.example.com/promo/${encodeURIComponent(code)}`).then((r) => r.ok);
      self.promoCode = ok ? code : null;
    }),
  }));

export type CartInstance = Instance<typeof Cart>;

export function createPersistedCart(): CartInstance {
  const cart = Cart.create({ items: [] });
  const saved = kv.getString('cart');
  if (saved) {
    try {
      // MST checks the types in development only, so validate the shape yourself in release builds.
      applySnapshot(cart, JSON.parse(saved));
    } catch {
      kv.remove('cart'); // unreadable or outdated snapshot: start empty rather than crash on launch
    }
  }
  // Snapshots are immutable, structurally shared, and emitted after each change.
  onSnapshot(cart, (snapshot) => kv.setString('cart', JSON.stringify(snapshot)));
  return cart;
}

// getSnapshot(cart) gives a plain JSON value for logging, tests and time travel.
export const debugCart = (cart: CartInstance) => getSnapshot(cart);
```

MST trades flexibility for guarantees: runtime type checking of every mutation in development, protected state (only actions may modify the tree), immutable snapshots and JSON patches for undo/redo and syncing, and references by identifier. The cost is bundle size, a steeper API, and slower model creation than plain MobX classes. MST 9 focused on performance, including lazily computed snapshots, and added a check (in development by default) that throws when the same name is declared as two kinds of member, for example an action and a view.

### Legend State: signals tuned for React Native

```tsx
// Legend State version 3 is published as a beta; check the API before adopting it.
import { observable } from '@legendapp/state';
import { syncObservable } from '@legendapp/state/sync';
import { ObservablePersistMMKV } from '@legendapp/state/persist-plugins/mmkv';
import { Memo, useValue } from '@legendapp/state/react';
import { Text, View } from 'react-native';

// Observables are deep proxies; by convention their names end with $.
export const settings$ = observable({
  theme: 'system' as 'system' | 'light' | 'dark',
  unreadCount: 0,
});

// Persist the whole observable to MMKV, keyed by name.
syncObservable(settings$, { persist: { name: 'settings', plugin: ObservablePersistMMKV } });

export function SettingsSummary() {
  const theme = useValue(settings$.theme); // re-renders this component when theme changes
  return (
    <View>
      <Text>Theme: {theme}</Text>
      {/* Memo renders the observable itself: only this text node updates on change,
          the component does not re-render at all. */}
      <Text>
        Unread: <Memo>{settings$.unreadCount}</Memo>
      </Text>
    </View>
  );
}

// Writes are plain calls anywhere: settings$.unreadCount.set((n) => n + 1)
```

Legend State's pitch is fine-grained updates that can skip component re-renders entirely (`Memo` and reactive components like `$Text` and `$TextInput`), built-in persistence and sync plugins, and small size. In version 3 the main hook is `useValue`; the earlier `use$` and `useSelector` names are deprecated, and the docs note that `use$` is not compatible with the React Compiler.

## Pitfalls and interview traps

> [!TRAP]
> **Forgetting `observer`.** A component that reads observables but is not wrapped in `observer` renders once and never updates. There is no error. This is the most common MobX bug, and it often hides in list rows, `renderItem` helpers and small presentational components. Wrap every component that reads observables, or render observable values with the `<Observer>{() => ...}</Observer>` component inside a non-observer parent.

> [!TRAP]
> **Dereferencing too early.** `<Row title={todo.title} />` reads `title` in the **parent's** render, so the parent re-renders when one title changes, and if the parent is not an observer, nothing updates. Pass the observable object (`<Row todo={todo} />`) and read `todo.title` inside the observer row. MobX's rule: dereference values as late as possible.

> [!TRAP]
> **`FlatList` does not update when you push to an observable array.** The parent observer reads `store.items` (the reference), but `FlatList` iterates the array inside its own non-observer code, so MobX never sees the parent depend on length or contents. Pushing mutates in place, the parent is not invalidated, and `FlatList` sees the same array reference. Pass `data={store.items.slice()}` (or read `length` in the parent) and make rows observers.

> [!TRAP]
> **Mutating after `await`.** Code after an `await` is outside the action that started it. Under `enforceActions: "observed"` MobX warns, and without batching each assignment may trigger a separate reaction run. Use `runInAction` around post-await writes, or a `flow` generator.

> [!TRAP]
> **Destructuring observables at module or function top level.** `const { user } = store` in a non-tracked context copies the current reference; later reassignments of `store.user` are not seen. Inside an observer render, destructuring is fine because the read happens during tracking.

> [!WARNING]
> **The React Compiler and interior mutability.** The React Compiler memoises JSX and values based on whether props and state references changed. A MobX store keeps the same reference while its contents mutate, so the compiler can return a memoised element and skip the update that `observer` scheduled. The React documentation lists MobX's `observer` as a pattern that breaks memoisation assumptions and that the lint rule does not yet detect, and recommends the `"use no memo"` directive for affected components. If you enable the compiler in a MobX app, opt observer components out (or exclude those files in the compiler configuration) and test updates explicitly.

> [!WARNING]
> **Reactions leak.** `autorun`, `reaction` and `when` keep running until disposed. A reaction created in a component effect without returning the disposer, or created per screen visit in a store, accumulates and does duplicate work. Always keep and call the disposer.

> [!WARNING]
> **Side effects in computed values.** A computed must be pure. MobX may evaluate it zero, one or many times, and drops its cache when unobserved. Network calls, logging and writes belong in reactions or actions.

> [!SENIOR]
> MobX makes small apps delightful and large apps dangerous in one specific way: **implicit coupling**. Any code can mutate any observable it can reach, and any reaction can depend on anything it reads. At scale, enforce structure: domain stores with methods as the only mutation path (`enforceActions: "always"` in development if the team needs the discipline), a root store with explicit dependencies between stores, no reaching into another store's internals, and MST or a similar typed layer when you need snapshots, undo and runtime validation. That is the MobX equivalent of keeping Bloc events as the only way to change state.

## Interview questions

### Q1. Explain MobX's core idea in one minute.

MobX makes state observable and derives everything else automatically. You keep state in plain mutable objects and classes; MobX wraps them so that every read and write is intercepted. When a derivation runs, either a computed value or a reaction such as an observer component's render, MobX records every observable it reads. When an action later writes to one of those observables, MobX knows precisely which computed values to invalidate and which reactions to re-run, and it does so synchronously and in a consistent order at the end of the action.

So instead of producing new state objects and comparing references, as Redux and Zustand do, you mutate, and the dependency graph decides what updates. The result is minimal re-renders with no selectors or memoisation code. The cost is a runtime-tracked, implicit dependency graph that needs discipline to keep understandable at scale.

### Q2. How does MobX know which component depends on which data?

By tracking reads during render. `observer` wraps the component's render function in a MobX reaction. Before rendering, MobX sets that reaction as the current derivation. Each observable property is backed by an internal atom whose getter calls `reportObserved`, which adds the atom to the current derivation's dependency set. After the render, MobX diffs the new dependency set against the previous one and updates subscriptions.

When an observed atom changes, MobX marks the reaction stale and, at the end of the action, schedules a re-render through React's external store mechanism. Because tracking is per render, dependencies are dynamic: conditional reads only count while the condition holds. And because only reads during that render count, values read in callbacks, timers or child components are not dependencies of this component.

### Q3. Why is mutating state fine in MobX but a bug in Redux?

Because the two libraries detect change differently. Redux and `useSyncExternalStore` selectors detect change by comparing references: a mutated object keeps its reference, so `useSelector` concludes nothing changed and the UI stays stale, and time-travel debugging breaks because previous states were overwritten.

MobX does not compare references. It intercepts the write itself through Proxies and property accessors, so the write is the change notification. Mutation is the API. The price is that you cannot take a cheap immutable snapshot of MobX state by holding a reference, which is why MobX offers `toJS` and why MST adds structural-sharing snapshots on top.

### Q4. What is the difference between `computed`, `autorun` and `reaction`?

`computed` is a pure derived value. It is lazy, cached while something observes it, recomputed only when its inputs change, and if the new value equals the old one it does not invalidate its own dependents. Use it for anything you could calculate from state: totals, filtered lists, validation results.

`autorun` is a side effect that runs immediately and then every time anything it read changes. It tracks everything inside its body.

`reaction` separates tracking from the effect: the first function (the data function) is tracked and returns a value; the second (the effect) runs only when that value changes, and is not tracked. That makes it the right tool for effects such as persistence, analytics or navigation where you want control over what triggers it and options like `delay` and a custom `equals`. `when` is a one-shot variant: run an effect once a predicate becomes true, or `await when(predicate)`.

Rule of thumb: if it produces a value, it is a computed; if it touches the outside world, it is a reaction.

### Q5. What does this render after the button is pressed, and why?

```tsx
const store = makeAutoObservable({ count: 0, inc() { this.count++; } });

function Count() {
  return <Text>{store.count}</Text>;
}

export const Screen = observer(function Screen() {
  return (
    <View>
      <Count />
      <Button title="+" onPress={store.inc} />
    </View>
  );
});
```

It keeps showing 0, for two separate reasons. First, `Count` reads `store.count`, but `Count` is not an observer, so its read is not tracked by anything. `Screen` is an observer, but it never reads `count`; it only renders `<Count />`, which is a separate component with its own render. So no reaction depends on `count`, and even a correct increment would not update the UI.

Second, `onPress={store.inc}` passes the method unbound. Without `autoBind: true`, `this` inside `inc` is not the store when the button calls it, so in strict mode (an Expo app) the press throws a `TypeError`, in a bare React Native app, whose Babel preset leaves strict mode out, nothing visible happens, and in both `count` never changes at all. The fix is to wrap `Count` in `observer`, and either use `autoBind: true` or call `() => store.inc()`.

### Q6. Why do you need `runInAction` or `flow` in async code?

An action batches mutations and marks them as intentional, but an `async` function only runs synchronously up to its first `await`. Everything after the `await` runs later, in a microtask, no longer inside the action. Writes there are outside any batch: MobX warns under the default `enforceActions: "observed"`, and each write may trigger reactions separately, so observers can see intermediate state such as `items` updated but `status` still `loading`.

`runInAction(() => { ... })` wraps the post-await writes in a new action, so they are batched and allowed. A `flow` generator does the same automatically: each segment between `yield`s runs as an action, and the returned promise can be cancelled with `cancel()`, which is useful when a screen goes away. In MobX 6 and 7 both work; I prefer `flow` for store methods with several async steps and `runInAction` for one-off cases. Handle the rejection that `cancel()` causes (`FLOW_CANCELLED`).

### Q7. Why might a `FlatList` not update when an item is added to an observable array?

Because the dependency is on the wrong thing. The screen is an observer and passes `data={store.items}`. During the screen's render it reads the `items` property, which returns the same observable array proxy every time. It does not iterate the array. `FlatList` iterates it later, in its own code, which is not tracked. When you `push`, the array mutates in place: the `items` property was not reassigned, so the screen is not invalidated, and even if it were, `FlatList` would receive the same array reference and could skip work.

The fix is to read the contents in the observer render and pass a new array: `data={store.items.slice()}`, or a computed that returns a filtered copy. Then make each row an observer that receives the item object, so per-item changes re-render one row instead of the list.

### Q8. How does `observer` interact with `React.memo` and props?

`observer` wraps the component in `React.memo` automatically. So an observer component re-renders when its props change shallowly, when its own context or state changes, or when an observable it read during its last render changes. It does not re-render merely because its parent re-rendered with the same props.

That has a design implication: pass observable objects as props, not derived primitives. The object reference is stable, so the parent does not cause re-renders, and the child tracks exactly the fields it reads. Passing a new inline object or arrow function as a prop each render defeats the memo, exactly as with plain `React.memo`.

### Q9. Compare MobX with SwiftUI's Observation framework and with `ObservableObject`.

Observation (`@Observable`, iOS 17 and later) and MobX share the same core idea: record which properties a view's body reads, and invalidate only views that read a changed property. Both are per-property and dynamic. Differences: SwiftUI uses one-shot tracking that is re-registered on each body evaluation, while MobX reactions persist and re-track each run; MobX has cached `computed` values with equality cut-off, while SwiftUI's computed properties simply re-run and track their underlying stored properties; MobX batches through explicit actions, while SwiftUI coalesces into the next render pass and relies on main-actor isolation for safety.

`ObservableObject` with `@Published` is the older, coarser model: any published change fires `objectWillChange`, and every view observing that object re-evaluates. That is closer to React Context, where any value change re-renders every consumer. So when an iOS engineer asks "is MobX like Combine", the precise answer is that it is like Observation, not like `ObservableObject`.

### Q10. MobX versus Redux Toolkit: how do you choose?

They optimise different things. Redux Toolkit gives explicit, serialisable, event-driven updates: every change is an action you can log, replay and inspect in devtools; state is plain data; the data flow is obvious to a new team member. It costs more code and relies on selectors for performance.

MobX gives minimal code and automatic, precise reactivity: you write classes with methods, derived data is free, and re-renders are minimal by default. It costs explicitness: changes are not events, the dependency graph is implicit, and debugging "why did this re-render" means inspecting the graph rather than an action log.

I choose MobX for domain-heavy client logic written by a team comfortable with object-oriented models, for example a complex offline editor or a configurator, and Redux Toolkit for large teams where auditability and uniform patterns matter more than brevity. In both cases server data goes to a server-state cache, not the store.

### Q11. What is MobX-State-Tree and when is it worth it?

MST is a library on top of MobX where state is a tree of typed models. You declare models with runtime types (`types.model`, `types.array`, `types.reference`), views (computed values) and actions (the only allowed way to mutate). MST then gives you protected state, runtime type validation (in development only, unless you enable it), immutable snapshots with structural sharing (`getSnapshot`, `onSnapshot`), JSON patches, middleware, and references by identifier.

It is worth it when those features are requirements: undo and redo, syncing state as patches, persisting and rehydrating a typed tree, or large teams that need enforced structure. It is not worth it for a simple app, because it adds bundle size, a learning curve, slower model instantiation than plain classes, and TypeScript types that are harder to read. MST 9, in late 2026, focused on performance (snapshots computed when read, faster creation and `applySnapshot`) and added a check that throws when one name is declared as two kinds of member, which is a breaking change to watch in upgrades.

### Q12. What is Legend State, and how does it compare with MobX?

Legend State is a signal-style observable library aimed at React and React Native performance. State lives in deep observables (named with a `$` suffix by convention); you read with `get()` or the `useValue` hook, write with `set()`, and you can render observables directly with `Memo` or reactive components such as `$Text`, so a change updates a single element without re-rendering the component. It ships persistence and sync plugins, including an MMKV plugin for React Native.

Compared with MobX, it is smaller and pushes granularity further (below the component level), and sync is built in. MobX is more mature, has a larger ecosystem and more conventional class-based modelling. Two cautions for a production decision: Legend State version 3 is still published as a beta, and its API has moved during the beta (`use$` and `useSelector` were renamed to `useValue`, and `use$` is not compatible with the React Compiler). I would adopt it for a performance-critical, sync-heavy screen after a spike, not as a default.

### Q13. What is wrong with this store method?

```typescript
class SearchStore {
  query = '';
  results: Result[] = [];
  constructor(private api: Api) { makeAutoObservable(this); }

  async search(query: string) {
    this.query = query;
    const results = await this.api.search(query);
    this.results = results;
  }
}
```

Three things. First, `this.results = results` runs after the `await`, outside the action, so MobX warns under `enforceActions: "observed"`, and the write is not batched with anything else. Second, there is a race: if the user types "ab" then "abc", and the "ab" request finishes last, its results overwrite the newer ones. Third, `makeAutoObservable(this)` also makes the `api` field observable. A class instance is left as it is, but a plain-object service would be deep-converted into an observable copy, which is wasteful and can break it.

A fixed version uses `makeAutoObservable<SearchStore, 'api'>(this, { api: false })` (the type arguments are needed because `api` is private), writes inside `runInAction`, and guards against stale responses by checking that `this.query === query` before assigning, or by using a `flow` and cancelling the previous one with its `cancel()` method. In practice I would put search results in TanStack Query keyed by the query and keep only `query` in MobX.

### Q14. What changed in MobX 7, and how do you upgrade a React Native app from MobX 6?

MobX 7 is mostly a cleanup. Observables are always Proxy-backed; the ES5 fallback, `configure({ useProxies })` and `{ proxy: false }` are removed. Legacy decorators are gone: only Stage 3 decorators work, written with the `accessor` keyword and without calling `makeObservable(this)`. Namespaced annotations and comparers became named exports, such as `observableRef`, `observableShallow`, `computedStruct`, `actionBound`, `flowBound` and `compareStructural`. The `trace` API was removed in favour of `getDependencyTree`, `getObserverTree`, `spy` and devtools. The bindings, mobx-react-lite 5 and mobx-react 10, require React 18 or later and removed `Provider`, `inject`, `useObserver`, `useLocalStore`, `useStaticRendering` and the batching imports.

The upgrade path on React Native: first move off removed binding APIs while still on MobX 6 (replace `inject` with a context hook, `useLocalStore` with `useLocalObservable`, remove `observerBatching` imports). Then upgrade the packages together and fix the annotation names, which TypeScript points out. If the app used legacy decorators with Babel's legacy plugin, either migrate to Stage 3 decorators and update the Babel config, or, simpler on React Native, replace decorators with `makeAutoObservable` or explicit annotation maps. Run the Jest suite and a manual pass on list screens, since those are where tracking regressions show.

### Q15. How do you structure stores in a large MobX app?

A root store that constructs domain stores and passes explicit dependencies between them, provided once through React context with a stable value. Each domain store owns its observables and exposes methods as the only mutation path, with computed getters as its read API. Stores do not reach into each other's private fields; if the cart needs the session token, it receives a function or the session store in its constructor.

I keep server data out of stores and in a server-state cache, so stores hold client and domain state only. Reactions that cross stores, such as persistence or analytics, live in one setup function that returns a disposer, so their lifetime is explicit. For testing, every store is constructible with fake dependencies, which is the main advantage of class-based stores over module singletons. With the React Compiler enabled, observer components are opted out with `"use no memo"` until the bindings and compiler are known to cooperate.

### Q16. How do you debug "this component did not update" or "this re-renders too much" in MobX?

For "did not update", I check three things in order: is the component an `observer`; did it read the observable during its own render rather than in a parent, a callback or a non-observer child such as `FlatList`'s internals; and was the change made in a way MobX can see (reassigning a non-observable field, mutating an object excluded from observability, or replacing an object with a non-observable copy). `getDependencyTree(reaction)` or MobX devtools show what a derivation actually depends on.

For "re-renders too much", I look for early dereferencing (a parent reading fields to pass primitives down), computed values that return new arrays or objects each time without a structural comparer, and components reading a big collection when they only need its length. The fix is usually to push reads down into small observer children and to return primitives from computed values. In MobX 7, `trace` is gone, so `spy` or `mobx-log` replace it for logging which change triggered a run.

### Q17. Can you use MobX with the React Compiler?

With care. The compiler assumes that if a value's reference did not change, its contents did not change, so it can reuse memoised JSX and values. MobX stores are interior-mutable: the same object reference with different contents. When an observer component re-renders because an observable changed, the compiler may still return the memoised element built from the unchanged `store` reference, so the update can be lost. The React documentation explicitly lists MobX's `observer` as a pattern that breaks memoisation assumptions, notes that the lint rule does not detect it yet, and recommends the `"use no memo"` directive.

So in a MobX codebase that adopts the compiler, I opt observer components out with `"use no memo"` or exclude the MobX feature folders in the compiler configuration, enable the compiler first for components that do not read observables, and add tests that assert updates after mutations. This is a real consideration when choosing a state library in 2026: immutable-snapshot libraries such as Redux Toolkit, Zustand and Jotai fit the compiler's model naturally.

### Q18. A team proposes MobX for a new React Native app with 15 engineers. What do you ask and recommend?

I ask what the state actually is. If most of it is server data, the core library is a server-state cache, and the client state left over is small enough that MobX's advantages matter less. I ask about the team: engineers from native iOS or Android with view-model habits often find MobX natural, while engineers from React backgrounds may expect immutable patterns. I ask whether they plan to enable the React Compiler, because MobX components need opting out.

If they proceed, I recommend: MobX 7 from day one, `makeAutoObservable` rather than decorators to keep Babel simple, `enforceActions: "observed"` at minimum, a root store with domain stores and context, a lint rule or code review checklist for `observer` on every component that reads stores (including list rows), `runInAction` or `flow` for async, a reactions setup module with disposers, and MST only if undo or snapshot sync is a requirement. I would also write one reference feature with tests that everyone copies, because consistency is what keeps an implicit graph understandable.

## Problem solving

### Problem 1: Fix the stale list

A screen shows messages from `chatStore.messages` (an observable array) in a `FlatList`. New messages arrive over a WebSocket and are pushed in a handler. The list never shows new messages until the user navigates away and back. Each row shows `message.text` and a "read" tick that also never updates.

```tsx
export const ChatScreen = observer(function ChatScreen() {
  const { chat } = useStores();
  return (
    <FlatList
      data={chat.messages}
      keyExtractor={(m) => m.id}
      renderItem={({ item }) => <MessageRow text={item.text} read={item.read} />}
    />
  );
});

function MessageRow({ text, read }: { text: string; read: boolean }) {
  return <Text>{text} {read ? 'read' : ''}</Text>;
}

socket.onmessage = (event) => {
  chat.messages.push(JSON.parse(event.data));
};
```

#### Solution

Three problems. `ChatScreen` reads only the `messages` reference, so `push` does not invalidate it, and `FlatList` gets the same array. `renderItem` is called by `FlatList` outside the observer's render, so `item.text` and `item.read` are read untracked; `MessageRow` gets primitives and is not an observer. And the socket handler mutates outside an action.

```tsx
import { runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { FlatList, Text } from 'react-native';
import type { Message } from './ChatStore';

const MessageRow = observer(function MessageRow({ message }: { message: Message }) {
  // Reads happen here, inside this row's own tracked render.
  return (
    <Text>
      {message.text} {message.read ? 'read' : ''}
    </Text>
  );
});

export const ChatScreen = observer(function ChatScreen() {
  const { chat } = useStores();
  return (
    <FlatList
      data={chat.messages.slice()} // tracks contents and gives FlatList a new reference
      keyExtractor={(m) => m.id}
      renderItem={({ item }) => <MessageRow message={item} />}
    />
  );
});

// In the store: an action, so the push is batched and allowed.
socket.onmessage = (event) => {
  runInAction(() => {
    chat.messages.push(JSON.parse(event.data));
  });
};
```

For a long chat, `slice()` copies the array on every new message, which is linear but cheap compared with rendering. If the list is very long, keep a computed `visibleMessages` of the last page, or use a list library with stable item identity such as FlashList.

### Problem 2: Design a checkout view model with MobX

A checkout screen has a shipping address, a delivery option, a promo code validated by the server, and a total computed from cart, delivery and discount. The "Pay" button must be disabled while validation is running and when the address is invalid. Write the store and the screen's key parts.

#### Solution

```typescript
import { makeAutoObservable, flowResult } from 'mobx';

// All amounts are integer cents.
type Delivery = { id: 'standard' | 'express'; price: number };
type Address = { line1: string; city: string; postcode: string };

export class CheckoutStore {
  address: Address = { line1: '', city: '', postcode: '' };
  delivery: Delivery = { id: 'standard', price: 0 };
  promoCode = '';
  discount = 0;
  validatingPromo = false;
  promoError: string | null = null;
  private pendingValidation: { cancel(): void } | null = null;

  constructor(private readonly cartSubtotal: () => number, private readonly api: { validatePromo(code: string): Promise<number> }) {
    // The second type argument names private fields so the overrides type-check.
    makeAutoObservable<CheckoutStore, 'pendingValidation' | 'cartSubtotal' | 'api'>(this, {
      pendingValidation: false,
      cartSubtotal: false,
      api: false,
    }, { autoBind: true });
  }

  get addressValid() {
    const { line1, city, postcode } = this.address;
    return line1.trim().length > 3 && city.trim().length > 1 && /^[A-Z0-9 ]{3,10}$/i.test(postcode);
  }

  get total() {
    return Math.max(0, this.cartSubtotal() + this.delivery.price - this.discount);
  }

  get canPay() {
    return this.addressValid && !this.validatingPromo;
  }

  setAddressField(field: keyof Address, value: string) {
    this.address[field] = value;
  }

  setDelivery(delivery: Delivery) {
    this.delivery = delivery;
  }

  applyPromo(code: string) {
    this.promoCode = code;
    this.pendingValidation?.cancel(); // a newer code supersedes the older request
    // flowResult only fixes the TypeScript type: at runtime validate() already returns a
    // cancellable promise because makeAutoObservable wrapped the generator as a flow.
    const run = flowResult(this.validate(code));
    run.catch(() => {}); // cancel() rejects this promise with FLOW_CANCELLED: expected, not an error
    this.pendingValidation = run;
  }

  private *validate(code: string) {
    this.validatingPromo = true;
    this.promoError = null;
    try {
      this.discount = yield this.api.validatePromo(code);
    } catch {
      this.discount = 0;
      this.promoError = 'Could not apply this code'; // invalid code or no connection
    } finally {
      this.validatingPromo = false;
    }
  }
}
```

```tsx
export const PayButton = observer(function PayButton({ store, onPay }: { store: CheckoutStore; onPay: () => void }) {
  // Tracks canPay and total only: typing the address re-renders this button
  // only when validity flips or the total changes.
  return <Button title={`Pay ${(store.total / 100).toFixed(2)}`} disabled={!store.canPay} onPress={onPay} />;
});
```

Design points: derived values (`addressValid`, `total`, `canPay`) are computed, so nothing can get out of sync; the promo request is a cancellable flow, so a stale response cannot overwrite a newer one (cancelling makes the generator stop at its pending `yield`, and its `finally` block still runs, before the new run starts); dependencies (`cartSubtotal`, `api`) are injected and excluded from observability, which makes the store testable with plain fakes.

### Problem 3: Predict the output

```typescript
import { makeAutoObservable, autorun, runInAction } from 'mobx';

const s = makeAutoObservable({
  a: 1,
  b: 2,
  get sum() {
    console.log('compute sum');
    return this.a + this.b;
  },
});

autorun(() => console.log('sum is', s.sum));
runInAction(() => {
  s.a = 2;
  s.b = 1;
});
s.a = 5;
console.log('read outside', s.sum);
```

#### Solution

```text
compute sum
sum is 3
compute sum
compute sum
sum is 6
read outside 6
```

In development you also see a MobX warning before the third `compute sum`, because `s.a = 5` modifies an observed observable outside an action.

Step by step:

1. `autorun` runs immediately. It reads `sum`, which computes (`compute sum`), and logs `sum is 3`. Now `sum` is observed, so it is cached.
2. `runInAction` changes `a` and `b` in one batch. Nothing runs until the batch ends. Then MobX checks the autorun: its dependency `sum` is stale, so `sum` recomputes once (`compute sum`) and returns 3 again. Because the new value equals the old one, the autorun is **not** re-run.
3. `s.a = 5` outside an action is treated as its own tiny batch. `sum` recomputes (`compute sum`) to 6, which differs, so the autorun runs and logs `sum is 6`. The autorun reads the freshly computed, cached `sum`, so there is no extra computation.
4. Reading `s.sum` from plain code returns the cached value, because the autorun still observes it: `read outside 6`, with no `compute sum`.

The two rules being tested: the computed equality cut-off stops the reaction after the batched change, and observed computed values are cached, so reading them outside a reaction is free. Without the autorun, the final read would recompute every time, because an unobserved computed is not cached.

## Recap

- MobX is transparent reactive state: mutate observable state in actions, derive everything else with computed values, and let reactions (including `observer` components) re-run when what they read changes.
- Tracking is per render and per property, discovered at runtime through Proxies and internal atoms; only reads during the tracked run count.
- Propagation is synchronous, batched per outermost action, and glitch-free; computed values cut propagation when their value is unchanged and are cached only while observed.
- After `await`, you are outside the action: use `runInAction` or a `flow` generator (which is also cancellable).
- Wrap every component that reads observables in `observer`, pass observable objects down and dereference late, and pass `slice()` copies to `FlatList`.
- MobX 7 (2026): Proxy-only, Stage 3 decorators only, named annotation exports (`observableRef`, `compareStructural`), no `trace`; mobx-react-lite 5 and mobx-react 10 need React 18+ and dropped `Provider`/`inject` and `useLocalStore`.
- The React Compiler can skip MobX updates because stores are interior-mutable; React's docs recommend `"use no memo"` for observer components.
- MST adds typed models, protected actions, snapshots and patches; Legend State (v3 still in beta) pushes signal-style granularity and built-in sync with MMKV persistence.
- For iOS engineers: MobX is like `@Observable` with cached computed values, not like `ObservableObject`; for Flutter engineers, `flutter_mobx` is the same library.
