---
title: React Native Live Coding Exercises
summary: Nine timed React Native live-coding exercises with the prompt as an interviewer gives it, clarifying questions, a minute-by-minute plan, a complete TypeScript solution and what interviewers score, from a searchable paginated list and an image grid to a chat screen, an offline todo app and a bottom-sheet filter.
level: senior
tags: [react-native, live-coding, typescript, flatlist, flashlist, hooks, forms, offline, testing, interview]
checked: 2026-12-23
---

## Overview

A React Native live-coding round gives you 45 to 60 minutes to build a small, realistic screen: a list that searches an API, a grid of images, a chat, a form, a timer. You usually work in an Expo Snack, a prepared repository, or a blank `create-expo-app` project, sharing your screen. The interviewer is not checking whether you remember every `FlatList` prop. They are checking whether the code would survive production: state modelled explicitly, async work cancelled when it becomes irrelevant, stale responses ignored, lists virtualised with stable keys, the keyboard handled, the UI honest about loading, empty and error states, and the logic testable.

Each exercise below has the prompt as an interviewer would say it, the clarifying questions worth asking (with the answers you will usually get), a timed plan, a complete solution, what the interviewer scores, and the mistakes candidates make. The solutions are written to be typeable in the time: one or two files, small types, and only the libraries a typical Expo project already has.

All code targets strict TypeScript, React 19 and React Native 0.89 with the New Architecture (the only architecture since 0.82). Where a library is used, it is the common choice in December 2026: `@shopify/flash-list` v2, `expo-image`, `react-native-safe-area-context`, `react-native-keyboard-controller`, `@react-native-async-storage/async-storage` and `@react-native-community/netinfo`. Tests use Jest with `@react-native/jest-preset` and React Native Testing Library 14, where `render`, `fireEvent` and `act` return promises and are awaited.

> [!NOTE]
> **Coming from Flutter or iOS:** the shape of a good answer is the same as in a SwiftUI or Flutter round: state enum first, a service behind an interface, a fake for the happy path, then cancellation and edge cases. What changes is the vocabulary. The view model is usually a custom hook, `FlatList` plays the role of `ListView.builder` or `List`, effects with cleanups replace `.task` and `dispose`, and there is no main-actor checker to catch you: you guard stale async results yourself.

## How live-coding rounds are run

Most companies use one of four formats.

| Format | What you get | What to prioritise |
| --- | --- | --- |
| Blank project | A brief and a new Expo app or Snack | A working feature first, then structure and a test |
| Starter repository | Types, a fake API and an empty screen | Read the code for two minutes and follow its conventions |
| Take-home walkthrough | Your own take-home, extended live | Know every line; expect "now add offline support" |
| Bug hunt or review | A working but flawed screen | Name each bug, its symptom and the fix before typing |

A strong round has the same shape whatever the format:

1. **Clarify for 3 to 5 minutes.** States (loading, empty, error), platforms, whether packages are allowed, whether tests are expected, what "done" means.
2. **Model state and the API first.** Write the types, the status union and the service interface. Say it out loud: "the screen has four states".
3. **Build the happy path end to end** with a fake API that resolves after a delay. A rough working feature beats a perfect half-feature.
4. **Close the gaps:** cancellation, stale results, double taps, `onEndReached` firing twice, keyboard, accessibility labels.
5. **Test or describe tests.** One React Native Testing Library test of the race you fixed is worth more than another style tweak.

```mermaid
flowchart LR
  A["Clarify scope and states"] --> B["Types, status union, API interface"]
  B --> C["Happy path with a fake API"]
  C --> D["Loading, empty, error"]
  D --> E["Races, cancellation, double taps"]
  E --> F["Test or test plan"]
```

> [!SENIOR]
> Narrate decisions, not keystrokes. "I am putting the fetching in a hook, not the component, so I can test it with `renderHook`" tells the interviewer more than ten minutes of silent typing. Say what you are leaving out and why: "with more time I would move this to TanStack Query, add a schema for the response and test the keyboard behaviour on a small Android device".

## How it works under the hood

Six mechanisms carry most of these solutions, and interviewers probe them with follow-up questions.

**Rendering is a function of state.** A state update schedules a re-render of that component and its children; React diffs the new element tree against the old one and Fabric applies only the differences to native views. Keeping state minimal, deriving everything else during render, and passing stable props to memoised rows is what keeps a screen fast.

**Lists are virtualised windows.** `FlatList` renders only the items near the viewport (controlled by `windowSize`, measured in screens) and unmounts the rest, so each row must be cheap and keyed by a stable id. `FlashList` v2 goes further and recycles row components: a row scrolled off screen is reused for a new item with new props, so per-row local state must be reset or keyed. `onEndReached` fires when the end comes within `onEndReachedThreshold` screens, and it fires again whenever the content height changes there, even when only a footer spinner appears.

**Effects own lifetimes.** An effect starts work after a commit; its cleanup stops it before the effect runs again or when the component unmounts. A debounce is an effect whose cleanup clears the previous timer. A request is an effect whose cleanup aborts it. In development, Strict Mode runs every effect, its cleanup and the effect again, so asymmetric code shows up immediately.

**Async results can arrive late.** `fetch` with an `AbortController` stops the network work, but a response may already be on its way. After every `await`, check that the work is still current (`signal.aborted`, a generation counter or a request key) before writing state. This is the single most common bug interviewers look for.

**The app can be backgrounded at any moment.** JavaScript timers do not run reliably while the app is in the background on either platform. Anything time-based is computed from a stored timestamp, and `AppState` tells you when the app returns. Since React Native 0.89 there is also a `useAppState()` hook for rendering based on the current state.

**The keyboard is your problem.** Neither platform moves your content out of the way for you. `react-native-keyboard-controller` (the usual choice, now that the core `InputAccessoryView` is deprecated since 0.88) gives consistent `KeyboardAvoidingView`, `KeyboardAwareScrollView` and sticky views on both platforms, including Android's edge-to-edge layouts. It needs a `KeyboardProvider` at the root of the app.

```mermaid
sequenceDiagram
  participant U as User
  participant C as Component
  participant H as Hook
  participant A as API
  U->>C: types a query
  C->>H: new query value
  H->>H: clear old timer and start a new one
  H->>A: request with an abort signal
  U->>C: types again
  H->>A: abort the previous request
  A-->>H: late response for the old query
  H->>H: signal aborted so ignore it
  A-->>H: response for the latest query
  H-->>C: state update and re-render
```

## Pitfalls and interview traps

> [!TRAP]
> **Rendering a long list with `ScrollView` and `map`.** It renders every row up front, so memory and startup grow with the data. Use `FlatList` or `FlashList`, and say why.

> [!TRAP]
> **Index keys.** `key={index}` breaks identity when items are inserted at the top (a chat, a feed refresh): rows keep the wrong state and images flash. Without a `keyExtractor`, `FlatList` uses `item.key`, then `item.id`, then silently falls back to the index. Key by a stable id from the data.

> [!TRAP]
> **`{count && <Text>...</Text>}` with a number.** When `count` is `0` or `NaN`, React renders the raw number outside a `<Text>`: "Text strings must be rendered within a `<Text>` component". React Native 0.89 logs that error in development and draws nothing, while older versions crashed and component tests still throw. An empty string renders nothing and is harmless. Use a boolean condition: `{count > 0 ? <Text /> : null}`.

> [!TRAP]
> **`onEndReached` loading the same page twice.** It fires again when the content height changes near the end (a short page, a footer spinner) and when the user scrolls away and back. A status check from state is not enough because two events can arrive before the re-render. Guard with a ref that flips synchronously.

> [!TRAP]
> **Counting timer ticks.** `setInterval(() => setSeconds(s => s - 1), 1000)` drifts and stops in the background. Store the deadline and compute the remaining time from the clock on every tick.

> [!WARNING]
> Every subscription, timer, socket and request needs an owner that ends it. Interviewers often ask "what happens if the user leaves this screen while the request is in flight?" Have an answer for every piece of async work you start.

## Interview questions

### Q1. How do you use the first five minutes of a live-coding round?

I clarify scope and states before writing code. I ask whether it is Expo or bare and which packages are allowed, whether there is a real API or I should fake one, which states matter (loading, empty, error, end of list), whether tests are expected, and what "done" looks like in their eyes. Then I state my plan in two sentences: "I will define the types and an API interface with a fake, a hook that owns the state as a discriminated union, then the screen with a `FlatList`. If there is time I will add a test for the search race." Writing the types first gives the interviewer a skeleton to follow, and it surfaces misunderstandings while they are cheap.

### Q2. `FlatList` or `FlashList` in a live round?

`FlatList` is built in, needs no install, and is fine for a few hundred rows if rows are memoised and keyed by id, so it is my default when the environment is a Snack or I am unsure what is installed. `FlashList` v2 recycles row components instead of mounting new ones, which gives smoother scrolling for long, complex lists and grids, and in v2 it no longer needs `estimatedItemSize`. If the project already has it, I use it for grids and feeds and mention the recycling consequence: local state in a row survives into the next item unless I reset it, and images need a recycling key so the old picture does not flash. Saying why you chose matters more than the choice.

### Q3. Where does data fetching live in a live-coding solution?

In a custom hook that takes the API as a parameter, not inline in the component and not in a global. The component stays a thin rendering of state and calls intents like `loadMore` and `refresh`; the hook owns the state machine, cancellation and guards; the API sits behind a small interface so the fake and the real implementation are interchangeable. That split is what lets me test the race with `renderHook` and a fake API, and it is the same layering I would use in production, where the hook would probably become a TanStack Query call.

### Q4. How do you model a screen's state?

As a discriminated union or a reducer with an explicit `status`, not as independent booleans. `isLoading`, `isError` and `data` as three fields allow impossible combinations, such as loading with an error, and every render must defend against them. A `status` of `'loading' | 'ready' | 'error'`, with data only on the states that have it, makes the render a `switch` and lets TypeScript prove I handled every case. For lists I keep a few extra statuses that change the UI differently: first load (full-screen spinner), loading more (footer spinner), refreshing (pull indicator) and error with existing items (inline retry, keep the list).

### Q5. How do you prevent stale search results from appearing?

Three layers. I debounce the query, so typing "london" sends one request instead of six. Each new request aborts the previous one with an `AbortController`, which saves bandwidth. And after every `await` I check that this request is still the current one before writing state, because a response can already be in flight when I abort. I also store which query the results belong to, so "load more" asks for the next page of the query on screen, not of whatever is in the text box right now. In the interview I demonstrate it with a fake API whose responses I resolve in the wrong order.

### Q6. How do you stop `onEndReached` from loading the same page twice?

`onEndReached` fires once per content height, so it fires again near the same end of the list whenever that height changes (a footer spinner appears, a short page lands) and when the user scrolls away and back. So I guard `loadMore` with a ref, `inFlight.current`, set synchronously before the request starts and cleared when it settles, plus checks that there is a next cursor and that the list is not in an error state (otherwise the error footer itself fires the event again and a failure becomes a request loop). State alone is not enough because two calls in the same frame both read the old status before the re-render. I also de-duplicate items by id when appending, because offset-based APIs can return the same row twice when data shifts.

### Q7. How do you keep a list fast in a timed round?

The few things that matter most: virtualise with `FlatList` or `FlashList`; key by a stable id with a module-level `keyExtractor`; make rows `memo` components with primitive or stable props; define `renderItem` once (outside the component or with `useCallback`) and pass row callbacks that take an id instead of closing over the item; size images to the cell and use a caching image component such as `expo-image`; avoid anonymous objects in row styles by using `StyleSheet.create`. If rows have a fixed height, `getItemLayout` on `FlatList` skips measurement. With the React Compiler enabled much of the memoisation is automatic, but stable keys and cheap rows are still on me.

### Q8. How do you handle the keyboard on both platforms?

I wrap the app in `KeyboardProvider` from `react-native-keyboard-controller` and use its `KeyboardAvoidingView` for screens with a composer at the bottom (a chat) and `KeyboardAwareScrollView` for forms, which scrolls the focused input into view. The library behaves the same on iOS and Android, including Android's edge-to-edge mode, which the built-in `KeyboardAvoidingView` handles inconsistently. Around it I set `keyboardShouldPersistTaps="handled"` on scroll views so a tap on a button works while the keyboard is up, `keyboardDismissMode="on-drag"` on lists, `returnKeyType` with `submitBehavior` and refs to move focus between fields, and I make sure the submit button is reachable without dismissing the keyboard.

### Q9. Why do you compute a countdown from a deadline instead of counting ticks?

Because ticks are not time. `setInterval(fn, 1000)` fires late whenever the JS thread is busy, so a counted countdown drifts by seconds over a few minutes, and timers are suspended in the background, so a countdown that counted ticks would be wrong after the user switches apps. Storing `endsAt` and computing `endsAt - Date.now()` on each tick is always right, whatever the tick rate. The tick only decides how often the screen updates. I also tick immediately when the app returns to the foreground, and for an alert at the end while the app is in the background I schedule a local notification, because no JS runs then.

### Q10. How do you build an offline-first feature in 45 minutes?

I keep it to the essentials and name the rest. Local state is the source of truth for the UI, persisted to storage after each change; every change is also appended to an outbox of operations; a sync loop sends the outbox in order when the device is online, removes each operation after the server confirms it, and stops at the first failure to retry later. I coalesce waiting operations per record so only the latest change is sent, I create ids on the client so records exist before the server sees them, and I show "3 changes waiting to sync" so the user trusts it. Then I name what I skipped: conflict resolution beyond last-write-wins, pulling remote changes, background sync and storage migrations.

### Q11. What do you test in a live round, and how?

The behaviour I fixed, not the styling. I use React Native Testing Library: render the screen with a fake API, interact the way a user would with `fireEvent.changeText` and `fireEvent.press`, and assert on what is visible, using queries by role, label or text rather than test ids. For timers I use Jest fake timers and advance time inside `act`. For races I return deferred promises from the fake API and resolve them out of order. In version 14 these calls are async, so every `render`, `fireEvent` and `act` is awaited. If there is no time to write the test, I describe the two tests I would write first and why.

### Q12. Expo or the Community CLI when the interviewer lets you choose?

Expo, and I say why: `create-expo-app` gives a working TypeScript project in a minute, Expo Go or a Snack runs it with no native build, and the libraries I am likely to need (`expo-image`, safe area context, AsyncStorage, NetInfo) are already compatible. Expo is also what the React Native team recommends for new apps. I would choose a bare Community CLI project only if the exercise is about writing native code or the company's codebase is bare, and even then Expo Modules and config plugins cover most native needs.

### Q13. How much accessibility do you add in a timed round?

The basics, as I go, because they are cheap and interviewers notice. Pressables get `role="button"` and an `accessibilityLabel` when they only contain an icon; toggles and chips get `role="checkbox"` or `role="switch"` with `aria-checked`; error text gets `role="alert"`, and because the role alone does not announce anything in React Native, `aria-live="polite"` on Android and an announcement on iOS; touch targets are at least 44 points (48 on Android), with `hitSlop` if needed; text uses the system font scaling (I do not disable `allowFontScaling`). For a timer I use `role="timer"` and announce the end with `AccessibilityInfo.announceForAccessibility`, rather than announcing every second.

### Q14. What do you do when Metro or the build breaks mid-round?

I stay calm and narrate. Most breakages in a live round are a red screen from a typo, a stale Metro cache after installing a package, or a native module that needs a rebuild. I read the error out loud, fix the obvious cause, and if it is environmental I restart Metro with a cache reset (`npx expo start --clear`). If a package needs a native rebuild that Expo Go cannot do, I tell the interviewer and either switch to a pure JavaScript approach or continue writing code they can read while the build runs. Interviewers care far more about how you debug than about the break itself.

### Q15. What do you do when you are running out of time?

I stop adding features and make what exists correct and readable. I make sure the happy path works end to end, then spend the last minutes telling the interviewer what is missing and how I would add it: "the error state for load-more is missing; I would add a footer retry row driven by the same status". A clear, working subset with a spoken plan scores better than a broader feature that crashes. I also leave a minute for questions, because that is where the senior conversation often happens.

### Q16. What do senior candidates do differently in live coding?

They make the invisible parts visible. They model state as a union before writing UI, they put cancellation and stale-result guards in from the start rather than after a bug appears, and they explain trade-offs as they make them: debounce delay versus responsiveness, `FlatList` versus `FlashList`, optimistic updates versus confirmed state. They keep the code testable by injecting the API, and they connect the exercise to production: what TanStack Query would replace, what they would measure, how they would roll it out. And they listen: when the interviewer hints, they take the hint quickly instead of defending their first idea.

### Q17. How do you handle a requirement change in the middle of the round?

I welcome it, because it is usually deliberate: the interviewer wants to see whether the design bends or breaks. I restate the new requirement, say where it fits in the existing structure ("the sort option belongs in the filter state, and the hook's request key includes it, so changing sort cancels and refetches"), and make the smallest change that keeps the state model honest. If it conflicts with something I built, I say what I would refactor with more time and do the minimal version now. Showing that a good state model absorbs change is the point.

### Q18. Should you use libraries such as TanStack Query or react-hook-form in the round?

Ask first. Some interviewers want to see the mechanics, so they forbid libraries; others want to see production judgement and are happy for you to use what a real team would. If allowed, using TanStack Query for a paginated list or `react-hook-form` with a schema for a form is a strong signal, as long as I can explain what the library does for me (cache keys, deduplication, refetch on focus, controlled versus uncontrolled inputs). If not allowed, I write the hand-rolled version and mention which library I would use in production and why.

## Problem solving

The exercises are ordered roughly by how often they are asked. Each one is self-contained; where an idea repeats (pagination guards, stale-result checks), the explanation is in the first exercise that uses it.

### Problem 1: Searchable, paginated list backed by an API

**The prompt:** "Build a people directory. There is a search box at the top and a list of people underneath, loaded from `GET /users?q=&cursor=&limit=20`, which returns `{ users, nextCursor }`. Load more as the user scrolls. Show loading, empty and error states. Typing should feel instant but should not hammer the API."

**Clarifying questions**

- Is the search done by the server or on the client? (Server, with a cursor.)
- Debounce delay? (Your choice; 300 ms is typical.)
- Should results for an empty query show everyone? (Yes.)
- What should happen to the current results while a new search loads? (Your choice; say it.)
- Can I use FlashList or TanStack Query? (Usually "start without".)

**Timed plan (45 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify; write `User`, `UsersPage`, `UsersApi` and a fake |
| 5 to 15 | Reducer with statuses, `useUserSearch` hook with debounce |
| 15 to 25 | Screen with `TextInput`, `FlatList`, row, empty and footer states |
| 25 to 33 | Abort and stale-result guards, `loadMore` guard, de-duplication |
| 33 to 42 | Test: latest query wins |
| 42 to 45 | Follow-ups: caching, TanStack Query, highlighting matches |

**What interviewers look for**

- A debounce implemented as an effect with a cleanup, not a library call buried in a handler.
- Abort plus a guard before every state write; results tagged with the query they belong to.
- A `loadMore` guarded by a ref and by the status; de-duplication by id.
- `FlatList` with a stable `keyExtractor`, a memoised row, and distinct first-load, load-more and error UIs.
- `keyboardShouldPersistTaps` and `keyboardDismissMode` on the list.

#### Solution

```tsx
import { memo, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItem,
} from 'react-native';

// ---------- Types and API ----------
export type User = { id: string; name: string; email: string };
export type UsersPage = { users: User[]; nextCursor: string | null };

export interface UsersApi {
  search(query: string, cursor: string | null, signal: AbortSignal): Promise<UsersPage>;
}

export function createUsersApi(baseUrl: string): UsersApi {
  return {
    async search(query, cursor, signal) {
      let url = `${baseUrl}/users?limit=20&q=${encodeURIComponent(query)}`;
      if (cursor !== null) url += `&cursor=${encodeURIComponent(cursor)}`;
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`Request failed with status ${response.status}`);
      return (await response.json()) as UsersPage; // validate with a schema in production
    },
  };
}

// ---------- State ----------
type Status = 'loading' | 'loadingMore' | 'loaded' | 'error';
type SearchState = {
  forQuery: string; // the query these results belong to
  items: User[];
  nextCursor: string | null;
  status: Status;
  error: string | null;
};
type SearchAction =
  | { type: 'startFirst'; query: string }
  | { type: 'startMore' }
  | { type: 'success'; page: UsersPage; append: boolean }
  | { type: 'failure'; message: string };

function searchReducer(state: SearchState, action: SearchAction): SearchState {
  switch (action.type) {
    case 'startFirst':
      return { forQuery: action.query, items: [], nextCursor: null, status: 'loading', error: null };
    case 'startMore':
      return { ...state, status: 'loadingMore', error: null };
    case 'success': {
      const base = action.append ? state.items : [];
      const seen = new Set(base.map((u) => u.id));
      const fresh = action.page.users.filter((u) => !seen.has(u.id)); // pages can overlap
      return { ...state, items: [...base, ...fresh], nextCursor: action.page.nextCursor, status: 'loaded' };
    }
    case 'failure':
      return { ...state, status: 'error', error: action.message };
  }
}

const initialState: SearchState = { forQuery: '', items: [], nextCursor: null, status: 'loading', error: null };

// ---------- Hook ----------
export function useUserSearch(api: UsersApi, query: string, debounceMs = 300) {
  const [state, dispatch] = useReducer(searchReducer, initialState);
  const controller = useRef<AbortController | null>(null);
  const inFlight = useRef(false);

  const load = useCallback(
    async (q: string, cursor: string | null) => {
      controller.current?.abort(); // whatever was running is now stale
      const mine = new AbortController();
      controller.current = mine;
      inFlight.current = true;
      dispatch(cursor === null ? { type: 'startFirst', query: q } : { type: 'startMore' });
      try {
        const page = await api.search(q, cursor, mine.signal);
        if (!mine.signal.aborted) dispatch({ type: 'success', page, append: cursor !== null });
      } catch (e) {
        if (!mine.signal.aborted) {
          dispatch({ type: 'failure', message: e instanceof Error ? e.message : 'Something went wrong' });
        }
      } finally {
        if (controller.current === mine) inFlight.current = false;
      }
    },
    [api],
  );

  // Debounce: every keystroke clears the previous timer. Trimming means "ann " does not refetch.
  const trimmed = query.trim();
  useEffect(() => {
    const timer = setTimeout(() => void load(trimmed, null), debounceMs);
    return () => clearTimeout(timer);
  }, [trimmed, debounceMs, load]);

  // Abort whatever is running when the screen goes away.
  useEffect(() => () => controller.current?.abort(), []);

  const loadMore = useCallback(() => {
    if (inFlight.current || state.status !== 'loaded' || state.nextCursor === null) return;
    void load(state.forQuery, state.nextCursor); // the next page of the results on screen
  }, [load, state.status, state.nextCursor, state.forQuery]);

  const retry = useCallback(() => {
    const cursor = state.items.length === 0 ? null : state.nextCursor;
    void load(state.forQuery, cursor);
  }, [load, state.items.length, state.nextCursor, state.forQuery]);

  return { ...state, loadMore, retry };
}

// ---------- UI ----------
const keyExtractor = (u: User) => u.id;

const UserRow = memo(function UserRow({ user }: { user: User }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={`${user.name}, ${user.email}`}>
      <Text style={styles.name}>{user.name}</Text>
      <Text style={styles.email}>{user.email}</Text>
    </View>
  );
});

const renderUser: ListRenderItem<User> = ({ item }) => <UserRow user={item} />;

function RetryRow({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View style={styles.retry}>
      <Text role="alert">{message}</Text>
      <Pressable role="button" onPress={onRetry} hitSlop={8}>
        <Text style={styles.link}>Try again</Text>
      </Pressable>
    </View>
  );
}

export function UserSearchScreen({ api }: { api: UsersApi }) {
  const [query, setQuery] = useState('');
  const search = useUserSearch(api, query);

  let empty: React.ReactElement;
  if (search.status === 'loading') empty = <ActivityIndicator style={styles.center} accessibilityLabel="Loading" />;
  else if (search.status === 'error') empty = <RetryRow message={search.error ?? 'Something went wrong'} onRetry={search.retry} />;
  else empty = <Text style={styles.center}>No people match "{search.forQuery}"</Text>;

  let footer: React.ReactElement | undefined;
  if (search.status === 'loadingMore') footer = <ActivityIndicator style={styles.footer} />;
  else if (search.status === 'error' && search.items.length > 0) {
    footer = <RetryRow message="Could not load more people" onRetry={search.retry} />;
  }

  return (
    <View style={styles.screen}>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Search people"
        accessibilityLabel="Search people"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        clearButtonMode="while-editing"
        style={styles.search}
      />
      <FlatList
        data={search.items}
        keyExtractor={keyExtractor}
        renderItem={renderUser}
        onEndReached={search.loadMore}
        onEndReachedThreshold={0.5}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  search: { margin: 12, padding: 12, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  row: { paddingHorizontal: 16, paddingVertical: 12 },
  name: { fontSize: 16, fontWeight: '600' },
  email: { fontSize: 14, opacity: 0.7 },
  center: { marginTop: 48, alignSelf: 'center' },
  footer: { marginVertical: 16 },
  retry: { padding: 16, alignItems: 'center', gap: 8 },
  link: { fontWeight: '600' },
});
```

A test that proves the latest query wins:

```tsx
import { act, fireEvent, render, screen } from '@testing-library/react-native';

test('a slow response for an old query never replaces the latest results', async () => {
  jest.useFakeTimers();
  const pending: Record<string, (page: UsersPage) => void> = {};
  const api: UsersApi = {
    search: (q) =>
      new Promise((resolve) => {
        pending[q] = resolve; // ignores the abort: a response may already be on its way
      }),
  };

  await render(<UserSearchScreen api={api} />);
  const input = screen.getByLabelText('Search people');
  await fireEvent.changeText(input, 'an');
  await act(async () => jest.advanceTimersByTime(300));
  await fireEvent.changeText(input, 'ann');
  await act(async () => jest.advanceTimersByTime(300));

  await act(async () => pending.ann({ users: [{ id: '2', name: 'Ann', email: 'ann@example.com' }], nextCursor: null }));
  await act(async () => pending.an({ users: [{ id: '1', name: 'Dan', email: 'dan@example.com' }], nextCursor: null }));

  expect(screen.getByText('Ann')).toBeTruthy();
  expect(screen.queryByText('Dan')).toBeNull();
  jest.useRealTimers();
});
```

#### Common mistakes and follow-ups

- **Debouncing in the `onChangeText` handler with a module-level timer.** It is shared by every instance of the screen and never cleared on unmount.
- **Using the text box value for load-more.** During the debounce window the box holds the new query but the list shows the old one; the next page must belong to `forQuery`.
- **No guard after `await`.** Aborting is not enough; the reducer must not see a response that was already in flight.
- **Follow-ups to expect:** cache the first page per query so backspacing is instant (a `Map` in a ref, or TanStack Query's `useInfiniteQuery` keyed by `['users', query]`); highlight the matched part of each name; show recent searches when the box is empty; keep the previous results visible and dimmed instead of clearing them.

### Problem 2: Responsive photo grid with a full-screen viewer

**The prompt:** "Show a grid of photos from `GET /photos?cursor=`. Three columns on a phone, more on a tablet. Tapping a photo opens it full screen. Scrolling should stay smooth with thousands of photos, and images should not flicker or show the wrong picture."

**Clarifying questions**

- Does the API return different image sizes? (Yes: `urls.small`, `urls.regular`.)
- Square cells or the original aspect ratio? (Square for the grid; original in the viewer.)
- Rotation and tablets? (Yes, adapt the column count.)
- Is `expo-image` or FlashList available? (Usually yes in an Expo project.)

**Timed plan (45 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify; `Photo` type and `PhotosApi` |
| 5 to 12 | Column count from `useWindowDimensions` |
| 12 to 25 | FlashList grid, memoised cell with `expo-image` and a recycling key |
| 25 to 32 | Pagination with a guard, prefetch of the next page |
| 32 to 40 | Full-screen viewer in a `Modal`, thumbnail as placeholder |
| 40 to 45 | Follow-ups: pinch to zoom, shared element transition, memory |

**What interviewers look for**

- Thumbnails sized for the cell, never the full-resolution URL in the grid.
- A caching image component with a placeholder and a recycling key, because FlashList reuses cells.
- Column count derived from the window width, with the list keyed by it so a rotation re-lays out cleanly.
- A guarded `loadMore` and stable callbacks so cells do not re-render on every page.
- A viewer that shows the cached thumbnail instantly while the large image loads.

#### Solution

```tsx
import { FlashList, type ListRenderItem } from '@shopify/flash-list';
import { Image } from 'expo-image';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type Photo = {
  id: string;
  author: string;
  blurhash: string | null;
  width: number;
  height: number;
  urls: { small: string; regular: string };
};
export interface PhotosApi {
  page(cursor: string | null, signal: AbortSignal): Promise<{ photos: Photo[]; nextCursor: string | null }>;
}

// ---------- Pagination (same guards as Problem 1, without search) ----------
function usePhotoPages(api: PhotosApi) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [status, setStatus] = useState<'loading' | 'idle' | 'error'>('loading');
  const cursor = useRef<string | null>(null);
  const done = useRef(false);
  const inFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);

  const loadMore = useCallback(async () => {
    if (inFlight.current || done.current) return;
    inFlight.current = true;
    const mine = new AbortController();
    controller.current = mine;
    setStatus('loading');
    try {
      const page = await api.page(cursor.current, mine.signal);
      if (mine.signal.aborted) return;
      cursor.current = page.nextCursor;
      done.current = page.nextCursor === null;
      setPhotos((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        return [...prev, ...page.photos.filter((p) => !seen.has(p.id))];
      });
      setStatus('idle');
      // Warm the cache for the next screenful while the user is still looking at this one.
      void Image.prefetch(page.photos.slice(0, 12).map((p) => p.urls.small));
    } catch {
      if (!mine.signal.aborted) setStatus('error');
    } finally {
      if (controller.current === mine) inFlight.current = false; // an aborted run must not unlock a newer one
    }
  }, [api]);

  useEffect(() => {
    void loadMore();
    return () => {
      controller.current?.abort();
      inFlight.current = false; // Strict Mode remount must be able to start again
    };
  }, [loadMore]);

  return { photos, status, loadMore };
}

// ---------- Grid ----------
function columnsFor(width: number) {
  if (width >= 1000) return 6;
  if (width >= 700) return 4;
  return 3;
}

const PhotoCell = memo(function PhotoCell({ photo, onOpen }: { photo: Photo; onOpen: (p: Photo) => void }) {
  return (
    <Pressable
      role="button"
      accessibilityLabel={`Photo by ${photo.author}`}
      onPress={() => onOpen(photo)}
      style={styles.cell}
    >
      <Image
        source={{ uri: photo.urls.small }}
        placeholder={photo.blurhash ? { blurhash: photo.blurhash } : undefined}
        recyclingKey={photo.id} // FlashList reuses this view: clear the old image immediately
        contentFit="cover"
        transition={150}
        style={styles.fill}
      />
    </Pressable>
  );
});

export function PhotoGridScreen({ api }: { api: PhotosApi }) {
  const { width } = useWindowDimensions();
  const columns = columnsFor(width);
  const { photos, status, loadMore } = usePhotoPages(api);
  const [selected, setSelected] = useState<Photo | null>(null);

  const open = useCallback((p: Photo) => setSelected(p), []);
  const renderItem = useCallback<ListRenderItem<Photo>>(
    ({ item }) => <PhotoCell photo={item} onOpen={open} />,
    [open],
  );

  return (
    <View style={styles.screen}>
      <FlashList
        key={columns} // a different column count is a different layout: remount cleanly
        data={photos}
        numColumns={columns}
        keyExtractor={(p) => p.id}
        renderItem={renderItem}
        onEndReached={() => {
          // The error footer changes the content height, which can fire this again: retry only on a tap.
          if (status !== 'error') void loadMore();
        }}
        onEndReachedThreshold={0.8}
        ListFooterComponent={
          status === 'loading' ? (
            <ActivityIndicator style={styles.footer} />
          ) : status === 'error' ? (
            <Pressable role="button" onPress={loadMore} style={styles.footer}>
              <Text>Could not load photos. Tap to retry.</Text>
            </Pressable>
          ) : undefined
        }
      />
      <PhotoViewer photo={selected} onClose={() => setSelected(null)} />
    </View>
  );
}

// ---------- Viewer ----------
function PhotoViewer({ photo, onClose }: { photo: Photo | null; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={photo !== null} animationType="fade" onRequestClose={onClose} transparent={false}>
      <View style={styles.viewer}>
        {photo ? (
          <Image
            source={{ uri: photo.urls.regular }}
            placeholder={{ uri: photo.urls.small }} // already cached: shows instantly
            contentFit="contain"
            style={styles.fill}
            accessibilityLabel={`Photo by ${photo.author}`}
          />
        ) : null}
        <Pressable
          role="button"
          accessibilityLabel="Close photo"
          onPress={onClose}
          hitSlop={12}
          style={[styles.close, { top: insets.top + 8 }]}
        >
          <Text style={styles.closeText}>Close</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  cell: { flex: 1, aspectRatio: 1, padding: 1 }, // numColumns gives equal widths; aspectRatio makes squares
  fill: { flex: 1 },
  footer: { padding: 24, alignItems: 'center' },
  viewer: { flex: 1, backgroundColor: 'black' },
  close: { position: 'absolute', right: 16, padding: 8 },
  closeText: { color: 'white', fontSize: 16, fontWeight: '600' },
});
```

#### Common mistakes and follow-ups

- **Loading `urls.regular` or the original into a 120-point cell.** Decoding a 4000-pixel image per cell exhausts memory on Android. Request the size you display, and let `expo-image` downsample.
- **Forgetting recycling.** With FlashList, a cell that showed photo 3 is reused for photo 40; without `recyclingKey` (or a `key`), the old image stays visible until the new one loads. Any `useState` inside a recycled cell also carries over; reset it with `useRecyclingState` from FlashList or by keying.
- **Computing cell sizes by hand and getting the gaps wrong.** Let `numColumns` divide the width and use padding inside the cell.
- **Follow-ups to expect:** pinch to zoom in the viewer with Gesture Handler and Reanimated; a shared element transition from the cell; swiping between photos with a horizontal paged list; a masonry layout with FlashList's `masonry` prop using each photo's aspect ratio; what happens to memory with 5,000 photos (virtualisation plus the image cache's memory limit).

### Problem 3: Chat screen with optimistic sending

**The prompt:** "Build a one-to-one chat screen. Show the conversation with the newest message at the bottom, load older messages when scrolling up, show incoming messages live through `api.subscribe`, and let me send messages. A message should appear immediately when sent and show if it failed, with a way to retry."

**Clarifying questions**

- How are messages identified? (Server `id`; the send call accepts a client id for idempotency.)
- Does the server echo my own messages through the subscription? (Assume yes, possibly before the send call resolves.)
- Text only? (Yes; attachments are a follow-up.)
- Do we need read receipts or typing indicators? (Not now.)

**Timed plan (50 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify; `ServerMessage`, `ChatMessage` with status, `ChatApi` |
| 5 to 17 | Reducer: history, incoming, queued, acknowledged, failed; de-duplication by client id |
| 17 to 27 | Inverted `FlatList`, bubbles, load older on end reached |
| 27 to 37 | Composer, keyboard handling, optimistic send and retry |
| 37 to 45 | Subscription with cleanup, echo before acknowledgement |
| 45 to 50 | Follow-ups: ordering, read receipts, persistence |

**What interviewers look for**

- An inverted list, so the newest message sits at the bottom and new messages need no scrolling logic.
- Optimistic messages keyed by a client id, reconciled with the server echo whichever arrives first.
- Failed messages that keep their client id, so a retry cannot create a duplicate; messages sent one at a time, so a later one never overtakes a failed one.
- A subscription removed in the effect cleanup; older pages loaded once at a time.
- Keyboard handling that keeps the composer visible on both platforms.

#### Solution

```tsx
import { memo, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View, type ListRenderItem } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';

// ---------- Types and API ----------
export type ServerMessage = { id: string; clientId: string | null; authorId: string; text: string; sentAt: number };
export interface ChatApi {
  history(beforeId: string | null): Promise<{ messages: ServerMessage[]; hasMore: boolean }>; // newest first
  send(clientId: string, text: string): Promise<ServerMessage>;
  subscribe(onMessage: (m: ServerMessage) => void): () => void;
}

type ChatMessage = {
  key: string; // client id for messages created here, server id otherwise
  id: string | null; // null until the server confirms it
  text: string;
  mine: boolean;
  sentAt: number;
  status: 'sending' | 'sent' | 'failed';
};

const makeId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// ---------- State ----------
type ChatState = { messages: ChatMessage[]; hasMore: boolean }; // newest first
type ChatAction =
  | { type: 'received'; messages: ServerMessage[]; myId: string; older?: boolean; hasMore?: boolean }
  | { type: 'queued'; message: ChatMessage }
  | { type: 'failed' }
  | { type: 'retrying' };

function fromServer(m: ServerMessage, myId: string): ChatMessage {
  return { key: m.clientId ?? m.id, id: m.id, text: m.text, mine: m.authorId === myId, sentAt: m.sentAt, status: 'sent' };
}

function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'received': {
      let messages = state.messages;
      for (const server of action.messages) {
        const incoming = fromServer(server, action.myId);
        const index = messages.findIndex((m) => m.key === incoming.key || m.id === incoming.id);
        if (index >= 0) {
          // Echo or acknowledgement of a message we already show: confirm it in place.
          messages = messages.map((m, i) => (i === index ? incoming : m));
        } else if (action.older) {
          messages = [...messages, incoming]; // history pages go to the end (top of the screen)
        } else {
          messages = [incoming, ...messages];
        }
      }
      // Networks reorder things: confirmed messages go newest first by server time. Unconfirmed ones
      // only have the phone's clock, so they stay at the bottom of the screen in the order they were typed.
      messages = [...messages].sort((a, b) =>
        a.id === null || b.id === null ? Number(b.id === null) - Number(a.id === null) : b.sentAt - a.sentAt,
      );
      return { messages, hasMore: action.hasMore ?? state.hasMore };
    }
    case 'queued':
      return { ...state, messages: [action.message, ...state.messages] };
    case 'failed':
    case 'retrying': {
      // Everything still unsent waits behind the first failure. A message the echo confirmed stays 'sent'.
      const [from, to] = action.type === 'failed' ? (['sending', 'failed'] as const) : (['failed', 'sending'] as const);
      return { ...state, messages: state.messages.map((m) => (m.status === from ? { ...m, status: to } : m)) };
    }
  }
}

// ---------- Hook ----------
function useChat(api: ChatApi, myId: string) {
  const [state, dispatch] = useReducer(chatReducer, { messages: [], hasMore: true });
  const [history, setHistory] = useState<'idle' | 'loading' | 'error'>('idle');
  const loadingRef = useRef(false);
  const oldestId = useRef<string | null>(null);
  const hasMoreRef = useRef(true);

  const loadOlder = useCallback(async () => {
    if (loadingRef.current || !hasMoreRef.current) return;
    loadingRef.current = true;
    setHistory('loading');
    try {
      const page = await api.history(oldestId.current);
      const last = page.messages[page.messages.length - 1];
      if (last) oldestId.current = last.id;
      hasMoreRef.current = page.hasMore;
      dispatch({ type: 'received', messages: page.messages, myId, older: true, hasMore: page.hasMore });
      setHistory('idle');
    } catch {
      setHistory('error'); // keep what we have and offer a retry
    } finally {
      loadingRef.current = false;
    }
  }, [api, myId]);

  useEffect(() => {
    void loadOlder(); // the first page is just "older than nothing"
  }, [loadOlder]);

  useEffect(() => {
    const unsubscribe = api.subscribe((m) => dispatch({ type: 'received', messages: [m], myId }));
    return unsubscribe;
  }, [api, myId]);

  // Unsent messages, oldest first. One request at a time keeps the conversation in order.
  const outbox = useRef<{ key: string; text: string }[]>([]);
  const sending = useRef(false);
  const deliver = useCallback(async () => {
    if (sending.current) return; // the running loop will pick up what was added
    sending.current = true;
    dispatch({ type: 'retrying' });
    try {
      while (outbox.current.length > 0) {
        const { key, text } = outbox.current[0];
        const confirmed = await api.send(key, text); // the client id makes retries idempotent
        outbox.current.shift();
        dispatch({ type: 'received', messages: [confirmed], myId });
      }
    } catch {
      dispatch({ type: 'failed' }); // stop here: later messages must not overtake this one
    } finally {
      sending.current = false;
    }
  }, [api, myId]);

  const send = useCallback(
    (text: string) => {
      const key = makeId();
      dispatch({ type: 'queued', message: { key, id: null, text, mine: true, sentAt: Date.now(), status: 'sending' } });
      outbox.current.push({ key, text });
      void deliver();
    },
    [deliver],
  );

  const retry = useCallback(() => void deliver(), [deliver]); // starts again from the oldest unsent message

  return { messages: state.messages, history, loadOlder, send, retry };
}

// ---------- UI ----------
const Bubble = memo(function Bubble({ message, onRetry }: { message: ChatMessage; onRetry: () => void }) {
  const body = (
    <View style={[styles.bubble, message.mine ? styles.mine : styles.theirs, message.status === 'sending' && styles.pending]}>
      <Text style={message.mine ? styles.mineText : undefined}>{message.text}</Text>
    </View>
  );
  if (message.status !== 'failed') return body;
  return (
    <Pressable role="button" accessibilityHint="Sends the message again" onPress={onRetry}>
      {body}
      <Text style={styles.failed}>Not sent. Tap to retry.</Text>
    </Pressable>
  );
});

function Composer({ onSend }: { onSend: (text: string) => void }) {
  const [text, setText] = useState('');
  const trimmed = text.trim();
  const submit = () => {
    if (trimmed.length === 0) return;
    onSend(trimmed);
    setText('');
  };
  return (
    <View style={styles.composer}>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder="Message"
        accessibilityLabel="Message"
        multiline // multiline inputs default to inserting a newline on return
        style={styles.input}
      />
      <Pressable role="button" accessibilityLabel="Send" disabled={trimmed.length === 0} onPress={submit} hitSlop={8}>
        <Text style={[styles.send, trimmed.length === 0 && styles.disabled]}>Send</Text>
      </Pressable>
    </View>
  );
}

export function ChatScreen({ api, myId, headerHeight }: { api: ChatApi; myId: string; headerHeight: number }) {
  const chat = useChat(api, myId);
  const renderItem = useCallback<ListRenderItem<ChatMessage>>(
    ({ item }) => <Bubble message={item} onRetry={chat.retry} />,
    [chat.retry],
  );

  return (
    // Requires <KeyboardProvider> at the app root.
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={headerHeight} style={styles.screen}>
      <FlatList
        inverted // index 0 (newest) renders at the bottom; "end" is the top
        data={chat.messages}
        keyExtractor={(m) => m.key}
        renderItem={renderItem}
        onEndReached={() => {
          if (chat.history !== 'error') void chat.loadOlder(); // after a failure, wait for a tap
        }}
        onEndReachedThreshold={0.3}
        ListFooterComponent={
          chat.history === 'loading' ? (
            <ActivityIndicator style={styles.older} />
          ) : chat.history === 'error' ? (
            <Pressable role="button" onPress={() => void chat.loadOlder()} style={styles.older}>
              <Text>Could not load messages. Tap to retry.</Text>
            </Pressable>
          ) : undefined
        }
        // Reading history: do not jump when new messages arrive; near the newest, follow them.
        maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 80 }}
        keyboardDismissMode="interactive"
        contentContainerStyle={styles.list}
      />
      <Composer onSend={chat.send} />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  list: { padding: 12, gap: 6 },
  bubble: { maxWidth: '80%', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16 },
  mine: { alignSelf: 'flex-end', backgroundColor: '#2f6fed' },
  mineText: { color: 'white' },
  theirs: { alignSelf: 'flex-start', backgroundColor: '#e9e9ee' },
  pending: { opacity: 0.6 },
  failed: { alignSelf: 'flex-end', fontSize: 12, color: '#c62828', marginTop: 2 },
  older: { marginVertical: 12 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', padding: 8, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, maxHeight: 120, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth },
  send: { fontWeight: '600', paddingVertical: 8 },
  disabled: { opacity: 0.4 },
});
```

#### Common mistakes and follow-ups

- **A normal list scrolled to the end after every message.** It fights the user, jumps when images load, and needs `scrollToEnd` timing hacks. An inverted list puts the newest message at the bottom naturally.
- **Generating a new id on retry.** The first attempt may have reached the server; a new id creates a duplicate. Reuse the client id and let the server de-duplicate.
- **Assuming the send response arrives before the socket echo.** It often does not. Reconciling by client id in one reducer handles either order.
- **Forgetting to unsubscribe.** In Strict Mode the screen receives every message twice; in production it keeps receiving after the user leaves.
- **Follow-ups to expect:** persist the outbox so unsent messages survive an app restart; order by a server sequence number instead of a timestamp, and fetch what was missed after a reconnect; a "new messages" pill when the user has scrolled up; date separators; read receipts; image attachments with upload progress; very long histories with FlashList v2 (whose `maintainVisibleContentPosition` with `startRenderingFromBottom` replaces inversion); the full architecture is covered in the Design a Chat Messaging App topic.

### Problem 4: Sign-up form with validation and server errors

**The prompt:** "Build a sign-up form with name, email, password and confirm password. Validate as the user goes, but do not shout at them before they have finished a field. Submit to `api.register`. The server may say the email is already taken. It must work well with the keyboard on both platforms."

**Clarifying questions**

- Validation rules? (Name required, valid email, password at least 8 characters with a number, passwords match.)
- When should errors appear? (After a field loses focus, or after a submit attempt.)
- What does the server return on error? (A message, and optionally errors per field.)
- Is `react-hook-form` allowed? (Often "write it by hand first".)

**Timed plan (45 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify; `Values`, pure `validate` function |
| 5 to 15 | Form state: values, touched, submitted, server errors; derived visible errors |
| 15 to 27 | `FormField` component; inputs with the right keyboard, autofill and return keys |
| 27 to 35 | Submit: focus the first invalid field, double-submit guard, server error mapping |
| 35 to 42 | `KeyboardAwareScrollView`; test for blur and server errors |
| 42 to 45 | Follow-ups: react-hook-form with a schema, async email check |

**What interviewers look for**

- Validation as a pure function and errors derived during render, never synced with effects.
- Errors shown on blur or after submit, cleared as the user fixes them; server errors mapped to fields.
- Correct input props: `inputMode`, `autoComplete`, `textContentType`, `secureTextEntry`, `returnKeyType`, `submitBehavior`.
- Focus moving to the next field and to the first invalid field on submit.
- A double-submit guard with a ref; the button disabled while submitting.

#### Solution

```tsx
import { useMemo, useRef, useState, type ComponentRef, type Ref } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

type Values = { name: string; email: string; password: string; confirm: string };
type Field = keyof Values;
type FieldErrors = Partial<Record<Field, string>>;
const FIELDS: Field[] = ['name', 'email', 'password', 'confirm'];

export class ApiError extends Error {
  constructor(message: string, readonly fieldErrors: FieldErrors = {}) {
    super(message);
  }
}
export interface SignUpApi {
  register(input: { name: string; email: string; password: string }): Promise<void>;
}

// Pure, so it is trivial to unit test and cheap to run on every render.
export function validate(v: Values): FieldErrors {
  const errors: FieldErrors = {};
  if (v.name.trim().length === 0) errors.name = 'Enter your name';
  if (!/^\S+@\S+\.\S+$/.test(v.email.trim())) errors.email = 'Enter a valid email address';
  if (v.password.length < 8 || !/\d/.test(v.password)) errors.password = 'Use 8 or more characters with a number';
  if (v.confirm !== v.password) errors.confirm = 'Passwords do not match';
  return errors;
}

type InputRef = ComponentRef<typeof TextInput>;

function FormField({ label, error, ref, ...input }: TextInputProps & { label: string; error?: string; ref?: Ref<InputRef> }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput ref={ref} accessibilityLabel={label} style={[styles.input, error ? styles.inputError : null]} {...input} />
      {error ? (
        <Text role="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const EMPTY: Values = { name: '', email: '', password: '', confirm: '' };

export function SignUpScreen({ api, onDone }: { api: SignUpApi; onDone: () => void }) {
  const [values, setValues] = useState(EMPTY);
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const refs: Record<Field, React.RefObject<InputRef | null>> = {
    name: useRef<InputRef>(null),
    email: useRef<InputRef>(null),
    password: useRef<InputRef>(null),
    confirm: useRef<InputRef>(null),
  };

  const clientErrors = useMemo(() => validate(values), [values]);
  const errorFor = (f: Field) => serverErrors[f] ?? (touched[f] || submitted ? clientErrors[f] : undefined);

  const bind = (f: Field, next?: Field): TextInputProps => ({
    value: values[f],
    onChangeText: (text) => {
      setValues((prev) => ({ ...prev, [f]: text }));
      setServerErrors((prev) => {
        if (!prev[f]) return prev;
        const copy = { ...prev };
        delete copy[f]; // editing the field clears the server's complaint about it
        return copy;
      });
    },
    onBlur: () => setTouched((prev) => ({ ...prev, [f]: true })),
    returnKeyType: next ? 'next' : 'done',
    submitBehavior: next ? 'submit' : 'blurAndSubmit', // 'submit' keeps the keyboard up while focus moves
    onSubmitEditing: () => (next ? refs[next].current?.focus() : void submit()),
  });

  async function submit() {
    setSubmitted(true);
    const firstInvalid = FIELDS.find((f) => clientErrors[f]);
    if (firstInvalid) {
      refs[firstInvalid].current?.focus();
      return;
    }
    if (inFlight.current) return; // two taps in one frame both pass a state check
    inFlight.current = true;
    setSubmitting(true);
    setFormError(null);
    try {
      await api.register({ name: values.name.trim(), email: values.email.trim().toLowerCase(), password: values.password });
      onDone();
    } catch (e) {
      if (e instanceof ApiError) {
        setServerErrors(e.fieldErrors);
        const firstServerField = FIELDS.find((f) => e.fieldErrors[f]);
        if (firstServerField) refs[firstServerField].current?.focus();
        else setFormError(e.message);
      } else {
        setFormError('Check your connection and try again.');
      }
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    // Requires <KeyboardProvider> at the app root.
    <KeyboardAwareScrollView keyboardShouldPersistTaps="handled" bottomOffset={24} contentContainerStyle={styles.form}>
      <FormField label="Name" ref={refs.name} error={errorFor('name')} autoComplete="name" textContentType="name" {...bind('name', 'email')} />
      <FormField
        label="Email"
        ref={refs.email}
        error={errorFor('email')}
        inputMode="email"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="emailAddress"
        {...bind('email', 'password')}
      />
      <FormField
        label="Password"
        ref={refs.password}
        error={errorFor('password')}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
        {...bind('password', 'confirm')}
      />
      <FormField
        label="Confirm password"
        ref={refs.confirm}
        error={errorFor('confirm')}
        secureTextEntry
        autoComplete="new-password"
        textContentType="newPassword"
        {...bind('confirm')}
      />
      {formError ? (
        <Text role="alert" style={styles.error}>
          {formError}
        </Text>
      ) : null}
      <Pressable
        role="button"
        accessibilityLabel="Create account" // the text disappears while the spinner shows
        aria-busy={submitting}
        aria-disabled={submitting}
        disabled={submitting}
        onPress={() => void submit()}
        style={[styles.button, submitting && styles.buttonBusy]}
      >
        {submitting ? <ActivityIndicator color="white" /> : <Text style={styles.buttonText}>Create account</Text>}
      </Pressable>
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  form: { padding: 20, gap: 16 },
  field: { gap: 6 },
  label: { fontSize: 14, fontWeight: '600' },
  input: { borderWidth: 1, borderColor: '#c7c7cc', borderRadius: 10, padding: 12, fontSize: 16 },
  inputError: { borderColor: '#c62828' },
  error: { color: '#c62828', fontSize: 13 },
  button: { backgroundColor: '#2f6fed', borderRadius: 10, padding: 14, alignItems: 'center', minHeight: 48 },
  buttonBusy: { opacity: 0.7 },
  buttonText: { color: 'white', fontWeight: '600', fontSize: 16 },
});
```

Tests (the keyboard controller ships a Jest mock, wired up in the Jest setup file as its documentation describes):

```tsx
import { fireEvent, render, screen } from '@testing-library/react-native';

test('errors appear after blur, not while typing', async () => {
  await render(<SignUpScreen api={{ register: jest.fn() }} onDone={jest.fn()} />);
  const email = screen.getByLabelText('Email');
  await fireEvent.changeText(email, 'not-an-email');
  expect(screen.queryByText('Enter a valid email address')).toBeNull();
  await fireEvent(email, 'blur');
  expect(screen.getByText('Enter a valid email address')).toBeTruthy();
});

test('a taken email is shown on the email field', async () => {
  const register = jest.fn().mockRejectedValue(new ApiError('Invalid', { email: 'This email is already registered' }));
  await render(<SignUpScreen api={{ register }} onDone={jest.fn()} />);
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Sam');
  await fireEvent.changeText(screen.getByLabelText('Email'), 'sam@example.com');
  await fireEvent.changeText(screen.getByLabelText('Password'), 'secret123');
  await fireEvent.changeText(screen.getByLabelText('Confirm password'), 'secret123');
  await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));
  expect(await screen.findByText('This email is already registered')).toBeTruthy();
});
```

#### Common mistakes and follow-ups

- **Storing errors in state and updating them in an effect.** They lag a render behind the values and need manual clearing. Derive them.
- **Showing every error on the first keystroke.** It is hostile; gate on `touched` or `submitted`.
- **`blurOnSubmit`.** It was removed in React Native 0.89; use `submitBehavior`.
- **Missing autofill props.** Without `autoComplete` and `textContentType`, password managers and one-tap email fill do not work, which the interviewer may test on a device.
- **Follow-ups to expect:** the same form with `react-hook-form` and a `zod` schema (uncontrolled inputs registered through `Controller`, fewer re-renders); a debounced "is this email available" check that ignores stale responses; a password strength meter; submitting with React 19's `useActionState`; how the form behaves at the largest font size.

### Problem 5: Countdown timer that survives the background

**The prompt:** "Build a countdown timer. The user picks 1, 5 or 10 minutes, then can start, pause, resume and reset. Show minutes and seconds. When it reaches zero, tell the user. It must be accurate even if the user switches apps for a while."

**Clarifying questions**

- What should happen at zero while the app is in the background? (Ideally a notification; mention it.)
- Should it survive the app being killed? (Not required; mention persisting the deadline.)
- Can the duration change while running? (No: only when idle or finished.)

**Timed plan (40 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify; state as a union: idle, running with `endsAt`, paused with `remainingMs`, finished |
| 5 to 15 | Pure reducer that takes `now` in actions |
| 15 to 23 | `useCountdown` hook: tick while running, catch up on foreground, finish callback |
| 23 to 32 | Screen: presets, large tabular digits, buttons per state, accessibility |
| 32 to 38 | Test with fake timers: pause holds, resume continues, finish fires once |
| 38 to 40 | Follow-ups: notification at zero, persistence, progress ring |

**What interviewers look for**

- The deadline stored, remaining time computed from the clock; no tick counting.
- A state machine where impossible transitions are no-ops (pausing a paused timer).
- The clock injected so the logic is testable; `now` passed into the reducer so it stays pure.
- An `AppState` listener that refreshes immediately on return; cleanup of interval and listener.
- `fontVariant: ['tabular-nums']` so the digits do not jitter, and a single announcement at the end.

#### Solution

```tsx
import { useEffect, useEffectEvent, useReducer, useState } from 'react';
import { AccessibilityInfo, AppState, Pressable, StyleSheet, Text, View } from 'react-native';

type TimerState =
  | { status: 'idle'; durationMs: number }
  | { status: 'running'; durationMs: number; endsAt: number }
  | { status: 'paused'; durationMs: number; remainingMs: number }
  | { status: 'finished'; durationMs: number };

type TimerAction =
  | { type: 'setDuration'; durationMs: number }
  | { type: 'start'; now: number }
  | { type: 'pause'; now: number }
  | { type: 'resume'; now: number }
  | { type: 'finish' }
  | { type: 'reset' };

export function timerReducer(s: TimerState, a: TimerAction): TimerState {
  switch (a.type) {
    case 'setDuration':
      return s.status === 'idle' || s.status === 'finished' ? { status: 'idle', durationMs: a.durationMs } : s;
    case 'start':
      return s.status === 'idle' || s.status === 'finished'
        ? { status: 'running', durationMs: s.durationMs, endsAt: a.now + s.durationMs }
        : s;
    case 'pause':
      return s.status === 'running'
        ? { status: 'paused', durationMs: s.durationMs, remainingMs: Math.max(0, s.endsAt - a.now) }
        : s;
    case 'resume':
      return s.status === 'paused' ? { status: 'running', durationMs: s.durationMs, endsAt: a.now + s.remainingMs } : s;
    case 'finish':
      return s.status === 'running' ? { status: 'finished', durationMs: s.durationMs } : s;
    case 'reset':
      return { status: 'idle', durationMs: s.durationMs };
  }
}

export function useCountdown(initialMs: number, onFinish: () => void, clock: () => number = Date.now) {
  const [state, dispatch] = useReducer(timerReducer, { status: 'idle', durationMs: initialMs });
  const [now, setNow] = useState(clock);
  const endsAt = state.status === 'running' ? state.endsAt : null;

  // Tick only while running. The tick rate controls smoothness, not accuracy.
  useEffect(() => {
    if (endsAt === null) return;
    const tick = () => {
      const t = clock();
      setNow(t);
      if (t >= endsAt) dispatch({ type: 'finish' });
    };
    const id = setInterval(tick, 250);
    // Timers do not run in the background: refresh the moment the app is active again.
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') tick();
    });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [endsAt, clock]);

  const finished = useEffectEvent(onFinish);
  useEffect(() => {
    if (state.status === 'finished') finished();
  }, [state.status]);

  // Commands read the clock once and use the same instant for the display and the reducer.
  const at = (type: 'start' | 'pause' | 'resume') => () => {
    const t = clock();
    setNow(t);
    dispatch({ type, now: t });
  };

  let remainingMs: number;
  switch (state.status) {
    case 'running':
      remainingMs = Math.max(0, state.endsAt - now);
      break;
    case 'paused':
      remainingMs = state.remainingMs;
      break;
    case 'finished':
      remainingMs = 0;
      break;
    case 'idle':
      remainingMs = state.durationMs;
  }

  return {
    status: state.status,
    durationMs: state.durationMs,
    remainingMs,
    start: at('start'),
    pause: at('pause'),
    resume: at('resume'),
    reset: () => dispatch({ type: 'reset' }),
    setDuration: (durationMs: number) => dispatch({ type: 'setDuration', durationMs }),
  };
}

export function formatRemaining(ms: number) {
  const totalSeconds = Math.ceil(ms / 1000); // 59.2 s left shows 1:00, and 0 only at the very end
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

const PRESETS = [1, 5, 10];

export function CountdownScreen() {
  const timer = useCountdown(5 * 60_000, () => AccessibilityInfo.announceForAccessibility('Time is up'));
  const editable = timer.status === 'idle' || timer.status === 'finished';

  return (
    <View style={styles.screen}>
      <View style={styles.presets}>
        {PRESETS.map((minutes) => {
          const selected = timer.durationMs === minutes * 60_000;
          return (
            <Pressable
              key={minutes}
              role="radio"
              aria-checked={selected}
              aria-disabled={!editable}
              disabled={!editable}
              onPress={() => timer.setDuration(minutes * 60_000)}
              style={[styles.chip, selected && styles.chipSelected]}
            >
              <Text style={selected ? styles.chipTextSelected : undefined}>{minutes} min</Text>
            </Pressable>
          );
        })}
      </View>

      <Text role="timer" style={styles.digits}>
        {formatRemaining(timer.remainingMs)}
      </Text>
      {timer.status === 'finished' ? <Text style={styles.done}>Time is up</Text> : null}

      <View style={styles.actions}>
        {editable ? <Button label="Start" onPress={timer.start} /> : null}
        {timer.status === 'running' ? <Button label="Pause" onPress={timer.pause} /> : null}
        {timer.status === 'paused' ? <Button label="Resume" onPress={timer.resume} /> : null}
        {timer.status !== 'idle' ? <Button label="Reset" onPress={timer.reset} /> : null}
      </View>
    </View>
  );
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable role="button" onPress={onPress} style={styles.button}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24 },
  presets: { flexDirection: 'row', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, borderWidth: 1, borderColor: '#c7c7cc' },
  chipSelected: { backgroundColor: '#2f6fed', borderColor: '#2f6fed' },
  chipTextSelected: { color: 'white' },
  digits: { fontSize: 72, fontWeight: '300', fontVariant: ['tabular-nums'] }, // fixed-width digits do not jitter
  done: { fontSize: 18, fontWeight: '600' },
  actions: { flexDirection: 'row', gap: 12 },
  button: { minWidth: 96, minHeight: 44, paddingHorizontal: 20, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: '#e9e9ee' },
  buttonText: { fontSize: 16, fontWeight: '600' },
});
```

A test with fake timers (modern Jest fake timers also control `Date.now`):

```tsx
import { act, renderHook } from '@testing-library/react-native';

test('pause holds the remaining time and finish fires once', async () => {
  jest.useFakeTimers();
  const onFinish = jest.fn();
  const { result } = await renderHook(() => useCountdown(60_000, onFinish));

  await act(async () => result.current.start());
  await act(async () => jest.advanceTimersByTime(30_000));
  expect(formatRemaining(result.current.remainingMs)).toBe('00:30');

  await act(async () => result.current.pause());
  await act(async () => jest.advanceTimersByTime(60_000)); // paused: nothing changes
  expect(formatRemaining(result.current.remainingMs)).toBe('00:30');

  await act(async () => result.current.resume());
  await act(async () => jest.advanceTimersByTime(31_000));
  expect(result.current.status).toBe('finished');
  expect(onFinish).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});
```

#### Common mistakes and follow-ups

- **`setRemaining(r => r - 1)` every second.** Drifts under load and stops in the background. Store the deadline.
- **Calling `Date.now()` inside the reducer.** It makes the reducer impure and untestable, and Strict Mode may call it twice. Pass `now` in the action.
- **Announcing every second to screen readers.** Use `role="timer"` and announce only the end.
- **Follow-ups to expect:** schedule a local notification for `endsAt` with `expo-notifications` on start and resume, and cancel it on pause and reset, because no JavaScript runs at zero in the background; persist `endsAt` so the timer survives a restart; a progress ring with Reanimated or Skia; a lap stopwatch, which is the same idea with a start time instead of a deadline.

### Problem 6: Offline-first todo list

**The prompt:** "Build a todo list that works offline. The user can add, complete and delete todos with no connection. Changes must survive an app restart and sync to `api.upsert` and `api.remove` when the device is back online. Show the user that changes are waiting."

**Clarifying questions**

- Who creates ids? (The client, so todos exist before the server sees them.)
- Conflict policy? (Last write wins by `updatedAt` is fine for now.)
- Do we pull changes from the server? (Not in this round; mention it.)
- Storage? (AsyncStorage is fine; MMKV or SQLite for more data.)

**Timed plan (50 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify; `Todo`, `Op` (outbox entry), `TodoApi` |
| 5 to 17 | Reducer: hydrate, add, toggle, delete, synced; outbox coalescing |
| 17 to 25 | Hydrate from storage, persist after hydration |
| 25 to 37 | Sync loop: in order, one at a time, stop on failure; NetInfo trigger |
| 37 to 46 | UI: input, list, pending banner, disabled until hydrated |
| 46 to 50 | Follow-ups: conflicts, pulling remote changes, background sync |

**What interviewers look for**

- Local state as the source of truth for the UI, updated instantly; the network is a background concern.
- An outbox of operations, coalesced per todo, persisted with the todos.
- Hydration before any write, so the initial empty state never overwrites saved data.
- A single sync loop with a reentrancy guard, in order, stopping at the first failure.
- Ids created on the client and an honest "N changes waiting" indicator.

#### Solution

```tsx
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { memo, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View, type ListRenderItem } from 'react-native';

export type Todo = { id: string; title: string; done: boolean; updatedAt: number };
type Op = { kind: 'upsert'; todo: Todo } | { kind: 'delete'; id: string };
export interface TodoApi {
  upsert(todo: Todo): Promise<void>; // idempotent: same id, same result
  remove(id: string): Promise<void>; // idempotent: removing a missing todo succeeds
}

const STORAGE_KEY = 'todos/v1';
const makeId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const opId = (op: Op) => (op.kind === 'upsert' ? op.todo.id : op.id);

// Only the newest operation per todo needs to reach the server.
function enqueue(outbox: Op[], op: Op): Op[] {
  return [...outbox.filter((o) => opId(o) !== opId(op)), op];
}

type State = { hydrated: boolean; todos: Todo[]; outbox: Op[] };
type Action =
  | { type: 'hydrated'; todos: Todo[]; outbox: Op[] }
  | { type: 'add'; todo: Todo }
  | { type: 'toggle'; id: string; at: number }
  | { type: 'delete'; id: string }
  | { type: 'synced'; op: Op };

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'hydrated':
      return s.hydrated ? s : { hydrated: true, todos: a.todos, outbox: a.outbox };
    case 'add':
      return { ...s, todos: [a.todo, ...s.todos], outbox: enqueue(s.outbox, { kind: 'upsert', todo: a.todo }) };
    case 'toggle': {
      const current = s.todos.find((t) => t.id === a.id);
      if (!current) return s;
      const todo = { ...current, done: !current.done, updatedAt: a.at };
      return {
        ...s,
        todos: s.todos.map((t) => (t.id === a.id ? todo : t)),
        outbox: enqueue(s.outbox, { kind: 'upsert', todo }),
      };
    }
    case 'delete':
      return { ...s, todos: s.todos.filter((t) => t.id !== a.id), outbox: enqueue(s.outbox, { kind: 'delete', id: a.id }) };
    case 'synced':
      // Remove exactly the operation that was sent; a newer one for the same todo stays queued.
      return { ...s, outbox: s.outbox.filter((o) => o !== a.op) };
  }
}

export function useOfflineTodos(api: TodoApi) {
  const [state, dispatch] = useReducer(reducer, { hydrated: false, todos: [], outbox: [] });
  const [online, setOnline] = useState(false);
  const latest = useRef(state);
  useLayoutEffect(() => {
    latest.current = state;
  });
  const syncing = useRef(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const writes = useRef<Promise<void>>(Promise.resolve());

  // 1. Hydrate once. Writes are blocked until this succeeds.
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (cancelled) return;
        const saved = raw ? (JSON.parse(raw) as { todos: Todo[]; outbox: Op[] }) : null;
        dispatch({ type: 'hydrated', todos: saved?.todos ?? [], outbox: saved?.outbox ?? [] });
      })
      .catch(() => {
        // Do not carry on with an empty list: the next write would erase the saved todos.
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // 2. Persist todos and outbox together after every change, never before hydration.
  useEffect(() => {
    if (!state.hydrated) return;
    const payload = JSON.stringify({ todos: state.todos, outbox: state.outbox });
    writes.current = writes.current // one after the other, so an older write cannot land last
      .then(() => AsyncStorage.setItem(STORAGE_KEY, payload))
      .catch(() => {
        /* report it; the next change writes the full state again */
      });
  }, [state.hydrated, state.todos, state.outbox]);

  // 3. One sync loop at a time, in order, stopping at the first failure.
  const sync = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    const sent = new WeakSet<Op>(); // state updates land after a render, so track what this run sent
    try {
      for (;;) {
        const op = latest.current.outbox.find((o) => !sent.has(o));
        if (!op) break;
        if (op.kind === 'upsert') await api.upsert(op.todo);
        else await api.remove(op.id);
        sent.add(op);
        dispatch({ type: 'synced', op });
      }
    } catch {
      // Leave the rest queued; the next trigger retries from the first unsent operation.
    } finally {
      syncing.current = false;
    }
  }, [api]);

  // 4. Track connectivity.
  useEffect(() => {
    return NetInfo.addEventListener((net) => {
      setOnline(net.isConnected === true && net.isInternetReachable !== false);
    });
  }, []);

  // 5. Sync whenever we are online, hydrated and have something to send. Depend on the outbox,
  // not its length: one operation confirmed and one added in the same render keep the length equal.
  useEffect(() => {
    if (online && state.hydrated && state.outbox.length > 0) void sync();
  }, [online, state.hydrated, state.outbox, sync]);

  return {
    hydrated: state.hydrated,
    loadFailed,
    reload: () => {
      setLoadFailed(false);
      setAttempt((n) => n + 1);
    },
    todos: state.todos,
    pending: state.outbox.length,
    online,
    add: (title: string) => dispatch({ type: 'add', todo: { id: makeId(), title, done: false, updatedAt: Date.now() } }),
    toggle: (id: string) => dispatch({ type: 'toggle', id, at: Date.now() }),
    remove: (id: string) => dispatch({ type: 'delete', id }),
  };
}

// ---------- UI ----------
const TodoRow = memo(function TodoRow({
  todo,
  onToggle,
  onDelete,
}: {
  todo: Todo;
  onToggle: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <View style={styles.row}>
      <Pressable role="checkbox" aria-checked={todo.done} onPress={() => onToggle(todo.id)} style={styles.rowMain}>
        <Text style={[styles.title, todo.done && styles.doneTitle]}>{todo.title}</Text>
      </Pressable>
      <Pressable role="button" accessibilityLabel={`Delete ${todo.title}`} onPress={() => onDelete(todo.id)} hitSlop={8}>
        <Text style={styles.delete}>Delete</Text>
      </Pressable>
    </View>
  );
});

export function TodoScreen({ api }: { api: TodoApi }) {
  const todos = useOfflineTodos(api);
  const [draft, setDraft] = useState('');
  const { toggle, remove } = todos;
  // Stable references for memoised rows (the React Compiler would do this automatically).
  const toggleRef = useRef(toggle);
  const removeRef = useRef(remove);
  useLayoutEffect(() => {
    toggleRef.current = toggle;
    removeRef.current = remove;
  });
  const onToggle = useCallback((id: string) => toggleRef.current(id), []);
  const onDelete = useCallback((id: string) => removeRef.current(id), []);
  const renderItem = useCallback<ListRenderItem<Todo>>(
    ({ item }) => <TodoRow todo={item} onToggle={onToggle} onDelete={onDelete} />,
    [onToggle, onDelete],
  );

  const add = () => {
    const title = draft.trim();
    if (!title) return;
    todos.add(title);
    setDraft('');
  };

  return (
    <View style={styles.screen}>
      {todos.pending > 0 ? (
        <Text role="status" style={styles.banner}>
          {todos.online ? 'Syncing' : 'Offline'}: {todos.pending} {todos.pending === 1 ? 'change' : 'changes'} waiting
        </Text>
      ) : null}
      {todos.loadFailed ? (
        <Pressable role="button" onPress={todos.reload}>
          <Text style={styles.banner}>Could not load your todos. Tap to retry.</Text>
        </Pressable>
      ) : null}
      <TextInput
        value={draft}
        onChangeText={setDraft}
        editable={todos.hydrated}
        placeholder={todos.hydrated ? 'Add a todo' : 'Loading'}
        accessibilityLabel="New todo"
        returnKeyType="done"
        submitBehavior="submit" // keep the keyboard open for the next todo
        onSubmitEditing={add}
        style={styles.input}
      />
      <FlatList
        data={todos.todos}
        keyExtractor={(t) => t.id}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={todos.hydrated ? <Text style={styles.empty}>Nothing to do</Text> : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  banner: { padding: 8, textAlign: 'center', backgroundColor: '#fff4ce' },
  input: { margin: 12, padding: 12, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, minHeight: 48 },
  rowMain: { flex: 1, paddingVertical: 12 },
  title: { fontSize: 16 },
  doneTitle: { textDecorationLine: 'line-through', opacity: 0.5 },
  delete: { color: '#c62828' },
  empty: { textAlign: 'center', marginTop: 48, opacity: 0.6 },
});
```

#### Common mistakes and follow-ups

- **Persisting before hydration.** The first render's empty list is written over the saved todos. Gate writes on `hydrated` and disable input until then. A failed read counts too: treating it as "no todos" erases them on the next write.
- **Sending the outbox in parallel.** A "create" and a later "complete" can reach the server out of order. Send one at a time.
- **Reading state right after `dispatch` in a loop.** The ref only updates after the next commit, so the loop would resend the same operation. Track what this run sent.
- **Assuming `isConnected` means the API is reachable.** Captive portals and flaky links exist. The sync loop must tolerate failure regardless of NetInfo, and NetInfo is a trigger, not a guarantee.
- **Follow-ups to expect:** retry with exponential backoff while online; pulling remote changes with a `since` cursor and detecting conflicts with a server version, because `updatedAt` comes from phone clocks that can be wrong; permanent errors (a 4xx) that should not block the queue forever; moving to SQLite (`expo-sqlite` or `op-sqlite`) when the list grows; background sync with `expo-background-task`. The full design is in the Databases and Offline-First Sync topic.

### Problem 7: Feed with pull to refresh

**The prompt:** "Show a news feed from `api.latest()`. The user can pull down to refresh. If a refresh fails, keep showing the old stories and tell the user. Show when the feed was last updated."

**Clarifying questions**

- What does the first load look like versus a refresh? (Full-screen spinner first; pull indicator for refresh.)
- If the first load fails? (Full-screen error with retry.)
- Should it refresh automatically when the app comes back? (Nice to have, if older than a few minutes.)

**Timed plan (35 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify; `Story`, `FeedApi`, state union |
| 5 to 15 | `useFeed`: first load, refresh, retry, guard against overlapping refreshes |
| 15 to 25 | Screen: full-screen states, `FlatList` with `refreshing` and `onRefresh`, error banner |
| 25 to 30 | "Updated 3 minutes ago" that stays current |
| 30 to 35 | Test: a failed refresh keeps the stories and shows the banner |

**What interviewers look for**

- First load, refresh and refresh failure as different states with different UI.
- `refreshing` true only for a user-initiated pull, set synchronously in `onRefresh` so the iOS spinner stays visible.
- Old data kept on refresh failure; no overlapping refreshes.
- A relative timestamp that re-renders on a slow interval instead of every second.

#### Solution

```tsx
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View, type ListRenderItem } from 'react-native';

export type Story = { id: string; title: string; source: string };
export interface FeedApi {
  latest(signal: AbortSignal): Promise<Story[]>;
}

type FeedState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; stories: Story[]; updatedAt: number; refreshing: boolean; refreshError: string | null };

export function useFeed(api: FeedApi) {
  const [state, setState] = useState<FeedState>({ status: 'loading' });
  const inFlight = useRef<AbortController | null>(null);

  const fetchStories = useCallback(
    async (mode: 'initial' | 'refresh') => {
      if (inFlight.current) return; // ignore a second pull while one is running
      const controller = new AbortController();
      inFlight.current = controller;
      setState((prev) =>
        mode === 'refresh' && prev.status === 'ready' ? { ...prev, refreshing: true, refreshError: null } : { status: 'loading' },
      );
      try {
        const stories = await api.latest(controller.signal);
        if (controller.signal.aborted) return;
        setState({ status: 'ready', stories, updatedAt: Date.now(), refreshing: false, refreshError: null });
      } catch {
        if (controller.signal.aborted) return;
        setState((prev) =>
          prev.status === 'ready'
            ? { ...prev, refreshing: false, refreshError: 'Could not refresh. Showing earlier stories.' }
            : { status: 'error', message: 'Could not load the feed.' },
        );
      } finally {
        if (inFlight.current === controller) inFlight.current = null;
      }
    },
    [api],
  );

  useEffect(() => {
    void fetchStories('initial');
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [fetchStories]);

  return {
    state,
    refresh: useCallback(() => void fetchStories('refresh'), [fetchStories]),
    retry: useCallback(() => void fetchStories('initial'), [fetchStories]),
  };
}

// Re-render every `intervalMs` so relative times stay true without a per-second timer.
function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function relative(from: number, now: number) {
  const minutes = Math.floor((now - from) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes === 1) return '1 minute ago';
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
}

const StoryRow = memo(function StoryRow({ story }: { story: Story }) {
  return (
    <View style={styles.row}>
      <Text style={styles.title}>{story.title}</Text>
      <Text style={styles.source}>{story.source}</Text>
    </View>
  );
});
const renderStory: ListRenderItem<Story> = ({ item }) => <StoryRow story={item} />;

export function FeedScreen({ api }: { api: FeedApi }) {
  const { state, refresh, retry } = useFeed(api);
  const now = useNow(30_000);

  if (state.status === 'loading') return <ActivityIndicator style={styles.center} accessibilityLabel="Loading feed" />;
  if (state.status === 'error') {
    return (
      <View style={styles.center}>
        <Text role="alert">{state.message}</Text>
        <Pressable role="button" onPress={retry} style={styles.retry}>
          <Text style={styles.retryText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <FlatList
      data={state.stories}
      keyExtractor={(s) => s.id}
      renderItem={renderStory}
      refreshing={state.refreshing}
      onRefresh={refresh}
      ListHeaderComponent={
        <View>
          {state.refreshError ? (
            <Text role="alert" style={styles.banner}>
              {state.refreshError}
            </Text>
          ) : null}
          <Text style={styles.updated}>Updated {relative(state.updatedAt, now)}</Text>
        </View>
      }
      ListEmptyComponent={<Text style={styles.empty}>No stories yet. Pull to refresh.</Text>}
    />
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  retry: { paddingHorizontal: 20, paddingVertical: 10, borderRadius: 20, backgroundColor: '#e9e9ee' },
  retryText: { fontWeight: '600' },
  banner: { padding: 10, backgroundColor: '#fdecea', color: '#8a1c1c', textAlign: 'center' },
  updated: { paddingHorizontal: 16, paddingVertical: 8, fontSize: 12, opacity: 0.6 },
  row: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  title: { fontSize: 16, fontWeight: '600' },
  source: { fontSize: 13, opacity: 0.6 },
  empty: { textAlign: 'center', marginTop: 48, opacity: 0.6 },
});
```

A test for the important failure path, written against the hook so it does not depend on how the list wires up its refresh control:

```tsx
import { act, renderHook } from '@testing-library/react-native';

test('a failed refresh keeps the stories and reports the error', async () => {
  const latest = jest
    .fn()
    .mockResolvedValueOnce([{ id: '1', title: 'Launch day', source: 'Wire' }])
    .mockRejectedValueOnce(new Error('offline'));
  const api: FeedApi = { latest }; // created once: the hook's callbacks depend on its identity
  const { result } = await renderHook(() => useFeed(api));
  await act(async () => {}); // let the first load settle
  expect(result.current.state).toMatchObject({ status: 'ready', stories: [{ id: '1' }] });

  await act(async () => result.current.refresh());
  expect(result.current.state).toMatchObject({
    status: 'ready',
    stories: [{ id: '1' }],
    refreshing: false,
    refreshError: 'Could not refresh. Showing earlier stories.',
  });
});
```

#### Common mistakes and follow-ups

- **One `loading` flag for everything.** A refresh then replaces the list with a full-screen spinner, which feels broken. Keep the list and show the pull indicator.
- **Setting `refreshing` asynchronously.** On iOS the control snaps back if `refreshing` does not become true right away; set it in the same handler.
- **Clearing data on refresh failure.** The user had stories a second ago; keep them and explain.
- **Creating the API object inline (`useFeed({ latest })` inside a component).** The hook's callbacks depend on its identity, so the first load re-runs on every render. Create services once, at module level or in a provider.
- **Follow-ups to expect:** refresh automatically when the app returns to the foreground after more than five minutes (an `AppState` listener or TanStack Query's `focusManager`); paginate older stories with the guards from Problem 1; cache the last feed on disk so a cold start shows something instantly; a "new stories" pill instead of jumping the list when new items arrive.

### Problem 8: Product list with a bottom-sheet filter

**The prompt:** "We have a product list (data is local, about 500 items). Add a Filters button that opens a bottom sheet with categories, a maximum price, an in-stock switch and a sort order. Changes in the sheet only apply when the user taps Apply; closing the sheet discards them. Show how many filters are active."

**Clarifying questions**

- Can I use a bottom sheet library? (Often "use what is built in first".)
- Should the Apply button show the number of results? (Nice touch; yes.)
- Where does filter state live: screen, URL params, global store? (Screen for now.)

**Timed plan (45 minutes)**

| Minutes | Step |
| --- | --- |
| 0 to 5 | Clarify; `Filters` type, defaults, `applyFilters` and `countActive` as pure functions |
| 5 to 15 | Screen: applied filters, memoised results, Filters button with the count |
| 15 to 30 | Sheet: `Modal`, backdrop, draft state that starts from the applied filters |
| 30 to 38 | Controls: chips, price options, switch, sort; Reset, Apply with a result count |
| 38 to 45 | Accessibility, safe area, Android back; follow-ups |

**What interviewers look for**

- Two pieces of state: applied filters on the screen, a draft inside the sheet. Cancel is free because the draft is thrown away.
- Filtering and sorting as pure functions, memoised with `useMemo`.
- A sheet that closes on backdrop tap and Android back (`onRequestClose`), respects the bottom safe area, and is announced as modal.
- Chips with `role="checkbox"` and `aria-checked`, sort options with `role="radio"`.

#### Solution

```tsx
import { useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type Category = 'shoes' | 'bags' | 'accessories';
type SortKey = 'relevance' | 'priceLow' | 'priceHigh' | 'rating';
export type Product = { id: string; name: string; category: Category; price: number; inStock: boolean; rating: number }; // price: whole pounds here, minor units in production
export type Filters = { categories: Category[]; maxPrice: number | null; inStockOnly: boolean; sort: SortKey };

const CATEGORIES: Category[] = ['shoes', 'bags', 'accessories'];
const PRICES: (number | null)[] = [null, 50, 100, 200];
const SORTS: { key: SortKey; label: string }[] = [
  { key: 'relevance', label: 'Relevance' },
  { key: 'priceLow', label: 'Price: low to high' },
  { key: 'priceHigh', label: 'Price: high to low' },
  { key: 'rating', label: 'Rating' },
];
export const DEFAULT_FILTERS: Filters = { categories: [], maxPrice: null, inStockOnly: false, sort: 'relevance' };

// ---------- Pure logic, easy to unit test ----------
export function applyFilters(products: Product[], f: Filters): Product[] {
  const filtered = products.filter(
    (p) =>
      (f.categories.length === 0 || f.categories.includes(p.category)) &&
      (f.maxPrice === null || p.price <= f.maxPrice) &&
      (!f.inStockOnly || p.inStock),
  );
  switch (f.sort) {
    case 'priceLow':
      return filtered.sort((a, b) => a.price - b.price); // filter returned a new array: sorting it is safe
    case 'priceHigh':
      return filtered.sort((a, b) => b.price - a.price);
    case 'rating':
      return filtered.sort((a, b) => b.rating - a.rating);
    case 'relevance':
      return filtered;
  }
}

export function countActive(f: Filters): number {
  return (
    (f.categories.length > 0 ? 1 : 0) +
    (f.maxPrice !== null ? 1 : 0) +
    (f.inStockOnly ? 1 : 0) +
    (f.sort !== 'relevance' ? 1 : 0)
  );
}

// ---------- Screen ----------
export function ProductsScreen({ products }: { products: Product[] }) {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [sheetOpen, setSheetOpen] = useState(false);
  const results = useMemo(() => applyFilters(products, filters), [products, filters]);
  const active = countActive(filters);

  return (
    <View style={styles.screen}>
      <Pressable role="button" onPress={() => setSheetOpen(true)} style={styles.filterButton}>
        <Text style={styles.filterText}>{active > 0 ? `Filters (${active})` : 'Filters'}</Text>
      </Pressable>
      <FlatList
        data={results}
        keyExtractor={(p) => p.id}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.name}>{item.name}</Text>
            <Text>
              £{item.price} {item.inStock ? '' : '(out of stock)'}
            </Text>
          </View>
        )}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text>No products match these filters.</Text>
            <Pressable role="button" onPress={() => setFilters(DEFAULT_FILTERS)}>
              <Text style={styles.link}>Clear filters</Text>
            </Pressable>
          </View>
        }
      />
      <FilterSheet
        visible={sheetOpen}
        applied={filters}
        products={products}
        onApply={(next) => {
          setFilters(next);
          setSheetOpen(false);
        }}
        onClose={() => setSheetOpen(false)}
      />
    </View>
  );
}

// ---------- Sheet ----------
type SheetProps = {
  visible: boolean;
  applied: Filters;
  products: Product[];
  onApply: (f: Filters) => void;
  onClose: () => void;
};

function FilterSheet({ visible, ...rest }: SheetProps) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={rest.onClose}>
      <Pressable style={styles.backdrop} onPress={rest.onClose} accessibilityLabel="Close filters" />
      {/* Mounted only while visible, so each opening starts a fresh draft from the applied filters. */}
      {visible ? <SheetBody {...rest} /> : null}
    </Modal>
  );
}

function SheetBody({ applied, products, onApply, onClose }: Omit<SheetProps, 'visible'>) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(applied);
  const preview = useMemo(() => applyFilters(products, draft).length, [products, draft]);
  const update = (patch: Partial<Filters>) => setDraft((d) => ({ ...d, ...patch }));
  const toggleCategory = (c: Category) =>
    update({ categories: draft.categories.includes(c) ? draft.categories.filter((x) => x !== c) : [...draft.categories, c] });

  return (
    <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]} accessibilityViewIsModal>
      <View style={styles.handle} />
      <View style={styles.sheetHeader}>
        <Text role="heading" style={styles.sheetTitle}>
          Filters
        </Text>
        <Pressable role="button" onPress={onClose} hitSlop={8}>
          <Text style={styles.link}>Cancel</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.sheetContent}>
        <Text style={styles.section}>Category</Text>
        <View style={styles.chips}>
          {CATEGORIES.map((c) => {
            const on = draft.categories.includes(c);
            return (
              <Pressable key={c} role="checkbox" aria-checked={on} onPress={() => toggleCategory(c)} style={[styles.chip, on && styles.chipOn]}>
                <Text style={on ? styles.chipTextOn : undefined}>{c}</Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={styles.section}>Maximum price</Text>
        <View style={styles.chips}>
          {PRICES.map((p) => {
            const on = draft.maxPrice === p;
            return (
              <Pressable key={String(p)} role="radio" aria-checked={on} onPress={() => update({ maxPrice: p })} style={[styles.chip, on && styles.chipOn]}>
                <Text style={on ? styles.chipTextOn : undefined}>{p === null ? 'Any' : `£${p}`}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.switchRow}>
          <Text style={styles.section}>In stock only</Text>
          <Switch
            value={draft.inStockOnly}
            onValueChange={(v) => update({ inStockOnly: v })}
            accessibilityLabel="In stock only"
          />
        </View>

        <Text style={styles.section}>Sort by</Text>
        {SORTS.map((s) => (
          <Pressable key={s.key} role="radio" aria-checked={draft.sort === s.key} onPress={() => update({ sort: s.key })} style={styles.sortRow}>
            <Text>{s.label}</Text>
            <Text>{draft.sort === s.key ? 'Selected' : ''}</Text>
          </Pressable>
        ))}
      </ScrollView>

      <View style={styles.footer}>
        <Pressable role="button" onPress={() => setDraft(DEFAULT_FILTERS)} style={styles.secondary}>
          <Text>Reset</Text>
        </Pressable>
        <Pressable role="button" onPress={() => onApply(draft)} style={styles.primary}>
          <Text style={styles.primaryText}>{preview === 1 ? 'Show 1 result' : `Show ${preview} results`}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  filterButton: { margin: 12, alignSelf: 'flex-start', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, borderWidth: 1 },
  filterText: { fontWeight: '600' },
  row: { paddingHorizontal: 16, paddingVertical: 12 },
  name: { fontSize: 16, fontWeight: '600' },
  empty: { alignItems: 'center', marginTop: 48, gap: 8 },
  link: { fontWeight: '600', color: '#2f6fed' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '85%', backgroundColor: 'white', borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: '#c7c7cc', marginTop: 8 },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16 },
  sheetTitle: { fontSize: 18, fontWeight: '700' },
  sheetContent: { paddingHorizontal: 16, gap: 12 },
  section: { fontSize: 15, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, borderWidth: 1, borderColor: '#c7c7cc' },
  chipOn: { backgroundColor: '#2f6fed', borderColor: '#2f6fed' },
  chipTextOn: { color: 'white' },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sortRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 10 },
  footer: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingTop: 12 },
  secondary: { flex: 1, alignItems: 'center', padding: 14, borderRadius: 10, borderWidth: 1, borderColor: '#c7c7cc' },
  primary: { flex: 2, alignItems: 'center', padding: 14, borderRadius: 10, backgroundColor: '#2f6fed' },
  primaryText: { color: 'white', fontWeight: '600' },
});
```

#### Common mistakes and follow-ups

- **Editing the applied filters directly from the sheet.** Then Cancel has to undo changes. A draft that is discarded makes Cancel free and Apply a single update.
- **Initialising the draft once with `useState(applied)` in a sheet that stays mounted.** The second opening shows the first opening's leftovers. Mount the body only while visible, or key it.
- **Forgetting Android back.** Without `onRequestClose`, the hardware back button does nothing (and older versions warn).
- **Sorting the input array in place.** `products.sort()` mutates props and breaks memoisation; sort a copy (here the array returned by `filter`).
- **Follow-ups to expect:** a draggable sheet with snap points using `@gorhom/bottom-sheet` (built on Reanimated and Gesture Handler) or a native sheet through React Navigation 7's native stack with `presentation: 'formSheet'`; filters stored in route params so they survive navigation and deep links; server-side filtering with debounced requests when the catalogue is large; filter chips above the list that remove one filter each.

### Problem 9: Bug hunt on an orders screen

**The prompt:** "This screen works in the simulator but we get crash reports and complaints that orders appear twice. Review it, list every problem with its symptom, then fix the worst ones."

```tsx
export function OrdersScreen({ api, navigate }: { api: OrdersApi; navigate: (o: Order) => void }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    api.orders(page).then((next) => {
      setOrders([...orders, ...next]);
      setLoading(false);
    });
  }, [page]);

  return (
    <ScrollView>
      {orders.map((order, index) => (
        <TouchableOpacity key={index} onPress={() => navigate(order)}>
          <View>
            <Text>{order.total.toFixed(2)} {order.currency}</Text>
            {order.note && <Text>{order.note}</Text>}
          </View>
        </TouchableOpacity>
      ))}
      {loading && <ActivityIndicator />}
      <Button title="Load more" onPress={() => setPage(page + 1)} />
    </ScrollView>
  );
}
```

**What interviewers look for:** a prioritised list (crashes and data bugs before style), each with a symptom, a cause and a fix; then a clean rewrite of the worst parts.

#### Solution

The problems, worst first:

1. **Crash on long histories.** `ScrollView` plus `map` mounts every order at once and keeps it mounted, so a customer with thousands of orders runs a low-memory Android phone out of memory; the simulator has plenty of memory and little test data. Use `FlatList` with `onEndReached`.
2. **Orders appear twice.** The API pages by number, so an order placed between loading page 1 and page 2 pushes the last row of page 1 onto page 2, and nothing removes duplicates by id. Index keys hide it, because React never warns about a repeated key. De-duplicate by id, and ask for a cursor-based API.
3. **Stale closure loses pages.** `[...orders, ...next]` reads `orders` from the render that started the request. If page 3 is requested before page 2 has landed, whichever arrives last overwrites the other. Use `setOrders((prev) => ...)`, plus an in-flight guard so only one page loads at a time.
4. **Stuck spinner and unhandled rejection.** If `api.orders` rejects, `loading` stays true forever and the rejection is unhandled. Add a `catch` and an error state with retry.
5. **`&&` with a string in JSX.** An empty note happens to be harmless, because React renders nothing for `''`. The same pattern with a number (`order.discount && ...`) puts a bare `0` outside `<Text>`: an error in development on 0.89 and a crash on older versions. Use `order.note ? <Text>...</Text> : null`.
6. **Index keys.** Rows keep the wrong identity when the list changes. Key by `order.id`.
7. **Money formatting.** `toFixed(2)` ignores the currency's decimal places and the user's locale. Use `Intl.NumberFormat(locale, { style: 'currency', currency })`, which Hermes supports. Also ask whether `total` can arrive as a string or `null`: then `toFixed` throws and crashes the screen.
8. **Accessibility and touch.** `TouchableOpacity` with no role; prefer `Pressable` with `role="button"` and a label that reads the order meaningfully.

The fixed core:

```tsx
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Text, View } from 'react-native';

type Order = { id: string; total: number; currency: string; note: string | null };
interface OrdersApi {
  orders(page: number, signal: AbortSignal): Promise<{ orders: Order[]; hasMore: boolean }>;
}

const OrderRow = memo(function OrderRow({ order, onOpen }: { order: Order; onOpen: (o: Order) => void }) {
  const amount = new Intl.NumberFormat(undefined, { style: 'currency', currency: order.currency }).format(order.total);
  return (
    <Pressable role="button" accessibilityLabel={`Order for ${amount}`} onPress={() => onOpen(order)}>
      <View>
        <Text>{amount}</Text>
        {order.note ? <Text>{order.note}</Text> : null}
      </View>
    </Pressable>
  );
});

export function OrdersScreen({ api, navigate }: { api: OrdersApi; navigate: (o: Order) => void }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [status, setStatus] = useState<'loading' | 'idle' | 'error' | 'done'>('loading');
  const nextPage = useRef(1);
  const inFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);

  const loadMore = useCallback(async () => {
    if (inFlight.current || status === 'done') return;
    inFlight.current = true;
    const mine = new AbortController();
    controller.current = mine;
    setStatus('loading');
    try {
      const result = await api.orders(nextPage.current, mine.signal);
      if (mine.signal.aborted) return;
      nextPage.current += 1;
      setOrders((prev) => {
        const seen = new Set(prev.map((o) => o.id));
        return [...prev, ...result.orders.filter((o) => !seen.has(o.id))];
      });
      setStatus(result.hasMore ? 'idle' : 'done');
    } catch {
      if (!mine.signal.aborted) setStatus('error');
    } finally {
      if (controller.current === mine) inFlight.current = false;
    }
  }, [api, status]);

  useEffect(() => {
    void loadMore();
    return () => {
      controller.current?.abort(); // Strict Mode's first run is aborted and its response ignored
      inFlight.current = false; // and the remount is allowed to start again
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- first page only; later pages come from scrolling
  }, [api]);

  return (
    <FlatList
      data={orders}
      keyExtractor={(o) => o.id}
      renderItem={({ item }) => <OrderRow order={item} onOpen={navigate} />}
      onEndReached={() => {
        if (status !== 'error') void loadMore(); // after a failure, wait for a tap instead of looping
      }}
      onEndReachedThreshold={0.5}
      ListFooterComponent={
        status === 'loading' ? (
          <ActivityIndicator />
        ) : status === 'error' ? (
          <Pressable role="button" onPress={loadMore}>
            <Text>Could not load orders. Tap to retry.</Text>
          </Pressable>
        ) : undefined
      }
    />
  );
}
```

> [!TIP]
> In a bug hunt, say the symptom before the cause: "users see duplicates because...". It shows you think from the user's report to the code, which is what an on-call engineer does. Then fix in order of user impact, not in order of appearance in the file.

#### Common mistakes and follow-ups

- **Fixing style first.** Renaming variables while a crash is on the table reads as poor prioritisation.
- **Skipping the `&&` check, or calling the empty string a crash.** It is the classic React Native-specific trap in review rounds; scan every `&&` in JSX for numbers, and know that `''` renders nothing.
- **Over-correcting.** Rewriting the whole screen in a new architecture when the interviewer asked for a review. Fix, explain, and suggest the larger refactor in words.
- **Follow-ups to expect:** how you would have caught these earlier (Strict Mode in development, a lint rule against `&&` with non-booleans in JSX, a test that pages twice quickly); moving the pagination into TanStack Query's `useInfiniteQuery`; how you would verify the fix against the crash reports (release health in Sentry or Crashlytics, filtered by the new build).

## Recap

- Clarify states and scope first, write the types and an API interface with a fake, and build the happy path end to end before polishing.
- Keep components thin: a custom hook owns state as a discriminated union or reducer, cancellation and guards; the API is injected so the hook is testable.
- Debounce with an effect and a cleanup; abort superseded requests; check `signal.aborted` or a generation after every `await`; tag results with the query they belong to.
- Guard `onEndReached` and submits with refs, not state; de-duplicate pages by id.
- Use `FlatList` or FlashList v2 with stable keys, memoised rows and right-sized images; with FlashList, remember that rows are recycled (`recyclingKey`, `useRecyclingState`).
- Handle the keyboard with `react-native-keyboard-controller` (`KeyboardAvoidingView` for composers, `KeyboardAwareScrollView` for forms) and use `submitBehavior`, not the removed `blurOnSubmit`.
- Compute time from a stored deadline, refresh on `AppState` changes, and use notifications for alerts in the background.
- Offline-first in a round: local state is the truth, persist after hydration only, coalesce an outbox and sync it in order with a reentrancy guard.
- Keep the user's data on refresh failure, separate first-load from refresh UI, and use a draft state for anything with Apply and Cancel.
- Finish with a React Native Testing Library test (awaited in version 14) of the race or failure path you fixed, or a specific spoken plan for it.
