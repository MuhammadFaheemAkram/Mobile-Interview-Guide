---
title: Dependency Injection & Modularisation
summary: Dependency injection in TypeScript and React (parameters, factories, context, composition roots, scopes and lifetimes, containers and why most React Native teams skip them), then modularisation with feature packages, monorepo workspaces, public APIs, Metro configuration and boundary enforcement in CI.
level: senior
tags: [architecture, dependency-injection, composition-root, context, scopes, modularisation, monorepo, workspaces, eslint, boundaries, feature-modules]
checked: 2026-12-23
---

## Overview

Dependency injection (DI) and modularisation answer two questions every growing app faces:

- **Who creates things, and how does code get what it needs?** DI says: a unit receives its collaborators from outside instead of creating or importing them. That makes code testable, configurable per environment and replaceable without edits.
- **How is the codebase divided so teams can work independently?** Modularisation says: split the code into units with explicit public APIs and explicit dependencies, and enforce the boundaries with tooling.

On iOS you might use initialiser injection with a hand-written container or a library such as Factory or swift-dependencies, and Swift packages for modules. On Android, Hilt and Gradle modules. In Flutter, constructor injection with `get_it`, Riverpod or `RepositoryProvider`, and Dart packages. React Native has **no standard DI library** and **no compiler-enforced modules**. Instead:

| Concern | Typical React Native answer |
| --- | --- |
| Passing dependencies | Function parameters, factory functions that close over dependencies, and React context |
| Where objects are created | A composition root: `createDependencies()` called once in the app shell |
| Lifetimes | App scope (created once), session scope (recreated on login), flow or screen scope (created by a provider for a subtree) |
| Test substitution | Provide fakes through the same parameters or providers; `jest.mock` only for third-party modules |
| Modules | Feature folders first, then workspace packages in a monorepo (Yarn, pnpm or Bun workspaces) |
| Boundaries | ESLint rules, package `exports` maps, dependency graph checks in CI and CODEOWNERS |

Senior interviews look for judgement: knowing that context is a fine DI mechanism if the value is stable, recognising the service locator trap, scoping user data so it does not leak across logins, and knowing what modularisation buys in a JavaScript app (ownership and boundaries, faster type-checking and tests) and what it does not (Metro still bundles everything into one JavaScript bundle by default).

> [!NOTE]
> **Coming from Flutter or iOS:** React context is the nearest thing to SwiftUI's `@Environment` or Flutter's `InheritedWidget` and `Provider`: a value supplied to a subtree and read by descendants. A composition root is the same idea everywhere. A workspace package in a JavaScript monorepo plays the role of a Swift package or a Dart package in a melos workspace, but nothing stops a file from importing another package's internal file by path unless you configure tooling to stop it.

## How it works under the hood

### The forms of injection in TypeScript

| Form | Example | Strengths | Weaknesses |
| --- | --- | --- | --- |
| **Parameter injection** | `rebookRide(rideId, deps)` or `useCheckout(quoteId, deps)` | Explicit, typed, trivial to test | Long parameter lists if overused |
| **Factory closure** | `createRideRepository(http)` returns an object whose methods close over `http` | Encapsulation without classes; dependencies fixed at creation | Needs a composition root to call factories in order |
| **Constructor injection** | `new Outbox(http, storage)` | Familiar from Swift and Kotlin | Classes bring `this` binding pitfalls |
| **Context** | `<DependenciesContext value={deps}>` then `use(DependenciesContext)` | No prop drilling; scoped to a subtree; easy overrides in tests and stories | Consumers depend on the context; misuse turns it into a service locator |
| **Default parameters** | `createHttp({ fetchImpl = fetch })` | Production path needs no wiring; tests override | Hidden default can be forgotten in tests |
| **Module interception** | `jest.mock('../data/rides')` | Works on code that hard-imports | Not DI: code still has a fixed import; tests couple to file paths |

The healthiest pattern combines them: **factories** build services in the composition root, **context** carries the resulting object graph to screens, and **parameters** pass dependencies from a screen into its view model hook. Hooks then never look anything up themselves, which keeps them pure functions of their inputs and easy to test.

### The composition root

The composition root is the one place where concrete implementations are chosen and wired. Everything else depends on interfaces.

```mermaid
flowchart TD
  Entry["index.js: AppRegistry"] --> Root["App component"]
  Root --> Create["createAppDependencies: http, storage, analytics, flags"]
  Root --> AppProvider["AppDependencies provider"]
  AppProvider --> Session["Session provider: keyed by user id"]
  Session --> CreateS["createSessionDependencies: repositories, websocket, outbox"]
  Session --> Nav["Navigation container and screens"]
  Nav --> Flow["Flow provider: booking draft store"]
```

Three properties matter:

1. **It runs once per scope.** App-scoped objects are created once for the process. Session-scoped objects are created on login and discarded on logout.
2. **It is the only file that imports implementations.** Features import interfaces and hooks; the root imports `createHttpRideRepository`. That is what makes the dependency rule hold.
3. **It is environment-aware.** It picks the API base URL, the analytics sinks and the feature-flag source from build configuration, and in tests or Storybook a different root builds fakes.

### Context mechanics that matter for DI

React re-renders every consumer of a context when the provider's `value` changes by identity (`Object.is`). For DI this has two consequences:

- **The dependency object must be stable.** Create it once (in module scope for tests, with `useState(() => create())` or `useMemo` in a component, or outside React entirely) and never inline a new object in the provider's `value`. An unstable value re-renders the whole app on every render of the root.
- **Keep DI context separate from state context.** Dependencies rarely change; state changes all the time. Mixing them (`{ api, user, cart }`) makes every service consumer re-render when the cart changes. The Context topic covers splitting.

React 19 lets you render the context itself as the provider (`<DependenciesContext value={deps}>`) and read it with `use(DependenciesContext)`, which, unlike `useContext`, can be called conditionally.

### Dependency injection versus service locator

A **service locator** is a global registry that code asks for what it needs: `locator.get(RideRepository)`. It hides dependencies, fails at runtime when a registration is missing, and makes tests depend on global setup.

`useDependencies()` read deep inside many hooks drifts towards a service locator. The tell is a hook that reads `useDependencies()` and uses three services nobody can see from its signature. The mitigation is a convention:

- **Screens** read from context (they are part of the composition edge).
- **View model hooks and use cases** receive dependencies as **parameters** from the screen.
- **Leaf components** receive data and callbacks, not services.

That keeps the graph visible in the code and makes `renderHook` tests trivial.

### Scopes and lifetimes

| Scope | Created | Destroyed | Examples |
| --- | --- | --- | --- |
| **App** | At startup, once | Never (process end) | HTTP transport, analytics, crash reporting, feature-flag client, storage adapters |
| **Session** | After sign-in | On sign-out or account switch | Repositories with user caches, WebSocket to the user's channel, outbox, query client cache contents |
| **Flow** | When a flow's navigator mounts | When it unmounts | Booking draft store, checkout state machine |
| **Screen** | With the screen | With the screen | View model state, request controllers |

The most common production bug in this area is **session leakage**: user-scoped state held in app-scoped singletons. The next user sees the previous user's cached rides, receives their socket messages, or sends their outbox commands. The robust fix is structural: render the session subtree with `key={userId}` so React unmounts and remounts it, and create session services inside that subtree. On logout, also clear persisted caches (the query cache if it is persisted, MMKV namespaces, secure storage tokens).

### DI containers in React Native

Libraries such as InversifyJS and tsyringe resolve constructor parameters automatically using decorators and runtime type metadata (`reflect-metadata` with TypeScript's `emitDecoratorMetadata`). In React Native this is awkward:

- Metro transpiles TypeScript with Babel, which strips types and does not emit decorator metadata by default; you need extra Babel plugins and a `reflect-metadata` polyfill.
- Decorators push you towards classes and `this`, which fits poorly with hooks and function components.
- Resolution failures move from compile time to runtime, on a user's device.
- The container hides the object graph that a composition root makes explicit.

Function-based containers such as Awilix avoid decorators, but the question remains what they add over a typed `createDependencies()` function. Most React Native teams, including large ones, use hand-written composition roots plus context. A container can make sense in a very large codebase with dozens of modules contributing registrations, but even there a typed **module registration** interface (shown later) usually gives the same benefit with compile-time safety.

| Platform | Common DI | React Native equivalent |
| --- | --- | --- |
| Android | Hilt with scopes and code generation | Composition root, context, `key`-based session scope |
| iOS | Initialiser injection, swift-dependencies, Factory | Parameters and factories, context for the environment |
| Flutter | `get_it`, Riverpod, `RepositoryProvider` | Context for DI; Riverpod's state role is split out to query and store libraries |

### Modularisation: what it buys in a JavaScript app

In native apps, modularisation is partly about build speed: Swift and Kotlin compile per module, and caching unchanged modules saves minutes. React Native is different:

- **Metro bundles one JavaScript bundle** for the app by default. Splitting code into packages does not, by itself, shrink the bundle or speed up the release bundling step.
- **Type-checking and tests get faster.** TypeScript project references and per-package Jest runs let CI check only affected packages.
- **Ownership and boundaries are the main win.** A package with a public API, an owner and explicit dependencies stops accidental coupling, which is the real cost driver at 10 or more engineers.
- **Reuse across apps.** A rider app and a driver app, or a consumer app and an internal tool, can share the design system, the HTTP layer and domain packages.
- **Native code packaging.** A package can contain iOS and Android code and be autolinked, which is how internal native modules are shared.

```mermaid
flowchart TD
  App["apps/rider: composition root and navigation"] --> Booking["features/booking"]
  App --> Wallet["features/wallet"]
  App --> History["features/ride-history"]
  Booking --> DS["shared/design-system"]
  Wallet --> DS
  History --> DS
  Booking --> Domain["shared/domain"]
  Wallet --> Domain
  History --> Domain
  Booking --> Data["shared/data: http, storage"]
  Wallet --> Data
  History --> Data
  Driver["apps/driver"] --> DS
  Driver --> Domain
  Driver --> Data
```

Rules for the graph: **apps depend on features; features depend on shared packages; features do not depend on each other** except through a deliberate public API or an interface package; shared packages never depend on features. Cycles are forbidden.

### Levels of modularity

| Level | Mechanism | Enforcement | When |
| --- | --- | --- | --- |
| 1. Feature folders | `src/features/booking/index.ts` | Lint rules on import paths | Up to roughly 10 engineers, one app |
| 2. Workspace packages | `packages/feature-booking/package.json` in a monorepo | Lint plus declared dependencies plus `exports` maps | Several teams, or more than one app |
| 3. Published internal packages | Versioned packages on a private registry | Semantic versioning and release process | Sharing across repositories, or with other organisations |
| 4. Separate bundles | Module Federation with Re.Pack, or several React Native surfaces in a brownfield app | Runtime contracts | Super apps, independent release trains per mini app |

Most teams should be at level 1 or 2. Level 3 adds release overhead for every change. Level 4 is a platform decision with large costs (runtime version alignment, shared dependency negotiation, debugging across bundles), covered in the Brownfield Integration & App Lifecycle topic and the super-app system design case study.

### What a workspace package looks like to Metro

A package in a JavaScript monorepo is a folder with a `package.json`. With Yarn, pnpm or Bun workspaces, the app's `node_modules` contains a symlink to it. Metro follows symlinks and resolves the package's entry through its `exports` field (package exports resolution is enabled by default in recent React Native versions), or through `main` and the legacy `react-native` field.

Two mechanics cause most monorepo bugs:

- **Duplicate React.** If a package installs its own copy of `react` or `react-native`, the app has two Reacts, and hooks throw "Invalid hook call". Shared packages must declare `react` and `react-native` as **peer dependencies** and dev dependencies only, and the workspace must resolve them to one copy.
- **Watch folders.** Metro only watches files under its project root and `watchFolders`. Expo's default Metro configuration detects monorepos automatically in recent SDKs; in a bare React Native app you add the monorepo root to `watchFolders` and add the root `node_modules` to `resolver.nodeModulesPaths`.

### Barrel files and import cost

A barrel is an `index.ts` that re-exports many modules. Barrels are convenient as a public API, but in React Native they have costs:

- Metro does not tree-shake on its own (Expo adds it, for production builds only), so importing one function from a barrel bundles every module it re-exports.
- At runtime, every re-exported module is **evaluated** at the first import unless inline requires defer it, which adds startup work.
- Large barrels make circular imports likely, which Metro reports as "Require cycle" warnings in development and which can produce `undefined` values at startup.

So keep public entry points **small and intentional** (the few things other packages may use), prefer subpath exports for distinct areas (`@rider/design-system/button`), and never create a barrel that re-exports a whole feature's internals.

## Code examples

### A typed composition root with scopes

```typescript
// apps/rider/src/di/createAppDependencies.ts: app scope.
import { createHttp } from '@rider/data/http';
import { createMmkvStorage, createSecureStorage } from '@rider/data/storage';
import { createAnalytics, firebaseSink, consoleSink } from '@rider/analytics';
import { createFlags } from '@rider/flags';
import { createTokenStore } from '@rider/auth';

export interface AppConfig {
  apiBaseUrl: string;
  env: 'development' | 'staging' | 'production';
}

export function createAppDependencies(config: AppConfig) {
  const storage = createMmkvStorage('app');
  const tokens = createTokenStore({ storage: createSecureStorage() }); // Keychain and Keystore, never plain MMKV
  const http = createHttp({ baseUrl: config.apiBaseUrl, getToken: tokens.access });
  const analytics = createAnalytics(config.env === 'production' ? [firebaseSink()] : [consoleSink()]);
  const flags = createFlags({ http, storage });

  return { config, storage, tokens, http, analytics, flags };
}
export type AppDependencies = ReturnType<typeof createAppDependencies>;
```

```typescript
// apps/rider/src/di/createSessionDependencies.ts: recreated per signed-in user.
import { createHttpRideHistoryRepository } from '@rider/feature-ride-history/data';
import { createHttpWalletRepository } from '@rider/feature-wallet/data';
import { createRealtime } from '@rider/data/realtime';
import { createOutbox } from '@rider/data/outbox';
import { createMmkvStorage } from '@rider/data/storage';
import type { AppDependencies } from './createAppDependencies';

export function createSessionDependencies(app: AppDependencies, userId: string) {
  // A storage namespace per user: switching accounts cannot read another user's data.
  const userStorage = createMmkvStorage(`user.${userId}`);
  const realtime = createRealtime({ url: `${app.config.apiBaseUrl.replace(/^http/, 'ws')}/rt`, getToken: app.tokens.access });
  const outbox = createOutbox({ http: app.http, storage: userStorage });

  return {
    userId,
    rideHistory: createHttpRideHistoryRepository(app.http),
    wallet: createHttpWalletRepository(app.http),
    realtime,
    outbox,
    // The factory only builds objects. Connections open here, and may be reopened after dispose().
    start() {
      realtime.connect();
      outbox.resume();
    },
    dispose() {
      realtime.close();   // stop listening to this user's channel
      outbox.pause();     // do not send this user's commands under another user's token
    },
  };
}
export type SessionDependencies = ReturnType<typeof createSessionDependencies>;
```

The `ReturnType` trick derives the dependency types from the factories, so there is one source of truth and no hand-written interface to keep in sync for the container itself. Features still depend on their own narrow interfaces, not on these whole objects.

### Providers: stable values, session keyed by user

```tsx
// apps/rider/src/di/providers.tsx
import { createContext, use, useEffect, useState, type ReactNode } from 'react';
import { createAppDependencies, type AppConfig, type AppDependencies } from './createAppDependencies';
import { createSessionDependencies, type SessionDependencies } from './createSessionDependencies';

const AppDepsContext = createContext<AppDependencies | null>(null);
const SessionDepsContext = createContext<SessionDependencies | null>(null);

export function AppDependenciesProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  // Lazy initialiser: created exactly once for the life of this provider.
  const [deps] = useState(() => createAppDependencies(config));
  return <AppDepsContext value={deps}>{children}</AppDepsContext>;
}

function SessionScope({ userId, children }: { userId: string; children: ReactNode }) {
  const app = useAppDependencies();
  const [deps] = useState(() => createSessionDependencies(app, userId));
  useEffect(() => {
    deps.start();
    return () => deps.dispose(); // tear down when the session subtree unmounts
  }, [deps]);
  return <SessionDepsContext value={deps}>{children}</SessionDepsContext>;
}

export function SessionDependenciesProvider({ userId, children }: { userId: string; children: ReactNode }) {
  // key forces a full unmount and remount when the user changes:
  // every session object, every screen's state and every subscription starts fresh.
  return (
    <SessionScope key={userId} userId={userId}>
      {children}
    </SessionScope>
  );
}

export function useAppDependencies(): AppDependencies {
  const deps = use(AppDepsContext);
  if (!deps) throw new Error('useAppDependencies must be used inside AppDependenciesProvider');
  return deps;
}

export function useSessionDependencies(): SessionDependencies {
  const deps = use(SessionDepsContext);
  if (!deps) throw new Error('useSessionDependencies must be used inside a signed-in session');
  return deps;
}
```

> [!WARNING]
> In development, Strict Mode mounts, unmounts and remounts components to surface missing cleanups. With the code above, `start`, `dispose` and `start` run in that order on the same `deps` object, because `useState` keeps it. Services must therefore tolerate being disposed and started again. Strict Mode also calls the `useState` initialiser twice and throws one result away without disposing it, so a factory must only build objects: no sockets, timers or listeners until `start`.

```tsx
// apps/rider/src/App.tsx
export default function App() {
  return (
    <AppDependenciesProvider config={appConfig}>
      <AuthGate
        signedOut={<SignInNavigator />}
        signedIn={(userId) => (
          <SessionDependenciesProvider userId={userId}>
            <QueryProvider key={userId}>
              <MainNavigator />
            </QueryProvider>
          </SessionDependenciesProvider>
        )}
      />
    </AppDependenciesProvider>
  );
}
```

`QueryProvider` creates its query client in state and is also keyed by user, so its cache cannot serve the previous user's data after an account switch.

### Screens read context, hooks receive parameters

```tsx
// features/wallet/presentation/WalletScreen.tsx
export function WalletScreen() {
  const { wallet } = useSessionDependencies();  // screen is the composition edge
  const { analytics } = useAppDependencies();
  const vm = useWalletViewModel({ wallet, track: analytics.track }); // explicit inputs
  return <WalletView {...vm} />;
}
```

```typescript
// features/wallet/presentation/useWalletViewModel.ts
import type { WalletRepository } from '../domain/ports';

export function useWalletViewModel(deps: { wallet: WalletRepository; track: (e: string, p?: object) => void }) {
  // ... uses deps.wallet and deps.track; never calls useSessionDependencies itself
}
```

### Test and Storybook overrides

```tsx
// test/renderWithDependencies.tsx
import { render } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { TestDependenciesProvider, type PartialDeps } from './TestDependenciesProvider';

export function renderWithDependencies(ui: ReactElement, overrides: PartialDeps = {}) {
  return render(<TestDependenciesProvider overrides={overrides}>{ui}</TestDependenciesProvider>);
}

// In a test: only the services this screen uses are specified. render is async in Testing Library 14.
await renderWithDependencies(<WalletScreen />, {
  session: { wallet: { balance: async () => ({ minor: 120_000, currency: 'PKR' }) } },
});
```

`TestDependenciesProvider` builds a full graph of safe fakes (an in-memory storage, a no-op analytics sink, an HTTP layer that throws if called unexpectedly) and merges the overrides on top. Storybook uses the same provider as a global decorator, so every story runs with fakes and no network.

### A feature package and its public API

```json
{
  "name": "@rider/feature-wallet",
  "version": "0.0.0",
  "private": true,
  "exports": {
    ".": "./src/index.ts",
    "./data": "./src/data/index.ts",
    "./module": "./src/module.ts",
    "./testing": "./src/testing/index.ts"
  },
  "dependencies": {
    "@rider/design-system": "workspace:*",
    "@rider/domain": "workspace:*",
    "@rider/data": "workspace:*",
    "zod": "^4.0.0"
  },
  "peerDependencies": {
    "react": "*",
    "react-native": "*",
    "@tanstack/react-query": "*"
  }
}
```

```typescript
// packages/feature-wallet/src/index.ts: the only surface other packages may use.
export { WalletScreen } from './presentation/WalletScreen';
export { useWalletBalanceBadge } from './presentation/useWalletBalanceBadge';
export type { WalletRepository } from './domain/ports';
export const walletRoutes = { Wallet: 'wallet', TopUp: 'wallet/top-up' } as const;
```

Points to note:

- `exports` lists exactly what is importable. TypeScript and Jest reject a deep import such as `@rider/feature-wallet/src/domain/rules`, because it is not in the map. Metro itself only prints a warning and falls back to the file path, so make type-checking a required CI step.
- `./data` is a separate entry used only by the app's composition root, so feature code elsewhere cannot reach the wallet's data layer through the main entry.
- `./module` exposes the feature's registration object for the app shell (the contract is shown below).
- `./testing` exports fakes and fixtures for other packages' tests, which avoids copy-pasted mocks.
- `react`, `react-native` and shared libraries with module-level state (TanStack Query, the navigation library) are **peer dependencies** so the app provides exactly one copy.
- Sources are consumed as TypeScript directly; Metro and Babel transpile them like app code, so no per-package build step is needed for app-internal packages.

### Metro configuration in a bare React Native monorepo

```javascript
// apps/rider/metro.config.js
const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

const config = {
  // Watch the whole monorepo so edits in packages trigger Fast Refresh.
  watchFolders: [monorepoRoot],
  resolver: {
    // Resolve dependencies from the app first, then from the hoisted root.
    nodeModulesPaths: [
      path.resolve(projectRoot, 'node_modules'),
      path.resolve(monorepoRoot, 'node_modules'),
    ],
  },
};

module.exports = mergeConfig(getDefaultConfig(projectRoot), config);
```

In an Expo project, `expo/metro-config`'s `getDefaultConfig` sets up monorepo resolution automatically in recent SDKs, so manual `watchFolders` configuration is usually unnecessary; check the Expo monorepo guide for your SDK. With pnpm's isolated `node_modules` layout, some React Native tooling historically needed `node-linker=hoisted`; check the current guidance for your React Native and Expo versions before choosing.

### Enforcing boundaries with ESLint

Core ESLint's `no-restricted-imports` covers most needs and has no plugin dependency:

```javascript
// eslint.config.mjs (flat config). Your base config must also set a TypeScript parser for these files.
export default [
  // 1. Domain code must stay framework-free.
  {
    files: ['packages/*/src/domain/**/*.{ts,tsx}', 'packages/domain/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          { name: 'react', message: 'Domain code must not depend on React.' },
          { name: 'react-native', message: 'Domain code must not depend on React Native.' },
        ],
        patterns: [
          // '**/data' covers '../data' and everything below it; '**/data/**' would miss '../data' itself.
          { group: ['**/data', '**/presentation'], message: 'Domain must not import outer layers.' },
          { group: ['@tanstack/*', 'axios', 'react-native-*', 'expo-*'], message: 'Keep I/O libraries out of the domain.' },
        ],
      }],
    },
  },
  // 2. Features may use other features only through their public entry.
  {
    files: ['packages/feature-*/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['@rider/feature-*/src/**'], message: 'Import other features only from their package entry.' },
          { group: ['@rider/feature-*/data'], message: 'Only the app composition root may import a feature data layer.' },
        ],
      }],
    },
  },
];
```

> [!TRAP]
> In ESLint flat config, when two configuration objects match the same file and set the **same rule**, the later one **replaces** the earlier rule options rather than merging them. A domain file inside a feature package matches both blocks above, so the second block's options win and the domain restrictions silently disappear. Either make the `files` globs disjoint, or build each block's options from shared arrays so every block that can match a file contains all the patterns that apply to it.

For richer rules, such as "features may depend on shared packages but not on each other", teams use dedicated tools:

| Tool | What it checks | Notes |
| --- | --- | --- |
| `no-restricted-imports` (ESLint core) | Forbidden import paths and patterns per file glob | No plugin; limited to path patterns |
| `eslint-plugin-boundaries` | Allowed dependencies between element types (feature, shared, app) | `boundaries/dependencies` is the current rule; the older `boundaries/element-types` is deprecated |
| `dependency-cruiser` | Whole-graph rules, cycles, orphans; generates graphs | Runs as a CI step, not in the editor |
| Nx `@nx/enforce-module-boundaries` | Tag-based rules between projects | Natural if the monorepo already uses Nx |
| TypeScript project references | A package can only see packages it references | Also speeds up incremental type-checking |
| Package `exports` maps | Deep imports fail in TypeScript and Jest; Metro only warns | The cheapest boundary, as long as CI type-checks |

### A feature module contract for larger apps

When a single app shell hosts many features owned by different teams, a small registration interface keeps the shell from knowing each feature's internals:

```typescript
// packages/app-contracts/src/FeatureModule.ts
import type { ComponentType } from 'react';

export interface FeatureContext {
  http: Http;
  analytics: { track(event: string, props?: Record<string, unknown>): void };
  flags: { isEnabled(name: string): boolean };
}

export interface FeatureModule {
  id: string;
  // Screens contributed to the root stack, keyed by route name.
  screens: Record<string, ComponentType<any>>;
  // Deep link paths this feature handles, merged into the linking config.
  linking: Record<string, string>;
  // Optional tiles on the home screen, ordered by the shell.
  homeTiles?: Array<{ id: string; Component: ComponentType; priority: number }>;
  // Called once at startup with app-scoped services, for the feature's own initialisation.
  setup?(ctx: FeatureContext): Promise<void> | void;
  // Lets the shell hide a feature per market or by remote flag.
  isEnabled?(ctx: FeatureContext): boolean;
}
```

```typescript
// apps/rider/src/features.ts: the shell lists modules; features never list each other.
import { walletModule } from '@rider/feature-wallet/module';
import { rideHistoryModule } from '@rider/feature-ride-history/module';
import { foodModule } from '@rider/feature-food/module';
import type { FeatureModule } from '@rider/app-contracts';

export const featureModules: FeatureModule[] = [walletModule, rideHistoryModule, foodModule];
```

The shell builds navigation and linking configuration from `featureModules`, runs `setup` in parallel at startup (with a timeout per module so one slow feature does not block launch), and filters with `isEnabled`. A contract test renders every module's screens with fakes to catch a module that forgot a registration.

### Breaking a circular dependency between features

```mermaid
flowchart LR
  subgraph Before["Before: cycle"]
    B1["booking"] --> W1["wallet: balance check"]
    W1 --> B1x["booking: recent rides for top-up suggestion"]
  end
  subgraph After["After: shared interface"]
    B2["booking"] --> C2["payments-contracts: BalanceProvider"]
    W2["wallet"] --> C2
    App2["app root"] --> W2
    App2 --> B2
  end
```

Three standard fixes, in order of preference:

1. **Move the shared concept down** into a shared domain or contracts package that both depend on (`BalanceProvider` interface).
2. **Invert one direction**: booking declares the port it needs; the app root passes wallet's implementation into booking.
3. **Communicate through navigation or events** when the coupling is a user journey rather than data: booking navigates to a wallet route by name, with no import.

## Pitfalls and interview traps

> [!TRAP]
> "`jest.mock` everywhere is how we inject dependencies." That is module interception. Production code still has fixed imports, tests depend on file paths, so moving a file breaks them, and a hand-written mock can keep passing after the real module's exports have changed. Use real injection for your own code; reserve `jest.mock` for third-party native modules that cannot run in Jest.

> [!TRAP]
> "Context causes re-renders, so do not use it for DI." Context re-renders consumers when the **value identity** changes. A dependency object created once and never replaced causes no re-renders after the first. The problem is mixing frequently changing state into the same context.

> [!TRAP]
> "Logout just clears the token." User-scoped services, caches, sockets, outboxes, query caches, MMKV namespaces and in-memory singletons all hold the previous user's data. Without a session scope that is torn down, the next user can see or send the previous user's data.

> [!WARNING]
> A package that lists `react` or `react-native` in `dependencies` instead of `peerDependencies` can install a second copy, and the app fails with "Invalid hook call" or with native modules registered twice. Use peer dependencies, one version policy across the workspace, and a CI check for duplicates.

> [!TRAP]
> "Splitting into packages will make our bundle smaller." Metro bundles everything reachable from the entry file into one bundle by default. Packages improve ownership, type-check time and test time. Bundle size changes only if code is removed, loaded lazily with a bundler that supports splitting, or excluded per build.

> [!WARNING]
> Giant barrel files re-exporting a whole feature defeat both boundaries (everything becomes public) and startup performance (everything is evaluated on first import). Keep public entries small.

> [!TRAP]
> "A DI container gives us compile-time safety." Decorator-based containers resolve at runtime from metadata; a missing registration fails on a device. A typed composition root built from factories fails at compile time. That is one reason most React Native teams skip containers.

## Interview questions

### Q1. How do you do dependency injection in a React Native app?

With three ordinary mechanisms and one convention. **Factories** build services from their dependencies: `createHttp(config)`, `createRideRepository(http)`. A **composition root** calls those factories once, picks implementations per environment, and returns typed dependency objects for each scope. **Context** carries those objects to the screens. The convention: screens read from context, and pass what they need as **parameters** into view model hooks and use cases, which never read context themselves.

That gives me everything a DI framework would: explicit dependencies, compile-time checking (the dependency types are derived from the factories), per-environment configuration, easy overrides in tests and Storybook through a test provider, and scopes for app, session and flow. It needs no library, no decorators and no runtime reflection, which suits Metro and Hermes.

### Q2. What is a composition root, and where is it in a React Native app?

It is the single place where concrete implementations are chosen and connected, and the only code that imports both the interfaces and their implementations. In React Native it is a set of factory functions called near the top of the component tree: `createAppDependencies(config)` in an app-level provider, and `createSessionDependencies(app, userId)` in a session provider that mounts after sign-in. Native-side setup, such as initialising a crash reporter before JavaScript loads, sits in the native startup code (the app delegate on iOS, the `Application` class on Android) and is a separate concern.

Keeping it in one place makes the dependency rule enforceable (features do not import data implementations), makes environments a configuration change, and gives tests a single seam: a test composition root that builds fakes.

### Q3. Is `useContext` for dependencies a service locator? How do you avoid the downsides?

It can drift into one. A service locator is a registry that code queries for what it needs, which hides dependencies and fails at runtime when something is missing. If every hook calls `useDependencies()` and picks three services, the hook's real dependencies are invisible from its signature and every test needs the full provider.

I avoid it with a boundary: only screens (and a few top-level providers) read the dependency context. They pass the specific services into view model hooks as parameters. Leaf components get data and callbacks only. Typed contexts that throw a clear error when missing, separate app and session contexts, and narrow interfaces per hook keep the rest honest. Then the screen is the composition edge, much like a coordinator building a view model on iOS.

### Q4. Why does the dependency object in context need to be stable, and how do you make it stable?

React re-renders every consumer of a context when the provider's `value` changes identity. If the root writes `<DepsContext value={{ http, analytics }}>`, a new object is created on every render of the root, and every consumer re-renders even though nothing changed. With dozens of screens subscribed, that is a measurable cost, and it can also restart effects that list a dependency in their dependency arrays.

I create dependencies once: with `useState(() => createAppDependencies(config))`, which runs the initialiser only on mount; or outside React entirely, at module scope of the app entry, for app-scoped services; or with `useMemo` keyed on the inputs that should recreate them, such as the user id. I also keep state out of the dependency context, so changes in, for example, the cart do not re-render service consumers.

### Q5. How do you scope dependencies to a signed-in user, and why does it matter?

User-bound services, such as repositories with caches, the WebSocket subscribed to the user's channel, the offline outbox and the query cache, must not outlive the session. Otherwise an account switch can show the previous user's data or, worse, send their queued commands under the new user's token.

I create a session scope as a provider that mounts after sign-in, with `key={userId}`. Changing the key makes React unmount the whole subtree and mount a fresh one, so every screen state, subscription and session service starts clean. The session provider creates services in a lazy `useState` initialiser and disposes them in an effect cleanup. On logout I also clear persisted user data: MMKV namespaces per user, tokens in secure storage, and the persisted query cache. A per-user storage namespace means even a missed cleanup cannot read another user's data.

### Q6. Would you use InversifyJS or tsyringe in a React Native app?

Usually not. Both rely on decorators and runtime type metadata. Metro uses Babel to strip TypeScript, which does not emit decorator metadata by default, so you need extra Babel plugins and the `reflect-metadata` polyfill, and you are relying on a less common build path. They also push code towards classes, which sit awkwardly with hooks, and they move resolution errors to runtime.

A typed composition root gives me the same benefits with compile-time safety and no dependencies, and React context gives me scoping. I would consider a container only for a very large app with many independently developed modules contributing registrations, and even then I would first try a typed module registration interface, where each feature exports a `setup(ctx)` function and the shell composes them. On iOS and Android the calculus is different because Hilt and Swift macros generate code at compile time.

### Q7. What is wrong with this provider?

```tsx
export function AppProviders({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const http = createHttp({ baseUrl: API_URL, getToken: () => user?.token ?? null });
  const repos = { rides: createRideRepository(http), wallet: createWalletRepository(http) };

  return <DepsContext value={{ http, repos, user }}>{children}</DepsContext>;
}
```

Three problems. Every render creates a new HTTP client, new repositories and a new context value, so every consumer re-renders on every render of `AppProviders`, and any service with internal state (caches, in-flight de-duplication) is thrown away each time. The context mixes dependencies with state (`user`), so a profile update re-renders every service consumer. And the token is captured from the render-time `user`, which is a stale-closure risk: once a new `http` is created per render the latest value is used, but if someone memoises `http` to fix the first problem, it will keep using the old token forever.

The fix: create app-scoped services once, have `getToken` read from a token store rather than from render state, put user-scoped repositories in a session provider keyed by user id, and keep `user` in its own context or store.

### Q8. What does modularisation buy you in React Native compared with native apps?

In native apps a large part of the value is build speed: compilers cache per module. In React Native, Metro bundles one JavaScript bundle by default, so packages do not shrink the bundle or speed up release bundling by themselves. The benefits are elsewhere.

**Ownership and boundaries**: each package has an owner, a public API and explicit dependencies, so accidental coupling becomes visible and lintable. **Faster feedback**: TypeScript project references and per-package test runs let CI check only affected packages. **Reuse**: a rider app and a driver app share a design system, data layer and domain rules. **Native code packaging**: an internal native module lives in a package and is autolinked into several apps. And it is the prerequisite for any later move to separately delivered bundles in a super app. I am explicit about this in interviews, because "modularise to make the app faster" is usually the wrong argument.

### Q9. How do you set up a shared package so it works with Metro and does not break hooks?

The package has a `package.json` with a scoped name, an `exports` map listing its public entry points, and source files in TypeScript consumed directly by Metro, so no build step for app-internal packages. `react`, `react-native` and any library with module-level state that must be shared, such as the navigation library or the query client package, are **peer dependencies** (and dev dependencies for its own tests), never regular dependencies. The app depends on the package with the workspace protocol (`"workspace:*"`).

Then I make sure only one copy of React exists: hoisted dependencies, consistent versions across the workspace (a single version policy enforced by a tool or the package manager's catalogs), and a CI check that fails on duplicate `react` or `react-native`. On the Metro side, Expo's default config handles monorepos in recent SDKs; in a bare app I add the repo root to `watchFolders` and the root `node_modules` to `resolver.nodeModulesPaths`. If a package contains native code, autolinking picks it up from the app's dependencies, and its iOS and Android build files must be correct for both CocoaPods and Swift Package Manager where the app uses them.

### Q10. How do you enforce module boundaries in a TypeScript monorepo?

In layers, from cheapest to richest. **Package `exports` maps** make deep imports fail in TypeScript and Jest without any lint rule. Metro only warns and falls back to the file, so this holds only if type-checking is a required check. **Declared dependencies**: with strict package managers or a lint rule, a package cannot import a workspace package it does not list. **ESLint**: `no-restricted-imports` per file glob for rules like "domain must not import React Native" and "features import other features only from their entry"; `eslint-plugin-boundaries` or Nx's module boundary rule when I want element-type or tag-based policies. **Graph checks in CI**: `dependency-cruiser` to forbid cycles and cross-feature imports and to render the graph for reviews. **TypeScript project references** so a package only sees what it references, which also speeds up type-checking. And **CODEOWNERS** so changes to shared packages get the right reviewers.

I roll new rules out as warnings first, fix the existing violations, then make them errors, so the rule does not become a pile of disabled comments.

### Q11. What are the risks of barrel files in React Native?

A barrel re-exports many modules from one `index.ts`. Metro does not tree-shake on its own (Expo adds it for production builds only), so importing one symbol from a large barrel pulls in every re-exported module, which also slows dev startup. At runtime, importing the barrel evaluates every module it re-exports unless inline requires defer them, which adds startup cost. Barrels also make cycles easy: module A imports the barrel, the barrel imports B, B imports A. Metro prints "Require cycle" warnings, and in a cycle a module can observe another module's exports as `undefined` during initialisation, which causes intermittent startup crashes.

My rule is to keep one small, intentional public entry per package with the handful of things others may use, use subpath exports for distinct areas, and never re-export a feature's internals. A lint rule against importing from the same package's own barrel prevents self-cycles.

### Q12. What does this print, and what does it say about circular imports?

```typescript
// a.ts
import { b } from './b';
export const a = 'A';
console.log('a sees', b);

// b.ts
import { a } from './a';
export const b = 'B';
console.log('b sees', a);

// index.ts
import './a';
```

It depends on Metro's **inline requires** setting. With it off, as in Expo's default config, ES modules become CommonJS-style `require` calls that run at the top of the file, and it prints `b sees undefined` and then `a sees B`. Evaluating `a.ts` first requires `b.ts`; `b.ts` requires `a.ts`, which is already being evaluated, so `b` receives `a`'s partially initialised exports, where `a` has not been set yet. Then `b.ts` finishes, `a.ts` continues and sees `b` correctly.

With inline requires on, the default in a Community CLI app's `@react-native/metro-config`, the `require('./b')` moves to the first place `b` is used, the `console.log`, after `a` has been exported. So it prints `b sees A` and then `a sees B`: the cycle is still there, but hidden until someone uses `b` earlier in the file. Metro also warns about the require cycle in development. In a native ES module environment the read in `b.ts` would instead throw a `ReferenceError`, because `a` is in its temporal dead zone.

In an app the symptom is a constant, a context object or a registry that is `undefined` only on cold start, depending on which file is imported first. The fix is structural: break the cycle by moving the shared value into a third module, or invert a dependency, rather than reordering imports.

### Q13. Two features depend on each other. How do you untangle them?

First I check what the dependency really is. If booking needs the wallet balance and wallet needs booking's recent rides, the shared concepts are "balance provider" and "recent destinations". I move the shared **interfaces** into a small contracts or shared-domain package that both depend on, and the app's composition root passes wallet's implementation into booking and vice versa. Neither feature imports the other.

If the dependency is a user journey ("from booking, top up the wallet"), it is navigation, not code: booking navigates to a wallet route name with params, and the route name is part of the wallet package's public API or a shared route registry. If it is a notification ("wallet balance changed"), an event or a shared query key invalidation is enough. Then I add a graph rule to CI that forbids feature-to-feature imports so the cycle does not come back.

### Q14. How would you structure a monorepo for a rider app, a driver app and a shared design system?

```text
apps/
  rider/          React Native app: composition root, navigation, app config
  driver/         React Native app
packages/
  design-system/  tokens, primitives, components, Storybook
  domain/         shared entities and rules: Money, trips, pricing helpers
  data/           http, storage, realtime, outbox
  auth/           token store, sign-in flows
  feature-*/      features used by one or both apps
tooling/
  eslint-config/ tsconfig/ jest-preset/
```

Each app depends on the features it ships; features depend on shared packages; shared packages never depend on features or apps. One version of React and React Native across the workspace, because both apps share native modules and their versions must align; upgrades happen together. CI runs affected-only type-checking, linting and tests, and builds only the apps affected by a change. CODEOWNERS on shared packages, and the design system has its own release notes even if consumed from source. Native build configuration (signing, flavours) stays per app.

### Q15. Senior question: when would you not modularise?

When the team is small and the app is young. Up to roughly ten engineers on one app, feature folders with a public `index.ts` and a few lint rules give most of the benefit. Workspace packages add real costs: Metro and TypeScript configuration, dependency management per package, versioning discipline, more complex CI, and slower onboarding. If the app might pivot, rigid package boundaries slow down the reshaping a young product needs.

I would modularise when there is a concrete trigger: a second app that shares code, several teams stepping on each other, CI times growing because every change runs every test, or an internal native module that needs to be shared. And I would do it incrementally, starting with the design system and the data layer, which are the most reused and the most stable.

### Q16. How do you test code that depends on context-provided services?

For hooks and use cases, I avoid context altogether: they take dependencies as parameters, so the test passes fakes directly to `renderHook` or the function. For screens, I use a test provider that builds a complete graph of safe fakes, with an in-memory storage, a no-op analytics sink and an HTTP layer that throws on unexpected calls, and lets each test override only what it cares about. A `renderWithDependencies(ui, overrides)` helper keeps tests short.

For network-level integration tests I prefer MSW over faking repositories, because it exercises the real mapping and validation code. Storybook uses the same test provider as a global decorator. Each feature package exports its fakes from a `testing` entry point, so other packages do not write their own drifting mocks.

### Q17. Senior question: a super-app team wants each mini app to ship on its own release train. What are the options and costs?

Three levels. **One bundle, many packages**: mini apps are workspace packages registered through a feature module contract; they release with the host. Cheap, safe, one version of everything, but no independent releases beyond over-the-air updates of the whole bundle. **Over-the-air updates per app version**: still one bundle, but the host can ship JavaScript changes between store releases; teams coordinate through a release train rather than independent deployment. **Separately built bundles** with Module Federation through Re.Pack, or multiple React Native surfaces loaded from different bundles in a brownfield host: true independent delivery, at the cost of shared dependency negotiation (one React and one React Native runtime, so shared library versions must be compatible), contract versioning between host and mini apps, harder debugging and crash attribution, and more complex security review of what code can load.

My recommendation is usually the first or second level with strong module contracts, and the third only when organisational independence is worth a platform team's ongoing investment. The super-app system design case study goes deeper.

## Problem solving

### Problem 1: Fix a session leak

After a user signs out and another signs in on the same device, the second user sees the first user's recent rides, and occasionally the first user's pending tip is sent. Here is the setup. Find the causes and fix them.

```typescript
// data/rides.ts
const cache = new Map<string, Ride[]>();
export async function recentRides(http: Http) {
  if (cache.has('recent')) return cache.get('recent')!;
  const rides = await http.get<Ride[]>('/rides/recent');
  cache.set('recent', rides);
  return rides;
}

// data/outbox.ts
export const outbox = createOutbox({ storage: createMmkvStorage('outbox') });

// auth/signOut.ts
export async function signOut(tokens: TokenStore) {
  await tokens.clear();
}
```

#### Solution

Causes: a module-level cache keyed without the user, a module-level outbox in a shared storage namespace, and a sign-out that clears only the token. The outbox flushes the first user's tip with the second user's token after sign-in.

Fix by moving user-bound state into a session scope and making sign-out tear it down:

```typescript
// data/rides.ts: a factory, so each session gets its own cache.
export function createRideRepository(http: Http) {
  let recent: Ride[] | null = null;
  return {
    async recentRides() {
      recent ??= await http.get<Ride[]>('/rides/recent');
      return recent;
    },
  };
}
```

```typescript
// di/createSessionDependencies.ts
export function createSessionDependencies(app: AppDependencies, userId: string) {
  const storage = createMmkvStorage(`user.${userId}`); // namespace per user
  const outbox = createOutbox({ http: app.http, storage });
  return {
    rides: createRideRepository(app.http),
    outbox,
    start() {
      outbox.resume();
    },
    dispose() {
      outbox.pause();
    },
  };
}
```

```typescript
// auth/signOut.ts
export async function signOut(deps: { tokens: TokenStore; session: SessionDependencies; queryClient: QueryClient }) {
  deps.session.outbox.pause();     // stop sending before the token changes
  deps.queryClient.clear();        // drop cached server state
  await deps.tokens.clear();
  // The auth gate then renders the signed-out tree; the session provider (keyed by user id) unmounts and disposes.
}
```

Decide product behaviour for unsent commands on sign-out: either flush them before clearing the token (with a short timeout) or keep them in the first user's namespace until that user signs in again. Either way, they are never sent under another user's token. Add a test: sign in as A, enqueue, sign out, sign in as B, assert no request carries A's command.

### Problem 2: "Invalid hook call" after moving code into a package

A team moved the design system into `packages/design-system`. The app now crashes with "Invalid hook call. Hooks can only be called inside of the body of a function component" whenever a design-system component using `useState` renders. The package's `package.json` is below. Explain and fix.

```json
{
  "name": "@rider/design-system",
  "main": "src/index.ts",
  "dependencies": {
    "react": "19.3.0",
    "react-native": "0.89.0",
    "react-native-svg": "^15.0.0"
  }
}
```

#### Solution

The package declares `react` and `react-native` as regular dependencies, so when their versions differ from the app's, the package manager installs a second copy under `packages/design-system/node_modules`. Metro resolves `react` for files in the package from the nearest `node_modules`, so design-system components import a different React instance from the app's renderer. Hooks read the current dispatcher from their own React copy, which is not rendering anything, hence "Invalid hook call". A second `react-native` copy is worse: native module and component registration can conflict. `react-native-svg` has native code and must also exist once, at a version the app autolinks.

```json
{
  "name": "@rider/design-system",
  "private": true,
  "exports": { ".": "./src/index.ts" },
  "peerDependencies": {
    "react": "*",
    "react-native": "*",
    "react-native-svg": ">=15"
  },
  "devDependencies": {
    "react": "19.3.0",
    "react-native": "0.89.0",
    "react-native-svg": "^15.0.0"
  }
}
```

Then: make sure the app lists `react-native-svg` itself so it is autolinked, reinstall so the nested copies disappear, add a CI check that fails if more than one version of `react` or `react-native` is installed (for example by parsing the package manager's `why` or `list` output), and clear Metro's cache after the change. Version ranges for peers in an internal package can be loose because the workspace's single version policy pins the real versions.

### Problem 3: Write lint rules for a layered feature package

The team's layering rules are: domain imports nothing from `data`, `presentation`, React or React Native; data may import domain but not presentation; presentation may import domain but not data internals; other features may import a feature only from its package entry. Write the ESLint flat config and explain how you would roll it out.

#### Solution

Build each block's options from shared constants, and keep file globs disjoint per layer, so no two blocks set `no-restricted-imports` on the same file (flat config would replace, not merge, the options).

```javascript
// eslint.config.mjs
const crossFeature = [
  { group: ['@rider/feature-*/src/**', '@rider/feature-*/data'], message: 'Import other features only from their package entry.' },
];

const layer = (glob, extraPaths, extraPatterns) => ({
  files: [glob],
  rules: {
    'no-restricted-imports': ['error', {
      paths: extraPaths,
      patterns: [...crossFeature, ...extraPatterns],
    }],
  },
});

export default [
  layer('packages/feature-*/src/domain/**/*.{ts,tsx}',
    [
      { name: 'react', message: 'Domain is framework-free.' },
      { name: 'react-native', message: 'Domain is framework-free.' },
    ],
    [
      // '**/data' matches the folder and everything below it; '**/data/**' would miss `../data`.
      { group: ['**/data', '**/presentation'], message: 'Domain must not import outer layers.' },
    ]),
  layer('packages/feature-*/src/data/**/*.{ts,tsx}', [],
    [{ group: ['**/presentation'], message: 'Data must not import presentation.' }]),
  layer('packages/feature-*/src/presentation/**/*.{ts,tsx}', [],
    [{ group: ['**/data'], message: 'Presentation uses domain interfaces; data is wired in the app root.' }]),
];
```

Roll-out: run it once in warning mode and count violations per package; fix the easy ones in a sweep; for each package, switch to `error` once it is clean, so new violations cannot appear while old ones are being fixed; add a CI job with `dependency-cruiser` to forbid cycles across packages and to publish the graph; and document the rules with one example of an allowed and a forbidden import per layer. These blocks also need a TypeScript parser from the base config. Mention that path patterns are approximate (they see only the import text, so a path alias can evade them), which is why `exports` maps and declared package dependencies are the stronger, complementary boundary.

## Recap

- DI in React Native is factories plus a composition root plus context, with view model hooks and use cases receiving dependencies as parameters.
- Only screens read the dependency context; that keeps the graph visible and avoids a hidden service locator.
- Context values for dependencies must be created once; keep state out of the dependency context.
- Scope services: app (once), session (keyed by user id, disposed on logout, per-user storage namespace), flow and screen. Session leakage is the classic production bug.
- Decorator-based DI containers fit Metro and hooks poorly; typed composition roots give compile-time safety without them.
- Modularisation in React Native buys ownership, boundaries, faster type-checking and tests and code sharing between apps, not a smaller bundle.
- Workspace packages: `exports` maps, React and React Native as peer dependencies, one version policy, Metro `watchFolders` in bare apps.
- Enforce boundaries with `exports`, declared dependencies, `no-restricted-imports` (mind flat config replacing options), boundary plugins, graph checks and CODEOWNERS.
- Keep barrel files small; cycles can cause `undefined` exports at startup. Break cycles by moving shared interfaces down or inverting a dependency.
- Super apps: one bundle with module contracts first; separate bundles only when independent delivery is worth the platform cost.
