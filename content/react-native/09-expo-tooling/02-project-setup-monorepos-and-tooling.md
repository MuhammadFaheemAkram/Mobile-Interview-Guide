---
title: Project Setup, Monorepos & Tooling
summary: Starting a project with create-expo-app or the Community CLI, choosing a package manager, structuring a Yarn, pnpm or Bun workspace monorepo that Metro and autolinking understand, ESLint, Prettier and TypeScript configuration, path aliases, upgrades with the Upgrade Helper and dependency hygiene for a team.
level: advanced
tags: [react-native, expo, monorepo, workspaces, pnpm, yarn, eslint, prettier, typescript, upgrades, dependencies, tooling]
checked: 2026-12-23
---

## Overview

Project setup questions sound junior ("how do you create an app?"), but at senior level they are about the decisions that cost a team weeks later: which package manager works with Metro and native autolinking, how to share code between a mobile app, a web app and a design system without two copies of React, how to keep TypeScript honest when the bundler does not type-check, and how to upgrade React Native every few months without a lost sprint.

React Native ships a new minor version about every two months and supports the latest three (0.87, 0.88 and 0.89 in December 2026). Expo ships an SDK about three times a year, each pinned to one React Native version (SDK 58 on 0.88, SDK 59 in beta on 0.89). A team that falls three versions behind is unsupported, and the upgrade gets harder the longer it waits. Good tooling is what keeps upgrades boring.

This topic covers creating projects, package managers, monorepos, linting, formatting, TypeScript, aliases and upgrades. The choice between generated and hand-maintained native projects is in the Expo vs Bare, CNG and Config Plugins topic, Metro's internals in the Metro Bundler and the Build Pipeline topic, and CI pipelines in the CI/CD topic.

> [!NOTE]
> **Coming from Flutter or iOS:** a React Native workspace monorepo is the equivalent of a Melos-managed Flutter monorepo or an iOS app split into local Swift packages. Workspace packages are like local `path:` dependencies in `pubspec.yaml` or local SPM packages. The extra complication is that JavaScript dependencies can be installed more than once, and two copies of `react` in one app break it in ways Dart's single resolution never allows.

## How it works under the hood

### Creating a project

There are two supported starting points.

| | `npx create-expo-app@latest` | `npx @react-native-community/cli@latest init MyApp` |
| --- | --- | --- |
| What you get | An Expo project: TypeScript, Expo Router, Expo SDK, config in `app.json`, native folders generated on demand | A React Native app with committed `ios/` and `android/` folders, Metro config, Jest preset |
| Native folders | Not committed by default (CNG) | Committed and edited by hand |
| iOS dependencies | CocoaPods, or Swift Package Manager by default for new SDK 59 projects | Swift Package Manager by default since 0.89; `--skip-spm` keeps CocoaPods |
| Templates | `default`, `blank`, `blank-typescript`, `tabs`, `bare-minimum` and others via `--template` | The community template; custom templates via `--template` |
| When | Almost every new app; the React Native docs recommend a framework | Brownfield experiments, contributors to React Native, teams that want no framework |

Toolchain baseline in December 2026:

- **Node.js 22.13 or later.** React Native 0.87 raised the minimum to 22.13. Expo SDK 58 supports 22.13+, 24.3+ and 26+ and does not support odd-numbered releases. Pin the version in `.nvmrc` (or `.node-version`) and in `engines`.
- **Xcode** for iOS, and with CocoaPods, Ruby and Bundler (`bundle exec pod install`). With Swift Package Manager, Ruby is no longer needed.
- **Android Studio**, the Android SDK and a JDK version that matches the Android Gradle Plugin's requirement.
- **Watchman** is optional; Metro 0.88 made the dev server start much faster without it on Linux and Windows.

Since 0.89, Community CLI apps must list `@react-native/community-cli-plugin` in `devDependencies` at the same version as `react-native`, because it is no longer auto-detected; the `spm` commands come from that package.

### Package managers and why Metro cares

Metro and React Native's native build scripts read the file system: they walk `node_modules`, follow symlinks and run scripts at paths inside packages. The way a package manager lays out `node_modules` therefore matters more than in a web app.

| Manager | Layout | React Native notes |
| --- | --- | --- |
| npm | Hoisted, flat `node_modules` | Works out of the box; `overrides` to force versions |
| Yarn Classic (v1) | Hoisted | Works; in maintenance mode |
| Yarn Berry (v2+) | Plug'n'Play by default | Metro does not support PnP: set `nodeLinker: node-modules` in `.yarnrc.yml`. `resolutions` to force versions |
| pnpm | Isolated: symlinks into a content-addressed store | Fast and strict about undeclared dependencies. Expo supports isolated installs since SDK 54; if a native library misbehaves, `nodeLinker: hoisted` (in `pnpm-workspace.yaml`) gives a flat layout. `overrides` in `pnpm-workspace.yaml` to force versions |
| Bun | Hoisted by default, isolated option | Supported by Expo; check native libraries the same way as with pnpm |

Isolated layouts are stricter: a package can only import what it declares. That catches real bugs (a package relying on a dependency it never listed) but also exposes libraries with sloppy `package.json` files and native build scripts that assume `../../node_modules/react-native` exists. The decision is "strictness and disk efficiency" versus "fewest surprises with native tooling".

> [!WARNING]
> Mixing package managers (an `npm install` in a Yarn repository) creates a second lockfile and a different tree. Commit exactly one lockfile, declare the manager in the root `package.json` `packageManager` field, and make CI install with a frozen lockfile.

### Monorepos

A typical mobile-centric monorepo:

```text
acme/
  package.json            # private root with "workspaces"
  pnpm-workspace.yaml     # only for pnpm
  apps/
    mobile/               # Expo or React Native app
    web/                  # Next.js or Expo web
  packages/
    ui/                   # design system components
    api-client/           # typed API client generated from OpenAPI
    domain/               # pure TypeScript business logic
    config/               # shared ESLint, TypeScript and Prettier configs
```

What has to work for the app to build:

```mermaid
flowchart TD
  W["Workspace install links packages/ui into node_modules"] --> M["Metro can see files outside apps/mobile"]
  M --> R["Imports resolve to one copy of react and react-native"]
  R --> A["Autolinking finds native modules in hoisted or app node_modules"]
  A --> N["Native build compiles exactly one version of each native module"]
```

1. **Linking.** The workspace tool links `packages/ui` into `node_modules/@acme/ui` as a symlink. The app declares it like any dependency (`"@acme/ui": "workspace:*"` with pnpm, Bun and Yarn Berry; npm rejects that prefix and uses `"*"`, which pnpm looks up in the registry instead).
2. **Metro visibility.** Metro only resolves files under the project root and its `watchFolders`. **Expo configures this automatically since SDK 52** when you use `expo/metro-config`; remove old manual `watchFolders` and `nodeModulesPaths` settings. Community CLI apps set them by hand (an example is in the Metro topic).
3. **One React, one React Native.** Duplicate React Native versions in one monorepo are not supported, and two copies of React in one app cause "Invalid hook call" errors. Shared packages declare `react` and `react-native` as **`peerDependencies`**, and the root forces a single version with `resolutions` or `overrides` when needed.
4. **One version of each native module.** A native build can compile only one version of a native library. If `apps/mobile` uses `react-native-reanimated` 4.8 and a package pulls 4.6, Metro might resolve one version while autolinking links the other. Expo SDK 54 added `experiments.autolinkingModuleResolution` to make Metro resolve the same versions autolinking links, and SDK 55 enabled it automatically in monorepos.
5. **Native script paths.** Old `build.gradle` and `Podfile` lines that hard-code `../node_modules/react-native/...` break when dependencies are hoisted to the root. Resolve paths with `require.resolve('react-native/package.json')` instead; for libraries that still hard-code paths, patch or report them.

Diagnose duplicates with the package manager's "why" command (`npm why react-native`, `yarn why react-native`, `pnpm why --depth=10 react-native`, `bun pm why react-native`) and `npx expo-doctor` in Expo projects.

### Internal packages: source or built?

Two ways to share TypeScript code inside the repository:

- **Source packages ("just-in-time").** The package's `main` or `exports` points at `src/index.ts`. Metro transpiles it like app code, Fast Refresh works across packages, and there is no build step. The consumer's Babel config applies, so the package must not need special transforms. This is the usual choice for app-only packages.
- **Built packages.** The package compiles to `dist/` with `tsc` or a bundler and points `exports` at the output. Needed for packages published to a registry or consumed by tools that cannot transpile TypeScript, at the cost of a build step and watch mode during development.

Either way, write an `exports` map deliberately. Metro 0.88 (React Native 0.89) reads `exports` from the package root, but unlike Node it only warns about a deep import that `exports` doesn't list and then falls back to the file, so add a lint rule if you want deep imports to fail.

### Task runners

Workspaces link packages; they do not decide what to rebuild. **Turborepo** and **Nx** run scripts across packages in dependency order and cache results by input hashes, locally and remotely. In a mobile monorepo they make `lint`, `typecheck` and `test` run only for affected packages. They do not cache native builds well by themselves; native build caching is a CI concern (covered in the CI/CD topic).

### Linting and formatting

- **ESLint with flat config** (`eslint.config.js`) is the current format: the default since ESLint 9 and the only one in ESLint 10. Expo projects run `npx expo lint`, which installs and configures `eslint-config-expo`. Community CLI apps use `@react-native/eslint-config`.
- **React hooks rules** (`eslint-plugin-react-hooks`): rules of hooks and exhaustive dependencies are not optional in a React codebase. Recent versions also include rules that flag code the React Compiler cannot optimise (covered in the Memoization and React Compiler topic).
- **TypeScript-aware rules** (`typescript-eslint`) catch floating promises and unsafe `any` flows that the compiler allows.
- **Architecture rules.** `no-restricted-imports` (or a boundaries plugin) enforces "features do not import each other's internals" and "screens do not import native module specs directly" (covered in the Dependency Injection and Modularisation topic).
- **Prettier** formats; ESLint should not fight it, so turn off stylistic lint rules. **Biome** is a fast alternative that does both, with fewer React Native-specific rules.

### TypeScript configuration

- Start from the base config of your setup: `expo/tsconfig.base` in Expo projects, `@react-native/typescript-config` in Community CLI apps. Turn on `"strict": true`; consider `noUncheckedIndexedAccess` for codebases that index into records and arrays a lot.
- Since React Native 0.87 the **Strict TypeScript API** is the default: types are generated from React Native's source, and the public API is what `react-native` exports at its root, so deep imports into `react-native/Libraries/...` are type errors. A temporary opt-out exists through `customConditions` in `tsconfig.json`, and it is scheduled for removal, so fix deep imports instead.
- **Babel does not type-check.** Run `tsc --noEmit` in CI and before pushing. In a monorepo, TypeScript project references (`composite`, `references`) let `tsc -b` check packages incrementally.

### Path aliases

`@/components/Button` instead of `../../../components/Button` needs two tools to agree:

- **TypeScript** resolves the alias for type-checking through `compilerOptions.paths`.
- **Metro** must resolve the same alias at bundle time. Expo's Metro config reads `tsconfig.json` `paths` automatically. In Community CLI apps, `babel-plugin-module-resolver` (or a custom resolver) provides the same mapping.

If the two disagree, type-checking passes and the bundle fails, or the opposite. In a monorepo, prefer **workspace packages** over aliases for anything shared across apps: a package has a name, an `exports` map, its own dependencies and its own lint boundaries; an alias is only a shortcut inside one app.

### Upgrades

React Native upgrades are two upgrades in one: JavaScript dependencies and native project files.

- **Expo with CNG:** `npx expo install expo@^59.0.0 --fix` updates the SDK and aligns every Expo-managed dependency to compatible versions (`expo@next` while the SDK is in beta, as SDK 59 is now); read the SDK changelog, run `npx expo-doctor`, regenerate with `npx expo prebuild --clean`, build and test. Expo also documents a native project upgrade helper for projects that commit native folders.
- **Community CLI apps:** the **Upgrade Helper** (react-native-community.github.io/upgrade-helper) shows the diff of the app template between two versions, file by file, including `AppDelegate`, `MainApplication`, Gradle and Podfile changes. Apply it by hand, then update libraries.
- **Go one minor version at a time** if you are behind, reading each release's breaking changes: 0.87's Strict TypeScript API and `InteractionManager` removal, 0.88's event dispatching and `SceneDelegate`, 0.89's Swift Package Manager default, Metro 0.88 `exports` resolution and removed bridge APIs.
- **Check native libraries first.** React Native Directory shows New Architecture support and maintenance status. A library that has not shipped in a year is the most common upgrade blocker.

### Dependency hygiene

- **Native dependencies are expensive.** Each one adds build time, binary size, upgrade risk and a potential crash surface. Before adding one, check maintenance, New Architecture support, licence and whether the Expo SDK or a pure-JavaScript package already covers it.
- **Pin and group updates.** Lockfile committed, frozen installs in CI, Renovate or Dependabot with React Native, React and Expo packages grouped and handled by an owner, other updates batched by risk.
- **Patch, do not fork.** For a one-line fix in a library, `pnpm patch`, `yarn patch` or `patch-package` keeps the fix in the repository with a clear diff; upstream it and delete the patch when released.
- **Watch duplicates.** Run the "why" commands or `expo-doctor` after every major update; deduplicate before it becomes a runtime error.

## Code examples

### Root `package.json` for a workspace

```json
{
  "name": "acme",
  "private": true,
  "packageManager": "pnpm@11.29.0",
  "engines": { "node": ">=22.13" },
  "scripts": {
    "lint": "turbo run lint",
    "typecheck": "turbo run typecheck",
    "test": "turbo run test",
    "mobile": "pnpm --filter @acme/mobile start"
  },
  "devDependencies": {
    "turbo": "^2.5.0",
    "typescript": "~6.0.0"
  }
}
```

```yaml
# pnpm-workspace.yaml
packages:
  - "apps/*"
  - "packages/*"
# One version everywhere. pnpm 11 no longer reads a "pnpm" field in package.json.
overrides:
  react: "19.3.0"
# Uncomment if a native library cannot cope with isolated installs:
# nodeLinker: hoisted
```

With Yarn Berry instead:

```yaml
# .yarnrc.yml
nodeLinker: node-modules   # Metro needs a real node_modules tree
```

### A shared UI package with peer dependencies

```json
{
  "name": "@acme/ui",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": {
      "types": "./src/index.ts",
      "react-native": "./src/index.ts",
      "default": "./src/index.ts"
    },
    "./tokens": "./src/tokens.ts"
  },
  "peerDependencies": {
    "react": "*",
    "react-native": "*"
  },
  "devDependencies": {
    "@acme/config": "workspace:*"
  },
  "scripts": {
    "lint": "eslint .",
    "typecheck": "tsc --noEmit"
  }
}
```

`react` and `react-native` are peers, so the package always uses the app's single copy. The `exports` map points at TypeScript source, so Metro transpiles it and Fast Refresh works across the package boundary.

### The app's dependencies

```json
{
  "name": "@acme/mobile",
  "private": true,
  "main": "index.ts",
  "dependencies": {
    "@acme/ui": "workspace:*",
    "@acme/api-client": "workspace:*",
    "expo": "~58.0.0",
    "react": "19.3.0",
    "react-native": "0.88.1"
  },
  "scripts": {
    "start": "expo start",
    "lint": "expo lint",
    "typecheck": "tsc --noEmit",
    "doctor": "expo-doctor"
  }
}
```

Version numbers here are illustrative. In an Expo project, add and update SDK-related packages with `npx expo install`, which picks the versions that match the SDK, rather than typing them.

### ESLint flat config with architecture boundaries

```javascript
// apps/mobile/eslint.config.js
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', 'android/*', 'ios/*'],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/specs/Native*'],
              message: 'Import native modules through src/platform facades, not specs.',
            },
            {
              group: ['@acme/*/src/*'],
              message: 'Import shared packages through their public entry points.',
            },
            {
              group: ['react-native/Libraries/*'],
              message: 'Deep imports are not part of the public API since React Native 0.87.',
            },
          ],
        },
      ],
    },
  },
]);
```

### TypeScript with a path alias

```json
{
  "extends": "expo/tsconfig.base",
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "include": ["**/*.ts", "**/*.tsx", ".expo/types/**/*.ts", "expo-env.d.ts"]
}
```

In an Expo project Metro reads these `paths` itself. In a Community CLI app, mirror the alias for Metro with Babel:

```javascript
// babel.config.js (Community CLI app)
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [
    [
      'module-resolver',
      {
        root: ['./src'],
        alias: { '@': './src' },
        extensions: ['.ios.tsx', '.android.tsx', '.tsx', '.ts', '.js', '.json'],
      },
    ],
    // Plugins that must run last (for example the worklets plugin) go after this one.
  ],
};
```

### Turborepo tasks

```json
{
  "$schema": "https://turborepo.com/schema.json",
  "tasks": {
    "lint": { "dependsOn": ["^lint"] },
    "typecheck": { "dependsOn": ["^typecheck"] },
    "test": { "dependsOn": ["^test"], "outputs": ["coverage/**"] }
  }
}
```

### Renovate rules that keep upgrades deliberate

```json
{
  "extends": ["config:recommended"],
  "packageRules": [
    {
      "groupName": "React Native platform",
      "matchPackageNames": ["react-native", "react", "expo", "@react-native/**", "expo-*"],
      "enabled": false
    },
    {
      "groupName": "Dev tooling",
      "matchDepTypes": ["devDependencies"],
      "matchUpdateTypes": ["minor", "patch"],
      "automerge": true
    }
  ]
}
```

Platform packages are disabled for automatic updates because they move together and need a planned upgrade with native builds; development tooling can merge automatically when CI passes.

### Diagnosing duplicates

```bash
# Which versions of react-native are installed, and why?
pnpm why --depth=10 react-native

# Expo projects: check SDK compatibility and known problems.
npx expo install --check
npx expo-doctor@latest

# Community CLI apps: what autolinking sees.
npx react-native config | head -50
```

## Pitfalls and interview traps

> [!TRAP]
> "Yarn Berry works out of the box with React Native." Its default Plug'n'Play mode has no `node_modules`, and Metro does not support PnP. You must set `nodeLinker: node-modules`.

> [!TRAP]
> "The shared package lists `react` as a dependency, that is fine." It can install a second copy of React for that package. Hooks called through the second copy fail with "Invalid hook call". Shared UI packages declare `react` and `react-native` as peer dependencies.

> [!WARNING]
> A TypeScript path alias without the matching Metro or Babel configuration type-checks fine and fails to bundle, or the reverse. Configure both, or use Expo, which reads `tsconfig.json` paths in Metro.

> [!TRAP]
> "CI passes, so the types are fine." If CI only bundles and runs Jest, nothing type-checked the code: Babel strips types in both. Add `tsc --noEmit` (or `tsc -b` with project references) as its own step.

> [!WARNING]
> Upgrading React Native by bumping the version in `package.json` alone leaves native template changes unapplied: new `SceneDelegate` support, Gradle and Kotlin versions, removed APIs. Use `npx expo install --fix` plus regeneration in Expo, or the Upgrade Helper diff in Community CLI apps.

> [!TRAP]
> "Expo Metro config needs `watchFolders` for monorepos." Since SDK 52 Expo configures monorepo support automatically; old manual settings can now cause wrong resolution. Remove them and clear the cache once.

> [!SENIOR]
> In a large organisation, the React Native version is a platform decision, not something each team bumps. I set up one owning group for React Native, Expo and native dependencies, a calendar that tracks the two-month release train (stay within the supported three minors), Renovate rules that hold platform packages for planned upgrades, and a dashboard of native libraries with their New Architecture and maintenance status. That turns upgrades from heroics into routine.

## Interview questions

### Q1. How would you start a new React Native app in 2026, and why?

With `npx create-expo-app@latest` in almost every case. The React Native documentation recommends using a framework, and Expo gives TypeScript, Expo Router, a large SDK of maintained native modules, development builds, CNG for cheap upgrades and optional EAS services. Native code is not a limitation, because development builds include any native library or local module.

I would choose the Community CLI (`npx @react-native-community/cli@latest init`) when the team explicitly wants hand-maintained native projects from day one with no framework, for example an SDK or brownfield experiment, or for contributing to React Native itself. In 0.89 that template uses Swift Package Manager by default.

### Q2. Which package manager would you pick for a React Native monorepo, and what are the trade-offs?

All of npm, Yarn, pnpm and Bun work with Expo, so the decision is about team needs. pnpm is fast, disk-efficient and strict: isolated installs stop packages from importing undeclared dependencies, which catches real bugs. The cost is that some native libraries and scripts assume a hoisted tree; Expo supports isolated installs since SDK 54, and `nodeLinker: hoisted` is the fallback. Yarn Berry is fine with `nodeLinker: node-modules`, since Metro does not support Plug'n'Play. npm is the simplest and hoists everything, with fewer guards against undeclared dependencies.

For a new monorepo I would lean to pnpm or Bun with a quick audit of native libraries, and keep a documented fallback to hoisting. Whatever the choice: one lockfile, the `packageManager` field set, frozen installs in CI.

### Q3. What has to be true for a monorepo package to work in a React Native app?

The workspace tool must link the package into `node_modules`. Metro must be able to see files outside the app folder, which Expo configures automatically since SDK 52 and Community CLI apps configure with `watchFolders` and `nodeModulesPaths`. The package's `exports` or `main` must point at files Metro can transform, usually TypeScript source for internal packages. It must not bring its own copy of React or React Native, so those are peer dependencies. And if it has native code, there must be exactly one version of that native module in the app, which autolinking and Metro must agree on; Expo enables `autolinkingModuleResolution` automatically for monorepos since SDK 55.

### Q4. Why are duplicate React or React Native versions such a problem?

React keeps per-renderer state in module-level variables. If a component uses hooks from one copy of React while the renderer uses another, the hook dispatcher is not set in the copy being called, and you get "Invalid hook call". Context created with one copy is invisible to consumers using another.

React Native is worse because it is also native: a native build can only compile one version of its native code, while Metro may resolve JavaScript from another copy, producing mismatched JavaScript and native halves. Expo's monorepo guide states that duplicate React Native versions in one monorepo are not supported. The fix is structural: peer dependencies in shared packages, one version enforced at the root with `resolutions` or `overrides`, and a CI check with the package manager's "why" command or `expo-doctor`.

### Q5. Source packages or built packages for shared code inside the monorepo?

For packages only consumed by apps in the same repository, source packages: `exports` points at TypeScript source, Metro transpiles it, there is no build step, and Fast Refresh works across package boundaries. The constraint is that the code must work with the consuming app's Babel config and must not need special transforms.

Built packages make sense when a package is published to a registry, consumed by tools that cannot transpile TypeScript, or needs a different compilation (a native addon, a different target). They cost a build step and a watch process in development. Many teams mix both: internal UI and domain packages as source, a published SDK as built.

### Q6. How do you set up path aliases, and when would you avoid them?

Two places: TypeScript's `paths` for type-checking, and Metro for bundling. Expo's Metro config reads `tsconfig.json` paths automatically. In a Community CLI app, `babel-plugin-module-resolver` mirrors the alias. Jest also needs the mapping (`moduleNameMapper`) unless it uses the Babel config.

I avoid aliases for code shared across apps in a monorepo. An alias like `@shared/...` reaching into another folder bypasses package boundaries: no declared dependencies, no `exports` contract, no lint rules on what is public. A workspace package gives all of that. Inside one app, a single `@/` alias for `src/` is a reasonable convenience.

### Q7. What does a good ESLint setup for a React Native team include?

The framework base config (`eslint-config-expo` via `npx expo lint`, or `@react-native/eslint-config`), in flat config. React hooks rules, including exhaustive dependencies, treated as errors; recent versions of the hooks plugin also report code the React Compiler cannot optimise. TypeScript-aware rules for floating promises and unsafe `any`. Architecture rules with `no-restricted-imports` or a boundaries plugin: no deep imports into other packages, no direct imports of native module specs from screens, no `react-native/Libraries` deep imports, which are type errors since the 0.87 Strict TypeScript API anyway.

Prettier handles formatting, with stylistic lint rules turned off. Lint runs in the editor, in a pre-commit hook on staged files for speed, and in CI on everything.

### Q8. Metro bundles TypeScript. Why do you still need `tsc` in CI?

Because Metro's Babel transform only strips types; it never checks them. A `string` passed where a `number` is expected bundles and runs until it crashes. Jest with Babel has the same blind spot. `tsc --noEmit`, or `tsc -b` with project references in a monorepo, is the only step that actually verifies the types.

It also catches cross-package breakage: changing a type in `packages/domain` should fail the build of every app that relies on the old shape. With project references and a task runner's cache, this stays fast enough to run on every pull request.

### Q9. What changed for TypeScript users in React Native 0.87?

The Strict TypeScript API became the default. React Native's types are now generated from its source instead of maintained by hand, which makes them more accurate and adds doc comments, and the public API is defined as what `react-native` exports from its root. Deep imports such as `react-native/Libraries/...` are type errors, and some types changed shape: refs have dedicated instance types such as `ViewInstance`, and deprecated `*Properties` aliases were removed.

There is a temporary opt-out through `customConditions` in `tsconfig.json` to keep legacy deep-import types while migrating, and it is scheduled for removal. So the right move is to replace deep imports with public APIs, which also makes future upgrades safer because internal file moves are no longer breaking changes for you.

### Q10. Walk me through upgrading an Expo app from SDK 58 to SDK 59.

Read the SDK 59 changelog and the React Native 0.89 release notes first, noting breaking changes that touch us: Metro 0.88 `exports` resolution, the Babel preset no longer transforming destructuring and defaulting to the `hermes-stable` profile, `kotlinOptions` becoming an error in Kotlin 2.3, deprecated APIs such as `expo-file-system/legacy`, and the Swift Package Manager default for new projects (existing projects stay on CocoaPods unless they opt in).

Then on a branch: `npx expo install expo@^59.0.0 --fix` (`expo@next` while it is in beta) to move the SDK and align dependencies, update third-party libraries to versions that support 0.89, run `npx expo-doctor`, update our config plugins if they touched changed templates, regenerate with `npx expo prebuild --clean`, build development builds for both platforms, run unit and end-to-end tests, and test flows known to be sensitive (deep links, push, startup). Release it as a normal binary release, because a new SDK changes native code and cannot be shipped as an OTA update to old binaries.

### Q11. How do you upgrade a Community CLI app that is three minor versions behind?

One minor at a time. For each step, open the Upgrade Helper with the current and next version, apply the template diff to our native projects (Gradle, `AppDelegate` or `SceneDelegate`, Podfile or Swift package settings, `MainApplication`), bump `react-native` and its companion packages, update native libraries to compatible versions, then build and run the app on both platforms before moving on.

Going straight from 0.86 to 0.89 combines three sets of breaking changes, and when something breaks you cannot tell which release caused it. Stepping also follows the path library authors tested. Before starting, I check every native library in React Native Directory for support of the target version and the New Architecture, because one unmaintained library can block the whole upgrade.

### Q12. What is wrong with this setup?

```json
{
  "name": "@acme/ui",
  "main": "src/index.ts",
  "dependencies": {
    "react": "19.2.0",
    "react-native": "0.88.0",
    "react-native-reanimated": "4.6.0"
  }
}
```

The shared package declares React, React Native and Reanimated as regular dependencies with pinned versions. If the app uses React 19.3.0, React Native 0.88.1 and Reanimated 4.8, the package manager may install second copies for this package, leading to "Invalid hook call", two copies of React Native's JavaScript in one bundle, and a native module version conflict where Metro resolves Reanimated 4.6 while autolinking compiles 4.8. All three should be `peerDependencies` (with a compatible range) and, for local development, `devDependencies`. It also uses only `main`; an `exports` map would define the public entry points and block deep imports.

### Q13. How do you keep dependencies healthy in a 50-engineer React Native codebase?

Treat native dependencies as a platform concern: adding one needs a short review covering maintenance, New Architecture support, licence, size and whether something existing covers it. Keep one lockfile, frozen installs in CI, and Renovate or Dependabot configured so platform packages (React Native, React, Expo, Reanimated, navigation) are upgraded deliberately by an owner while development tooling updates automatically when CI passes.

Run duplicate checks (`why` commands, `expo-doctor`) in CI. Keep patches in the repository with `pnpm patch` or `patch-package`, each linked to an upstream issue, and review the list every upgrade. Track bundle size and app size per release so a heavy dependency shows up as a number, not a surprise.

### Q14. When would you introduce Turborepo or Nx in a mobile monorepo?

When running every script in every package on every change becomes slow or noisy: once there are several packages and more than one app, lint, type-check and test should run only for affected packages, and results should be cached between runs and machines. A task runner gives dependency-ordered execution and caching with little setup.

I would not expect it to speed up native builds much; those are dominated by Xcode and Gradle, which need their own caching. And for a single app with two internal packages, plain workspace scripts are enough; adding a task runner is a cost in configuration and in what new engineers must learn.

### Q15. A developer's app works locally but fails in CI with "Unable to resolve module". What do you check?

Differences between the machines. CI installs from the lockfile with a frozen install, while the developer may have a package installed that is not declared (an isolated install in CI exposes that), or a stale `node_modules` with an older layout. Case sensitivity: macOS file systems are usually case-insensitive and Linux CI is not, so `import Button from './button'` works locally for `Button.tsx` and fails in CI. Generated files: Expo Router's typed routes or OpenAPI clients generated locally but not in CI. Metro cache: a custom resolver or alias change hidden locally by the cache. Monorepo specifics: a workspace package not built when it needs to be, or hoisting differences.

I reproduce with a clean clone and the CI install command, which finds most of these in minutes.

### Q16. How would you structure configuration shared across apps and packages?

A `packages/config` workspace package that exports a base `tsconfig`, an ESLint flat config and a Prettier config. Apps and packages extend it and override only what differs (for example, React Native-specific rules for mobile, DOM rules for web). Versions of ESLint, TypeScript and Prettier live in one place, so upgrades happen once.

The important part is governance: changes to shared config are reviewed by the platform owners, because a rule change can produce hundreds of errors across the repository. New rules start as warnings with an autofix where possible, then become errors once the codebase is clean.

### Q17. Your team wants to share business logic and UI between a React Native app and a Next.js web app. How do you set up the repository?

A workspace monorepo with `apps/mobile`, `apps/web` and packages split by what they depend on. `packages/domain` and `packages/api-client` are pure TypeScript with no React Native or DOM imports, so both apps use them freely. UI is the harder part: either a cross-platform component library (React Native components rendered on the web with React Native Web, or a library designed for both) or separate UI packages per platform that share design tokens from a `packages/tokens` package.

React, React Native and React Native Web versions are pinned once at the root. Lint boundaries prevent `domain` from importing UI or platform code. Each app owns its navigation: Expo Router can serve both mobile and web, which is attractive if the web app does not need Next.js-specific features. And I would be explicit that sharing UI across mobile and web costs design compromises; sharing domain logic and the API client is almost always worth it.

### Q18. What belongs in a new engineer's "day one" setup for a React Native repository?

A single documented command path: install the pinned Node version from `.nvmrc`, enable the declared package manager, install with the lockfile, and start the app against a shared development build so they do not need Xcode on day one. Platform prerequisites (Xcode, Android Studio, JDK) for when they need native builds. Editor settings committed (`.vscode/settings.json` with format on save and the ESLint extension). A `doctor` script that checks Node version, package manager, Watchman if used, and `expo-doctor` or `react-native doctor`.

I measure this: if a new hire cannot run the app in under an hour, the setup is a bug, and fixing it pays back across every hire and every CI machine.

## Problem solving

### Problem 1: Two copies of React

After adding `@acme/charts` to a monorepo app, the chart screen crashes with "Invalid hook call. Hooks can only be called inside of the body of a function component." Explain the likely cause and fix it.

#### Solution

The most likely cause is a second copy of React. Check:

```bash
pnpm why --depth=10 react
# Look for two versions, for example react@19.3.0 (app) and react@19.2.0 via @acme/charts
```

If `@acme/charts` declares `react` (or `react-native`) as a dependency, the package manager can install a separate copy for it. The chart components then call hooks on their copy while the renderer uses the app's copy.

Fix:

1. In `packages/charts/package.json`, move `react` and `react-native` to `peerDependencies` (and `devDependencies` for local tests).
2. Enforce one version at the root with `overrides` (in `pnpm-workspace.yaml` for pnpm, in `package.json` for npm) or `resolutions` (Yarn).
3. Reinstall, confirm a single version with the `why` command, and restart Metro with a clean cache.
4. Prevent recurrence: a CI step that fails if more than one version of `react` or `react-native` is installed, and a lint rule (or package template) that makes peer dependencies the default for shared UI packages.

### Problem 2: Plan a monorepo migration

A company has three repositories: a React Native app (Community CLI, committed native folders), a Next.js site, and a shared `utils` package published to a private registry that both consume with version lag. Releases often break because `utils` changes ship to one app weeks before the other. Plan the move to a monorepo.

#### Solution

A good answer covers structure, sequencing and risk:

- **Target structure:** `apps/mobile`, `apps/web`, `packages/utils` (renamed by domain where it makes sense), `packages/config`. pnpm or Yarn workspaces, a task runner for lint, type-check and test with caching.
- **Step 1, history and tooling:** merge repositories preserving history (for example with `git subtree` or a filter-based merge), set one package manager and one lockfile, shared TypeScript and ESLint configs.
- **Step 2, internal dependency:** switch both apps from the registry version to `workspace:*` and make `utils` a source package. Now every change to `utils` type-checks against both apps in the same pull request, which removes the version lag at the root of the incidents.
- **Step 3, React Native specifics:** configure Metro `watchFolders` and `nodeModulesPaths` for the Community CLI app; fix native scripts with hard-coded `node_modules` paths; verify a single React and React Native version; run native builds in CI.
- **Step 4, ownership:** CODEOWNERS per app and package, required checks per affected project, a platform owner for React Native and native dependencies.
- **Risks:** CI time (mitigate with affected-only tasks and caching), native build breakage from hoisting (try isolated installs on a branch, fall back to hoisted), and team habits (document the workflow, pair on the first changes).
- **Optional later step:** evaluate moving the mobile app to Expo with CNG to cut native upgrade cost, as a separate decision.

### Problem 3: The upgrade nobody wants

An app is on React Native 0.85 (unsupported since 0.88 shipped), with 34 native libraries, 6 local patches and a release every two weeks. Propose an upgrade plan that does not stop feature work.

#### Solution

1. **Audit (two days):** list native libraries with their latest versions, New Architecture support and maintenance status (React Native Directory); classify as "upgrade", "replace" or "drop". Review the six patches: upstreamed, still needed, or obsolete.
2. **Read the release notes 0.86 to 0.89** and list breaking changes that touch the codebase: `unstable_batchedUpdates` as a no-op (0.86), Strict TypeScript API and `InteractionManager` removal (0.87), `SceneDelegate` for the iOS 27 SDK and event dispatching (0.88), Metro 0.88 `exports`, removed `RCTBridge` APIs and Swift Package Manager default for new apps (0.89).
3. **Prepare on the current version:** fix deep imports, replace `InteractionManager`, upgrade or replace libraries that already support both versions. These changes ship with normal releases, shrinking the upgrade branch.
4. **Step through versions on a short-lived branch**, one minor at a time with the Upgrade Helper, building and smoke-testing each step; merge `main` daily so feature work never diverges far.
5. **Stabilise:** full regression and end-to-end tests, a beta via internal distribution, staged rollout with crash and performance monitoring, rollback plan (the previous binary stays available, OTA updates are versioned per runtime).
6. **Never again:** a calendar for upgrades within the supported window (one minor every two to four months), Renovate rules for platform packages, and an owner.

## Recap

- Start new apps with `create-expo-app`; use the Community CLI for framework-free or brownfield work. 0.89's CLI template defaults to Swift Package Manager.
- Node 22.13+ is the baseline; pin Node and the package manager, commit one lockfile and install frozen in CI.
- Metro needs a real `node_modules`: no Yarn Plug'n'Play; pnpm isolated installs work with Expo since SDK 54, with `nodeLinker: hoisted` as the fallback.
- Monorepos: workspaces link packages, Expo configures Metro automatically since SDK 52, shared packages make `react` and `react-native` peer dependencies, and there must be one version of each native module (automatic `autolinkingModuleResolution` in Expo monorepos since SDK 55).
- Internal packages are usually source packages with an explicit `exports` map; Metro 0.88 honours it, but only warns about unlisted deep imports.
- ESLint flat config with hooks rules and import boundaries, Prettier for formatting, `tsc --noEmit` in CI because Babel never type-checks.
- The Strict TypeScript API (default since 0.87) bans deep `react-native/Libraries` imports; its opt-out is temporary.
- Path aliases must be configured for both TypeScript and Metro; across apps, prefer workspace packages.
- Upgrade one minor at a time: `npx expo install expo@^N --fix` plus `prebuild --clean` in Expo, the Upgrade Helper in Community CLI apps; check native libraries first and keep upgrades on a calendar.
