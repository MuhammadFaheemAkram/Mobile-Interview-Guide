---
title: SOLID & Design Principles in TypeScript
summary: SOLID, DRY, KISS, YAGNI, composition, the Law of Demeter, cohesion and coupling applied to TypeScript modules, React components and hooks, with React Native refactors and the trade-offs a senior engineer weighs.
level: advanced
tags: [architecture, solid, design-principles, typescript, react, hooks, composition, dependency-inversion, coupling]
checked: 2026-12-23
---

## Overview

SOLID was written for class-based object-oriented code. A modern React Native codebase has very few classes: it has **modules**, **functions**, **components** and **hooks**. The principles still apply, but the unit they apply to changes, and an interviewer will notice whether you have translated them or are reciting the Java version.

| Principle | Classic statement | What it means in a React Native codebase |
| --- | --- | --- |
| **S**ingle responsibility | A class has one reason to change | A component, hook or module serves one actor: design, product rules, backend contract or platform |
| **O**pen/closed | Open for extension, closed for modification | Add a payment method or a card type by adding a file and registering it, not by editing a 300-line `switch` in the screen |
| **L**iskov substitution | Subtypes honour the contract of the base type | Any object that satisfies a TypeScript interface, and any component that claims to be a `Button`, behaves the way callers expect |
| **I**nterface segregation | Clients depend only on what they use | Props, hook return values and service interfaces stay narrow; a row component takes `name` and `avatarUrl`, not the whole `User` |
| **D**ependency inversion | High-level policy owns abstractions; details implement them | A feature declares the port it needs (`QuoteSource`); the networking code implements it; the app wires them together |

Around SOLID sit a handful of other principles that matter more day to day: **DRY** (one source of truth for each piece of knowledge), **KISS**, **YAGNI**, **composition over inheritance** (which React enforces almost by design), the **Law of Demeter**, and **high cohesion with low coupling**. Interviewers ask about all of them because they are the vocabulary for code review: "this hook has two reasons to change", "this screen knows too much about the API shape".

> [!NOTE]
> **Coming from Flutter or iOS:** in Swift you apply SOLID to types and protocols, and the compiler enforces module boundaries with `internal` and `public`. In Dart you apply it to classes and widgets. In TypeScript the nearest equivalents are the **ES module** (its exports are its public API) and the **interface or type** (structural, so a value conforms just by having the right shape). A React custom hook plays the role a view model or a Bloc plays for you: it is where screen logic lives and where SRP is usually won or lost.

## How it works under the hood

### Structural typing changes how contracts work

Swift protocols and Kotlin interfaces are **nominal**: a type conforms only if it declares `: Protocol`. TypeScript is **structural**: a value satisfies an interface if it has the required members with compatible types. No `implements` keyword is needed.

```typescript
interface Clock {
  now(): number;
}

// No "implements Clock" anywhere, yet both satisfy it.
const systemClock = { now: () => Date.now() };
const fixedClock = { now: () => 1_700_000_000_000 };

function isExpired(expiresAt: number, clock: Clock): boolean {
  return clock.now() >= expiresAt;
}
```

Three consequences for design principles:

1. **Dependency inversion is cheap.** A test fake is an object literal. You rarely need a mocking library to substitute a dependency, which makes "inject it" an easy recommendation in review.
2. **Liskov violations hide better.** Anything with the right shape type-checks, including an object whose `save` throws "not supported". The compiler checks shape, never behaviour.
3. **Interface segregation is free at the call site.** A function can declare `(clock: Pick<Services, 'clock'>)` or a small inline type, and every larger object still satisfies it.

### The module is the unit of encapsulation

An ES module has its own scope. Anything not exported is private, and the exports are the public API. Metro (the React Native bundler) evaluates each module once and caches the result, so a module-level variable behaves like a singleton for the life of the JavaScript runtime.

That gives TypeScript a different toolbox from Swift's access control:

| Swift or Kotlin | TypeScript and React Native |
| --- | --- |
| `private` and `fileprivate` | Not exported from the module, or a `#private` class field |
| `internal` (module-wide) | Exported from a file but not re-exported from the package's `index.ts` or `exports` map |
| `public` | Re-exported from the package entry point |
| Separate Swift package or Gradle module | A workspace package in a monorepo, with its own `package.json` |
| Compiler rejects an illegal import | Only a lint rule rejects it (covered in the Dependency Injection & Modularisation topic) |

The last row is the important one. In TypeScript, any file can import any other file by relative path. Boundaries exist only if tooling enforces them, so "principles turn into compiler errors" (a nice property of Swift packages) becomes "principles turn into lint errors" here.

### Components and hooks are where responsibilities pile up

A React component is a function from props and state to UI. A screen component is tempting to grow because hooks let you put anything in it: `useEffect` for fetching, `useState` for form fields, inline formatting, analytics calls, navigation. Nothing pushes back until the file is 600 lines.

The useful split for SRP in React Native is by **actor**, the person or system that asks for a change:

```mermaid
flowchart LR
  Design["Design team"] --> View["Presentational components"]
  Product["Product rules"] --> Domain["Pure domain functions"]
  Backend["Backend contract"] --> Data["API client and mappers"]
  UX["Screen behaviour"] --> Hook["Screen hook or view model"]
  Platform["OS and SDKs"] --> Adapters["Adapters over native modules"]
```

Each box is a different file (often a different folder), and each one can change without touching the others.

### Principles are about who pays for a change

Every principle answers the same question: **when this changes, how many files and people are affected?** SRP limits the reasons a unit changes. OCP limits edits to working code. LSP stops a substitution from breaking callers. ISP limits who recompiles, re-renders or re-tests when an API grows. DIP limits which way change ripples. In a React Native team of 20 engineers working in one repository, that translates into merge conflicts, review load, flaky tests and the size of an over-the-air update's blast radius.

## Code examples

The examples use a ride-booking app: request a quote, pick a payment method, book a ride.

### S: Single Responsibility Principle

A typical first version of a checkout screen does everything:

```tsx
// CheckoutScreen.tsx: before. One file, six reasons to change.
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAnalytics, logEvent } from '@react-native-firebase/analytics';

export function CheckoutScreen({ route, navigation }: any) {
  const [quote, setQuote] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Backend contract: URL, headers and JSON shape
    fetch(`https://api.example.com/v2/quotes/${route.params.quoteId}`)
      .then((r) => r.json())
      .then((json) => {
        setQuote(json);
        setLoading(false);
      });
  }, [route.params.quoteId]);

  if (loading) return <ActivityIndicator />;

  // Product rule: promo discount capped at 30 percent
  const discount = Math.min(quote.promo_pct ?? 0, 30);
  const total = (quote.fare_cents * (100 - discount)) / 100;

  const book = async () => {
    const token = await AsyncStorage.getItem('token'); // Persistence detail
    await fetch('https://api.example.com/v2/rides', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ quote_id: quote.id }),
    });
    await logEvent(getAnalytics(), 'ride_booked', { total }); // Analytics detail
    navigation.replace('Trip'); // Navigation decision
  };

  return (
    <View>
      {/* Formatting rule, done inline */}
      <Text>{`PKR ${(total / 100).toFixed(2)}`}</Text>
      <Pressable onPress={book}><Text>Book</Text></Pressable>
    </View>
  );
}
```

The actors are: backend (URL and JSON field names), product (discount cap), design (layout and currency format), analytics (event names), platform (token storage), and navigation. Here is the same screen split by actor:

```typescript
// domain/pricing.ts: product rules as pure functions. No React, no I/O.
export interface Quote {
  id: string;
  fareMinor: number;      // minor units, e.g. paisa or cents
  promoPercent: number;
  currency: string;
}

export const MAX_PROMO_PERCENT = 30;

export function totalFor(quote: Quote): number {
  const discount = Math.min(quote.promoPercent, MAX_PROMO_PERCENT);
  return Math.round((quote.fareMinor * (100 - discount)) / 100);
}
```

```typescript
// data/quoteApi.ts: the backend contract and its mapping, in one place.
import type { Quote } from '../domain/pricing';

interface QuoteDto {
  id: string;
  fare_cents: number;
  promo_pct?: number | null;
  currency: string;
}

const toQuote = (dto: QuoteDto): Quote => ({
  id: dto.id,
  fareMinor: dto.fare_cents,
  promoPercent: dto.promo_pct ?? 0,
  currency: dto.currency,
});

export function createQuoteApi(http: { get<T>(path: string): Promise<T>; post<T>(path: string, body: unknown): Promise<T> }) {
  return {
    async getQuote(id: string): Promise<Quote> {
      return toQuote(await http.get<QuoteDto>(`/v2/quotes/${id}`));
    },
    async book(quoteId: string): Promise<{ rideId: string }> {
      // The server allows one ride per quote, so quote_id doubles as the idempotency key.
      return http.post('/v2/rides', { quote_id: quoteId });
    },
  };
}
export type QuoteApi = ReturnType<typeof createQuoteApi>;
```

```typescript
// features/checkout/useCheckout.ts: screen behaviour. Testable with renderHook.
import { useCallback, useEffect, useRef, useState } from 'react';
import { totalFor, type Quote } from '../../domain/pricing';
import type { QuoteApi } from '../../data/quoteApi';

type CheckoutState =
  | { status: 'loading' }
  | { status: 'ready'; quote: Quote; total: number }
  | { status: 'booking'; quote: Quote; total: number }
  | { status: 'error'; message: string };

export function useCheckout(
  quoteId: string,
  deps: { api: QuoteApi; track: (event: string, props?: object) => void },
  onBooked: (rideId: string) => void, // navigation stays outside the hook
) {
  const [state, setState] = useState<CheckoutState>({ status: 'loading' });
  const { api, track } = deps;
  const inFlight = useRef(false); // set at once: a second tap can arrive before the re-render

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' }); // a new quoteId must not leave the old fare bookable
    api.getQuote(quoteId).then(
      (quote) => !cancelled && setState({ status: 'ready', quote, total: totalFor(quote) }),
      () => !cancelled && setState({ status: 'error', message: 'Could not load the fare' }),
    );
    return () => {
      cancelled = true; // ignore a late response after unmount or a new quoteId
    };
  }, [api, quoteId]);

  const book = useCallback(async () => {
    if (state.status !== 'ready' || inFlight.current) return;
    const { quote, total } = state;
    inFlight.current = true;
    setState({ status: 'booking', quote, total });
    let rideId: string;
    try {
      ({ rideId } = await api.book(quote.id));
    } catch {
      // After a timeout the ride may exist, so never claim "failed, try again".
      setState((s) =>
        s.status === 'booking' && s.quote.id === quote.id
          ? { status: 'error', message: 'Could not confirm the booking. Check your rides.' }
          : s,
      );
      return;
    } finally {
      inFlight.current = false;
    }
    track('ride_booked', { total });
    onBooked(rideId);
  }, [api, onBooked, state, track]);

  return { state, book };
}
```

```tsx
// features/checkout/CheckoutView.tsx: presentation only. Storybook-friendly.
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { formatMoney } from '../../ui/formatMoney';

type Props = {
  status: 'loading' | 'ready' | 'booking' | 'error';
  totalMinor?: number;
  currency?: string;
  errorMessage?: string;
  onBook: () => void;
};

export function CheckoutView({ status, totalMinor, currency, errorMessage, onBook }: Props) {
  if (status === 'loading') return <ActivityIndicator />;
  if (status === 'error') return <Text role="alert">{errorMessage}</Text>;
  return (
    <View>
      <Text>{formatMoney(totalMinor!, currency!)}</Text>
      <Pressable role="button" aria-disabled={status === 'booking'} disabled={status === 'booking'} onPress={onBook}>
        <Text>{status === 'booking' ? 'Booking...' : 'Book'}</Text>
      </Pressable>
    </View>
  );
}
```

The screen component is now a few lines of glue: read the route param, get dependencies from context, call the hook, render the view, and pass a navigation callback. The discount cap is tested with a plain Jest test in microseconds; the API mapping is tested with a fixture; the hook is tested with stub dependencies; the view is reviewed in Storybook.

> [!SENIOR]
> Do not stop at "I would split it". Say **how far** and **why**: one pure domain file, one data file, one hook and one view is enough until a second reason to change appears inside one of them. Splitting the hook into `useQuote`, `useBooking` and `useCheckoutAnalytics` on day one is ceremony. Also say what you would do with an existing 600-line screen in production: extract pure functions first (zero risk), then the API client, then the hook, each in its own pull request with tests added before the move.

### O: Open/Closed Principle

The checkout supports cash, card and wallet. The first version uses a `switch` inside the screen:

```tsx
// Every new payment method edits this component, its tests and its imports.
function PaymentRow({ method }: { method: PaymentMethod }) {
  switch (method.kind) {
    case 'cash':
      return <Text>Cash</Text>;
    case 'card':
      return <Text>{`Card ending ${method.last4}`}</Text>;
    case 'wallet':
      return <Text>{`Wallet balance ${method.balanceMinor}`}</Text>;
  }
}
```

There are two honest answers, and the senior skill is choosing between them.

**Option 1: keep the closed union and rely on exhaustiveness.** If the set of methods is fixed and owned by one team, a discriminated union with an exhaustive check is the best design. Adding a case produces a compile error in every switch that ends with that check, which is a checklist, not a violation.

```typescript
type PaymentMethod =
  | { kind: 'cash' }
  | { kind: 'card'; last4: string; brand: 'visa' | 'mastercard' }
  | { kind: 'wallet'; balanceMinor: number };

function assertNever(value: never): never {
  throw new Error(`Unhandled case: ${JSON.stringify(value)}`);
}

export function paymentLabel(method: PaymentMethod): string {
  switch (method.kind) {
    case 'cash':
      return 'Cash';
    case 'card':
      return `${method.brand.toUpperCase()} ending ${method.last4}`;
    case 'wallet':
      return 'Wallet';
    default:
      return assertNever(method); // compile error here if a new kind is added
  }
}
```

**Option 2: a registry when the set grows independently.** If payment methods are added by different teams, vary per market, or arrive from the server, use a registry. Each method is a module that registers a descriptor; the screen iterates the registry and never names a specific method.

```typescript
// payments/registry.ts
import type { ComponentType } from 'react';

export interface PaymentPlugin<TConfig = unknown> {
  kind: string;                                  // 'cash', 'card', 'jazzcash', ...
  isAvailable(market: string): boolean;
  Row: ComponentType<{ config: TConfig; selected: boolean }>;
  authorise(amountMinor: number, config: TConfig): Promise<{ token: string }>;
}

const plugins = new Map<string, PaymentPlugin<any>>();

export function registerPayment(plugin: PaymentPlugin<any>): void {
  if (plugins.has(plugin.kind)) throw new Error(`Duplicate payment plugin ${plugin.kind}`);
  plugins.set(plugin.kind, plugin);
}

export function paymentsFor(market: string): PaymentPlugin<any>[] {
  return [...plugins.values()].filter((p) => p.isAvailable(market));
}
```

```typescript
// app/registerPayments.ts: the composition root decides what exists.
import { registerPayment } from '../payments/registry';
import { cashPlugin } from '../payments/cash';
import { cardPlugin } from '../payments/card';
import { walletPlugin } from '../payments/wallet';

export function registerPayments(): void {
  [cashPlugin, cardPlugin, walletPlugin].forEach(registerPayment);
}
```

Adding a method is now one new folder and one line in the composition root. The trade-off: you lose exhaustive checking (the compiler cannot tell you that the refund flow forgot the new method), so the plugin interface must carry every operation the app needs, and you need a contract test that runs against every registered plugin.

> [!TIP]
> A quick rule: **if the cases change together with the code that switches on them, use a union. If they change independently, use a registry.** This is the expression problem, and naming it in an interview signals depth.

### L: Liskov Substitution Principle

LSP in TypeScript applies to anything that claims to satisfy an interface, and to components that claim to be drop-in replacements.

**A storage example.** The app defines a key-value port and three implementations:

```typescript
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}
```

A `SecureKeyValueStore` backed by the iOS Keychain and Android Keystore is added to hold tokens. Someone then uses it to cache the 400 KB ride history because "it satisfies `KeyValueStore`". Secure storage is slow, and some secure storage libraries document a size limit on values, so large writes fail or are painfully slow. The type checker was satisfied; the behavioural contract ("can hold any string at normal speed") was not.

The fix is to model capabilities honestly instead of pretending every store is equal:

```typescript
// Separate contracts for separate guarantees.
export interface SecretStore {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>; // small values only, documented
}

export interface CacheStore {
  get(key: string): string | undefined;               // synchronous, e.g. MMKV
  set(key: string, value: string): void;
}
```

Now a token service takes a `SecretStore` and a history cache takes a `CacheStore`, and passing the wrong one is a type error.

**A component example.** A design-system `Button` is used across 200 screens. A team builds `AnimatedButton` "with the same props" but:

- ignores `disabled` while the press animation runs, so double taps book two rides;
- does not forward `role="button"` and `aria-disabled`, so screen readers announce it as text;
- calls `onPress` on press-in instead of press-out, so a scroll gesture triggers it.

Every one of those is an LSP break: callers that worked with `Button` break with the "substitute". The defence is a **shared contract test** that every button-like component runs:

```tsx
// ui/__tests__/buttonContract.tsx
import { render, screen, userEvent } from '@testing-library/react-native';
import type { ComponentType } from 'react';

type ButtonLike = ComponentType<{ label: string; onPress: () => void; disabled?: boolean }>;

export function runButtonContract(name: string, Button: ButtonLike) {
  describe(`${name} honours the Button contract`, () => {
    it('exposes the button role and label', async () => {
      await render(<Button label="Book" onPress={() => {}} />);
      expect(screen.getByRole('button', { name: 'Book' })).toBeOnTheScreen();
    });

    it('does not call onPress when disabled', async () => {
      const user = userEvent.setup();
      const onPress = jest.fn();
      await render(<Button label="Book" onPress={onPress} disabled />);
      await user.press(screen.getByRole('button', { name: 'Book' }));
      expect(onPress).not.toHaveBeenCalled();
    });
  });
}
```

> [!TRAP]
> "LSP is about inheritance, and React has no inheritance, so it does not apply." It applies to every interface, every component that advertises compatible props, and every test fake. A fake repository that resolves synchronously where the real one is asynchronous breaks LSP too: tests pass and production shows a loading flash or a race.

### I: Interface Segregation Principle

ISP shows up in three places in a React Native app: **props**, **hook return values** and **service interfaces**.

**Props.** Passing a whole domain object to a leaf component couples it to every field of that object.

```tsx
// Before: DriverRow depends on the entire Driver model (40 fields).
function DriverRow({ driver }: { driver: Driver }) {
  return <Text>{driver.profile.displayName}</Text>;
}

// After: it depends on exactly what it renders.
type DriverRowProps = { name: string; rating: number; avatarUrl?: string };

function DriverRow({ name, rating, avatarUrl }: DriverRowProps) {
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {avatarUrl ? <Avatar uri={avatarUrl} /> : null}
      <Text>{name}</Text>
      <Text>{rating.toFixed(1)}</Text>
    </View>
  );
}
```

The narrow version renders in Storybook without a fake 40-field object, survives a backend rename of `profile.displayName`, and memoises better because primitive props compare by value.

**Hooks.** A `useSession()` hook that returns `{ user, token, refresh, logout, preferences, setPreference, featureFlags, ... }` from one context means every consumer re-renders when any of those change (the Context topic covers why). Split by role: `useCurrentUser()`, `useAuthActions()`, `useFeatureFlag(name)`.

**Services.** A fat `UserService` interface with ten methods forces every fake to implement ten methods. Define role interfaces and let one object satisfy several:

```typescript
export interface ProfileReader {
  getProfile(): Promise<Profile>;
}
export interface ProfileWriter {
  updateName(name: string): Promise<void>;
}
export interface AccountDeletion {
  deleteAccount(reason: string): Promise<void>;
}

// One implementation can satisfy all three.
export function createUserService(http: Http): ProfileReader & ProfileWriter & AccountDeletion {
  return {
    getProfile: () => http.get('/me'),
    updateName: (name) => http.post('/me/name', { name }),
    deleteAccount: (reason) => http.post('/me/delete', { reason }),
  };
}

// The edit-name hook asks only for what it uses.
export function useEditName(deps: ProfileReader & ProfileWriter) {
  /* ... */
}
```

### D: Dependency Inversion Principle

DIP is about the **direction** of imports. The booking feature needs quotes. If it imports `../../network/quoteClient`, then the feature depends on networking: it cannot be built, tested or moved without it, and changes to HTTP details ripple into the feature.

Inverting it means the feature **owns the port** and the data layer implements it:

```mermaid
flowchart LR
  subgraph Feature["features/booking"]
    Hook["useBooking"]
    Port["QuoteSource interface"]
  end
  subgraph Data["data/quotes"]
    Impl["httpQuoteSource"]
  end
  App["App composition root"] --> Impl
  App --> Hook
  Hook --> Port
  Impl --> Port
```

```typescript
// features/booking/ports.ts: owned by the feature, written in its language.
export interface QuoteSource {
  quotesFor(pickup: LatLng, dropoff: LatLng, signal?: AbortSignal): Promise<RideQuote[]>;
}
```

```typescript
// data/quotes/httpQuoteSource.ts: depends on the feature's port, not the reverse.
import type { QuoteSource } from '../../features/booking/ports';
import type { Http } from '../http';

export function createHttpQuoteSource(http: Http): QuoteSource {
  return {
    async quotesFor(pickup, dropoff, signal) {
      const dtos = await http.get<QuoteDto[]>(
        `/v3/quotes?from=${pickup.lat},${pickup.lng}&to=${dropoff.lat},${dropoff.lng}`,
        { signal },
      );
      return dtos.map(toRideQuote);
    },
  };
}
```

```tsx
// app/AppDependencies.tsx: the only place that knows both sides.
import { createContext, use, type ReactNode } from 'react';
import type { QuoteSource } from '../features/booking/ports';

export interface AppDependencies {
  quotes: QuoteSource;
  track: (event: string, props?: Record<string, unknown>) => void;
}

const DependenciesContext = createContext<AppDependencies | null>(null);

export function DependenciesProvider({ value, children }: { value: AppDependencies; children: ReactNode }) {
  // React 19: the context object itself can be rendered as the provider.
  return <DependenciesContext value={value}>{children}</DependenciesContext>;
}

export function useDependencies(): AppDependencies {
  const deps = use(DependenciesContext);
  if (!deps) throw new Error('useDependencies must be used inside DependenciesProvider');
  return deps;
}
```

In a test, the provider receives `{ quotes: { quotesFor: async () => [fixtureQuote] }, track: jest.fn() }`. No `jest.mock` of module paths is needed, and the test does not break when the HTTP client file is renamed. The Dependency Injection & Modularisation topic goes further into scopes, lifetimes and package boundaries.

> [!TRAP]
> "`jest.mock('../network/quoteClient')` is dependency injection." It is module interception: the test reaches into the module system and replaces a file by path. It works, and it is sometimes the pragmatic choice for third-party modules, but the production code still has a hard import. Rename the file and every test that mocks its path fails; move the function to another file and the test silently mocks the wrong module. Real DI passes the dependency in.

### DRY: duplicated code versus duplicated knowledge

DRY is about **knowledge**, not text. Two functions that look identical but encode different rules should stay separate; one rule encoded in two places should be merged.

```typescript
// Looks duplicated, is not: two different business rules that happen to match today.
export const getsPriorityDispatch = (rating: number) => rating >= 4.8;
export const showsTopRatedBadge = (rating: number) => rating >= 4.8;

// Is duplicated: the same rule (the currency's minor unit) hard-coded twice.
const fare = `PKR ${(fareMinor / 100).toFixed(2)}`;         // in CheckoutView
const refund = `PKR ${(refundMinor / 100).toFixed(2)}`;     // in RefundRow
// Fix: one formatter that knows each currency's minor unit (yen has none, the Kuwaiti dinar has three digits).
```

```typescript
// ui/formatMoney.ts: one place for the knowledge "how money is displayed".
const formatters = new Map<string, Intl.NumberFormat>();

// ISO 4217 minor units that are not 2 (excerpt). Do not read them from the formatter: locale data
// says how many decimals to SHOW, and for PKR that can be 0, which would print 100 times the fare.
const MINOR_DIGITS: Record<string, number> = { JPY: 0, KRW: 0, VND: 0, KWD: 3, BHD: 3, OMR: 3, JOD: 3, TND: 3 };

export function formatMoney(minor: number, currency: string, locale = 'en-PK'): string {
  const digits = MINOR_DIGITS[currency] ?? 2;
  const key = `${locale}:${currency}`;
  let fmt = formatters.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    formatters.set(key, fmt); // constructing formatters is not free; cache them
  }
  return fmt.format(minor / 10 ** digits);
}
```

Hermes has supported `Intl.NumberFormat` for years, so this works in a release build on both platforms.

> [!WARNING]
> Over-applying DRY across features creates a `shared/utils` or `common` package that every team edits. One "small" change to a shared helper then forces every feature to re-test, and in a monorepo every package that depends on it is marked as affected in CI. Duplicating a ten-line mapper in two features is often the cheaper trade.

### KISS and YAGNI

KISS: prefer the simplest design that meets today's requirements. YAGNI: do not build for requirements you only imagine. In React Native the common YAGNI failures are:

- a generic `BaseRepository<T>` with caching, pagination and offline sync for an app with three GET requests;
- an event bus "for decoupling" when two components share a parent;
- a global store for state that one screen uses;
- a plugin system for one payment provider;
- abstracting `fetch` behind an interface that nobody substitutes, not even in tests (tests use MSW at the network layer instead).

The counterweight: some decisions are expensive to reverse later. Typed API boundaries, a navigation structure that can take deep links, and a folder layout by feature are cheap on day one and costly to retrofit. A senior answer distinguishes **reversible** decisions (keep simple, change later) from **one-way doors** (spend a little time now).

### Composition over inheritance

React made this choice for you: components do not extend each other. The React team has long recommended composition over component inheritance. You compose with:

| Mechanism | Example | Replaces |
| --- | --- | --- |
| `children` and slot props | `<Card header={<Title />} footer={<Actions />}>` | A `BaseCard` subclass with overridable render methods |
| Custom hooks | `useCountdown`, `usePermission('camera')` | A base screen class with shared lifecycle logic |
| Wrapper components | `<RequireAuth>`, `<ErrorBoundary>` | A base class that checks auth in `componentDidMount` |
| Higher-order components (less common now) | `withFeatureFlag(Screen, 'new_checkout')` | Subclass that overrides `render` |
| Plain function composition | `withRetry(withTimeout(fetchQuotes))` | Template method in a base service class |

Where classes still appear in modern React Native code: error boundaries (which must be class components; the Component Patterns & Error Boundaries topic covers them), small stateful services such as a WebSocket client or an outbox queue, and custom `Error` subclasses (`class NetworkError extends Error`). Inheritance of `Error` is fine because the contract is tiny and stable.

### Law of Demeter: talk to your neighbours

A unit should talk to its direct collaborators, not reach through them. In React Native this shows up as long property chains into store state or API objects:

```tsx
// Reaches through four objects: any reshaping of state breaks this component.
const city = useStore((s) => s.session.user.profile.address.city);
```

```typescript
// Fix: a selector owned by the module that owns the state shape.
// session/selectors.ts
export const selectHomeCity = (s: RootState) => s.session.user?.profile.address?.city ?? null;
```

```tsx
const city = useStore(selectHomeCity);
```

The selector is the "neighbour". When the backend moves `address` under `user.addresses[0]`, only the selector changes. Fluent APIs (`items.filter(...).map(...)`, builder chains, `z.object(...).strict()`) are not Demeter violations: each call returns a new value of a type you already depend on.

### Cohesion and coupling

**Cohesion** is how strongly the contents of a module belong together; **coupling** is how much modules depend on each other. The goal is high cohesion and low coupling.

| Smell | Low cohesion or high coupling | Better |
| --- | --- | --- |
| `utils.ts` with date, money, string and permission helpers | Low cohesion: unrelated reasons to change | `money/`, `dates/`, `permissions/` |
| `features/rides` importing `features/wallet/components/BalancePill` by deep path | High coupling to wallet internals | Wallet exports `BalancePill` from its public entry, or the shared piece moves to the design system |
| A screen reading five global stores | High coupling to global state | A screen hook that selects what it needs and exposes a narrow view state |
| Folders `components/`, `hooks/`, `screens/`, `services/` at the root | Low cohesion: one feature is spread over four folders | Feature folders, each holding its own screens, hooks and data |

### Functional core, imperative shell

A principle that fits TypeScript and React especially well: keep **decisions** in pure functions (the functional core) and **effects** at the edges (the imperative shell: hooks, API clients, native modules). The pricing function, the state reducer, the form validation schema and the "can this ride be cancelled for free?" rule are all pure. They need no mocks, run in microseconds, and are safe to share between the app, a web dashboard and the backend's Node services. It is the same idea as the pure state-transition logic inside a Bloc or a TCA reducer, and it is the single most useful refactor in a large React Native codebase.

## Pitfalls and interview traps

> [!TRAP]
> "SRP means a component should do one thing." At what level? Rendering a whole checkout is one thing at one level and twenty things at another. The useful definition is **one reason to change**, meaning one actor who requests changes. A `Money` module with ten functions can be perfectly single-responsibility.

> [!TRAP]
> "Every service needs an interface." An interface that has one implementation and is never substituted, not even in tests, is noise. Add the seam where substitution is real: I/O (network, storage, native modules), time, randomness, analytics and third-party SDKs.

> [!TRAP]
> "TypeScript enforces the contract." It enforces **shape**. It does not check that `remove` actually removes, that a promise eventually settles, or that `onPress` is not called while disabled. Behavioural contracts need tests, and shared contract tests are how you enforce LSP across implementations.

> [!TRAP]
> "Our `any` is temporary." `any` switches off every principle above: substitution is unchecked, interfaces are unbounded and refactors are blind. Use `unknown` at boundaries and narrow it (for example with a zod schema at the API edge).

> [!WARNING]
> A `BaseScreen` wrapper that every screen must use (with analytics, auth, error handling, keyboard handling and theme baked in) recreates the base view controller problem. Every screen depends on every concern; removing one requires checking all screens. Prefer small, opt-in hooks and wrappers.

> [!TRAP]
> "Dependency inversion means using a DI container." Passing a dependency as an argument or through context, wired in one composition root, is DI and satisfies DIP when the consumer owns the interface. Containers are optional and uncommon in React Native.

> [!WARNING]
> Abstractions have a runtime cost in React that they do not have in Swift: each wrapper component adds a fiber, each context adds a provider, and each new object or function prop can defeat memoisation. The React Compiler 1.0 removes much of the manual `useMemo` and `useCallback` work, but it does not remove an unnecessary provider layer. Measure before adding layers to hot paths such as list rows.

## Interview questions

### Q1. How do SOLID principles translate to a React Native codebase that has almost no classes?

The unit changes but the questions stay the same. Instead of classes, I apply SOLID to **modules, components, hooks and service objects**. Single responsibility becomes "this hook or component serves one actor": product rules in pure domain functions, the backend contract in an API module with mappers, screen behaviour in a hook, layout in presentational components. Open/closed becomes registries and composition: adding a payment method or a feed card type should mean adding a module and registering it, not editing a giant `switch` in the screen. Liskov applies to anything that satisfies an interface structurally and to components that claim to be drop-in replacements, such as a custom button. Interface segregation shows up as narrow props, narrow hook return values and role interfaces for services. Dependency inversion is about import direction: the feature declares the port it needs and the data layer implements it, wired in a composition root through context or parameters.

The practical payoff is the same as in native code: fast pure tests, screens that can be reviewed in Storybook, features that teams can own without merge conflicts, and changes with a small blast radius, which matters even more when you ship over-the-air updates.

### Q2. Show an SRP violation you typically see in React Native and how you split it.

The classic is the screen component that fetches with `fetch` inside a `useEffect`, parses JSON with snake_case field names, applies a business rule such as a promo cap, formats currency inline, reads the token from AsyncStorage, logs analytics and calls `navigation.replace`. That is at least five actors: backend, product, design, analytics and platform.

I split by actor. The business rule becomes a pure function in a domain file. The backend contract becomes an API module with a DTO type and a mapper to a domain type, so snake_case never leaks past it. Screen behaviour moves into a hook (`useCheckout`) that receives its dependencies and exposes a discriminated union state plus intents like `book()`. The view becomes a presentational component that takes primitive props. Navigation is passed as a callback so the hook does not import the navigator. Formatting goes into a shared `formatMoney` built on `Intl.NumberFormat`.

I would not go further, for example one hook per concern, until a real second reason to change shows up. On an existing screen I extract pure functions first because they carry no risk, then the API module, then the hook, each in a separate pull request with tests written before the move.

### Q3. When would you use a discriminated union with an exhaustive switch, and when a registry? Which one follows the Open/Closed Principle?

They trade in opposite directions, which is the expression problem. A union with an exhaustive switch and an `assertNever` default is closed for new cases but open for new operations: adding a function over the union is easy and checked, adding a case forces an edit in every switch, and the compiler finds them all. A registry of plugin objects is open for new cases but closed for new operations: a new plugin is a new module, but adding an operation means changing the interface and every plugin.

So I ask what grows and who owns it. Ride states, navigation routes, API error categories and form steps are fixed sets that one team reasons about exhaustively; a union is right, and the compile error on a new case is a feature. Payment providers per market, server-driven feed cards, analytics sinks and feature modules in a super app grow independently and are often owned by different teams; a registry populated in the composition root is right. Both follow OCP in their own axis. The senior part is admitting what you lose with a registry, exhaustive checking, and replacing it with a contract test that runs over every registered plugin.

### Q4. TypeScript is structurally typed. How does that affect the Liskov Substitution Principle?

Structural typing means any value with the right shape satisfies an interface, without declaring it. That makes substitution easy, which is great for fakes and adapters, but it also makes accidental substitution easy. An object whose `set` throws for large values, or a fake whose promise resolves synchronously, type-checks perfectly. The compiler checks members and their types, never behaviour, preconditions or timing.

So LSP in TypeScript is mostly enforced by **naming capabilities honestly** and by **contract tests**. If secure storage cannot hold large values, it should not implement the general `KeyValueStore`; give it a `SecretStore` interface so the type system can separate them. If several components claim to be buttons, run the same contract test (role, label, disabled behaviour, press-out semantics) over each. If there are several implementations of a repository, including the in-memory fake used in tests, run one shared test suite over all of them so the fake cannot drift from the real one.

### Q5. What is wrong with this component from an Interface Segregation point of view?

```tsx
type Props = { ride: Ride; user: User; onAction: (action: string, payload?: unknown) => void };

export const RideSummaryRow = memo(function RideSummaryRow({ ride, user, onAction }: Props) {
  return (
    <Pressable onPress={() => onAction('open', ride.id)}>
      <Text>{ride.dropoff.name}</Text>
      <Text>{user.locale === 'ur-PK' ? ride.fare.displayUr : ride.fare.display}</Text>
    </Pressable>
  );
});
```

The row depends on two large domain objects but uses three fields. Every change to `Ride` or `User` types touches it, Storybook needs full fake objects, and `memo` is weakened because the parent probably creates new `ride` objects on every refetch even when the three fields are unchanged. The `onAction` callback is a stringly typed fat interface: it can be called with any action, the parent has to switch on strings, and nothing stops a typo.

I would pass exactly what it renders and exactly the intent it raises: `{ destination: string; fareLabel: string; onPress: () => void }`, or `onOpen(rideId)` if the row should own its id. The locale decision moves up to whoever formats the fare, which is a presentation concern of the list's view model, not the row. The row becomes trivially reusable in the history screen and the receipt screen.

### Q6. What is the difference between dependency inversion, dependency injection and inversion of control, in TypeScript terms?

**Dependency inversion** is a design principle about the direction of source dependencies: the high-level module (a feature) defines the interface it needs, and low-level modules (networking, storage, native SDK adapters) import and implement it. You can see it in the import graph.

**Dependency injection** is a technique: a unit receives its collaborators instead of creating or importing them. In TypeScript and React that means function parameters, factory functions that close over their dependencies (`createQuoteApi(http)`), constructor parameters for the few classes you have, and React context for supplying dependencies down the tree.

**Inversion of control** is the general idea that a framework calls your code. React calling your component and running your effects, React Navigation mounting your screen, and Jest calling your test are all IoC.

You can inject a concrete module without inverting the dependency, and you get some testability but the feature still imports the data layer's types. You get the full benefit when the injected abstraction is owned by the consumer.

### Q7. In dependency inversion, which package should own the interface, and why?

The consumer. If the booking feature needs quotes, `QuoteSource` lives in the booking feature (or in a tiny `booking-domain` package), written in the feature's language: `quotesFor(pickup, dropoff)`. The data package imports that type and provides `createHttpQuoteSource`. The app shell is the only package that imports both and wires them.

If the networking package defined `NetworkQuoteClient` and the feature imported it, nothing is inverted: the feature still cannot build without networking, and the interface tends to mirror the implementation, with URL builders, headers and HTTP status codes leaking into feature code. Consumer-owned interfaces also stay small, which gives interface segregation for free. The cost is that a widely used capability may be described slightly differently in several features; for genuinely shared capabilities, a thin interface package that both sides depend on is the usual compromise.

### Q8. What does this print, and why?

```typescript
interface Logger {
  log(msg: string): void;
}

class ConsoleLogger implements Logger {
  prefix = '[app]';
  log(msg: string) {
    console.log(`${this.prefix} ${msg}`);
  }
}

const logger: Logger = new ConsoleLogger();
const { log } = logger;

try {
  log('booted');
} catch (e) {
  console.log('error:', (e as Error).constructor.name);
}
```

It prints `error: TypeError`. Destructuring `log` detaches the method from its object. Class bodies run in strict mode, so when `log` is called as a plain function `this` is `undefined`, and reading `this.prefix` throws a `TypeError`. The interface did not protect us: `Logger` says nothing about whether `log` can be called unbound.

This is a real substitution trap. If a hook stores `logger.log` in a ref or passes it as a callback, a class-based implementation breaks while an object-literal implementation built from closures works. Either make implementations safe to detach (arrow function properties, or factories that close over state instead of using `this`), or never detach methods. In React Native code I prefer factory functions returning plain objects for services, which avoids `this` entirely.

### Q9. DRY is a core principle. When is duplication the right call?

When the duplicated code encodes **different knowledge** that happens to look the same today, or when sharing it would couple teams more than the duplication costs. Two validation rules that both say "at least 8 characters" might be a password policy and a promo code format; they will diverge, and merging them means the next change to one breaks the other.

Across packages in a monorepo, sharing also has a cost that is easy to miss: the shared package becomes a dependency of every feature, a change to it marks every feature as affected in CI, and its owners become a bottleneck. For a small mapper or a formatting helper used in two features, I often accept duplication and revisit when there is a third use with the same reason to change (the "rule of three"). What I never duplicate is a single piece of business knowledge, such as how a currency's minor units work, the token refresh logic or the cancellation fee rule, because divergence there becomes a production bug.

### Q10. Why does React favour composition over inheritance, and where do classes still belong in a modern React Native codebase?

Component inheritance creates hidden coupling: a subclass depends on the base's lifecycle methods and internal state, every base change risks every subclass, and it is hard to combine two behaviours, because a class can extend only one base. React's model is composition: `children` and slot props for structure, custom hooks for reusable stateful logic, wrapper components for cross-cutting concerns like auth gates or error boundaries, and plain function composition for services. Hooks in particular let you combine any number of behaviours in one component without a hierarchy.

Classes still belong in a few places. Error boundaries must be class components, because only classes can implement `getDerivedStateFromError` and `componentDidCatch`. Small long-lived services with internal state, such as a WebSocket connection manager or an offline outbox, can be clearer as classes with `#private` fields. Error types (`class PaymentDeclinedError extends Error`) are a good use of inheritance because the contract is tiny and `instanceof` checks are useful. Outside those, I reach for functions.

### Q11. Explain the Law of Demeter with a React Native example. When is a long property chain acceptable?

The Law of Demeter says a unit should talk only to its immediate collaborators. In React Native the typical violation is a component selecting `state.session.user.profile.address.city` from a store, or a view reading `response.data.items[0].driver.vehicle.plate` straight from an API response. The component now depends on the shape of four or five objects it does not own; a backend or store reshape breaks UI code in many places.

The fix is to give the component a neighbour: a selector owned by the module that owns the state shape (`selectHomeCity`), or a mapper at the API boundary that produces a flat view model (`plateNumber`). Then a reshape changes one function.

Long chains are fine when they are **fluent APIs on a type you already depend on**: `rides.filter(isActive).map(toRow)`, a zod schema builder, `Gesture.Pan().onUpdate(...).onEnd(...)` from Gesture Handler. Each call returns a value of a type the caller already knows; you are not navigating someone else's object graph.

### Q12. How do you think about cohesion and coupling at the folder and package level in a large React Native app?

I organise by **feature** first and by layer inside each feature, because that gives cohesion: everything about booking lives under `features/booking`, so a booking change touches one folder and one owner. Root-level `components/`, `hooks/`, `services/` folders have low cohesion: a single feature change touches four folders and the files have unrelated reasons to change.

For coupling I look at the import graph. Features should not deep-import each other's internals. Each feature exposes a small public API from its entry file (a screen, a hook or two, maybe a type), and cross-feature needs either go through that API, move down into a shared domain or design-system package, or go through events or navigation. Shared packages should be stable and low-churn; a `common` package that changes in every pull request is a sign that feature logic has leaked into it. In a monorepo I make this measurable: lint rules for allowed imports, a dependency graph check in CI, and CODEOWNERS on shared packages.

### Q13. What does "functional core, imperative shell" mean, and how does it apply to React Native?

It means putting decisions in pure functions and pushing side effects to the edges. The core takes data in and returns data out: pricing, validation, state transitions in a reducer, "is this ride cancellable for free", sorting and grouping for a list. The shell performs effects: hooks that fetch, API clients, native module adapters, navigation, analytics.

In React Native this matters for three reasons. Pure functions are tested with plain Jest in microseconds, no rendering or mocks. They are portable: the same pricing module can run in the app, in a web admin tool and on a Node backend. And they are safe for the React Compiler and for concurrent rendering, because they have no hidden side effects. A reducer passed to `useReducer` or a Redux Toolkit slice is exactly a functional core, which is why reducers are such a natural fit, and it is the same idea as a TCA reducer or a Bloc's event handling for someone coming from iOS or Flutter.

### Q14. What is wrong with this code from a design-principles point of view?

```typescript
// analytics.ts
import { getAnalytics, logEvent } from '@react-native-firebase/analytics';
import { Mixpanel } from 'mixpanel-react-native';

const mixpanel = new Mixpanel('TOKEN', true);
mixpanel.init();

export async function track(event: string, props: Record<string, unknown>) {
  await logEvent(getAnalytics(), event, props);
  mixpanel.track(event, props);
  if (event === 'ride_booked') {
    await fetch('https://api.example.com/attribution', { method: 'POST', body: JSON.stringify(props) });
  }
}
```

Several things. It violates **SRP**: one function knows two SDKs and a product rule about attribution. It violates **OCP**: adding a third sink or a second attributed event edits this function. It violates **DIP**: every feature that imports `track` now transitively imports both SDKs, so a unit test of a checkout hook loads native modules unless someone mocks them by path. Initialisation runs as a **module side effect** on first import, so import order decides when Mixpanel starts, and tests that import any feature start it too. And `track` awaits network calls, so a slow sink delays the caller; analytics should be fire-and-forget.

I would define a small `AnalyticsSink` interface, implement one adapter per SDK, compose them in a fan-out `createAnalytics([firebaseSink, mixpanelSink])` that catches errors per sink and does not block the caller, initialise in the composition root, and move the attribution rule into its own listener that subscribes to `ride_booked`. Features receive `track` through context.

### Q15. How do you apply these principles in code review without being dogmatic?

I tie every comment to a cost the team actually pays. "This hook has two reasons to change" is useful when those reasons are real and owned by different people, for example the backend contract and a product rule. "This should be an interface" is useful when there is a real substitution, usually in tests. If neither is true, I let it go or mark it as optional.

I also scale the bar with the blast radius. Code in a shared package, the design system or the payment flow gets strict review. A prototype behind a feature flag or an internal debug screen gets a lighter touch. And I prefer to encode agreements in tooling rather than in comments: lint rules for import boundaries and `no-explicit-any`, a pull request template that asks "what is the test seam", a few documented examples of the target structure. That turns principles into defaults new joiners pick up without me repeating them in every review.

### Q16. You inherit a 3,000-line React Native screen in the payments flow with no tests. How do you approach it?

Carefully, because payments is high risk and the screen works today. First I add a safety net: an end-to-end or integration test of the main paths (pay with card, pay with wallet, declined card) using React Native Testing Library with the network mocked by MSW, plus a Maestro or Detox flow if one exists. Without that I would not move code.

Then I refactor from the inside out in small pull requests. Step one, extract pure functions (fee calculation, validation, formatting) and unit test them; that is zero risk. Step two, extract the API calls into a module with DTO mapping. Step three, move state and effects into a `usePaymentScreen` hook with a discriminated union state, covered by hook tests with stub dependencies. Step four, split the JSX into presentational components that go into Storybook. Each step is behind no flag because behaviour does not change, but I release them in separate builds and watch error rates and payment conversion in the dashboard. I would also time-box it: the goal is a screen the team can change safely, not a perfect architecture.

### Q17. How do SOLID ideas map between Swift, Kotlin, Dart and TypeScript, and what is different in TypeScript?

The intent is identical; the enforcement differs. In Swift and Kotlin, interfaces are nominal and module access control (`internal`, `public`) is enforced by the compiler, so DIP and module boundaries show up as compile errors. In Dart, interfaces are implicit for classes but still nominal, and library privacy uses the underscore prefix.

TypeScript differs in three ways. Typing is structural, so substitution is easy and fakes are object literals, but accidental conformance is also easy, which pushes LSP enforcement into tests. Encapsulation is per ES module and per package `exports` map, and any file can import any other file by path unless lint rules stop it, so boundaries are a tooling decision. And the dominant building blocks are functions, closures and hooks rather than classes, so SRP and ISP are mostly about hooks, props and module APIs. When I move between the platforms I keep the principles and change the mechanism: protocol plus initialiser injection in Swift, interface plus constructor injection with Hilt in Kotlin, abstract class plus a provider in Flutter, interface plus factory and context in React Native.

### Q18. YAGNI says not to build for the future, but some architecture decisions are expensive to change later. How do you balance them?

I separate reversible decisions from one-way doors. Reversible decisions, such as whether to add an interface over a service, whether to introduce a state library, or how to split a hook, stay simple until there is a concrete need, because changing them later costs a refactor in one place.

One-way doors deserve a little upfront thought because the cost of change grows with the codebase: a feature-based folder structure, a typed API boundary with mappers (so the backend shape does not spread through 200 components), a navigation structure that supports deep links and auth gating, a design-token system instead of hard-coded colours, and a monorepo layout if several apps will share code. None of these take long on day one, and each is weeks of work to retrofit at 300 screens. I explain the choice in a short decision record so the team knows why it exists and when it can be revisited.

## Problem solving

### Problem 1: Make a booking hook testable without `jest.mock`

This hook is hard to test. Refactor it so a test can supply fakes without intercepting modules, and write one test for the "no drivers" case.

```tsx
import { useEffect, useState } from 'react';
import { getQuotes } from '../../network/quotes';
import { currentLocation } from '../../native/location';
import { getAnalytics, logEvent } from '@react-native-firebase/analytics';

export function useRideOptions(dropoff: LatLng) {
  const [options, setOptions] = useState<RideQuote[] | null>(null);
  const [empty, setEmpty] = useState(false);

  useEffect(() => {
    (async () => {
      const here = await currentLocation();
      const quotes = await getQuotes(here, dropoff);
      setOptions(quotes);
      setEmpty(quotes.length === 0);
      if (quotes.length === 0) await logEvent(getAnalytics(), 'no_drivers', { lat: here.lat });
    })();
  }, [dropoff]);

  return { options, empty };
}
```

#### Solution

The hook hard-imports three dependencies, keeps two pieces of state that can contradict each other, ignores errors and has no cancellation. Make the feature own its ports, inject them, and model state as one union.

```tsx
// features/booking/ports.ts
export interface LocationSource {
  current(): Promise<LatLng>;
}
export interface QuoteSource {
  quotesFor(pickup: LatLng, dropoff: LatLng, signal?: AbortSignal): Promise<RideQuote[]>;
}
export type Track = (event: string, props?: Record<string, unknown>) => void;

export interface RideOptionsDeps {
  location: LocationSource;
  quotes: QuoteSource;
  track: Track;
}
```

```tsx
// features/booking/useRideOptions.ts
import { useEffect, useState } from 'react';
import type { RideOptionsDeps } from './ports';

export type RideOptionsState =
  | { status: 'loading' }
  | { status: 'options'; quotes: RideQuote[] }
  | { status: 'noDrivers' }
  | { status: 'error' };

export function useRideOptions(dropoff: LatLng, deps: RideOptionsDeps): RideOptionsState {
  const [state, setState] = useState<RideOptionsState>({ status: 'loading' });
  const { location, quotes, track } = deps;

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });

    (async () => {
      try {
        const here = await location.current();
        const result = await quotes.quotesFor(here, dropoff, controller.signal);
        if (controller.signal.aborted) return;
        if (result.length === 0) {
          setState({ status: 'noDrivers' });
          track('no_drivers'); // fire and forget; no coordinates sent without a reason
        } else {
          setState({ status: 'options', quotes: result });
        }
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error' });
      }
    })();

    return () => controller.abort(); // cancels the request when dropoff changes or on unmount
  }, [dropoff, location, quotes, track]);

  return state;
}
```

```tsx
// features/booking/__tests__/useRideOptions.test.ts
import { renderHook, waitFor } from '@testing-library/react-native';
import { useRideOptions } from '../useRideOptions';

const dropoff = { lat: 31.52, lng: 74.35 };

it('reports noDrivers and tracks it when there are no quotes', async () => {
  const track = jest.fn();
  const deps = {
    location: { current: async () => ({ lat: 31.5, lng: 74.3 }) },
    quotes: { quotesFor: async () => [] },
    track,
  };

  const { result } = await renderHook(() => useRideOptions(dropoff, deps));

  await waitFor(() => expect(result.current).toEqual({ status: 'noDrivers' }));
  expect(track).toHaveBeenCalledWith('no_drivers');
});
```

Note that `deps` is created once outside the render callback. If it were created inside `renderHook`'s callback, every render would produce new objects, the effect dependencies would change, and the effect would loop. In the app, the screen reads stable dependencies from context, so the same rule holds naturally. The `dropoff` object must also be stable (memoised or held in state) for the same reason.

### Problem 2: Fix a Liskov violation in a cache family

An app has a `Cache` interface with two implementations. Bugs appear only when the disk cache is used. Find the violation and fix the design.

```typescript
interface Cache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T, ttlMs?: number): void;
}

class MemoryCache<T> implements Cache<T> {
  #store = new Map<string, { value: T; expiresAt: number }>();
  get(key: string) {
    const hit = this.#store.get(key);
    if (!hit || hit.expiresAt < Date.now()) return undefined;
    return hit.value;
  }
  set(key: string, value: T, ttlMs = 60_000) {
    this.#store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
}

class DiskCache<T> implements Cache<T> {
  constructor(private storage: { getString(k: string): string | undefined; set(k: string, v: string): void }) {}
  get(key: string) {
    const raw = this.storage.getString(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  }
  set(key: string, value: T) {
    // ttl ignored: "disk entries live forever"
    this.storage.set(key, JSON.stringify(value));
  }
}
```

#### Solution

`DiskCache` weakens the postcondition of `set`: callers pass a TTL and expect expired data to disappear, but disk entries never expire, so stale fares and stale driver locations come back after a restart. It also changes values silently: anything that does not survive JSON (a `Date`, a `Map`, `undefined` fields, class instances) comes back as a different type, which breaks the implicit contract "you get back what you put in".

Fix both by honouring TTL in the disk implementation and by restricting what a serialising cache can hold, so the type system rejects values that would not round-trip:

```typescript
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface Cache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T, ttlMs: number): void; // TTL is now required and part of the contract
}

// T must be a type alias such as `type Fare = {...}`: an interface has no implicit index signature.
class DiskCache<T extends Json> implements Cache<T> {
  constructor(
    private storage: { getString(k: string): string | undefined; set(k: string, v: string): void; delete(k: string): void },
    private now: () => number = Date.now,
  ) {}

  get(key: string): T | undefined {
    const raw = this.storage.getString(key);
    if (!raw) return undefined;
    const entry = JSON.parse(raw) as { value: T; savedAt: number; ttlMs: number };
    const age = this.now() - entry.savedAt;
    // Same expiry as MemoryCache. A negative age means the phone's clock moved back: treat it as stale.
    if (!(age >= 0 && age < entry.ttlMs)) {
      this.storage.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    this.storage.set(key, JSON.stringify({ value, savedAt: this.now(), ttlMs }));
  }
}
```

Then write one contract test suite, parameterised over a factory, that both implementations run: "returns what was set", "returns undefined after TTL" (using an injected clock), and "overwrites on set". The injected `now` makes the expiry test deterministic. Making TTL required also removes the hidden default of 60 seconds that only one implementation had.

### Problem 3: Turn a screen-level switch into an open extension point

A home feed renders cards by type with a `switch` in `FeedScreen`. Six teams now own card types, and the backend adds new types each sprint. Older app versions must skip unknown types instead of crashing. Design the extension point.

#### Solution

Use a registry keyed by the server's card type, with a typed descriptor that owns parsing and rendering. Unknown types are skipped and reported, which is what makes old builds safe when the server ships a new card.

```tsx
// feed/cardRegistry.ts
import type { ComponentType } from 'react';
import { z } from 'zod';

export interface CardDescriptor<T> {
  type: string;
  schema: z.ZodType<T>;              // validates the server payload at the boundary
  Component: ComponentType<{ data: T }>;
  estimatedHeight: number;           // helps list virtualisation
}

const registry = new Map<string, CardDescriptor<any>>();

export function registerCard<T>(descriptor: CardDescriptor<T>) {
  registry.set(descriptor.type, descriptor);
}

export type ResolvedCard = { key: string; descriptor: CardDescriptor<any>; data: unknown };

export function resolveCards(
  raw: Array<{ id: string; type: string; payload: unknown }>,
  report: (reason: string, type: string) => void,
): ResolvedCard[] {
  const out: ResolvedCard[] = [];
  for (const item of raw) {
    const descriptor = registry.get(item.type);
    if (!descriptor) {
      report('unknown_card_type', item.type); // old app version, new server card
      continue;
    }
    const parsed = descriptor.schema.safeParse(item.payload);
    if (!parsed.success) {
      report('invalid_card_payload', item.type);
      continue;
    }
    out.push({ key: item.id, descriptor, data: parsed.data });
  }
  return out;
}
```

```tsx
// feed/FeedList.tsx
import { FlatList } from 'react-native';
import type { ResolvedCard } from './cardRegistry';

export function FeedList({ cards }: { cards: ResolvedCard[] }) {
  return (
    <FlatList
      data={cards}
      keyExtractor={(c) => c.key}
      renderItem={({ item }) => {
        const { Component } = item.descriptor;
        return <Component data={item.data} />;
      }}
    />
  );
}
```

Each team ships `registerCard({ type: 'promo_banner', schema, Component, estimatedHeight })` from its own package, and the app shell registers all of them at startup. Validation happens once at the boundary, so card components receive typed data. The trade-offs to mention: exhaustiveness is gone (so add a contract test that renders every registered card with a fixture), the registry is global module state (so reset it between tests), and a misbehaving card can crash the list (so wrap each card in an error boundary that renders nothing and reports, owned by the feed team).

## Recap

- SOLID still applies in React Native, but to modules, hooks, components and service objects rather than class hierarchies.
- SRP: split by actor. Product rules in pure functions, backend contract in an API module with mappers, screen behaviour in a hook, layout in presentational components.
- OCP: unions with `assertNever` when cases change with the code; registries when cases are added independently. Name the expression problem.
- LSP: structural typing checks shape, not behaviour. Model capabilities honestly and use shared contract tests for implementations and drop-in components.
- ISP: narrow props, narrow hook return values, role interfaces for services. Narrow props also memoise better.
- DIP: the consumer owns the interface; data code implements it; the composition root wires them through parameters or context. `jest.mock` by path is not DI.
- DRY is about knowledge, not text. Avoid a churning `common` package; duplicate small helpers across features when it lowers coupling.
- Composition over inheritance is React's default: children, slots, hooks and wrappers. Classes remain for error boundaries, some stateful services and error types.
- Law of Demeter: selectors and boundary mappers stop components reaching through object graphs.
- Functional core, imperative shell: decisions in pure functions, effects at the edges. It is the most valuable refactor in a large React Native app.
