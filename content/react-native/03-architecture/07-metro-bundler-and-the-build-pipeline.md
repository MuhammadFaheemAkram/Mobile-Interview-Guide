---
title: Metro Bundler & the Build Pipeline
summary: How Metro resolves, transforms and serialises your JavaScript, how Fast Refresh works, how a release build turns TypeScript into Hermes bytecode with composed source maps, and how the iOS (Swift Package Manager or CocoaPods) and Android (Gradle) native builds wrap it all.
level: advanced
tags: [react-native, metro, bundler, babel, fast-refresh, hermes, source-maps, gradle, cocoapods, swift-package-manager, build]
checked: 2026-12-23
---

## Overview

A React Native app is two programs built by two toolchains and joined at the end:

- **The JavaScript side** is built by **Metro**, React Native's bundler. In development it serves bundles from a dev server and pushes updates with Fast Refresh. In release it produces one bundle file per platform, which is compiled to **Hermes bytecode** and embedded in the app.
- **The native side** is built by **Xcode** (with Swift Package Manager or CocoaPods for dependencies) and **Gradle** (with the React Native Gradle Plugin). These builds run Codegen, compile native modules and C++ code, link prebuilt React Native binaries, and run Metro as one of their steps.

Interviewers ask about this to see whether you can debug the problems that land on a lead's desk: "module not found" in a monorepo, a library that resolves to the web build, Fast Refresh losing state, unreadable crash stack traces in production, a 40-minute iOS clean build, CI caches that never hit, or an upgrade that moved iOS from CocoaPods to Swift Package Manager.

Versions to anchor on in December 2026: React Native 0.89 ships **Metro 0.88**, uses **Hermes V1** (the default since 0.84) and makes **Swift Package Manager** the default for new Community CLI apps. 0.84 also made precompiled React Native core binaries the default on iOS. Node 22 is the minimum (0.87 raised it to 22.13).

> [!NOTE]
> **Coming from Flutter or iOS:** Metro plays the role of the Dart front end plus `flutter run`'s dev server: it compiles source on demand and hot-reloads it. The release path is closer to Flutter's AOT step than you might expect: JavaScript is compiled ahead of time to Hermes bytecode, so the device never parses source. Unlike Dart AOT, the output is bytecode executed by the Hermes virtual machine, not native machine code. The native build is a normal Xcode or Gradle build with an extra "bundle JavaScript" phase, similar to Flutter's `xcode_backend.sh` and Gradle tasks.

## How it works under the hood

### Metro's three phases

Metro builds a bundle in three phases, for every entry point and platform:

```mermaid
flowchart LR
  A["Entry file index.js"] --> B["Resolution: find each imported file"]
  B --> C["Transformation: Babel per file, cached, in workers"]
  C --> B
  C --> D["Serialisation: module graph to one bundle"]
  D --> E["Bundle plus source map"]
```

1. **Resolution.** Starting from the entry file, Metro reads each module's imports and finds the file each one refers to. It walks the graph until every dependency is resolved.
2. **Transformation.** Each file is transformed to plain JavaScript the runtime can execute: TypeScript and Flow types stripped, JSX turned into function calls, modern syntax lowered where the target engine needs it, imports turned into Metro's module calls. Transformation runs in parallel worker processes and the results are cached by file content and configuration.
3. **Serialisation.** The transformed modules are combined into one bundle: a prelude with polyfills and the module system, each module wrapped in a define call with a numeric ID, and a final call that requires the entry module. A source map is produced alongside.

Resolution and transformation interleave: Metro needs a file's transformed output to know its imports.

### Resolution in detail

Metro implements Node's resolution algorithm with React Native additions:

- **Platform extensions.** For `import './Button'` on iOS, Metro tries `Button.ios.tsx`, `Button.native.tsx`, then `Button.tsx` (for each extension in `resolver.sourceExts`). This is how platform-specific files work.
- **Package entry points.** For a package, Metro reads `package.json`. The **`exports`** field is respected by default (since React Native 0.79), with condition names such as `react-native`, `import`, `require` and `default`. Packages without `exports` fall back to fields such as `react-native`, `browser` and `main`, in order defined by `resolver.resolverMainFields`.
- **Metro 0.88 alignment with Node.** Metro now reads `exports` from the package root and applies `browser` and `react-native` redirections to the resolved file. Some subpath imports resolve to different files than before, which is the most likely source of "this import changed" surprises when upgrading to React Native 0.89.
- **Assets.** Files with extensions in `resolver.assetExts` (images, fonts) resolve to asset modules that register the asset and its density variants (`icon@2x.png`, `icon@3x.png`).
- **Symlinks and monorepos.** Metro follows symlinks and resolves files outside the project root as long as they are inside `watchFolders`. Expo configures this automatically for monorepos (covered in the Project Setup, Monorepos and Tooling topic).
- **Custom resolvers.** `resolver.resolveRequest` lets you intercept resolution, for example to alias a module or force a single copy of a package. Since Metro 0.88, a custom resolver must hand any specifier it does not handle, including Metro's own `metro:` runtime specifiers, to `context.resolveRequest`.

Metro does **not** support Yarn Plug'n'Play: it needs a real `node_modules` tree.

### Transformation in detail

The transformer runs **Babel** on each file with **`@react-native/babel-preset`** (Expo projects use `babel-preset-expo`, which builds on it). Points worth knowing:

- **Babel strips types; it does not type-check.** A TypeScript error does not stop Metro from bundling. Type-checking is `tsc --noEmit` in your editor and CI.
- **The transform profile targets Hermes.** In 0.89 the default profile became `hermes-stable` and `@babel/plugin-transform-destructuring` is no longer applied, because Hermes runs destructuring natively. Fewer transforms means smaller, faster code.
- **Plugins you add** (for example `react-native-reanimated/plugin` or the worklets plugin, `babel-plugin-react-compiler`, module resolver aliases) run here, per file. A heavy plugin slows every cold build.
- **Inline requires** (`transformer.getTransformOptions` returning `inlineRequires: true`, the default in the Community CLI's Metro config but not in Expo's) rewrite top-level `import`s so that a module is required at its first use instead of at file evaluation. This defers evaluating modules, and creating native modules, until they are needed, which helps startup.
- **The cache** is keyed by file content, transformer configuration and Babel config. Since Metro 0.88 it no longer depends on the checkout path, so worktrees and CI workspaces can share it. When you change `babel.config.js` or environment-dependent transforms, start once with `--reset-cache` (or `npx expo start --clear`).

### Serialisation and the bundle format

A development bundle looks roughly like this:

```javascript
// Prelude: globals such as __DEV__, then polyfills and Metro's module system.
var __DEV__ = true;
// ...polyfills...

// Each module is wrapped in a factory and registered with a numeric id.
__d(function (global, require, _$$_IMPORT_DEFAULT, _$$_IMPORT_ALL, module, exports, _dependencyMap) {
  // transformed contents of src/App.tsx
}, 42, [7, 13, 108], "src/App.tsx");

// ...thousands more __d calls...

// Run the entry module.
__r(0);
```

`__d` defines a module, `__r` requires one. Module factories run lazily, the first time something requires them. In development the file path is kept for debugging; in release builds paths are dropped and IDs are numbers.

Dynamic `import()` is supported. In development, Metro can serve the imported module graph lazily as a separate request, which shortens initial bundling for large apps (Expo enables lazy bundling in development; Metro 0.88 cut dev server memory per `import()` by about 95%). In release builds for native apps, the default output is still **one bundle per platform**: `import()` keeps the code split at the module level, so heavy modules are not evaluated until imported, but the bytes are in the same file.

### The dev server and Fast Refresh

`npx react-native start` or `npx expo start` runs the **Metro dev server**. The app requests a bundle over HTTP, for example `/index.bundle?platform=ios&dev=true`. The server keeps the module graph in memory and watches files (with Watchman if installed, or its own crawler; Metro 0.88 made startup without Watchman much faster on Linux and Windows).

When you save a file:

1. Metro re-transforms that file and recomputes the affected part of the graph.
2. It sends an **HMR update** over a WebSocket with the changed module definitions.
3. The runtime re-executes those modules, and **React Refresh** decides how to update the UI.

Fast Refresh's rules:

- If the edited module **exports only React components**, Refresh re-renders those components and **keeps their state** (hook state is preserved as long as the hooks' order and the arguments of `useState` and `useRef` did not change).
- If the module exports anything else (a constant, a hook, a utility), Refresh re-executes it **and the modules that import it**, up to the nearest files that export only components. State usually survives this, but it is lost when a re-executed importer creates component types that React Refresh cannot match with the old ones, such as a navigator from React Navigation's static API (`createNativeStackNavigator({ screens })`).
- If some chain of importers reaches the entry file without meeting such a components-only file, there is nothing to refresh safely and Metro does a **full reload**.
- A **syntax or runtime error** during refresh is shown in LogBox; fixing it resumes without a full reload.
- Adding `// @refresh reset` to a file forces remounting its components on every edit, which is useful for code with side effects at mount.
- Class components always remount.

### From TypeScript to Hermes bytecode in a release build

```mermaid
flowchart LR
  A["TypeScript and JSX"] --> B["Metro: resolve, Babel, serialise"]
  B --> C["index.android.bundle as JavaScript"]
  B --> D["packager source map"]
  C --> E["hermesc compiles to bytecode"]
  E --> F["bytecode bundle embedded in the app"]
  E --> G["Hermes source map"]
  D --> H["compose source maps"]
  G --> H
  H --> I["final map uploaded to crash reporting"]
```

1. Metro builds the release bundle with `dev=false`. `__DEV__` is `false`, so Metro removes development-only branches. It does not minify the code, because Hermes bytecode does not need it.
2. The **Hermes compiler** (`hermesc`, from the `hermes-compiler` package) compiles the JavaScript bundle to **bytecode** with optimisations (`-O`). The app ships bytecode, so at launch Hermes maps the file into memory and starts executing without parsing or compiling JavaScript. This is the main reason Hermes apps start fast (covered in the JSI and Hermes topic).
3. Two source maps exist: Metro's map (bundle back to your source files) and Hermes's map (bytecode back to the bundle). They are **composed** into one map from bytecode to your original TypeScript. Since 0.89 composition is at least ten times faster for large bundles, and Android release builds use the faster path by default.
4. The composed map is **not shipped** in the app. It is uploaded to your crash reporting service (Sentry or similar; Crashlytics does not take a React Native app's JavaScript maps) for each build, keyed by release and build number, so production stack traces can be symbolicated. Native crashes need native symbols too: dSYM files on iOS and mapping files (R8) and native debug symbols on Android.

### The iOS native build

| Step | What happens |
| --- | --- |
| Dependency integration | Since 0.89, new Community CLI apps use **Swift Package Manager**: `init` runs `react-native spm add --deintegrate`, and `run-ios` and `build-ios` sync Swift packages before building. Existing apps stay on **CocoaPods** (`bundle exec pod install`) until they opt in. React Native core comes as **prebuilt XCFrameworks** by default (since 0.84), which shortens clean builds. |
| Codegen | Runs during dependency integration and the build, writing generated specs under `ios/build/generated/ios` |
| Compile | Xcode compiles your Swift and Objective-C, the native code of libraries, and links React Native |
| Bundle JavaScript | A build phase, "Bundle React Native code and images", runs Metro in release configurations, then `hermesc`, and copies the bytecode bundle and assets into the app. Debug builds load from the dev server; only those for a physical iPhone also bundle a development copy, as a fallback. |
| Sign and package | Standard Xcode signing and archiving (covered in the Build Configuration and Signing topic) |

With Swift Package Manager the toolchain no longer needs Ruby, Bundler or CocoaPods, native dependency changes are autolinked on build, and `pod install` errors on an app that uses SwiftPM. A library needs a `Package.swift` (or a scaffolded one) to be consumed that way; CocoaPods remains supported for the transition, and React Native plans to remove it later.

### The Android native build

| Step | What happens |
| --- | --- |
| Settings and autolinking | `settings.gradle` applies React Native's settings plugin, which discovers libraries in `node_modules` and includes them as Gradle projects |
| React Native Gradle Plugin | The `com.facebook.react` plugin in `app/build.gradle` reads the `react { }` block, runs Codegen for the app and libraries, and wires the bundle and Hermes tasks |
| Native C++ | Libraries with C++ (TurboModules, Fabric components, codegen JNI) are compiled with CMake and the NDK; React Native itself comes as prebuilt artefacts from Maven |
| Bundle JavaScript | For release variants, a task runs Metro to create the bundle, then `hermesc`, and puts the bytecode in the APK or AAB assets. Debuggable variants load from the dev server |
| Shrink and package | R8 minifies Java and Kotlin (enabled by default in Expo SDK 58 release builds), resources are shrunk, and the AAB is signed |

The Android toolchain floor moves every release: 0.89 targets SDK 37 and bundles Kotlin 2.3.21; 0.87 added Android Gradle Plugin 9 support with opt-outs for built-in Kotlin and the new DSL.

### Autolinking

Neither platform needs manual wiring for libraries anymore. **Autolinking** reads each dependency's configuration (from `react-native.config.js`, its `package.json` and its native project files) and generates the registration code: Gradle includes and a generated package list on Android, package or pod references on iOS. `npx react-native config` prints what the Community CLI sees. Expo projects use Expo's own autolinking, which also handles Expo modules.

## Code examples

### Metro configuration for a Community CLI app

```javascript
// metro.config.js
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const defaultConfig = getDefaultConfig(__dirname);

/** @type {import('metro-config').MetroConfig} */
const config = {
  resolver: {
    // Load SVG files as components through a transformer instead of as assets.
    assetExts: defaultConfig.resolver.assetExts.filter((ext) => ext !== 'svg'),
    sourceExts: [...defaultConfig.resolver.sourceExts, 'svg'],
  },
  transformer: {
    babelTransformerPath: require.resolve('react-native-svg-transformer/react-native'),
  },
};

module.exports = mergeConfig(defaultConfig, config);
```

Metro also loads ESM and TypeScript config files (`metro.config.mjs`, `metro.config.ts`, `metro.config.mts`); the TypeScript ones need a Node version that strips types by itself, such as Node 24.

### Metro configuration in an Expo app

```javascript
// metro.config.js
const { getDefaultConfig } = require('expo/metro-config');

// Includes Expo's resolver settings, monorepo support (SDK 52+),
// tsconfig path aliases and CSS support for web.
const config = getDefaultConfig(__dirname);

// Example: treat .sql files as source so they can be imported as strings by a Babel plugin.
config.resolver.sourceExts.push('sql');

module.exports = config;
```

### A custom resolver that respects Metro 0.88's rules

```javascript
// metro.config.js (excerpt)
const path = require('node:path');
const { getDefaultConfig } = require('@react-native/metro-config');

const config = getDefaultConfig(__dirname);
const singleCopies = ['react', 'react-native'];

config.resolver.resolveRequest = (context, moduleName, platform) => {
  // Force one copy of React and React Native, resolved from the app's own node_modules.
  // Subpaths such as react/jsx-runtime must come from the same copy.
  if (singleCopies.includes(moduleName.split('/')[0])) {
    // Pretend the import was written in the app's entry file, then resolve as usual.
    const appContext = { ...context, originModulePath: path.join(__dirname, 'index.js') };
    return appContext.resolveRequest(appContext, moduleName, platform);
  }
  // Everything else, including Metro's own "metro:" runtime specifiers, goes to the default resolver.
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
```

### Platform-specific files

```typescript
// src/haptics/index.ios.ts
import NativeHaptics from '../../specs/NativeHaptics';
export const impact = (style: 'light' | 'heavy') => NativeHaptics.impact(style);

// src/haptics/index.android.ts
import { Vibration } from 'react-native';
export const impact = (style: 'light' | 'heavy') => Vibration.vibrate(style === 'light' ? 10 : 30);

// src/haptics/index.ts  (fallback for web and Jest)
export const impact = (_style: 'light' | 'heavy') => {};

// Importing code never mentions the platform:
// import { impact } from './haptics';  -> Metro picks index.ios.ts on iOS
```

TypeScript resolves `./haptics` to `index.ts` for type-checking, so keep the three files' exports identical or add a shared type that all three satisfy.

### Building a release bundle by hand

The native builds run this for you, but running it manually is the best way to understand and debug the pipeline:

```bash
# 1. Bundle with Metro (release mode, with a source map).
npx react-native bundle \
  --platform android \
  --dev false \
  --entry-file index.js \
  --bundle-output build/index.android.bundle \
  --sourcemap-output build/index.android.bundle.packager.map \
  --assets-dest build/res

# 2. Compile to Hermes bytecode and emit Hermes's own source map.
#    HERMESC points at the hermesc binary from the hermes-compiler package (the folder differs per OS).
"$HERMESC" \
  -O -emit-binary -output-source-map \
  -out build/index.android.bundle.hbc \
  build/index.android.bundle

# 3. Compose both maps into one map from bytecode to original sources.
node node_modules/react-native/scripts/compose-source-maps.js \
  build/index.android.bundle.packager.map \
  build/index.android.bundle.hbc.map \
  -o build/index.android.bundle.map
```

Expo projects use `npx expo export:embed` in the native build phase and `npx expo export` for update bundles; the steps are the same underneath.

### The `react { }` block on Android

```groovy
// android/app/build.gradle (excerpt)
apply plugin: "com.android.application"
apply plugin: "org.jetbrains.kotlin.android"
apply plugin: "com.facebook.react"

react {
    // Where Metro starts. Defaults to index.js.
    entryFile = file("../../index.js")

    // Variants that load JS from Metro instead of embedding a bundle.
    // The default is ["debug", "debugOptimized"]; setting it replaces that list.
    debuggableVariants = ["debug", "debugOptimized", "stagingDebug"]

    // Flags passed to hermesc for release bundles.
    hermesFlags = ["-O", "-output-source-map"]

    // Include autolinked libraries in this app module.
    autolinkLibrariesWithApp()
}
```

### Swift Package Manager commands on iOS (0.89)

```bash
# New app on SwiftPM (the default). Pass --skip-spm to stay on CocoaPods.
npx @react-native-community/cli@latest init MyApp

# Move an existing CocoaPods app to SwiftPM.
cd ios && npx react-native spm add --deintegrate

# After upgrading a SwiftPM app from 0.88 to 0.89: add @react-native/community-cli-plugin
# to devDependencies at the same version as react-native, then:
npx react-native spm update

# Go back to CocoaPods if a dependency is not ready.
npx react-native spm deinit && bundle exec pod install
```

## Pitfalls and interview traps

> [!TRAP]
> "Metro type-checks TypeScript." It does not. Babel strips types. A type error reaches the device unless `tsc --noEmit` runs in CI. Interviewers like this one because it explains why a team's "TypeScript app" crashes on a typed bug.

> [!TRAP]
> "Saving a file restarts the app." Fast Refresh re-executes only changed modules. Components keep state when the edited file exports only components. If state resets on every save, the file probably exports a non-component too (a constant, a hook), so its importers are re-run and either recreate a static navigator or force a full reload; or the edit changed the hooks.

> [!WARNING]
> After changing `babel.config.js`, adding a Babel plugin (Reanimated's or worklets', the React Compiler) or changing environment-dependent transforms, the transform cache can serve stale output. Restart Metro with `--reset-cache` (or `npx expo start --clear`) once.

> [!TRAP]
> "Hermes bytecode protects my source code." Bytecode is harder to read than JavaScript, but it can be disassembled and decompiled into readable logic. Never ship secrets in the bundle. Bytecode is a performance feature, not an obfuscation layer (covered in the Security topic).

> [!TRAP]
> "Code splitting with `import()` makes my release app download less." In a native app the default release output is one bundle per platform; `import()` defers **evaluating** modules, not shipping them. Bytes shrink only if you remove code or move features to separately delivered bundles, which needs extra infrastructure.

> [!WARNING]
> Two copies of `react` or `react-native` in a monorepo cause errors such as "Invalid hook call" or native module registration conflicts. Fix it at the dependency level (one version, hoisted or overridden), and use a resolver rule only as a guard.

> [!TRAP]
> "Metro reload picks up my new native module." Reload only reloads JavaScript. New native code, a new library with native code, or a changed native config needs a native rebuild.

> [!SENIOR]
> Source maps are a release artefact, not a debug convenience. A senior setup generates the composed Hermes map for every release build, uploads it with the exact release name and build number used by crash reporting and OTA updates, and fails the pipeline if the upload fails. Without it, every production JavaScript crash is a stack of numbers.

## Interview questions

### Q1. What does Metro do, step by step?

Metro builds a bundle in three phases. Resolution: starting from the entry file, it finds the file behind every import using Node's algorithm plus React Native rules: platform extensions such as `.ios.tsx`, package `exports` and main fields, and asset resolution. Transformation: it runs each file through Babel with the React Native preset to strip types, compile JSX and convert imports, in parallel workers with a content-based cache. Serialisation: it combines all modules into one bundle with a prelude of polyfills and a tiny module system, each module wrapped in a define call with an ID, plus a source map.

In development it does this incrementally in a dev server that serves bundles over HTTP and pushes hot updates over a WebSocket. In release it runs once per platform, without development-only code, and the native build then compiles the output to Hermes bytecode.

### Q2. How does Metro pick `Button.ios.tsx` over `Button.tsx`?

For each import, Metro tries platform-specific variants before the generic file: it goes through the source extensions in order and, for each one, tries the platform file, then `.native`, then the generic file: `Button.ios.tsx`, `Button.native.tsx`, `Button.tsx`. (So with React Native's default config, a generic `Button.js` wins over `Button.ios.tsx`, because `js` comes before `tsx`. Expo's config puts `ts` and `tsx` first.) The platform comes from the bundle request (`platform=ios`). So you can have `Button.ios.tsx`, `Button.android.tsx` and a shared `Button.tsx` fallback, and importing code just writes `./Button`.

The trade-off is that TypeScript does not know about Metro's rule; it resolves `./Button` to `Button.tsx` or an index file. Keep the platform files' exports identical, ideally typed against a shared interface, or type errors will only appear on one platform at runtime. For small differences, `Platform.select` in one file is clearer than separate files.

### Q3. How does Fast Refresh decide whether to keep component state?

It depends on what the edited module exports. If it exports only React components, React Refresh re-renders those components with the new code and keeps their hook state, as long as the hooks' order did not change. If the module exports anything else, the module and its importers are re-executed up to the nearest components-only files. State can survive that, but it is lost if a re-executed file creates component types that React Refresh cannot match with the old ones, such as a static navigator (`createNativeStackNavigator({ screens })`), and if no components-only file is found on the way to the entry file, the app fully reloads.

Errors during a refresh show in LogBox and do not lose the app; fixing them continues. `// @refresh reset` in a file forces remounting. Class components always remount. In practice, keeping hooks, constants and utilities in their own files makes component edits keep state much more often.

### Q4. What happens to your TypeScript between `git push` and a user's phone?

CI checks it with `tsc --noEmit` and tests, because Metro will not. The native build then runs Metro in release mode: Babel strips the types and compiles JSX, Metro resolves the graph and serialises a bundle with `__DEV__` false, so development-only code is removed. The Hermes compiler turns that bundle into optimised bytecode, which goes into the app's resources. Metro's source map and Hermes's source map are composed into one map from bytecode to TypeScript and uploaded to crash reporting.

On the device, Hermes memory-maps the bytecode and starts executing immediately, with no parse or compile step. When an error happens, the crash reporter receives a bytecode stack trace and uses the uploaded map to show the original TypeScript file and line.

### Q5. Why does Hermes bytecode improve startup, and what does it not improve?

Without precompilation, the engine must read and parse the whole JavaScript bundle and compile it before running the first line, which takes hundreds of milliseconds on a mid-range Android phone for a large app. With Hermes the parse and compile happen at build time; at launch the bytecode file is memory-mapped and executed directly, and pages of bytecode that are never needed are never loaded.

It does not make your app's own startup work faster: evaluating modules eagerly, creating native modules on the startup path, fetching data before the first screen, rendering a heavy first screen, or slow native initialisation all remain. That is why inline requires, lazy TurboModules and a light first screen still matter (covered in the Startup Time topic).

### Q6. Why do you need to compose source maps for Hermes, and what goes wrong if you do not?

There are two transformations between your code and what runs: Metro turns your source files into one bundle, and Hermes turns that bundle into bytecode. Each produces its own map. A crash report from a Hermes app contains bytecode offsets, so you need the map from bytecode to the bundle and then from the bundle to your files. Composing them gives one map from bytecode straight to your TypeScript.

If you upload only Metro's map, or a map from a different build, the reporter either cannot symbolicate or, worse, points at the wrong lines with confidence. So the map must be composed, generated for every release build, matched to the exact release identifier, and uploaded before the build ships. 0.89 made composition much faster, removing the usual excuse for skipping it in CI.

### Q7. What changed in the iOS build with React Native 0.84 and 0.89?

0.84 made precompiled React Native core binaries the default on iOS. Instead of compiling React Native's own Objective-C++ and C++ in every clean build, CocoaPods integrates prebuilt XCFrameworks, which cuts clean build time significantly. Building core from source is still possible with an environment variable.

0.89 made Swift Package Manager the default for new apps created with the Community CLI: `init` sets up Swift packages instead of running `pod install`, and `run-ios` and `build-ios` sync packages before building. Existing apps stay on CocoaPods until they run the migration command, and CocoaPods remains supported for now. The benefits are a toolchain with no Ruby or Bundler, and autolinking that updates packages on build. The risks are libraries that do not ship a `Package.swift`, build settings that move out of the project file, and team tooling (CI caches, scripts) written for Pods.

### Q8. A teammate's change made a library resolve to a different file after upgrading to 0.89. Why might that be?

Metro 0.88, which ships with 0.89, aligned `exports` resolution with Node: it now reads `exports` from the package root and applies `browser` and `react-native` field redirections to the resolved file. Some packages' subpath imports therefore resolve to different files than before.

I would check how the package declares `exports` and which condition matched, compare with what Node resolves, and pick a fix: upgrade the package if it fixed its `exports`, import from its public entry instead of a deep path, or, as a temporary measure, use the resolver flags Metro provides to restore the old behaviour or a targeted `resolveRequest` rule. I would also add an import of that package to a smoke test so the next upgrade catches it.

### Q9. What are inline requires and why do they help startup?

With inline requires, Metro's transformer rewrites top-level imports so that `require` happens at the first use of the imported binding instead of when the importing file is evaluated. A screen file that imports a charting library only loads and evaluates that library when the chart actually renders.

On startup this avoids evaluating code for screens the user has not opened, and avoids touching native modules (which would create TurboModules) on the startup path. The Community CLI's default Metro config enables it. Expo's doesn't, so there you turn it on in `metro.config.js`. The trade-off is that module side effects run later and in a less obvious order, so code that relies on an import's side effect (registering something globally) should import it explicitly where the effect is needed, or at the entry point.

### Q10. Why does Metro not type-check, and what is the right CI setup?

Metro uses Babel, which removes TypeScript types without analysing them. That keeps transforms fast and parallel per file, because type-checking needs the whole program.

So the CI pipeline needs a separate `tsc --noEmit` step (with project references in a monorepo), ESLint, and tests, and the build should depend on them passing. Locally, the editor's TypeScript server catches errors as you type. I also like adding a type-check to the pre-push hook for large teams, because a type error found after a 20-minute native build wastes more time than the check.

### Q11. How do you speed up slow CI builds for a React Native app?

Measure first: split the time into dependency install, Metro bundling, native compile and signing. Then cache each layer correctly. Cache the package manager store keyed by the lockfile. On iOS, use the prebuilt React Native core (the default since 0.84) and cache Swift package or Pods artefacts keyed by their lockfile. On Android, enable the Gradle build cache and configuration cache and use React Native's prebuilt artefacts rather than building core from source. Share Metro's transform cache, which since Metro 0.88 no longer depends on the checkout path.

Avoid doing work you do not need: build only the variants under test, skip native builds entirely when only JavaScript changed and you ship with OTA updates or reuse a development build, and use a fingerprint of native inputs to decide whether a native build is needed at all. Finally, parallelise iOS and Android jobs and keep signing out of the critical path for pull request builds.

### Q12. What is wrong with this Metro config?

```javascript
const { getDefaultConfig } = require('@react-native/metro-config');
const config = getDefaultConfig(__dirname);

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'lodash') {
    return { type: 'sourceFile', filePath: require.resolve('lodash-es') };
  }
  return null;
};

module.exports = config;
```

The custom resolver returns `null` for every other module instead of delegating, so nothing else resolves; since Metro 0.88 it is also explicitly required to pass unhandled specifiers, including Metro's internal `metro:` runtime specifiers, to `context.resolveRequest`. The fix is `return context.resolveRequest(context, moduleName, platform);`. A smaller issue: `require.resolve('lodash-es')` returns the package's main file, so `lodash/debounce` style deep imports are not handled, and aliasing lodash to `lodash-es` is often better done once in source with an ESLint rule than silently in the bundler.

### Q13. Where do assets like images and fonts go in the pipeline?

Metro treats files with asset extensions as asset modules. When you `require('./icon.png')`, Metro resolves the file and its density variants (`@2x`, `@3x`) and the module returns an asset descriptor registered in the asset registry. In development the dev server serves the image over HTTP. In release, the bundle step copies the assets into the native project: into the `res/drawable-*` folders on Android and into the app bundle on iOS (0.88 added an opt-in to serve images from an asset catalog). The image component then loads them as native resources.

Fonts are different: they need native registration, done by linking them into the native projects (`react-native-asset`, or Expo's font config plugin) rather than only importing them.

### Q14. What does the React Native Gradle Plugin do?

It connects the Android build to the JavaScript world. It runs Codegen for the app and every autolinked library, configures which variants embed a bundle and which load from Metro, creates the tasks that run Metro and `hermesc` for release variants and copy the outputs into assets, and passes Hermes flags. Together with the settings plugin it handles autolinking, so libraries' Gradle projects and their packages are included without manual edits.

You configure it in the `react { }` block of `app/build.gradle`: entry file, debuggable variants, Hermes flags, autolinking. Most problems I have seen there are about variants: a custom flavour that was not listed as debuggable embeds a stale bundle, or a release variant that skips bundling and crashes looking for the dev server.

### Q15. Why does Metro need a real `node_modules` folder, and how does that affect package manager choice?

Metro's resolver works on the file system: it walks `node_modules` folders and follows symlinks. Yarn Plug'n'Play replaces `node_modules` with a resolution map that Metro does not read, so PnP is not supported; Yarn Berry projects set `nodeLinker: node-modules`. pnpm's default isolated layout uses symlinks into a content-addressed store, which Metro can follow, but some React Native libraries and native build scripts assume hoisted dependencies, so teams either use a hoisted linker or check every native library's support (Expo supports isolated installs since SDK 54). npm and Bun's hoisted layouts work out of the box. Package manager trade-offs are covered in the Project Setup, Monorepos and Tooling topic.

### Q16. How would you investigate a release bundle that grew by 2 MB in one sprint?

Start with data: generate a bundle and its source map for the old and new commits and compare which modules grew. Tools such as `source-map-explorer`, or Expo Atlas in Expo projects, show bundle composition by module. Then look for the usual causes: a large library added for one function (a date or utility library imported whole), a JSON or asset inlined into JavaScript, a polyfill duplicated because two versions of a package are installed, a development-only module that escaped `__DEV__` checks, or an `exports` change making a package resolve to a bigger build.

Fix by replacing or importing narrowly, deduplicating versions, moving large data out of the bundle, and adding a bundle size check to CI that fails a pull request above a threshold, so the next regression is caught where it is introduced.

### Q17. Your team is choosing between staying on CocoaPods and moving to Swift Package Manager for an existing app on 0.89. How do you decide?

I would check four things. Library readiness: run the migration on a branch and see which dependencies lack a usable `Package.swift`; the scaffolder helps, but critical SDKs (payments, analytics) must be supported, not patched. Tooling: CI caches, Fastlane lanes and scripts written around Pods need changes. Build settings: SwiftPM moves some settings out of the project file, and `pod install` errors on SwiftPM apps, so every developer machine and script must switch together. And timing: CocoaPods is still supported in 0.89 and the core team plans to remove it later, so there is time, but not forever.

My usual recommendation: migrate on a branch now, measure clean and incremental build times and CI time, fix or replace blockers, and switch in a quiet release window with a documented rollback (`spm deinit` then `pod install`). New apps should start on SwiftPM.

### Q18. How do Expo projects differ in this pipeline?

The same pieces are underneath: Metro with Expo's config (`expo/metro-config`), Babel with `babel-preset-expo`, Hermes, Xcode and Gradle. Expo adds configuration that you would otherwise maintain: automatic monorepo setup in Metro since SDK 52, tsconfig path aliases, lazy bundling in development, Expo's autolinking for Expo modules and React Native libraries, and `expo export:embed` in the native build phase.

If the project uses Continuous Native Generation, the `ios` and `android` folders are generated from app config and config plugins, so build settings live in config, not in Xcode or Gradle files (covered in the Expo vs Bare topic). New SDK 59 projects (in beta as of December 2026) default to Swift Package Manager too, with `ios.useCocoaPods` controlling the choice. EAS Build adds hosted builds and caching, and EAS Update ships the Metro output without a native build.

### Q19. A crash report shows `index.android.bundle:1:184392` and nothing else. What went wrong and how do you fix the process?

The crash reporter received a bytecode-level location and had no matching source map, so it could not map it to source. Causes: no map was uploaded for this build, Metro's map was uploaded without composing it with Hermes's map, the release name or build number in the app does not match the uploaded map (common with OTA updates, where the bundle changes without a new binary), or the map was generated from a different build than the one shipped.

Process fix: generate and compose the map in the same CI job that builds the release, upload it with the release and distribution identifiers the SDK reports at runtime, do the same for every OTA update with that update's identifier, and fail the job if the upload fails. Then verify on a staging build by triggering a test error and checking that it symbolicates.

## Problem solving

### Problem 1: The shared package does not resolve

In a monorepo, `apps/mobile` imports `@acme/ui` from `packages/ui`. Metro fails with "Unable to resolve module @acme/ui". The app is a Community CLI app, not Expo. Diagnose and fix.

#### Solution

Check, in order:

1. **Is the package linked?** `ls apps/mobile/node_modules/@acme/ui` (or the root `node_modules` if hoisted) should show a symlink to `packages/ui`. If not, the workspace config is wrong (`workspaces` in the root `package.json`, or `pnpm-workspace.yaml`), or the app does not list `"@acme/ui": "workspace:*"` (or `"*"`) as a dependency.
2. **Can Metro see the files?** Metro only resolves files under `projectRoot` and `watchFolders`. Add the monorepo root:

```javascript
// apps/mobile/metro.config.js
const path = require('node:path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

module.exports = mergeConfig(getDefaultConfig(projectRoot), {
  watchFolders: [monorepoRoot],
  resolver: {
    // Look in the app's node_modules first, then the hoisted root.
    nodeModulesPaths: [
      path.resolve(projectRoot, 'node_modules'),
      path.resolve(monorepoRoot, 'node_modules'),
    ],
  },
});
```

3. **Does the package's entry point exist?** If `packages/ui/package.json` points `main` or `exports` to `dist/index.js` and nobody built it, resolution fails. Either build it, or (common in app monorepos) point the `react-native` condition or `main` at `src/index.ts` so Metro transpiles the source directly.
4. **Does it bring its own React?** If `packages/ui` lists `react` as a dependency instead of a peer dependency, a second copy may be installed and resolved, causing "Invalid hook call". Make it a `peerDependency`.
5. Restart Metro with `--reset-cache` after changing the config.

In an Expo app, steps 2 and the Metro config are automatic since SDK 52; delete manual `watchFolders` settings there.

### Problem 2: Fast Refresh keeps losing state

Developers complain that every edit to `ProfileScreen.tsx` resets the form they are testing. The file looks like this. Explain and fix.

```tsx
export const PROFILE_FIELDS = ['name', 'email', 'phone'] as const;

export function useProfileForm() {
  /* ... */
}

export default function ProfileScreen() {
  const form = useProfileForm();
  /* ... */
  return null;
}
```

#### Solution

The module exports a constant and a hook in addition to the component. Fast Refresh can only hot-swap a module in place when it exports only React components; otherwise it re-executes the module and its importers. Here the importer is the navigator file, written with React Navigation's static API. Re-running it calls `createNativeStackNavigator({ screens })` again, which gives React a new navigator component, so the whole tree below it remounts and `ProfileScreen`'s state resets on every save. (With the dynamic API, `<Stack.Navigator>` stays the same component, so the state survives.) If a file outside the React tree also imports `PROFILE_FIELDS`, the result is a full reload.

Split the file:

```tsx
// profileFields.ts
export const PROFILE_FIELDS = ['name', 'email', 'phone'] as const;

// useProfileForm.ts
import { PROFILE_FIELDS } from './profileFields';
export function useProfileForm() {
  /* ... uses PROFILE_FIELDS ... */
}

// ProfileScreen.tsx: exports only the component
import { useProfileForm } from './useProfileForm';
export default function ProfileScreen() {
  const form = useProfileForm();
  /* ... */
  return null;
}
```

Now edits to `ProfileScreen.tsx` keep state. Edits to the hook file re-run `ProfileScreen.tsx`, which now is a boundary itself, so state is kept there too as long as the hooks' order and initial arguments do not change. Mention that the ESLint plugin `eslint-plugin-react-refresh` can enforce "only export components" in component files, and that a component whose hook order changes during an edit will also remount, which is correct behaviour.

### Problem 3: Design the build pipeline for a 60-engineer app

The app ships to both stores every two weeks and uses OTA updates for JavaScript fixes. Clean iOS builds take 35 minutes in CI, crash reports are often unsymbolicated, and two teams broke each other with dependency upgrades last quarter. Propose a pipeline.

#### Solution

A strong answer is organised by stage:

- **Pull request checks (minutes, no native build when possible):** install with a cached store keyed by the lockfile; `tsc --noEmit`, ESLint and unit tests in parallel; a Metro release bundle per platform to catch resolution errors, with a bundle size budget; a fingerprint of native inputs (native dependencies, config, native folders) to decide whether a native build is needed at all.
- **Native builds only when the fingerprint changes:** iOS on prebuilt React Native core, with Swift package or Pods caches keyed by their lockfiles, and a remote compilation cache if the team can run one; Android with Gradle build and configuration caches. Reuse development builds for QA when the fingerprint is unchanged.
- **Release jobs:** build signed artefacts, generate and compose Hermes source maps, upload maps, dSYMs and R8 mapping files with the exact release and build identifiers, and fail the job on upload errors. Every OTA update publishes its own maps with the update identifier.
- **Dependency governance:** one owner team for React Native and native dependencies, upgrades through a dedicated pull request with full native builds and end-to-end tests, Renovate for minor updates grouped by risk, and a CODEOWNERS rule on lockfile and native config changes.
- **Measure and report:** track median CI time per stage and symbolication rate as team metrics.

Hosted options (EAS Build and EAS Update) can replace much of the native build and map upload plumbing; that choice is covered in the CI/CD topic.

## Recap

- Metro builds bundles in three phases: resolution (Node algorithm plus platform extensions, `exports`, assets), transformation (Babel per file, parallel, cached) and serialisation (module factories with IDs plus a prelude, one bundle and a source map).
- Metro 0.88 (React Native 0.89) aligned `exports` resolution with Node, requires custom resolvers to delegate unhandled specifiers, and made dev startup, lazy bundles and source map composition much faster.
- Babel strips TypeScript without checking it; run `tsc --noEmit` in CI.
- Fast Refresh keeps state when an edited file exports only components; mixed exports re-run the importers, which can reset state or reload the app. Errors recover without reloading.
- Release builds compile the Metro bundle to Hermes bytecode; compose Metro's and Hermes's source maps and upload them for every build and every OTA update.
- Inline requires and lazy TurboModules keep startup work proportional to what the first screen uses; `import()` defers evaluation, not download, in native release builds.
- iOS: Swift Package Manager is the default for new apps in 0.89 (CocoaPods still supported), prebuilt React Native core since 0.84, a build phase bundles JavaScript in release.
- Android: the React Native Gradle Plugin runs Codegen, autolinking and the bundle plus `hermesc` tasks configured in the `react { }` block.
- Metro needs a real `node_modules` tree: no Yarn PnP; pnpm works with care; one copy of `react` and `react-native` per app.
