---
title: Component Testing with React Native Testing Library
summary: How React Native Testing Library 14 renders host-only trees in Node, why render, fireEvent and userEvent are async, how to query by role and label, wait for async UI, and test screens with navigation, state libraries and an MSW-mocked network.
level: advanced
tags: [react-native, testing, rntl, testing-library, user-event, msw, react-navigation, expo-router, accessibility]
checked: 2026-12-23
---

## Overview

**React Native Testing Library (RNTL)**, published as `@testing-library/react-native` and maintained by Callstack, is the standard way to test React Native components. It renders your component tree in Jest, lets you find elements the way a user would (by role, label and text), simulates interactions, and waits for asynchronous updates. Its guiding principle comes from the wider Testing Library family: *the more your tests resemble the way your software is used, the more confidence they give you*.

The current major is **version 14** (14.0 in June 2026, 14.1 in October 2026, 14.2 at the end of December 2026). It is a significant break from version 13:

- It requires **React 19** and **React Native 0.78** or newer.
- It renders with **Test Renderer** (the `test-renderer` package) instead of the deprecated `react-test-renderer`, and the tree it exposes contains **host elements only**.
- `render`, `renderHook`, `fireEvent` and `act` are **async** and must be awaited, like `userEvent` already was.
- The `UNSAFE_*ByType` and `*ByProps` queries are gone.

Interviewers use component tests to judge whether you test behaviour or implementation details, whether your tests are stable (no arbitrary sleeps, no `act` warnings), and whether you can test real screens: ones that fetch data, navigate, and read from a global store. This topic covers those; the Jest runner itself is covered in the Unit Testing with Jest topic and the overall strategy in the Test Strategy, Mocking and CI topic.

> [!NOTE]
> **Coming from Flutter or iOS:** RNTL is the React Native counterpart of Flutter's `testWidgets` with `WidgetTester` (`tester.pumpWidget` is `render`, `find.text` is `getByText`, `tester.tap` is `user.press`, `pumpAndSettle` is roughly `findBy` or `waitFor`). The big difference: a Flutter widget test runs the real framework, including layout and painting, in a headless engine. RNTL runs React with **mocked** React Native components and no layout at all. There is no direct equivalent in UIKit or SwiftUI; the closest is ViewInspector for SwiftUI, or a hosted unit test that inspects a view controller.

## How it works under the hood

### A renderer that is not React Native

React separates *reconciling* (working out what the UI should be) from *rendering* (putting it somewhere). React Native is one renderer; React DOM is another. RNTL uses a third: **Test Renderer**, which renders to plain JavaScript objects in memory.

So when a test renders `<LoginScreen />`:

1. React runs your components, hooks and effects as usual.
2. Your components render React Native components such as `View` and `TextInput`. In Jest these are the preset's mocks (covered in the Unit Testing with Jest topic), which render **host elements** named `"View"`, `"TextInput"` and so on.
3. Test Renderer stores those host elements in a tree of `TestInstance` objects, each with a `type` (a string such as `"Text"`), its `props`, `parent` and `children`.
4. Queries search that tree; events call handler props on those elements.

```mermaid
flowchart LR
  A["Test calls render"] --> B["React reconciler runs components and hooks"]
  B --> C["Mocked RN components"]
  C --> D["Host elements only"]
  D --> E["Test Renderer tree in memory"]
  E --> F["Queries by role, label, text"]
  F --> G["userEvent calls host handlers"]
  G --> B
```

There is no native view, no Yoga layout pass, no `onLayout` unless you fire one, no keyboard, no focus system and no scrolling physics. What you test is **what React renders and how your handlers react**.

### Host elements and composite components

React has two kinds of components:

- **Host components** map to a native view: the host `View`, `Text`, `TextInput`, `Image`, `ScrollView`.
- **Composite components** exist only in JavaScript: everything you write, and many React Native exports too. The `View` you import is a composite that renders the host `View`. `Pressable` has no host counterpart at all: it renders a host `View` with `accessible` and the press handlers.

RNTL 14 exposes **only host elements**. You cannot find "the `PrimaryButton` component"; you can only find the host view it produced. That is deliberate: users see host views, and assertions on host props catch bugs such as a wrapper component that accepts `onPress` but forgets to pass it down.

### Queries

A query has a **variant** and a **predicate**: `getByRole`, `queryAllByText`, `findByLabelText`.

| Variant | No match | One match | Several matches | Waits |
| --- | --- | --- | --- | --- |
| `getBy*` | throws | returns it | throws | no |
| `getAllBy*` | throws | array | array | no |
| `queryBy*` | `null` | returns it | throws | no |
| `queryAllBy*` | `[]` | array | array | no |
| `findBy*` | rejects after timeout | resolves | rejects | yes |
| `findAllBy*` | rejects after timeout | resolves array | resolves array | yes |

Predicates, in the order the library recommends:

1. `*ByRole`: matches `role` or `accessibilityRole`, filtered by accessible `name` and state (`disabled`, `checked`, `selected`, `expanded`, `busy`). The element must be an **accessibility element**: `Text`, `TextInput` and `Switch` are by default, `Pressable` and the `Touchable*` components render an accessible `View`, and a plain `View` needs `accessible`.
2. `*ByLabelText`: `accessibilityLabel` or `aria-label`, or the text of an element referenced by `aria-labelledby`.
3. `*ByPlaceholderText`, `*ByText`, `*ByDisplayValue` (the current value of a `TextInput`), `*ByHintText`.
4. `*ByTestId`: `testID`. A last resort, because users cannot see test IDs.

By default queries skip elements **hidden from accessibility** (for example inside `accessibilityElementsHidden`, `importantForAccessibility="no-hide-descendants"`, `aria-hidden`, or `display: 'none'`). Pass `{ includeHiddenElements: true }` when you genuinely need them.

Querying by role and label is not just style. It makes your tests fail when the screen is unusable with VoiceOver or TalkBack, so accessibility regressions surface in pull requests.

### Why everything became async: `act`

React does not apply state updates immediately. It **batches** them and processes them in a later step, runs effects after commit, and with React 19 features such as Suspense and `use()` it may suspend and resume rendering when a promise resolves. In a test, `act(callback)` tells React: run this, then flush all resulting work (renders, effects, microtasks) before returning.

Synchronous `act` cannot wait for a promise that suspends a component. React 19 made async `act` the reliable form, so RNTL 14 wraps `render`, `fireEvent`, `renderHook` and every `userEvent` call in **async `act`** and returns a promise. If you forget to `await`, the test continues while React is still working, and you get stale assertions or `act` warnings.

`waitFor` and `findBy*` also take care of `act` while they wait, which is why the right way to wait for async UI is almost always `findBy*`, not a manual `act` with a sleep.

### `fireEvent` versus `userEvent`

| | `fireEvent` | `userEvent` |
| --- | --- | --- |
| What it does | Finds the nearest `onXxx` handler (walking up the tree) and calls it | Replays the **sequence** of events React Native would send |
| `press` | Calls `onPress` | `pressIn`, then `pressOut` and `press` after the React Native press delay (at least 130 ms) |
| `type` | `changeText` once with the full string | `pressIn`, `focus`, `pressOut`, then per character `keyPress`, `change`, `changeText`, `selectionChange`, then `endEditing`, `blur` |
| Respects `editable={false}`, disabled, `pointerEvents` | Partly | Yes, like the real runtime |
| Event objects | Only what you pass; `press` and `scroll` add default values | Realistic `nativeEvent` payloads |
| Supported interactions | Any prop name | `press`, `longPress`, `type`, `clear`, `paste`, `scrollTo`, `pullToRefresh` and `accessibilityAction` (the last two since 14.1) |

Prefer `userEvent` whenever it supports the interaction. It catches bugs `fireEvent` misses, such as a field that validates on `blur`, or a handler on `onPressIn` that `fireEvent.press` never calls. Use `fireEvent` for events `userEvent` does not model (`layout`, `contentSizeChange`, a custom native component's event).

Because `press` waits for real React Native timing, `userEvent` tests take at least 130 ms per press with real timers. With Jest fake timers, `userEvent.setup()` detects them and advances time automatically.

### Waiting: `findBy`, `waitFor`, `waitForElementToBeRemoved`

`waitFor(callback)` calls the callback every 50 ms (`interval`) until it stops throwing or 1000 ms pass (`timeout`, configurable globally with `configure({ asyncUtilTimeout })`). Updates that arrive while it waits cause no `act` warning. With Jest fake timers enabled, it advances fake time by `interval` on each attempt instead of waiting for real time.

`findBy*` is `waitFor` plus a `getBy*` query. `waitForElementToBeRemoved` waits until a query stops finding the element, which is useful for "loading spinner disappears".

### Cleanup and matchers

After each test RNTL unmounts what was rendered (auto cleanup), so effects clean up and nothing leaks into the next test. Importing anything from `@testing-library/react-native` also registers its Jest matchers: `toBeOnTheScreen`, `toHaveTextContent`, `toHaveDisplayValue`, `toBeDisabled`/`toBeEnabled`, `toBeChecked`, `toBeSelected`, `toBeExpanded`, `toBeBusy`, `toBeVisible`, `toHaveStyle`, `toHaveAccessibleName`, `toHaveAccessibilityValue`, `toContainElement`, `toBeEmptyElement` and `toHaveProp`.

Test Renderer also enforces React Native's text rule: a string rendered outside `<Text>` throws `Text strings must be rendered within a <Text> component`. That is stricter than a device: since 0.89 the app itself logs an error in development and draws nothing for that string in release.

## Code examples

### Installing and configuring

```bash
# React Native 0.89 Community CLI app (Expo: npx expo install ... -- --dev)
npm install --save-dev @testing-library/react-native test-renderer
# Version 14 replaces react-test-renderer; remove it and its types.
npm uninstall react-test-renderer @types/react-test-renderer
```

```typescript
// jest.setup.ts
import { configure } from '@testing-library/react-native';

configure({
  // Slow CI machines: give async queries a little more room than the 1000 ms default.
  asyncUtilTimeout: 2000,
});
```

### A login form tested like a user

```tsx
// src/auth/LoginForm.tsx
import { useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';

type Props = {
  onSubmit: (email: string, password: string) => Promise<void>;
};

export function LoginForm({ onSubmit }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const canSubmit = email.includes('@') && password.length >= 8 && !submitting;

  async function handleSubmit() {
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(email.trim(), password);
    } catch {
      setError('Email or password is incorrect');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <View>
      <TextInput
        accessibilityLabel="Email"
        autoCapitalize="none"
        keyboardType="email-address"
        value={email}
        onChangeText={setEmail}
      />
      <TextInput
        accessibilityLabel="Password"
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />
      {error ? <Text role="alert">{error}</Text> : null}
      <Pressable
        role="button"
        disabled={!canSubmit}
        aria-disabled={!canSubmit}
        onPress={handleSubmit}
      >
        {submitting ? <ActivityIndicator /> : <Text>Log in</Text>}
      </Pressable>
    </View>
  );
}
```

```tsx
// src/auth/__tests__/LoginForm.test.tsx
import { render, screen, userEvent } from '@testing-library/react-native';
import { LoginForm } from '../LoginForm';

describe('LoginForm', () => {
  it('keeps the button disabled until the form is valid', async () => {
    const user = userEvent.setup();
    await render(<LoginForm onSubmit={jest.fn()} />);

    const button = screen.getByRole('button', { name: 'Log in' });
    expect(button).toBeDisabled();

    await user.type(screen.getByLabelText('Email'), 'ana@example.com');
    await user.type(screen.getByLabelText('Password'), 'short');
    expect(button).toBeDisabled();

    await user.type(screen.getByLabelText('Password'), 'enough!'); // appends: "shortenough!"
    expect(button).toBeEnabled();
  });

  it('submits trimmed credentials', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    await render(<LoginForm onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText('Email'), '  ana@example.com ');
    await user.type(screen.getByLabelText('Password'), 'correct-horse');
    await user.press(screen.getByRole('button', { name: 'Log in' }));

    expect(onSubmit).toHaveBeenCalledWith('ana@example.com', 'correct-horse');
  });

  it('shows an alert when the login fails', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn().mockRejectedValue(new Error('401'));
    await render(<LoginForm onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText('Email'), 'ana@example.com');
    await user.type(screen.getByLabelText('Password'), 'wrong-password');
    await user.press(screen.getByRole('button', { name: 'Log in' }));

    // findBy waits for the rejected promise and the state update.
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect');
    expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled();
  });
});
```

Notice what the test does not touch: no state variables, no `setEmail`, no component instance. If the form is rewritten with `react-hook-form`, these tests should pass unchanged.

### A custom render with app providers

Real screens need providers: a TanStack Query client, a store, a theme, safe-area insets, navigation. Put them in one test helper.

```tsx
// test/render.tsx
import type { ReactElement, ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavigationContainer } from '@react-navigation/native';
import { render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider, lightTheme, type Theme } from '@/ui/theme';
import { createAppStore, StoreContext, type AppState } from '@/state/store';

type Options = {
  theme?: Theme;
  initialState?: Partial<AppState>;
  withNavigation?: boolean;
};

export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      // A failing request should fail the test now, not after three retries with backoff.
      // gcTime: Infinity sets no clean-up timer, which would keep Jest from exiting.
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
}

export async function renderWithProviders(ui: ReactElement, options: Options = {}) {
  // Fresh instances per test: no cache or store state leaks between tests.
  const queryClient = createTestQueryClient();
  const store = createAppStore(options.initialState);

  function Wrapper({ children }: { children: ReactNode }) {
    const content = (
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <StoreContext value={store}>
            <ThemeProvider theme={options.theme ?? lightTheme}>{children}</ThemeProvider>
          </StoreContext>
        </QueryClientProvider>
      </SafeAreaProvider>
    );
    return options.withNavigation ? <NavigationContainer>{content}</NavigationContainer> : content;
  }

  const result = await render(ui, { wrapper: Wrapper });
  return { ...result, store, queryClient };
}
```

`<StoreContext value={store}>` uses React 19's context-as-provider syntax. Returning `store` and `queryClient` lets a test seed or inspect them.

### Network with MSW instead of mocking `fetch`

Mocking `fetch` ties the test to the HTTP client. **Mock Service Worker (MSW)** intercepts requests at the network layer instead, so the real API client, its headers, error mapping and retries all run. In Jest (which runs in Node) you use MSW's Node integration.

```typescript
// test/msw/handlers.ts
import { http, HttpResponse, delay } from 'msw';

export const API = 'https://api.example.com';

export const handlers = [
  // The happy path for every test; individual tests override with server.use().
  http.get(`${API}/orders`, async () => {
    await delay(50); // let the loading state render first
    return HttpResponse.json([
      { id: 'o1', title: 'Flat white', status: 'preparing' },
      { id: 'o2', title: 'Croissant', status: 'ready' },
    ]);
  }),
];
```

```typescript
// test/msw/server.ts
import { setupServer } from 'msw/node';
import { handlers } from './handlers';

export const server = setupServer(...handlers);
```

```typescript
// jest.setup.ts (additions)
import { server } from './test/msw/server';

// Any request without a handler fails the test, so nothing reaches the real network.
// This is MSW 2's option name. MSW 3 calls it onUnhandledFrame and ignores the old one.
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers()); // drop per-test overrides
afterAll(() => server.close());
```

```tsx
// src/orders/__tests__/OrdersScreen.test.tsx
import { http, HttpResponse } from 'msw';
import { screen, userEvent, waitForElementToBeRemoved } from '@testing-library/react-native';
import { server } from '../../../test/msw/server';
import { API } from '../../../test/msw/handlers';
import { renderWithProviders } from '../../../test/render';
import { OrdersScreen } from '../OrdersScreen';

it('shows orders after loading', async () => {
  await renderWithProviders(<OrdersScreen />);

  await waitForElementToBeRemoved(() => screen.getByLabelText('Loading orders'));
  expect(screen.getByText('Flat white')).toBeOnTheScreen();
  expect(screen.getByText('Croissant')).toBeOnTheScreen();
});

it('shows a retry button on server error and recovers', async () => {
  server.use(
    // once: true makes only the first request fail, so the retry succeeds.
    http.get(`${API}/orders`, () => new HttpResponse(null, { status: 500 }), { once: true }),
  );
  const user = userEvent.setup();
  await renderWithProviders(<OrdersScreen />);

  await user.press(await screen.findByRole('button', { name: 'Try again' }));

  expect(await screen.findByText('Flat white')).toBeOnTheScreen();
});
```

> [!WARNING]
> MSW 3.0 (September 2026) is **ESM-only**, requires Node 22, moved React Native in-app mocking from `msw/native` to a separate `@msw/react-native` package, and renamed `onUnhandledRequest` to `onUnhandledFrame` (the old name is ignored without an error, so unmocked requests go to the real network). Jest runs CommonJS by default and the React Native preset does not transform `node_modules` outside React Native packages, so MSW 3 in Jest needs extra configuration (transforming `msw` and its `@mswjs` dependencies, or running Jest in ESM mode), and many React Native teams still pin MSW 2.x. MSW 2 needs three Jest settings as well, or `msw/node` is not found: it closes that entry for the `react-native` condition the preset uses, and some of its dependencies ship only ES modules. Map `^msw/node$` to `msw/lib/node/index.js`, transform `.mjs` files with `babel-jest`, and allow `rettime`, `until-async` and `@open-draft` in `transformIgnorePatterns`; Problem 3 of the Test Strategy, Mocking and CI topic shows them in a config. Check the MSW and RNTL guides for the version you install.

### Testing a screen with React Navigation

Render a real navigator with the screens involved, rather than mocking `useNavigation`. That tests the actual params, the header title and the back behaviour.

```tsx
// src/orders/__tests__/ordersNavigation.test.tsx
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { screen, userEvent } from '@testing-library/react-native';
import { renderWithProviders } from '../../../test/render';
import { OrdersScreen } from '../OrdersScreen';
import { OrderDetailsScreen } from '../OrderDetailsScreen';
import type { OrdersStackParamList } from '../types';

const Stack = createNativeStackNavigator<OrdersStackParamList>();

function OrdersStack() {
  return (
    <Stack.Navigator>
      <Stack.Screen name="Orders" component={OrdersScreen} />
      <Stack.Screen name="OrderDetails" component={OrderDetailsScreen} options={{ title: 'Order' }} />
    </Stack.Navigator>
  );
}

it('opens the details of the pressed order', async () => {
  const user = userEvent.setup();
  await renderWithProviders(<OrdersStack />, { withNavigation: true });

  await user.press(await screen.findByRole('button', { name: /Croissant/ }));

  // The details screen loads with the id from the route params.
  expect(await screen.findByText('Order #o2')).toBeOnTheScreen();
  expect(screen.getByText('Ready for pickup')).toBeOnTheScreen();
});
```

For a single screen where navigation is not the subject, passing a minimal typed `navigation` mock as a prop (or wrapping in a container with one screen) keeps the test focused. Just do not assert that `navigation.navigate` was called with a route name and call it a navigation test: it proves nothing about the route existing.

### Testing Expo Router routes

Expo Router ships its own helpers. `renderRouter` builds an in-memory route tree from a map of file paths to components; it is async, and Expo's docs ask for RNTL 14 or later.

```tsx
// app/__tests__/profile.test.tsx
import { renderRouter, screen, testRouter } from 'expo-router/testing-library';
import { Text } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

function Profile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Text>Profile {id}</Text>;
}

it('navigates to a profile with params', async () => {
  await renderRouter(
    {
      index: () => <Text>Home</Text>,
      'profile/[id]': Profile,
    },
    { initialUrl: '/' },
  );

  await testRouter.push('/profile/42?tab=posts');

  expect(screen).toHavePathname('/profile/42');
  // The whole object must match, and dynamic segments such as id count as params.
  expect(screen).toHaveSearchParams({ id: '42', tab: 'posts' });
  expect(screen.getByText('Profile 42')).toBeOnTheScreen();
});
```

### Testing with a Redux Toolkit store

```tsx
// test/renderWithStore.tsx
import type { ReactElement } from 'react';
import { Provider } from 'react-redux';
import { render } from '@testing-library/react-native';
import { setupStore, type RootState } from '@/state/store'; // setupStore(preloadedState?) builds a fresh store

export async function renderWithStore(ui: ReactElement, preloadedState?: Partial<RootState>) {
  const store = setupStore(preloadedState);
  const result = await render(<Provider store={store}>{ui}</Provider>);
  return { ...result, store };
}
```

```tsx
// src/cart/__tests__/CartBadge.test.tsx
import { act, screen } from '@testing-library/react-native';
import { renderWithStore } from '../../../test/renderWithStore';
import { CartBadge } from '../CartBadge';
import { itemAdded } from '../cartSlice';

it('updates when an item is added elsewhere in the app', async () => {
  const { store } = await renderWithStore(<CartBadge />, {
    cart: { items: [{ sku: 'tea', qty: 1 }] },
  });
  expect(screen.getByLabelText('Cart, 1 item')).toBeOnTheScreen();

  // A dispatch outside a user event still triggers React updates: wrap it in act.
  await act(() => {
    store.dispatch(itemAdded({ sku: 'cake' }));
  });

  expect(screen.getByLabelText('Cart, 2 items')).toBeOnTheScreen();
});
```

The rule for every state library is the same: **a real store, created fresh per test, seeded with state**, and assertions on what the user sees. Mocking `useSelector` tests nothing.

### Lists: what renders in a test

```tsx
// src/feed/__tests__/Feed.test.tsx
import { screen, userEvent } from '@testing-library/react-native';
import { renderWithProviders } from '../../../test/render';
import { Feed } from '../Feed';

it('loads the next page when the user scrolls to the end', async () => {
  const user = userEvent.setup();
  await renderWithProviders(<Feed />);

  // The MSW handler returns pages of 10 posts. Without layout, FlatList renders
  // only its initial window anyway (initialNumToRender, default 10).
  expect(await screen.findByText('Post 1')).toBeOnTheScreen();
  expect(screen.queryByText('Post 15')).not.toBeOnTheScreen();

  // Give the virtualized list sizes so it can compute the visible window, then scroll.
  await user.scrollTo(screen.getByTestId('feed-list'), {
    y: 2000,
    contentSize: { width: 400, height: 2400 },
    layoutMeasurement: { width: 400, height: 800 },
  });

  expect(await screen.findByText('Post 15')).toBeOnTheScreen();
});
```

## Pitfalls and interview traps

> [!TRAP]
> Forgetting `await` on `render`, `fireEvent` or a `userEvent` call in RNTL 14. The promise is ignored, React is still processing updates, and the next assertion sees stale UI or triggers an `act` warning. In `eslint-plugin-testing-library`, the rule `await-async-events` catches this for `userEvent`, and for `fireEvent` once you add it to the rule's `eventModule` option. For `render` too, use `@typescript-eslint/no-floating-promises`.

> [!TRAP]
> Using `getBy*` to assert absence: `expect(screen.getByText('Error')).toBeNull()` throws before the assertion. Use `expect(screen.queryByText('Error')).not.toBeOnTheScreen()`.

> [!TRAP]
> "I waited with `waitFor` and pressed the button inside it." `waitFor` runs its callback many times, so the side effect runs many times. Act outside, wait for the result inside, and keep one assertion per `waitFor`. Better still, use `findBy*`.

> [!TRAP]
> Pressing a disabled `Pressable` and checking only that its own handler did not run. Both `fireEvent.press` and `userEvent.press` then look further up the tree and call an enabled ancestor's `onPress`, as the touch system does on a device, so a tappable row around a disabled button still fires. RNTL 14.1's `configure({ eventDiagnostics: true })` warns when an event calls no handler, which exposes tests that silently do nothing.

> [!WARNING]
> Jest's modern fake timers also fake `process.nextTick` and `queueMicrotask` by default. Node's `fetch` and MSW use those internally, so a test that combines fake timers with a mocked network can hang until the timeout. Pass `jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })` in tests that do both.

> [!WARNING]
> No layout runs in tests: `onLayout` never fires, sizes are zero, `FlatList` renders only its initial window, and anything driven by measured dimensions (a collapsing header, a text-truncation "Read more") behaves differently. Fire `layout` events explicitly or test that behaviour end to end.

> [!TRAP]
> A query that cannot find a `View` by role. `*ByRole` only matches accessibility elements; a plain `View` needs `accessible` (or use a `Pressable`, which sets it). If `getByRole('button')` fails on your custom button, a screen reader probably cannot focus it either: fix the component, not the test.

> [!TRAP]
> Snapshotting a whole screen and calling it a component test. A 600-line snapshot changes on every style tweak, gets updated without review, and asserts nothing specific. Assert behaviour with queries; use snapshots for small, stable output, as discussed in the Test Strategy, Mocking and CI topic.

> [!SENIOR]
> A senior answer connects query choice to product quality: testing by role and accessible name doubles as an accessibility regression suite. On a team I make `*ByTestId` require a short justification in review, and I measure how many tests use it. When that number climbs, the components usually lack proper roles and labels.

## Interview questions

### Q1. What is React Native Testing Library, and what does it actually render?

RNTL is a library for testing React Native components from the user's point of view: render a component, find elements by what users perceive (role, label, text), interact, and assert on the result. It runs in Jest.

It does not use the React Native renderer, which needs iOS or Android. Since version 14 it uses **Test Renderer**, which renders React output to an in-memory tree of JavaScript objects. The React Native components inside are the Jest preset's mocks, so the tree contains host elements such as `"View"`, `"Text"` and `"TextInput"` with their props, but no native views and no layout.

So RNTL tests verify the JavaScript behaviour of a component: what it renders for given props and state, how it reacts to events, how it handles async data. They cannot verify pixels, layout, native gestures or animations on the UI thread; those need end-to-end or visual tests.

### Q2. What changed in RNTL 14, and how would you migrate a large suite?

The main changes:

- **Requirements**: React 19 and React Native 0.78 or newer.
- **Renderer**: Test Renderer (`test-renderer`) replaces the deprecated `react-test-renderer`, which does not properly support React 19.
- **Host-only tree**: queries and `container`/`root` only see host elements. The `UNSAFE_getByType` and `UNSAFE_getByProps` queries are removed.
- **Async APIs**: `render`, `renderHook` (and its `rerender`/`unmount`), `fireEvent` and `act` return promises. The interim `renderAsync` and `fireEventAsync` names from 13.3 are gone.
- `screen.update` is removed (use `rerender`), `getQueriesForElement` is replaced by `within`, and the `concurrentRoot` option is gone because concurrent rendering is always on.

Migration plan: upgrade React and React Native first, then swap the renderer packages. Most of the work is adding `await`, which is mechanical: a codemod or careful find-and-replace, plus the testing-library ESLint rules to catch misses. Tests that used `UNSAFE_*ByType` need rewriting with role or label queries, which often reveals missing accessibility props. I would migrate in one branch per package in a monorepo, keep CI green per package, and treat any new `act` warnings as real bugs rather than noise.

### Q3. Why are `render` and `fireEvent` async in version 14?

Because React 19's rendering is asynchronous in ways synchronous `act` cannot fully handle. A component may suspend on a promise (`use()`, Suspense data), effects run after commit, and updates are batched and scheduled. `act` is React's test API for "run this and flush everything it caused"; only the async form can wait for promises that resume rendering.

RNTL 14 wraps all its operations in async `act`, so `await render(<Screen />)` resolves only after React has finished the initial render, effects and any immediately resolved suspensions. Making the APIs uniformly async removes a class of bugs where tests asserted on a half-finished render, and it matches `userEvent`, which was already async.

The cost is one `await` per call, and a new failure mode if you forget it, which lint rules cover.

### Q4. Which query would you use, and why not `getByTestId` everywhere?

I follow the Testing Library priority: `getByRole` with a `name` first, then `getByLabelText`, `getByPlaceholderText`, `getByText`, `getByDisplayValue`, and `getByTestId` last.

Role and label queries find elements the way assistive technology does, so the test fails if the element would be unusable with a screen reader: a "button" that is a `View` with `onPress` and no role, or an icon button with no label. Text queries find what sighted users see. Test IDs are invisible to users, so a test that uses only `testID` keeps passing even when the button lost its label or the screen shows the wrong text.

`testID` still has its place: elements with no accessible text (a map, a chart container, a list for `scrollTo`), or to disambiguate repeated identical elements. And `testID` is what end-to-end tools such as Detox and Maestro use, so many teams set it anyway; I just do not make it the default for component tests.

### Q5. What is the difference between `getBy`, `queryBy` and `findBy`?

- `getBy*` returns the single match synchronously and **throws** if there is none or more than one. Use it when the element must already be there.
- `queryBy*` returns the match or **`null`**, and throws only on multiple matches. Use it only to assert absence: `expect(screen.queryByText('Error')).not.toBeOnTheScreen()`.
- `findBy*` returns a **promise** that resolves when exactly one match appears, retrying through `waitFor` until the timeout (1000 ms by default). Use it for UI that appears after async work.

Each has an `All` version returning arrays. A common mistake is `await waitFor(() => screen.getByText('Done'))`, which works but is a longer `findByText('Done')`; another is using `queryBy` to fetch an element you then interact with, which hides a missing element as a `null` error later.

### Q6. `fireEvent.press` versus `userEvent.press`: what is the difference in practice?

`fireEvent.press(element)` finds the nearest `onPress` handler from that element upwards and calls it. It sends no `pressIn`/`pressOut` and takes no time. Like a real touch, it skips a disabled element and can reach an enabled parent.

`userEvent.press(element)` replays React Native's real sequence: `pressIn`, then after the press timing (at least 130 ms) `pressOut` and `press`, only on host elements, with realistic event objects, and respecting `disabled`, `editable={false}` and `pointerEvents`.

In practice `userEvent` catches bugs such as a component reacting on `onPressIn`, or a press feedback state that never resets. I use `userEvent` by default, `fireEvent` for events it does not cover (`layout`, `contentSizeChange`, a custom native component event), and fake timers when the 130 ms per press adds up.

### Q7. What does `user.type` do that `fireEvent.changeText` does not?

`fireEvent.changeText(input, 'hello')` calls `onChangeText` once with the whole string. That is all.

`user.type(input, 'hello')` behaves like a person: it presses into the field (`pressIn`, `focus`, `pressOut`), then for each character fires `keyPress`, `change`, `changeText` (with the accumulated value) and `selectionChange`, plus `contentSizeChange` for multiline inputs, and finally `endEditing` and `blur`. It respects `editable={false}` and `readOnly`, and it **appends** to the current value; `user.clear` first if you want to replace it. Options let you skip the press or blur, or fire `submitEditing`.

That matters for forms that validate on blur, mask input per keystroke (card numbers, phone numbers), react to `onKeyPress`, or submit on the return key. A `changeText` test would pass while the real interaction is broken.

### Q8. How do you test a component that loads data asynchronously?

I make the network deterministic and wait for the UI, never for time.

1. **Network**: MSW handlers return fixed responses. The real API client runs, so headers, parsing and error mapping are covered. Unhandled requests fail the test.
2. **Fresh caches**: a new `QueryClient` (with `retry: false`) or store per test, through a custom render.
3. **Wait for the result**: `await screen.findByText('Flat white')`, or `waitForElementToBeRemoved` for the loading indicator. Both handle `act` for you.
4. **Cover the states**: loading, success, empty, error, and retry, by overriding handlers per test with `server.use(...)`.

What I avoid: `await new Promise(r => setTimeout(r, 500))` sleeps, mocking the data hook (which skips the logic under test), and asserting on the request count unless deduplication or caching is the behaviour being tested.

### Q9. Why use MSW rather than `jest.mock('axios')` or mocking `fetch`?

Mocking the HTTP client couples tests to an implementation detail. Switch from `axios` to `fetch`, add an interceptor for auth headers, or change how errors are mapped, and every mock breaks or, worse, keeps passing while production breaks.

MSW intercepts at the **network level**. The test describes the server ("GET /orders returns these two orders", "POST /checkout returns 409"), and the app's entire data path runs for real: the client, interceptors, serialisation, retries, caching library, error mapping. The same handlers can be reused in Storybook, in a development build to work offline, and in E2E builds through the React Native integration.

Two practical rules: set `onUnhandledRequest: 'error'` (`onUnhandledFrame` in MSW 3) so a forgotten handler fails loudly, and call `server.resetHandlers()` after each test so per-test overrides do not leak. Note the version split: MSW 3 is ESM-only and moved React Native in-app support to `@msw/react-native`; for Jest, the Node integration (`msw/node`) is what intercepts requests.

### Q10. What does this test do wrong?

```tsx
it('shows the welcome message', async () => {
  render(<Home />);
  await waitFor(async () => {
    await fireEvent.press(screen.getByText('Load'));
    expect(screen.getByText('Welcome back')).toBeTruthy();
  });
});
```

Four problems:

1. `render` is not awaited. In RNTL 14 it is async, so nothing is on the screen yet, and an immediate `screen` query throws "`render` function has not been called".
2. The press is **inside** `waitFor`, which retries the callback every 50 ms, so the button may be pressed many times. Side effects belong outside `waitFor`.
3. `toBeTruthy()` on a `getBy` result is meaningless: `getBy` already throws if it is missing. Use `toBeOnTheScreen()` to express intent.
4. It uses `fireEvent` where `userEvent` would replay the real press sequence.

Fixed:

```tsx
it('shows the welcome message', async () => {
  const user = userEvent.setup();
  await render(<Home />);
  await user.press(screen.getByRole('button', { name: 'Load' }));
  expect(await screen.findByText('Welcome back')).toBeOnTheScreen();
});
```

### Q11. How do you test screens that use React Navigation?

Two approaches, chosen by what the test is about:

- **Navigation is the behaviour** (pressing a row opens details with the right params, back returns to the list, a deep link lands on a screen): render a real navigator with the involved screens inside a `NavigationContainer`, press things, and assert on what the next screen shows. This tests the real route names, param types, options and focus behaviour.
- **Navigation is incidental** (a form screen whose subject is validation): render the screen inside a minimal container or pass a small typed `navigation` stub, and assert on the screen's behaviour.

What I avoid is mocking `useNavigation` everywhere and asserting `navigate` was called with `'Details'`. That passes even if the route was renamed or its params changed. With React Navigation's typed param lists (and the static API in version 7, with better typing again in the version 8 pre-release), real navigators in tests also keep types honest.

Native stack and gesture libraries need their Jest setup (gesture handler's `jestSetup`, Reanimated's test setup), and transitions are faster with fake timers. For Expo Router, `expo-router/testing-library` provides `renderRouter` and matchers such as `toHavePathname`.

### Q12. How do you test components connected to Redux, Zustand or TanStack Query?

The same pattern for all of them: **a real instance, created fresh per test, seeded with state, provided through a custom render**.

- **Redux Toolkit**: a `setupStore(preloadedState)` factory, wrapped in `<Provider store={store}>`. Assert on the UI after user actions; where the store changes from outside (a socket message), dispatch inside `act` and assert on the UI again.
- **Zustand**: stores are usually module singletons, so either export a store factory and provide it through context, or reset the store's state in `beforeEach` (the Zustand docs show a reset-all-stores mock). Otherwise state leaks between tests in the same file.
- **TanStack Query**: a new `QueryClient` per test with retries off, plus MSW for the network. Sharing a client across tests shares its cache, and a cached success hides a broken loading state.

What I do not do is mock `useSelector`, `useStore` or `useQuery`. That tests a component against a fantasy store and skips selectors, which is where many bugs live.

### Q13. What does this render, and why does the test fail?

```tsx
function Price({ amount }: { amount: number }) {
  return <View>£{amount.toFixed(2)}</View>;
}

it('shows the price', async () => {
  await render(<Price amount={3} />);
  expect(screen.getByText('£3.00')).toBeOnTheScreen();
});
```

It does not render: `render` throws `Invariant Violation: Text strings must be rendered within a <Text> component`. React Native requires every string to be inside `<Text>`, and Test Renderer enforces the rule by throwing (in RNTL 14 this check is always on). On a device, versions before 0.89 threw the same error; 0.89 logs it in development and draws nothing in release, so users would see no price. Either way the test is doing its job.

Note also that even with `<Text>£{amount.toFixed(2)}</Text>`, the text is rendered as two children, `"£"` and `"3.00"`. `getByText('£3.00')` still matches, because text queries match the concatenated text content of a `Text` element, including nested `Text`.

### Q14. How do fake timers interact with `userEvent` and `waitFor`?

Both detect Jest fake timers. `userEvent.setup()` uses an `advanceTimers` function so the delays inside `press` (the React Native press timing) and between keystrokes advance fake time instead of waiting; you can override it with the `advanceTimers` option. `waitFor` advances fake time by its `interval` on each attempt rather than waiting in real time.

So a test with `jest.useFakeTimers()` can press, type and wait for a 10-second timeout to show a message without the test taking 10 seconds: `await waitFor(() => expect(...), { timeout: 10_000 })`.

The caveat: anything **you** schedule directly (a `setTimeout` inside the component that updates state) still needs `await act(() => jest.advanceTimersByTime(ms))` if you advance time manually, and timers mixed with promises need the async timer APIs. And always restore real timers in `afterEach`, or the next test's real-time code hangs.

### Q15. How do you test accessibility behaviour with RNTL?

Several layers:

- **Queries**: using `getByRole(..., { name })` and `getByLabelText` throughout means tests fail when roles or labels are missing.
- **Matchers**: `toHaveAccessibleName('Delete message')`, `toBeDisabled()`, `toBeChecked()`, `toBeExpanded()`, `toBeBusy()` and `toHaveAccessibilityValue({ now: 3, max: 5 })` check states that screen readers announce.
- **Hidden elements**: queries skip elements hidden from accessibility by default, so a modal that leaves the background focusable shows up when `getByRole('button', { name: 'Close' })` unexpectedly finds two matches.
- **Actions**: since RNTL 14.1, `user.accessibilityAction` triggers custom accessibility actions (`increment`, `activate`, custom names), so you can test what VoiceOver and TalkBack users can do on a slider or a swipe-to-delete row.

What RNTL cannot test is the real screen reader: focus order on device, announcement timing, `accessibilityLiveRegion` behaviour, dynamic type layout. Those need manual testing with VoiceOver and TalkBack, plus tools such as the Xcode Accessibility Inspector and Android's Accessibility Scanner. Accessibility props themselves are covered in the Accessibility and Localisation topic.

### Q16. What is wrong with mocking child components in a screen test?

Sometimes nothing, often a lot. Mocking `jest.mock('./OrderRow', () => () => null)` makes the screen test faster and isolates it, but:

- It tests a screen that never exists in production; interactions that happen inside the child (pressing a row) cannot be tested.
- The mock drifts from the real component's props without any error.
- It encourages testing structure ("renders three `OrderRow`s") rather than behaviour.

I mock children only when they are expensive or native-heavy and unrelated to the behaviour under test: a map view, a video player, a chart, a third-party ad view. Even then I prefer a mock that renders something queryable (`<View testID="map" />`) over `null`. For my own components I render the real thing: if that is slow, the component is doing too much on render.

### Q17. How do you keep component tests fast and stable in a 2,000-test suite?

- **Fresh state per test** through custom renders; no module-level stores or caches shared across tests.
- **No real time**: fake timers for debounces, toasts and polling; `findBy` instead of sleeps.
- **Network through MSW** with `onUnhandledRequest: 'error'`; no accidental real requests.
- **Fail on console errors** in setup, so `act` warnings and key warnings become failures rather than noise.
- **Small render scope**: render the screen, not the whole app with every provider and navigator, unless the test is about integration.
- **Retries off** in query clients; no library retrying a failure for seconds.
- **Lint**: `eslint-plugin-testing-library` and `eslint-plugin-jest` for un-awaited events, `waitFor` side effects, focused tests.
- **Measure**: track the slowest files and the flake rate in CI, and quarantine flaky tests with an owner and a deadline.

> [!SENIOR]
> Stability is a cultural property. I write the custom render, the MSW handlers and the data builders once, in a shared test-utils package, and make the easy path the correct one. Most flaky React Native component tests I have seen came from each engineer inventing their own setup.

### Q18. When is a component test the wrong tool?

When the behaviour depends on something Test Renderer does not run:

- **Layout and visuals**: overflow, truncation, safe areas, dark mode colours, RTL mirroring. Use visual regression or device checks.
- **Native behaviour**: keyboard avoidance, gestures handled by Gesture Handler on the UI thread, Reanimated worklets beyond what its Jest helpers simulate, native modules, permissions, push notifications.
- **Performance**: renders per interaction can be counted, but frame drops cannot.
- **Cross-screen journeys** with real persistence, deep links from the OS, or app restarts: end-to-end tests.

And on the other side, pure logic does not need a component at all; a plain Jest unit test of the function is faster and clearer. A good component test sits in the middle: it proves that one screen, with its real hooks, store and API client, behaves correctly for a user.

## Problem solving

### Problem 1: Test a search screen with debounce, cancellation and empty state

A `SearchScreen` has a text field labelled "Search products". It waits 300 ms after the last keystroke, then calls `GET /search?q=...` and lists results as buttons named after each product. If the query is shorter than 2 characters it shows nothing; if results are empty it shows "No products found". Write tests with MSW and fake timers that cover the debounce, the empty state, and that only the last query's results are shown when an earlier response arrives late.

#### Solution

```tsx
// src/search/__tests__/SearchScreen.test.tsx
import { http, HttpResponse, delay } from 'msw';
import { screen, userEvent, act } from '@testing-library/react-native';
import { server } from '../../../test/msw/server';
import { API } from '../../../test/msw/handlers';
import { renderWithProviders } from '../../../test/render';
import { SearchScreen } from '../SearchScreen';

const requests: string[] = [];

beforeEach(() => {
  // Fake the app's timers, but keep the Node internals that fetch and MSW rely on.
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  requests.length = 0;
  server.use(
    http.get(`${API}/search`, async ({ request }) => {
      const q = new URL(request.url).searchParams.get('q') ?? '';
      requests.push(q);
      // "te" is slow, so its response would arrive after the one for "tea".
      if (q === 'te') await delay(500);
      if (q === 'zzz') return HttpResponse.json([]);
      return HttpResponse.json([{ id: q, name: `Result for ${q}` }]);
    }),
  );
});

afterEach(() => jest.useRealTimers());

it('sends one request after the user stops typing', async () => {
  const user = userEvent.setup(); // detects fake timers
  await renderWithProviders(<SearchScreen />);

  await user.type(screen.getByLabelText('Search products'), 'tea');
  expect(requests).toEqual([]); // still inside the 300 ms window

  await act(() => jest.advanceTimersByTimeAsync(300));
  expect(await screen.findByRole('button', { name: 'Result for tea' })).toBeOnTheScreen();
  expect(requests).toEqual(['tea']);
});

it('shows the empty state', async () => {
  const user = userEvent.setup();
  await renderWithProviders(<SearchScreen />);

  await user.type(screen.getByLabelText('Search products'), 'zzz');
  await act(() => jest.advanceTimersByTimeAsync(300));

  expect(await screen.findByText('No products found')).toBeOnTheScreen();
});

it('ignores a stale response that arrives after a newer one', async () => {
  const user = userEvent.setup();
  await renderWithProviders(<SearchScreen />);
  const input = screen.getByLabelText('Search products');

  await user.type(input, 'te');
  await act(() => jest.advanceTimersByTimeAsync(300)); // request for "te" starts, slow
  await user.type(input, 'a');
  await act(() => jest.advanceTimersByTimeAsync(300)); // request for "tea" starts, fast

  expect(await screen.findByRole('button', { name: 'Result for tea' })).toBeOnTheScreen();

  await act(() => jest.advanceTimersByTimeAsync(500)); // the "te" response lands now
  expect(screen.queryByRole('button', { name: 'Result for te' })).not.toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Result for tea' })).toBeOnTheScreen();
});
```

What to say: the third test is the valuable one, because race conditions in search are a classic production bug. The screen passes it if it aborts the previous request with an `AbortController`, keys results by query (as TanStack Query does), or ignores responses whose query no longer matches. The test does not care which; it checks what the user sees. Async races are covered in depth in the Async Patterns, Cancellation and Races topic.

### Problem 2: Review and rewrite a brittle test

```tsx
jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [{ id: 1, name: 'Ana' }], isLoading: false }),
}));

it('renders users', () => {
  const tree = render(<UsersScreen />);
  expect(tree.toJSON()).toMatchSnapshot();
  fireEvent.press(tree.UNSAFE_getByType(UserRow));
  expect(mockNavigate).toHaveBeenCalledWith('UserDetails', { id: 1 });
});
```

List the problems and write a better version.

#### Solution

Problems:

1. **Mocking `useQuery`** skips the query key, the fetcher, the API client and the loading and error states; it also breaks every other hook from that package.
2. **No `await`** on `render` and `fireEvent` (required in RNTL 14).
3. **Whole-screen snapshot** that asserts nothing specific and churns on every style change.
4. **`UNSAFE_getByType`** finds a composite by type; it was removed in RNTL 14 and it tests structure, not what a user sees.
5. **Mocked `navigate`** proves a function was called, not that a `UserDetails` route exists or shows the right user.

```tsx
import { screen, userEvent } from '@testing-library/react-native';
import { renderWithProviders } from '../../../test/render';
import { UsersStack } from '../UsersStack';

it('lists users and opens the pressed one', async () => {
  // MSW default handlers return Ana (id 1) and Ben (id 2) for GET /users and /users/:id.
  const user = userEvent.setup();
  await renderWithProviders(<UsersStack />, { withNavigation: true });

  await user.press(await screen.findByRole('button', { name: 'Ana' }));

  // Text that only the details screen renders, for the user with id 1.
  expect(await screen.findByText('Member since 2021')).toBeOnTheScreen();
});
```

### Problem 3: Make a custom button testable and accessible

This component cannot be found with `getByRole('button', { name: 'Add to basket' })`, and its disabled state is invisible to screen readers. Fix the component, then write the test.

```tsx
function IconButton({ icon, onPress, disabled }: { icon: string; onPress: () => void; disabled?: boolean }) {
  return (
    <View style={{ opacity: disabled ? 0.4 : 1 }} onTouchEnd={disabled ? undefined : onPress}>
      <Icon name={icon} />
    </View>
  );
}
```

#### Solution

The `View` is not an accessibility element, has no role, no label and no disabled state, and `onTouchEnd` bypasses React Native's press handling (no press feedback, no cancel when the finger slides off).

```tsx
import { Pressable } from 'react-native';
import { Icon } from '@/ui/Icon';

type Props = {
  icon: string;
  label: string; // required: an icon alone has no accessible name
  onPress: () => void;
  disabled?: boolean;
};

export function IconButton({ icon, label, onPress, disabled = false }: Props) {
  return (
    <Pressable
      role="button"
      aria-label={label}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => ({ opacity: disabled ? 0.4 : pressed ? 0.7 : 1 })}
    >
      <Icon name={icon} />
    </Pressable>
  );
}
```

```tsx
import { render, screen, userEvent } from '@testing-library/react-native';
import { IconButton } from '../IconButton';

it('is announced as a button with its label and can be pressed', async () => {
  const user = userEvent.setup();
  const onPress = jest.fn();
  await render(<IconButton icon="basket" label="Add to basket" onPress={onPress} />);

  const button = screen.getByRole('button', { name: 'Add to basket' });
  await user.press(button);
  expect(onPress).toHaveBeenCalledTimes(1);
});

it('reports and honours the disabled state', async () => {
  const user = userEvent.setup();
  const onPress = jest.fn();
  await render(<IconButton icon="basket" label="Add to basket" onPress={onPress} disabled />);

  const button = screen.getByRole('button', { name: 'Add to basket' });
  expect(button).toBeDisabled();
  await user.press(button);
  expect(onPress).not.toHaveBeenCalled();
});
```

Making `label` a required prop means TypeScript, not a reviewer, enforces accessible icon buttons across the codebase.

## Recap

- RNTL 14 renders with **Test Renderer** in Jest: host elements only, mocked React Native, no layout and no native code. It needs React 19 and React Native 0.78+.
- `render`, `renderHook`, `fireEvent`, `act` and every `userEvent` call are **async**: always `await` them.
- Query priority: **role with name**, label, placeholder, text, display value, then `testID`. Role and label queries double as accessibility checks.
- `getBy` must exist, `queryBy` for absence only, `findBy` for async appearance; avoid side effects inside `waitFor`.
- Prefer **`userEvent`** (realistic event sequences, respects disabled and editable state); use `fireEvent` for events it does not model.
- Build one **custom render** with fresh providers (query client with retries off, store, theme, navigation) per test.
- Mock the network with **MSW** at the network layer and fail on unhandled requests; MSW needs extra Jest setup under the React Native preset, and ESM-only MSW 3 more than 2.x, which many teams pin.
- Test navigation with **real navigators**; use `expo-router/testing-library` for Expo Router.
- Use real, seeded stores for Redux, Zustand and TanStack Query; never mock their hooks.
- Layout, gestures, native modules, visuals and performance are outside RNTL's reach: cover them with end-to-end and visual tests.
