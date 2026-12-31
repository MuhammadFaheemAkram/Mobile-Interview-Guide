---
title: TypeScript Advanced Types for React
summary: Generics with constraints, conditional and mapped types, infer, template literal types, utility types, satisfies, NoInfer and const type parameters, discriminated unions for screen state, branded IDs, and typing React 19 components, hooks, refs, context and navigation params in React Native.
level: advanced
tags: [typescript, generics, conditional-types, mapped-types, discriminated-unions, react, refs, context, navigation]
checked: 2026-12-23
---

## Overview

The TypeScript Essentials topic covered the everyday type system. This topic covers the part that separates a senior React Native engineer from someone who writes `any` when the types get hard: the **type-level language** (generics with constraints, conditional types, `infer`, mapped types, template literal types) and how to apply it to the React surface: props, generic components, hooks, refs, context, reducers and navigation params.

Interviewers rarely ask you to recite `infer`. They ask you to type something real: "type this generic list so `renderItem` gets the right item", "model loading, error and success so impossible states cannot be represented", "make `navigate('Profile')` fail to compile without a `userId`", "what is `satisfies` for?", "how do you type a ref to a React Native `TextInput` in React 19?". Senior questions add judgement: when advanced types pay for themselves, and when they make a codebase unreadable.

Two recent changes shape the answers in 2026:

- **React 19** made `ref` a normal prop for function components (no `forwardRef`), made `useRef` require an argument and return a single `RefObject` type, rejected ref callbacks that implicitly return values (because a ref callback may now return a cleanup), and allowed `<Context value={...}>` as a provider.
- **React Native 0.87** made the Strict TypeScript API the default: types are generated from source, only root `react-native` exports are typed, and refs to host components are typed with dedicated instance types such as `ViewInstance` and `TextInputInstance` (component types like `View` no longer work as ref types).

> [!NOTE]
> **Coming from Flutter or iOS:** Swift has powerful generics but no type-level computation: you cannot write "the type of every property of `T`, made optional" or "the keys of `T` that start with `on`". TypeScript can, because its type system is a small functional language that runs at compile time. Mapped types are like a compile-time `map` over an object's keys, conditional types are `if` on types, and `infer` is pattern matching. Dart has nothing similar either, so this is genuinely new territory, and the main skill is restraint.

## How it works under the hood

### Generics with constraints and defaults

```typescript
// A constraint: T must have a string id. Inference picks the most specific T.
function byId<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

// keyof and indexed access tie a key to its value type.
function updateField<T, K extends keyof T>(obj: T, key: K, value: T[K]): T {
  return { ...obj, [key]: value };
}
// updateField({ name: 'Ada', age: 36 }, 'age', '36');  // Error: string is not number

// A default type parameter.
type ApiResponse<TData, TError = { code: string; message: string }> =
  | { ok: true; data: TData }
  | { ok: false; error: TError };
```

Inference matters as much as declaration. Two TypeScript 5.x additions control it:

- **`const` type parameters** (5.0): `function f<const T>(x: T)` infers the narrowest literal type, as if the caller had written `as const`.
- **`NoInfer<T>`** (5.4): marks a parameter that must not be used as an inference site, so the type comes only from other arguments.

```typescript
function defineTabs<const T extends readonly string[]>(tabs: T) { return tabs; }
const tabs = defineTabs(['home', 'search', 'profile']); // readonly ['home', 'search', 'profile']

function useSelection<T extends string>(options: readonly T[], initial: NoInfer<T>) {
  return initial;
}
useSelection(['card', 'cash'], 'card');    // OK
// useSelection(['card', 'cash'], 'crypto'); // Error: without NoInfer, T would widen to include 'crypto'
```

### Conditional types and `infer`

A conditional type chooses a type based on assignability: `T extends U ? X : Y`. With `infer`, it pattern-matches and extracts part of a type.

```typescript
type ElementOf<T> = T extends readonly (infer U)[] ? U : never;
type A = ElementOf<string[]>;                 // string

type Unwrap<T> = T extends Promise<infer U> ? Unwrap<U> : T;   // recursive, like Awaited
type B = Unwrap<Promise<Promise<number>>>;    // number

type PropsOf<C> = C extends (props: infer P) => unknown ? P : never;
```

**Distribution.** When the checked type is a bare type parameter and you pass a union, the conditional runs once per member and unions the results:

```typescript
type ToArray<T> = T extends unknown ? T[] : never;
type C = ToArray<string | number>;            // string[] | number[]  (distributed)

type ToArrayWhole<T> = [T] extends [unknown] ? T[] : never;
type D = ToArrayWhole<string | number>;       // (string | number)[]  (not distributed)
```

Distribution is how `Exclude<T, U>` (`T extends U ? never : T`) removes members from a union. Wrapping both sides in a tuple turns it off. `never` is the empty union, so a distributive conditional over `never` gives `never`, a frequent surprise.

### Mapped types and key remapping

A mapped type builds an object type by iterating over keys:

```typescript
type Optional<T> = { [K in keyof T]?: T[K] };            // like Partial
type Mutable<T> = { -readonly [K in keyof T]: T[K] };     // removes readonly
type Concrete<T> = { [K in keyof T]-?: T[K] };            // removes optional, like Required

// Key remapping with `as` (TypeScript 4.1+): rename or filter keys.
type Setters<T> = {
  [K in keyof T & string as `set${Capitalize<K>}`]: (value: T[K]) => void;
};
type ProfileSetters = Setters<{ name: string; age: number }>;
// { setName: (value: string) => void; setAge: (value: number) => void }

// Filter: keep only function-valued keys
type MethodKeys<T> = { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T];
```

A mapped type over `keyof T` is **homomorphic**: it preserves `readonly` and optional modifiers from `T` unless you change them with `+` or `-`.

### Template literal types

String literal types can be built and parsed with template syntax:

```typescript
type Screen = 'home' | 'checkout';
type Element = 'title' | 'submit';
type TestId = `${Screen}.${Element}`;          // 'home.title' | 'home.submit' | 'checkout.title' | 'checkout.submit'

type HexColor = `#${string}`;
type EventHandlerName<E extends string> = `on${Capitalize<E>}`;  // 'onPress' from 'press'

// Parsing with infer: split 'user.profile.name' at the first dot
type Head<P extends string> = P extends `${infer H}.${string}` ? H : P;
type E = Head<'user.profile.name'>;            // 'user'
```

Combined with recursion, template literal types let you type dotted paths, route patterns and i18n keys. They are expensive for the checker when the unions get large (every combination is materialised), so keep them to bounded sets.

### Utility types you should know cold

| Utility | Produces | Typical React Native use |
| --- | --- | --- |
| `Partial<T>`, `Required<T>`, `Readonly<T>` | All optional, all required, all readonly | Patch objects, defaults |
| `Pick<T, K>`, `Omit<T, K>` | Subset or remainder of keys | Wrapping a component's props |
| `Record<K, V>` | Object with keys `K` | Lookup tables, style maps |
| `Exclude<U, X>`, `Extract<U, X>` | Remove or keep union members | Picking variants of a union |
| `NonNullable<T>` | Removes `null` and `undefined` | After validation |
| `ReturnType<F>`, `Parameters<F>` | A function's result or argument tuple | Typing wrappers and hooks |
| `Awaited<T>` | Unwraps promises recursively | Results of async functions |
| `React.ComponentProps<typeof C>` | Props of a component | Extending third-party components |
| `React.ComponentRef<typeof C>` | Instance type a ref receives | Refs to components (preferred over `ElementRef`) |

`Omit` is not distributive: `Omit<A | B, 'x'>` collapses the union into the common keys. For unions, write a distributive version: `type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never`.

### `satisfies`: check without widening

```typescript
type Palette = Record<string, `#${string}`>;

const colors = {
  primary: '#1f6feb',
  danger: '#d1242f',
} satisfies Palette;
// Checked against Palette (a typo like 'd1242f' without # is an error),
// but the type stays { primary: '#1f6feb'; danger: '#d1242f' }:
colors.primary;              // known key, precise type
// colors.secondary;         // Error: property does not exist

const loose: Palette = { primary: '#1f6feb' };
loose.secondary;             // allowed, type `#${string}`: the annotation widened it
```

`satisfies` (TypeScript 4.9) validates an expression against a type but keeps the expression's own inferred type. An annotation replaces the inferred type with the declared one, losing precise keys and literals; an `as` assertion skips the check. Use `satisfies` for config objects, route tables, theme tokens and lookup maps.

### Discriminated unions for state

The single most valuable advanced pattern in React code is modelling state as a union of variants rather than a bag of booleans:

```typescript
// Before: 32 combinations of flags and optional fields, most of them impossible
type BadState<T> = { isLoading: boolean; isError: boolean; error?: Error; data?: T; isEmpty: boolean };

// After: exactly the states that can exist
type RemoteData<T, E = Error> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: E };
```

Switching on `status` narrows each branch, so `data` is available only in `success` and `error` only in `error`. Adding a variant (`refreshing` with stale `data`) produces compile errors at every exhaustive switch that needs to handle it. In Swift you would write an `enum` with associated values; this is the same idea in TypeScript.

### Branded (nominal) types

```typescript
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

type UserId = Brand<string, 'UserId'>;
type RideId = Brand<string, 'RideId'>;

// The only ways to create one: a validating constructor or a contained cast at a boundary.
export const toUserId = (raw: string): UserId => raw as UserId;

declare function cancelRide(id: RideId): Promise<void>;
declare const userId: UserId;
// cancelRide(userId);  // Error: UserId is not assignable to RideId
```

The brand is a phantom property that exists only in the type system, so there is no runtime cost. It restores nominal typing where structural typing would let two IDs, two currencies or validated versus unvalidated strings mix silently.

### Typing React: props, children and components

```mermaid
flowchart TD
  A["Component props type"] --> B["ComponentProps of a wrapped component"]
  A --> C["Generic props for lists and selects"]
  A --> D["ref as a prop in React 19"]
  D --> E["ViewInstance or TextInputInstance in RN 0.87+"]
  D --> F["Custom handle via useImperativeHandle"]
```

- **Function components** are typed by their props parameter. `React.FC` is optional and no longer adds `children` implicitly; most codebases type the props and let the return type be inferred.
- **`children`** is typed explicitly: `children: React.ReactNode` for anything renderable, a narrower type when only text is allowed (in React Native, text must be inside `<Text>`), or a function type for render props.
- **Wrapping components**: derive props from the wrapped component with `React.ComponentProps<typeof TextInput>` or the exported `TextInputProps`, then `Omit` what you control and add your own.
- **Generic components** are generic functions: `function List<T>(props: ListProps<T>)`. In a `.tsx` file, a generic arrow function needs `<T,>` so the parser does not read `<T>` as JSX.
- **React 19 refs**: a function component receives `ref` as an ordinary prop, typed `ref?: React.Ref<Instance>`. `forwardRef` still works but is no longer needed and is expected to be deprecated.
- **React Native host instance types** (Strict TypeScript API, 0.87+): `useRef<ViewInstance>(null)`, `useRef<TextInputInstance>(null)`. `React.ComponentRef<typeof View>` produces the same type.

### Typing hooks, reducers and context

- `useState(initial)` infers from the initial value. Provide the type argument when the initial value does not describe all states: `useState<User | null>(null)`, `useState<RemoteData<Feed>>({ status: 'idle' })`.
- `useRef<T>(null)` returns `RefObject<T | null>` in React 19; `useRef` requires an argument, and `MutableRefObject` is deprecated in favour of a single `RefObject` type.
- `useReducer(reducer, initial)`: type the reducer's state and a discriminated union of actions, and let inference do the rest. React 19 types no longer accept `useReducer<React.Reducer<S, A>>(...)`.
- Custom hooks that return tuples need `as const`, otherwise `[value, setValue]` is inferred as an array of a union.
- Context: create it with `createContext<T | null>(null)` and expose a hook that throws when the value is missing, so consumers get `T`, not `T | null`, and a missing provider fails loudly.

### Typing navigation params

React Navigation 7 (the current stable major) types each navigator with a **param list**: a map from route name to the params that route takes (`undefined` for none).

```mermaid
sequenceDiagram
  participant Dev as Screen code
  participant TS as Type checker
  participant PL as Param list
  Dev->>TS: navigate Profile with userId
  TS->>PL: look up params for Profile
  PL-->>TS: userId is a UserId
  TS-->>Dev: OK, or an error if userId is missing
```

With the dynamic API you declare the param list yourself; with the static API you derive it from the navigator configuration with `StaticParamList`. Registering the root list on the global `ReactNavigation.RootParamList` interface (a declaration merge) types `useNavigation()` everywhere without generics. React Navigation 8, in pre-release at the time of writing, improves the static API and its inference. Expo Router can generate typed routes from the file system, covered in the Expo Router & File-Based Routing topic.

## Code examples

### A generic, type-safe select list

```tsx
import { FlatList, Pressable, Text } from 'react-native';

type SelectListProps<T> = {
  items: readonly T[];
  selected: T | null;
  getKey: (item: T) => string;          // T flows from `items` into every callback
  getLabel: (item: T) => string;
  onSelect: (item: T) => void;
};

export function SelectList<T>({ items, selected, getKey, getLabel, onSelect }: SelectListProps<T>) {
  return (
    <FlatList
      data={items}
      keyExtractor={getKey}
      renderItem={({ item }) => {
        const isSelected = selected !== null && getKey(selected) === getKey(item);
        return (
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ selected: isSelected }}
            onPress={() => onSelect(item)}
          >
            <Text>{getLabel(item)}</Text>
          </Pressable>
        );
      }}
    />
  );
}

// Usage: T is inferred as City. `getLabel={(c) => c.nmae}` would be a compile error.
type City = { code: string; name: string };
declare const cities: City[];
declare function setCity(city: City): void;

export const CityPicker = ({ value }: { value: City | null }) => (
  <SelectList items={cities} selected={value} getKey={(c) => c.code} getLabel={(c) => c.name} onSelect={setCity} />
);
```

### React 19 refs with React Native instance types

```tsx
import { useImperativeHandle, useRef, type Ref } from 'react';
import { TextInput, View, type TextInputInstance, type TextInputProps } from 'react-native';

// 1. Forwarding a ref to a host component: `ref` is just a prop in React 19.
type SearchFieldProps = TextInputProps & { ref?: Ref<TextInputInstance> };

export function SearchField({ ref, ...props }: SearchFieldProps) {
  return <TextInput ref={ref} returnKeyType="search" {...props} />;
}

// 2. Exposing a custom handle instead of the whole host instance.
export type OtpInputHandle = { focus(): void; clear(): void };

type OtpInputProps = { length: number; onComplete: (code: string) => void; ref?: Ref<OtpInputHandle> };

export function OtpInput({ length, onComplete, ref }: OtpInputProps) {
  const inputRef = useRef<TextInputInstance>(null);   // RefObject<TextInputInstance | null>

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    clear: () => inputRef.current?.clear(),
  }), []);

  return (
    <View>
      <TextInput
        ref={inputRef}
        maxLength={length}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        onChangeText={(text) => { if (text.length === length) onComplete(text); }}
      />
    </View>
  );
}

// 3. Using it: the parent sees only focus and clear.
export function VerifyScreen() {
  const otpRef = useRef<OtpInputHandle>(null);
  return <OtpInput ref={otpRef} length={6} onComplete={() => otpRef.current?.clear()} />;
}
```

Exposing a narrow handle keeps the parent from depending on the whole native instance, which is the same encapsulation argument as exposing a protocol rather than a concrete `UITextField`.

### A strict context helper

```tsx
import { createContext, use, type ReactNode } from 'react';

export function createStrictContext<T>(name: string) {
  const Context = createContext<T | null>(null);
  Context.displayName = name;

  function useStrictContext(): T {
    const value = use(Context);                      // React 19: `use` reads context
    if (value === null) {
      throw new Error(`${name} is missing: wrap the tree in its provider`);
    }
    return value;                                    // narrowed to T
  }

  return [Context, useStrictContext] as const;       // tuple, not (A | B)[]
}

// Usage
type Session = { userId: string; signOut: () => Promise<void> };
const [SessionContext, useSession] = createStrictContext<Session>('SessionContext');

export function SessionProvider({ session, children }: { session: Session; children: ReactNode }) {
  return <SessionContext value={session}>{children}</SessionContext>;   // React 19 provider syntax
}

export { useSession };   // consumers get Session, never null
```

### A typed reducer for screen state

```typescript
import { useReducer } from 'react';

type Message = { id: string; text: string };

type ChatState =
  | { status: 'loading' }
  | { status: 'ready'; messages: Message[]; sending: ReadonlySet<string> }
  | { status: 'error'; error: string };

type ChatAction =
  | { type: 'loaded'; messages: Message[] }
  | { type: 'failed'; error: string }
  | { type: 'sendStarted'; message: Message }
  | { type: 'sendSucceeded'; id: string };

function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${JSON.stringify(x)}`);
}

function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'loaded':
      return { status: 'ready', messages: action.messages, sending: new Set() };
    case 'failed':
      return { status: 'error', error: action.error };
    case 'sendStarted':
      if (state.status !== 'ready') return state;    // narrowing guards invalid transitions
      return {
        ...state,
        messages: [...state.messages, action.message],
        sending: new Set(state.sending).add(action.message.id),
      };
    case 'sendSucceeded': {
      if (state.status !== 'ready') return state;
      const sending = new Set(state.sending);
      sending.delete(action.id);
      return { ...state, sending };
    }
    default:
      return assertNever(action);                    // new action types must be handled
  }
}

export function useChat() {
  // No explicit generics: React 19 types infer state and action from the reducer.
  return useReducer(chatReducer, { status: 'loading' });
}
```

### Typing React Navigation 7

```tsx
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { Text } from 'react-native';

type UserId = string & { readonly __brand: 'UserId' };

// Each route name maps to its params; `undefined` means no params.
export type RootStackParamList = {
  Home: undefined;
  Profile: { userId: UserId };
  Checkout: { cartId: string; promoCode?: string };
};

// Register globally so useNavigation() is typed without generics.
declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}

type ProfileProps = NativeStackScreenProps<RootStackParamList, 'Profile'>;

export function ProfileScreen({ route }: ProfileProps) {
  const { userId } = route.params;          // UserId: typed from the param list
  const navigation = useNavigation();
  // navigation.navigate('Checkout');                       // Error: params required
  // navigation.navigate('Profile', { userId: '42' });      // Error: string is not UserId
  return <Text onPress={() => navigation.navigate('Checkout', { cartId: 'c1' })}>{userId}</Text>;
}
```

With the static API, define the navigator with `createNativeStackNavigator({ screens: { ... } })`, derive `type RootStackParamList = StaticParamList<typeof RootStack>`, and type a screen's own params with `StaticScreenProps<{ userId: string }>`. The full navigation model is in the React Navigation Fundamentals topic. Remember that params arriving through deep links are strings from a URL, whatever the type says, so validate them in the linking config or the screen.

### Typed dotted paths for forms or i18n keys

```typescript
type Primitive = string | number | boolean | bigint | symbol | null | undefined | Date;

// All dotted paths of T, including array indexes.
export type Path<T> = T extends Primitive
  ? never
  : T extends readonly (infer U)[]
    ? `${number}` | `${number}.${Path<U>}`
    : {
        [K in keyof T & string]-?: NonNullable<T[K]> extends Primitive
          ? K
          : K | `${K}.${Path<NonNullable<T[K]>>}`;
      }[keyof T & string];

// The type found at path P.
export type PathValue<T, P extends string> = P extends `${infer K}.${infer Rest}`
  ? K extends keyof T
    ? PathValue<NonNullable<T[K]>, Rest>
    : T extends readonly (infer U)[]
      ? PathValue<U, Rest>
      : never
  : P extends keyof T
    ? T[P]
    : T extends readonly (infer U)[]
      ? U
      : never;

type Settings = {
  profile: { name: string; avatarUrl?: string };
  notifications: { push: boolean; email: { weekly: boolean } };
};

type SettingsPath = Path<Settings>;
// 'profile' | 'profile.name' | 'profile.avatarUrl' | 'notifications'
// | 'notifications.push' | 'notifications.email' | 'notifications.email.weekly'

type Weekly = PathValue<Settings, 'notifications.email.weekly'>;   // boolean
```

This is how form libraries such as react-hook-form type `register('notifications.email.weekly')`. It is a good interview demonstration of recursion, `infer` and template literals, and a good example of where to stop: such types slow the checker on large, deeply nested objects.

## Pitfalls and interview traps

> [!TRAP]
> "`satisfies` and a type annotation are the same." An annotation replaces the inferred type with the declared one, so a `Record<string, Color>` loses its specific keys. `satisfies` checks the value against the type but keeps the precise inferred type. `as` checks almost nothing. Know all three.

> [!TRAP]
> `Omit<Props, 'x'>` on a union of props collapses it. `Omit` maps over `keyof` the union, which is only the common keys, so variant-specific props disappear. Use a distributive omit (`T extends unknown ? Omit<T, K> : never`) when the props are a discriminated union.

> [!TRAP]
> A generic arrow component in a `.tsx` file, `const List = <T>(props: ListProps<T>) => ...`, fails to parse because `<T>` looks like JSX. Write `<T,>` or use a function declaration.

> [!TRAP]
> `useRef<View>(null)` in React Native 0.87 and later. Under the Strict TypeScript API, component types no longer work as ref types. Use `ViewInstance`, `TextInputInstance`, or `React.ComponentRef<typeof View>`.

> [!TRAP]
> A ref callback with an implicit return, `ref={(el) => (inputs[i] = el)}`, is a type error in React 19, because a ref callback can return a cleanup function and an assignment's value is not one. Use a block body: `ref={(el) => { inputs[i] = el; }}`.

> [!WARNING]
> Typed navigation params are a promise, not a guarantee. Deep links, push notification payloads and restored navigation state all produce params from strings or storage. A `userId: UserId` param can arrive as `undefined` from a malformed link. Validate at the linking boundary.

> [!TRAP]
> Distributive conditional types surprise people with `never` and `boolean`. `boolean` is `true | false`, so `IsString<boolean>` distributes; and any distributive conditional applied to `never` returns `never` rather than running either branch. Wrap in a tuple, `[T] extends [U]`, when you mean the whole type.

> [!WARNING]
> Type-level cleverness has a cost: slower editor feedback and CI, error messages nobody can read, and code only one person can maintain. Measure with `tsc --extendedDiagnostics` or `--generateTrace` when the checker slows down, and prefer a simpler type with a runtime check over a 40-line recursive type.

## Interview questions

### Q1. What are conditional types and `infer`? Give a practical example.

A conditional type selects a type based on assignability, `T extends U ? X : Y`, like a ternary that runs at compile time. `infer` declares a type variable inside the `extends` clause that TypeScript fills in by pattern matching, so you can extract part of a type.

Practical examples: `type ElementOf<T> = T extends readonly (infer U)[] ? U : never` gets the item type of a list, which is useful when a component receives `data` and you want `renderItem` typed from it. `ReturnType` and `Awaited` are built this way: `Awaited` recursively unwraps promises with `infer`. In a React Native codebase I use them to derive types from a single source: the props of a third-party component (`React.ComponentProps<typeof FlashList>`), the resolved type of an API function (`Awaited<ReturnType<typeof api.getFeed>>`), or the param type of a route.

The trade-off: derived types keep things in sync with no duplication, but each one is a small program; I keep them in a `types` module with tests written as type assertions, so a library upgrade that changes the shape fails clearly.

### Q2. What is a distributive conditional type, and how do you turn distribution off?

When the type being checked is a bare type parameter and you instantiate it with a union, TypeScript applies the conditional to each member separately and unions the results. `type ToArray<T> = T extends unknown ? T[] : never` gives `string[] | number[]` for `string | number`, not `(string | number)[]`. That is what makes `Exclude<T, U>` work: members assignable to `U` map to `never` and vanish.

To turn it off, wrap both sides in a one-element tuple: `[T] extends [unknown] ? T[] : never`, which checks the union as a whole.

Two gotchas follow from distribution: `boolean` is `true | false`, so it distributes; and `never` is the empty union, so a distributive conditional applied to `never` produces `never` without evaluating either branch. An `IsNever<T>` check must therefore be written `[T] extends [never]`.

### Q3. Explain mapped types and key remapping with an example from a React Native codebase.

A mapped type builds an object type by iterating over a set of keys: `{ [K in keyof T]: Something<T[K]> }`. Modifiers can be added or removed: `?` and `readonly` with `+` or `-`. Mapping over `keyof T` is homomorphic, so optional and readonly modifiers are preserved by default. `Partial`, `Required`, `Readonly`, `Pick` and `Record` are all mapped types.

Key remapping with `as` (TypeScript 4.1) renames or filters keys as you map. For example, generating typed setters for a settings store:

```typescript
type Settings = { theme: 'light' | 'dark'; fontScale: number; hapticsEnabled: boolean };
type SettingsActions = {
  [K in keyof Settings as `set${Capitalize<K>}`]: (value: Settings[K]) => void;
};
// { setTheme: (v: 'light' | 'dark') => void; setFontScale: (v: number) => void; setHapticsEnabled: (v: boolean) => void }
```

Mapping a key to `never` in the `as` clause removes it, which is how you filter, for example keeping only the function-valued keys of a store. I use this for store APIs, event maps and analytics schemas, where one source type generates the rest.

### Q4. What does `satisfies` do, and when would you use it instead of an annotation?

`satisfies` checks that an expression is assignable to a type but leaves the expression's inferred type unchanged. An annotation does the check and then replaces the inferred type with the annotated one.

That difference matters for configuration objects. If I write `const routes: Record<string, RouteConfig> = {...}`, I get validation but lose the specific keys: `routes.hoem` compiles and `keyof typeof routes` is `string`. With `const routes = {...} satisfies Record<string, RouteConfig>`, typos in values are still caught, `routes.hoem` is an error, and I can derive `type RouteName = keyof typeof routes`. Combined with `as const`, literal values stay literal too.

I use it for theme tokens, feature flag definitions, analytics event catalogues and route maps. It is not a replacement for annotations on function parameters or public APIs, where you want the declared type to be the contract. And it is different from `as`, which mostly skips checking.

### Q5. How do you model a screen's loading, error and data state in TypeScript?

As a discriminated union with one variant per real state, instead of independent flags:

```typescript
type FeedState =
  | { status: 'loading' }
  | { status: 'error'; error: AppError; retry: () => void }
  | { status: 'empty' }
  | { status: 'ready'; items: Post[]; refreshing: boolean; hasMore: boolean };
```

With separate `isLoading`, `error` and `data` fields you can represent nonsense: loading and error together, data and error together, and every component must defend against combinations. With a union, a `switch` on `status` narrows each branch, so `items` simply does not exist unless the status is `ready`. Adding a variant creates compile errors at every place that must handle it, if you use exhaustive switches with a `never` check.

Two refinements from production: keep stale data during refresh inside the `ready` variant (`refreshing: true`) rather than going back to `loading`, which would blank the screen; and do not hand-roll this for server state at all if you use TanStack Query, whose result type is already a discriminated union on `status`. The union pattern is for state you own: forms, wizards, checkout steps, playback.

### Q6. What are branded types, and when are they worth it?

TypeScript is structural, so two types with the same shape are interchangeable: a `UserId` alias of `string` accepts any string, including a `RideId`. A branded type intersects the base type with a phantom property, `string & { readonly [brand]: 'UserId' }`, which exists only at compile time. A plain string is no longer assignable to it, and a `RideId` is not assignable to a `UserId`. At runtime it is still just a string, with zero overhead.

You create branded values only through a constructor function, ideally one that validates: `toUserId(raw)`, or a schema with `.brand()`, at the edge where data enters the app.

They are worth it where mixing values is a real, costly bug: IDs of different entities passed through many layers, money amounts in different currencies or units (cents versus units), validated versus unvalidated input (an `Email` that passed validation, a `SanitizedHtml`). They are not worth it for every string; too many brands make code noisy and push people towards casts. I introduce them at the domain-model level, in the API layer and the stores, where the payoff concentrates.

### Q7. How do you type a component that wraps a React Native component and forwards its props and ref in React 19?

Derive the props from the wrapped component, remove what the wrapper controls, add your own, and accept `ref` as a normal prop:

```tsx
import type { Ref } from 'react';
import { TextInput, type TextInputInstance, type TextInputProps } from 'react-native';

type FieldProps = Omit<TextInputProps, 'style' | 'onChangeText'> & {
  label: string;
  error?: string;
  onChangeText: (text: string) => void;   // made required
  ref?: Ref<TextInputInstance>;
};

export function Field({ label, error, ref, ...inputProps }: FieldProps) {
  return <TextInput ref={ref} accessibilityLabel={label} {...inputProps} />;
}
```

React 19 made `ref` an ordinary prop for function components, so `forwardRef` is no longer needed. React Native 0.87's Strict TypeScript API types host refs with `TextInputInstance`, `ViewInstance` and so on; the component type itself no longer works as a ref type. If the wrapper should not expose the whole native instance, accept `ref?: Ref<FieldHandle>` and implement a narrow handle with `useImperativeHandle`. The design choice is between flexibility (forward everything) and encapsulation (a small handle); for a design system, I prefer the small handle plus explicitly forwarded props.

### Q8. How do you write a generic component, and what is the `.tsx` parsing trap?

A generic component is a generic function whose props depend on the type parameter: `function SelectList<T>(props: SelectListProps<T>)`. TypeScript infers `T` from the props at the call site, typically from `items`, and checks every callback (`getKey`, `renderItem`, `onSelect`) against it. Constraints narrow what `T` can be, for example `T extends { id: string }` so the component can produce keys itself.

The parsing trap is arrow functions in `.tsx` files: `const List = <T>(props: ListProps<T>) => ...` fails because `<T>` is read as the start of a JSX element. Write `<T,>` or `<T extends unknown>`, or use a function declaration.

A second trap: wrapping a generic component in `memo` loses the generic signature, because `memo`'s return type is not generic. The usual fix is a cast, `export const SelectList = memo(SelectListImpl) as typeof SelectListImpl`. With the React Compiler handling memoization, many teams no longer wrap components in `memo` by hand, which removes this issue.

### Q9. How do you type context so that consumers never deal with `null`?

`createContext` needs a default value. For contexts that have no sensible default (a session, a theme provider, a repository), create it as `createContext<T | null>(null)` and never export the context's raw consumer. Instead, export a hook that reads it with `use(Context)` or `useContext`, throws a descriptive error if the value is `null`, and returns `T`. Consumers then get the precise type, and a missing provider fails immediately in development with a clear message rather than as `Cannot read property 'userId' of null` deep in a component.

In React 19 the provider can be written `<SessionContext value={session}>`, without `.Provider`. I usually wrap this in a `createStrictContext<T>(name)` helper that returns the context and the hook as a tuple with `as const`. For performance-sensitive values, split the context so frequently changing values do not re-render everything; that is covered in the Context topic.

### Q10. How do you type navigation params in React Navigation, and what does the type system not protect you from?

In React Navigation 7, each navigator has a param list type mapping route names to params, `undefined` for none. Screens get typed `route` and `navigation` with `NativeStackScreenProps<ParamList, 'RouteName'>`. Registering the root list by extending the global `ReactNavigation.RootParamList` interface types `useNavigation()` and `navigate` everywhere, so `navigate('Profile')` without its required `userId` is a compile error. With the static API, the param list is derived from the navigator definition with `StaticParamList`, and screens declare their params with `StaticScreenProps`. React Navigation 8, in pre-release, improves the static API's types further, and Expo Router can generate typed routes.

What the types do not protect: params from **deep links**, which are parsed from URL strings; params restored from **persisted navigation state** after an app update changed their shape; and params from **push notification payloads**. All of these bypass `navigate`. So I keep params small and serialisable (IDs, not objects), validate them at the linking configuration's `parse` functions or at the top of the screen, and version persisted navigation state or discard it on upgrade.

### Q11. What is the difference between `React.ReactNode`, `React.ReactElement` and `React.JSX.Element`?

`ReactNode` is everything React can render: elements, strings, numbers, `null`, `undefined`, booleans, arrays and fragments of those. It is the right type for `children` and for render props that may return nothing.

`ReactElement` is an element object, what JSX creates: `{ type, props, key }`. In React 19 its `props` default to `unknown` instead of `any`. `React.JSX.Element` is what a JSX expression evaluates to; React 19 types removed the global `JSX` namespace in favour of `React.JSX`.

In practice: type `children` as `ReactNode`; type slots that must be an element (for example to clone it) as `ReactElement`; and let component return types be inferred. One React Native-specific point: the type `ReactNode` allows strings, but in React Native a string must be inside `<Text>`. If a component renders `children` inside a `View`, type them more narrowly or wrap strings, otherwise a caller passing text gets a "Text strings must be rendered within a `<Text>` component" error at runtime that the type allowed.

### Q12. How do you type a custom hook that returns a tuple?

Without help, TypeScript infers an array literal as an array of the union of its element types: returning `[value, setValue]` gives `(string | ((v: string) => void))[]`, so destructuring loses the positions. Add `as const` to the return, which makes it a readonly tuple, or annotate the return type explicitly as a tuple.

```typescript
import { useCallback, useState } from 'react';

export function useToggle(initial = false) {
  const [on, setOn] = useState(initial);
  const toggle = useCallback(() => setOn((v) => !v), []);
  return [on, toggle] as const;            // readonly [boolean, () => void]
}
```

For hooks with more than two or three values I return an object instead: names are self-documenting, callers destructure only what they need, and adding a field is not a breaking change. Tuples are for the `useState`-like pattern where callers rename freely.

### Q13. What does `NoInfer` solve? And `const` type parameters?

Both control inference. `NoInfer<T>` (TypeScript 5.4) marks a position that must not contribute to inferring `T`. Without it, TypeScript infers `T` from every argument and widens to fit them all, so in `useSelection(['card', 'cash'], 'crypto')` the invalid initial value would simply widen `T` to include `'crypto'`. With `initial: NoInfer<T>`, `T` comes only from the options, and `'crypto'` is an error. It is useful for defaults, fallbacks and "must be one of the earlier values" parameters.

`const` type parameters (TypeScript 5.0) make inference keep literal types, as if the caller had written `as const`: `defineTabs<const T extends readonly string[]>(tabs: T)` called with `['home', 'search']` infers `readonly ['home', 'search']`, not `string[]`. That is ideal for builder APIs that turn configuration into types: route definitions, tab lists, analytics events, feature flags.

Both let library-style helpers give precise types without forcing every caller to annotate.

### Q14. What is wrong with this code?

```tsx
type ButtonProps =
  | { variant: 'link'; href: string; onPress?: never }
  | { variant: 'action'; onPress: () => void; href?: never };

type IconButtonProps = Omit<ButtonProps, 'variant'> & { icon: string };

function IconButton(props: IconButtonProps) {
  return null;
}
<IconButton icon="share" href="https://example.com" onPress={() => {}} />;
```

`ButtonProps` is a discriminated union, but `Omit` is not distributive: it maps over `keyof ButtonProps`, which for a union is only the keys common to all members, and produces one merged object type. The discriminant relationship is lost, so `IconButton` accepts both `href` and `onPress` together (or neither), which the original union forbade.

The fix is a distributive omit, which applies `Omit` to each member separately:

```typescript
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type IconButtonProps = DistributiveOmit<ButtonProps, 'variant'> & { icon: string };
```

Now each variant keeps its own required and forbidden props. The same applies to `Pick` and to spreading union-typed props through wrappers. This shows up in every design system with variant-dependent props.

### Q15. How do you type event handlers and styles in React Native components?

Prefer the specific callback types that core components already declare. `onChangeText` is `(text: string) => void`; `onPress` receives a `GestureResponderEvent`; submit and change events are `NativeSyntheticEvent<...EventData>` types. When forwarding, reuse the component's own prop type, `TextInputProps['onSubmitEditing']`, rather than redeclaring it, so a React Native upgrade that changes the event shape flows through.

For styles, accept `style?: StyleProp<ViewStyle>` (or `TextStyle`, `ImageStyle`). `StyleProp` allows arrays, registered styles, and falsy values, which is what callers actually pass, such as `[styles.base, isActive && styles.active]`. A prop typed as plain `ViewStyle` rejects those. For design-system components I often do not expose `style` at all, only semantic props (`variant`, `size`), plus an escape hatch for layout only (`margin`, `flex`), because unrestricted `style` props make a design system impossible to evolve.

### Q16. When do advanced types become a liability, and how do you keep them under control in a team?

They become a liability when they cost more than the bugs they prevent: editor autocomplete that lags on every keystroke, CI type checks that take minutes, error messages several screens long that nobody can act on, and types that only their author can change. Deeply recursive path types over large objects, huge template literal unions and long chains of conditional types are the usual causes.

How I keep them under control:

- **A budget**: advanced types live in a small number of shared modules (API client, form helpers, navigation, analytics), not sprinkled through feature code. Feature code should read like plain TypeScript.
- **Tests for types**: type-level assertions, for example with `expectTypeOf` in a test file, so a change that breaks inference fails CI.
- **Performance checks**: `tsc --extendedDiagnostics` in CI with a threshold, and `--generateTrace` when it regresses. TypeScript 7's native compiler buys headroom, not permission.
- **Prefer runtime plus simple types**: a schema validator gives a type and a runtime check; a 40-line recursive type gives only the former.
- **Readability in review**: every complex type gets a comment showing an example input and output.

The question I ask in review is "what bug does this type make impossible, and how often did that bug happen?"

### Q17. What does this type produce?

```typescript
type Events = { press: { x: number }; longPress: { duration: number }; focus: undefined };

type Handlers = {
  [K in keyof Events as `on${Capitalize<K>}`]: Events[K] extends undefined
    ? () => void
    : (payload: Events[K]) => void;
};
```

It produces:

```typescript
type Handlers = {
  onPress: (payload: { x: number }) => void;
  onLongPress: (payload: { duration: number }) => void;
  onFocus: () => void;
};
```

The mapped type iterates over `'press' | 'longPress' | 'focus'`. The `as` clause renames each key with a template literal and `Capitalize`, so `longPress` becomes `onLongPress`. The value is a conditional type: events whose payload is `undefined` get a no-argument handler, others get a handler that takes the payload. Because `Events[K]` is not a bare type parameter, there is no distribution to worry about here. This is the pattern behind typed event emitters and component prop generation from an event catalogue.

### Q18. How do you share types between the app and the backend, and keep them honest?

Types are only honest if they come from the contract, not from hand-written guesses. The options, roughly in order of preference:

- **Generate from the API contract**: an OpenAPI or GraphQL schema generates TypeScript types, and ideally runtime validators too (zod schemas from OpenAPI, or typed GraphQL documents). The contract is versioned, and CI regenerates and fails on drift.
- **Share a package** in a monorepo when the backend is also TypeScript: schemas live in one package, both sides import them, and the types are derived from the schemas with `z.infer`.
- **End-to-end typed RPC** such as tRPC, when the team owns both ends and both are TypeScript.

Whatever the source, the mobile app must assume old app versions will talk to new backends for months, because users do not update immediately. So the parser must tolerate unknown fields and unknown enum values (map them to an `unknown` variant rather than crashing), and the backend must treat mobile contracts as versioned. That forward-compatibility constraint is the mobile-specific part of the answer.

## Problem solving

### Problem 1: A typed event emitter

Write `createEmitter<Events>()` where `Events` maps event names to payload types. `on(name, handler)` must type the handler's payload from the event name and return an unsubscribe function. `emit(name, payload)` must require the payload for events that have one and forbid it for events typed `void`.

#### Solution

```typescript
type Handler<P> = (payload: P) => void;

export function createEmitter<Events extends Record<string, unknown>>() {
  // One set of handlers per event; mapped type keeps payload types per key.
  const handlers: { [K in keyof Events]?: Set<Handler<Events[K]>> } = {};

  return {
    on<K extends keyof Events>(name: K, handler: Handler<Events[K]>): () => void {
      const set = handlers[name] ?? new Set<Handler<Events[K]>>();
      handlers[name] = set;
      set.add(handler);
      return () => { set.delete(handler); };
    },

    // Rest-tuple trick: void events take no payload argument at all.
    emit<K extends keyof Events>(
      name: K,
      ...args: Events[K] extends void ? [] : [payload: Events[K]]
    ): void {
      const payload = args[0] as Events[K];
      handlers[name]?.forEach((handler) => handler(payload));
    },
  };
}

// Usage
type RideEvents = {
  'ride:accepted': { rideId: string; driverId: string };
  'ride:cancelled': { rideId: string; reason: 'rider' | 'driver' | 'system' };
  'app:foreground': void;
};

const rideBus = createEmitter<RideEvents>();
const off = rideBus.on('ride:cancelled', ({ reason }) => console.log(reason)); // reason is typed
rideBus.emit('ride:accepted', { rideId: 'r1', driverId: 'd9' });
rideBus.emit('app:foreground');                       // no payload allowed
// rideBus.emit('ride:accepted');                     // Error: payload required
// rideBus.emit('ride:cancelled', { rideId: 'r1', reason: 'weather' }); // Error: not a valid reason
off();
```

The pieces: the mapped type stores per-event handler sets with their payload types; `K extends keyof Events` ties the name to the payload in both methods; and the conditional rest tuple makes the payload argument required, or absent, depending on the event. The single `as` cast in `emit` is contained: the rest tuple's type already guarantees what `args[0]` is. Mention that an app-wide event bus is often a smell in React; it fits cross-cutting signals (foreground, logout) better than feature data, which belongs in state.

### Problem 2: A type-safe `useForm` field binder

Write a hook `useForm<T>(initial)` that returns `values` and a `field(name)` function. `field('email')` must return `{ value, onChangeText }` typed for string fields only: calling `field` with a key whose value is not a string must be a compile error.

#### Solution

```typescript
import { useCallback, useState } from 'react';

// Keys of T whose value type is string (optional strings included).
type StringKeys<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends string ? K : never;
}[keyof T];

export function useForm<T extends Record<string, unknown>>(initial: T) {
  const [values, setValues] = useState<T>(initial);

  const field = useCallback(
    <K extends StringKeys<T>>(name: K) => ({
      value: (values[name] ?? '') as string,
      onChangeText: (text: string) =>
        setValues((prev) => ({ ...prev, [name]: text })),   // immutable update
    }),
    [values],
  );

  const setValue = useCallback(<K extends keyof T>(name: K, value: T[K]) => {
    setValues((prev) => ({ ...prev, [name]: value }));
  }, []);

  return { values, field, setValue };
}

// Usage in a screen
type SignUp = { email: string; nickname?: string; age: number; acceptTerms: boolean };

function useSignUpFields() {
  const { values, field, setValue } = useForm<SignUp>({ email: '', age: 18, acceptTerms: false });
  const email = field('email');             // { value: string; onChangeText: (text: string) => void }
  const nickname = field('nickname');       // allowed: optional string
  // field('age');                          // Error: 'age' is not assignable to StringKeys<SignUp>
  setValue('acceptTerms', true);            // value type follows the key
  return { values, email, nickname };
}
```

`StringKeys` is the mapped-type filter pattern: map each key to itself when its value is a string, otherwise to `never`, then index with `keyof T` to collect the union. The `-?` removes optionality so optional keys do not contribute `undefined` to the result. `NonNullable` lets optional strings count. One gap to mention: a literal union such as `'light' | 'dark'` also extends `string`, so `field` would accept it and could write free text into it; add a `string extends NonNullable<T[K]>` check to exclude those. The `as string` is safe because `K` is restricted to string-valued keys and we default with `?? ''`. In production, react-hook-form with a zod resolver gives this and validation, covered in the Forms, Text Input & Keyboard topic; the exercise shows you understand what such libraries do with types.

### Problem 3: Make impossible states unrepresentable in a payment flow

A payment screen currently has this state. Redesign it so invalid combinations cannot be expressed, write the transition function, and show how a component renders it.

```typescript
type PaymentState = {
  step: 'cart' | 'details' | 'processing' | 'done' | 'failed';
  cardToken?: string;
  receiptId?: string;
  error?: string;
  attempts: number;
};
```

#### Solution

```typescript
type CardToken = string & { readonly __brand: 'CardToken' };
type ReceiptId = string & { readonly __brand: 'ReceiptId' };

type Payment =
  | { step: 'cart' }
  | { step: 'details'; attempts: number }
  | { step: 'processing'; cardToken: CardToken; attempts: number }
  | { step: 'done'; receiptId: ReceiptId }
  | { step: 'failed'; error: string; cardToken: CardToken; attempts: number };

type PaymentEvent =
  | { type: 'checkout' }
  | { type: 'submitCard'; cardToken: CardToken }
  | { type: 'succeeded'; receiptId: ReceiptId }
  | { type: 'declined'; error: string }
  | { type: 'retry' };

const MAX_ATTEMPTS = 3;

export function transition(state: Payment, event: PaymentEvent): Payment {
  switch (state.step) {
    case 'cart':
      return event.type === 'checkout' ? { step: 'details', attempts: 0 } : state;
    case 'details':
      return event.type === 'submitCard'
        ? { step: 'processing', cardToken: event.cardToken, attempts: state.attempts + 1 }
        : state;
    case 'processing':
      if (event.type === 'succeeded') return { step: 'done', receiptId: event.receiptId };
      if (event.type === 'declined') {
        return { step: 'failed', error: event.error, cardToken: state.cardToken, attempts: state.attempts };
      }
      return state;                               // ignore double taps while processing
    case 'failed':
      if (state.attempts >= MAX_ATTEMPTS) return state; // applies to a new card too
      if (event.type === 'retry') {
        return { step: 'processing', cardToken: state.cardToken, attempts: state.attempts + 1 };
      }
      return event.type === 'submitCard'
        ? { step: 'processing', cardToken: event.cardToken, attempts: state.attempts + 1 }
        : state;
    case 'done':
      return state;                               // terminal
    default: {
      const unreachable: never = state;           // exhaustiveness over steps
      return unreachable;
    }
  }
}
```

```tsx
import { ActivityIndicator, Text, View } from 'react-native';

export function PaymentStatus({ payment }: { payment: Payment }) {
  switch (payment.step) {
    case 'processing':
      return <ActivityIndicator accessibilityLabel="Processing payment" />;
    case 'done':
      return <Text>Paid. Receipt {payment.receiptId}</Text>;   // receiptId exists only here
    case 'failed':
      return (
        <View>
          <Text>{payment.error}</Text>
          <Text>{MAX_ATTEMPTS - payment.attempts} attempts left</Text>
        </View>
      );
    default:
      return null;
  }
}
```

What the redesign buys: a receipt cannot exist without success, an error cannot coexist with a receipt, processing always has a card token, and the terminal state cannot be left. The transition function is a pure state machine, trivially unit-testable, and it ignores events that are invalid for the current step (a second tap on Pay while processing). Branded `CardToken` and `ReceiptId` stop an order ID or raw card data from being passed where a token is expected. For complex flows, the same model maps directly onto XState, covered in the Design Patterns in TypeScript & React topic. Senior follow-up: a timeout or lost connection is not `declined`. The outcome is unknown, so stay in `processing` and check the payment's status, or resend with the same idempotency key. Save that key with the state before the first send, so a crash during `processing` does not charge twice; only a new attempt after a definite decline gets a new key.

## Recap

- Generics with constraints and `keyof`/indexed access tie values to their types; `const` type parameters keep literals, and `NoInfer` stops a parameter from widening inference.
- Conditional types branch on assignability; `infer` pattern-matches; bare type parameters distribute over unions (wrap in `[T]` to stop it; beware `never` and `boolean`).
- Mapped types iterate keys, preserve modifiers when homomorphic, and remap or filter keys with `as`; template literal types build and parse string types.
- Know the utilities cold, and remember `Omit` is not distributive: use a distributive omit for union props.
- `satisfies` checks without widening; an annotation widens; `as` mostly skips checking.
- Model state as discriminated unions with exhaustive switches; brand IDs and units where mixing them is a real bug.
- React 19: `ref` is a prop (no `forwardRef`), `useRef` needs an argument and returns `RefObject<T | null>`, ref callbacks must not implicitly return, `<Context value>` is the provider, `useReducer` infers from the reducer.
- React Native 0.87+: the Strict TypeScript API types host refs as `ViewInstance`, `TextInputInstance` or `React.ComponentRef<typeof View>`; component types no longer work as ref types.
- Type navigation with param lists and the global `ReactNavigation.RootParamList`, or `StaticParamList` with the static API; validate params that come from deep links, notifications or persisted state.
- Advanced types are a tool with a cost: keep them in shared modules, test them, watch checker performance, and prefer schema validation plus simple types at boundaries.
