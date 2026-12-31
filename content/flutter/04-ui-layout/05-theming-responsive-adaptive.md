---
title: Theming, Responsive and Adaptive UI
summary: Material 3 theming with ColorScheme and ThemeExtension, the material_ui and cupertino_ui packages, design systems and white-label brands, breakpoints, foldables, text scaling and insets.
level: advanced
tags: [flutter, theming, material3, design-system, responsive, adaptive]
checked: 2026-12-23
---

## Overview

Theming questions at senior level are really design-system questions: how do you give fifty screens and five teams one consistent look, support dark mode and several brands, and still let the UI adapt from a small phone to a tablet, a foldable and a desktop window? Interviewers want to hear that you know the mechanics (`ThemeData`, `ColorScheme`, `ThemeExtension`, `MediaQuery`) and that you can structure them so a brand change or a new breakpoint is a config change, not a refactor.

There is also a 2026-specific topic: Flutter 3.50 deprecated the built-in Material and Cupertino libraries in favour of the standalone `material_ui` and `cupertino_ui` packages. Expect to be asked what that changes for apps, packages and in-house design systems.

## How it works under the hood

### Theme is an InheritedWidget

`MaterialApp` builds a `Theme` widget (an `InheritedTheme`) from `theme`, `darkTheme` and `themeMode`. `Theme.of(context)` looks up the nearest one and registers a dependency, so widgets rebuild when the theme changes. When the theme changes between light and dark, `MaterialApp` uses an `AnimatedTheme` that interpolates every value with `ThemeData.lerp`, which is why custom extensions must implement `lerp`.

You can override a subtree with another `Theme(data: Theme.of(context).copyWith(...), child: ...)`, but every override is one more place where the design drifts. Prefer component themes at the app level.

### ColorScheme and Material 3

Material 3 is the default (`useMaterial3` has been `true` since Flutter 3.16). Colour is driven by a **ColorScheme** of semantic roles rather than raw colours:

| Role | Use |
| --- | --- |
| `primary` / `onPrimary` | Key actions and the content on them |
| `primaryContainer` / `onPrimaryContainer` | Lower-emphasis filled areas, selected states |
| `secondary`, `tertiary` (and containers) | Supporting and accent colours |
| `surface` / `onSurface` | Backgrounds and body text |
| `surfaceContainerLowest` to `surfaceContainerHighest` | Layered surfaces (cards, sheets, app bars) |
| `outline`, `outlineVariant` | Borders and dividers |
| `error` / `onError` (and container) | Error states |

`ColorScheme.fromSeed(seedColor: ..., brightness: ...)` generates a full, contrast-aware palette from one brand colour using the Material colour utilities (tonal palettes in the HCT colour space). `dynamicSchemeVariant` chooses how vivid the derived palette is, which matters when brand teams complain that the generated colours look washed out. Components read roles, never hard-coded colours, which is what makes dark mode and rebranding work.

### Component themes and text themes

`ThemeData` has a sub-theme per component (`filledButtonTheme`, `cardTheme`, `appBarTheme`, `navigationBarTheme` and so on). Button styles use `WidgetStateProperty` to resolve values by state (`pressed`, `hovered`, `focused`, `disabled`, `selected`).

`TextTheme` defines the Material type scale: `displayLarge` down to `labelSmall`. Set `fontFamily` on `ThemeData` for an app-wide font, bundle font files under `flutter: fonts:` in `pubspec.yaml`, and adjust the scale with `textTheme.apply(...)` or explicit styles. Bundling fonts is preferable to downloading them at runtime for apps that must render correctly offline on first launch.

### ThemeExtension: your own design tokens

Material roles do not cover everything a brand needs (success and warning colours, spacing scales, elevation tokens, motion durations, brand gradients). A **ThemeExtension** is a typed object attached to `ThemeData.extensions`. It must implement `copyWith` and `lerp` so it animates during theme changes. Widgets read it with `Theme.of(context).extension<T>()`.

### The material_ui and cupertino_ui packages

Until Flutter 3.44, Material and Cupertino lived inside the SDK, so a component fix shipped only with an SDK release. The Material and Cupertino code in the framework was frozen at 3.44; version 1.0 of the standalone `material_ui` and `cupertino_ui` packages shipped alongside 3.47 as an opt-in, matching the frozen code; and Flutter 3.50 formally **deprecated** `package:flutter/material.dart` and `package:flutter/cupertino.dart`. They are not removed, and new projects from `flutter create` already import `package:material_ui/material_ui.dart`.

What it means in practice:

- **Apps**: run `dart fix --apply --code=migrate_design_widgets` to rewrite imports, and `flutter pub add material_ui` (and `cupertino_ui`) if the fix does not add them. Class names are unchanged. Material component updates now arrive as package versions on their own schedule, so you can upgrade components without an SDK upgrade (as long as your SDK meets the package's minimum: 1.14 needs Flutter 3.47) and pin them independently.
- **Localisation**: the Material and Cupertino delegates now live in the packages. `localizationsDelegates: GlobalMaterialLocalizations.delegates` includes the Material, Cupertino and widgets delegates. Importing `flutter_localizations` next to `material_ui` can cause `ambiguous_import` errors because it still exports the deprecated classes; remove it or import it with `show GlobalWidgetsLocalizations`.
- **Mixed dependency trees**: the old and new libraries define distinct Dart types. A migrated app can wrap its tree with `MaterialUiCompatibilityBridge` in `MaterialApp.builder` so unmigrated dependencies can still read `Theme.of` and `MaterialLocalizations.of`. The bridge cannot fix type mismatches in public APIs, and unmigrated widgets cannot find a new-library `Material`, `Scaffold` or `ScaffoldMessenger` ancestor. Those failures are debug assertions; in release they surface as null-check errors on interaction, so test migrated screens in debug mode.
- **Package authors**: migrating a package to `material_ui` is a breaking change for consumers; treat it as a major version bump.
- **Design systems**: the core framework is moving towards style neutrality. A company design system can build directly on the widgets layer and only depend on `material_ui` where it deliberately reuses Material components.

### Responsive vs adaptive

| | Responsive | Adaptive |
| --- | --- | --- |
| Responds to | Available space | Platform, input device, form factor |
| Example | One pane on phones, two on tablets | Cupertino switch on iOS, hover states with a mouse, keyboard shortcuts on desktop |
| Tools | `LayoutBuilder`, `MediaQuery.sizeOf`, breakpoints | `Theme.of(context).platform`, `.adaptive` constructors, `Shortcuts`, `MouseRegion` |

Material 3 defines **window size classes** by width: compact below 600, medium 600 to 839, expanded 840 to 1199, large 1200 to 1599 and extra-large from 1600 logical pixels. Using those names in code gives designers and engineers a shared vocabulary.

Use `MediaQuery.sizeOf(context)` for window-level decisions, because it only rebuilds when the size changes. `MediaQuery.of(context)` rebuilds on any `MediaQuery` change, including the keyboard opening. `OrientationBuilder` derives orientation from its parent's constraints (wider than tall), not from the device sensor, which is usually what you want for layout.

### Foldables and tablets

`MediaQuery.displayFeaturesOf(context)` lists `DisplayFeature`s such as hinges, folds and cutouts, with their bounds and state. Two-pane layouts should split along a hinge rather than across it. `DisplayFeatureSubScreen` positions its child on one side of a display feature, and Material dialogs already use it so they do not straddle a hinge. On tablets and large foldables, Android multi-window and iPad Split View mean your app can be any width at any time; treat size as dynamic, not as "phone or tablet".

### Platform-adaptive widgets

Several Material widgets have `.adaptive` constructors that render the Cupertino version on Apple platforms: `Switch.adaptive`, `Slider.adaptive`, `Checkbox.adaptive`, `Radio.adaptive`, `CircularProgressIndicator.adaptive`, `AlertDialog.adaptive` with `showAdaptiveDialog`, and adaptive icons via `Icons.adaptive`. They are a good default for small platform-feel details. A product that wants one brand look everywhere may deliberately not use them.

### Text scaling

Users can scale text in system settings, and Android 14 introduced nonlinear font scaling where large text grows less than small text. Flutter models this with **TextScaler** (which replaced the deprecated `textScaleFactor`). `MediaQuery.textScalerOf(context)` returns the current scaler and `scaler.scale(fontSize)` applies it. You can bound it with `textScaler.clamp(minScaleFactor: ..., maxScaleFactor: ...)`, but clamping too low hurts users who need large text; the goal is layouts that survive large text, with clamping only for specific constrained components.

### Insets: padding, viewPadding and viewInsets

| Property | Meaning |
| --- | --- |
| `MediaQuery.paddingOf` | Parts of the screen covered by system UI (status bar, notch, home indicator), reduced by any `viewInsets` |
| `MediaQuery.viewPaddingOf` | The same system UI insets, not reduced by the keyboard |
| `MediaQuery.viewInsetsOf` | Parts fully obscured by system UI, mainly the on-screen keyboard at the bottom |

`Scaffold` resizes its body for the keyboard when `resizeToAvoidBottomInset` is `true` (the default). Custom bottom sheets and screens without a `Scaffold` must add `viewInsetsOf(context).bottom` padding themselves.

## Code examples

### Design tokens as a ThemeExtension

```dart
@immutable
class BrandTokens extends ThemeExtension<BrandTokens> {
  const BrandTokens({
    required this.success,
    required this.warning,
    required this.radiusMedium,
    required this.spacing,
  });

  final Color success;
  final Color warning;
  final double radiusMedium;
  final double spacing; // base unit; components use multiples

  @override
  BrandTokens copyWith({
    Color? success,
    Color? warning,
    double? radiusMedium,
    double? spacing,
  }) {
    return BrandTokens(
      success: success ?? this.success,
      warning: warning ?? this.warning,
      radiusMedium: radiusMedium ?? this.radiusMedium,
      spacing: spacing ?? this.spacing,
    );
  }

  // Required so theme changes (light to dark) animate smoothly.
  @override
  BrandTokens lerp(BrandTokens? other, double t) {
    if (other == null) return this;
    return BrandTokens(
      success: Color.lerp(success, other.success, t)!,
      warning: Color.lerp(warning, other.warning, t)!,
      radiusMedium: lerpDouble(radiusMedium, other.radiusMedium, t)!,
      spacing: lerpDouble(spacing, other.spacing, t)!,
    );
  }
}

// Short accessor so widgets do not repeat the lookup.
extension BrandTokensX on BuildContext {
  BrandTokens get tokens => Theme.of(this).extension<BrandTokens>()!;
}
```

`lerpDouble` comes from `dart:ui`.

### A white-label theme factory

```dart
/// One per brand, loaded from the flavor or from remote config.
class BrandConfig {
  const BrandConfig({
    required this.seed,
    required this.fontFamily,
    required this.lightTokens,
    required this.darkTokens,
  });

  final Color seed;
  final String fontFamily;
  final BrandTokens lightTokens;
  final BrandTokens darkTokens;
}

ThemeData buildTheme(BrandConfig brand, Brightness brightness) {
  final scheme = ColorScheme.fromSeed(
    seedColor: brand.seed,
    brightness: brightness,
  );
  final tokens =
      brightness == Brightness.light ? brand.lightTokens : brand.darkTokens;

  return ThemeData(
    colorScheme: scheme,
    fontFamily: brand.fontFamily,
    extensions: [tokens],
    // Component themes: the only place shapes and paddings are decided.
    filledButtonTheme: FilledButtonThemeData(
      style: ButtonStyle(
        minimumSize: const WidgetStatePropertyAll(Size(64, 48)),
        shape: WidgetStatePropertyAll(
          RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(tokens.radiusMedium),
          ),
        ),
      ),
    ),
    cardTheme: CardThemeData(
      color: scheme.surfaceContainerLow,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(tokens.radiusMedium),
      ),
    ),
  );
}

class BrandedApp extends StatelessWidget {
  const BrandedApp({super.key, required this.brand, required this.router});

  final BrandConfig brand;
  final RouterConfig<Object> router;

  @override
  Widget build(BuildContext context) {
    return MaterialApp.router(
      theme: buildTheme(brand, Brightness.light),
      darkTheme: buildTheme(brand, Brightness.dark),
      themeMode: ThemeMode.system, // follow the OS setting
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      routerConfig: router,
    );
  }
}
```

### Window size classes and an adaptive scaffold

```dart
enum WindowSize { compact, medium, expanded, large }

extension WindowSizeX on BuildContext {
  WindowSize get windowSize {
    // sizeOf: rebuilds only when the size changes, not on keyboard or text scale.
    final width = MediaQuery.sizeOf(this).width;
    if (width < 600) return WindowSize.compact;
    if (width < 840) return WindowSize.medium;
    if (width < 1200) return WindowSize.expanded;
    return WindowSize.large;
  }
}

class AdaptiveShell extends StatelessWidget {
  const AdaptiveShell({
    super.key,
    required this.index,
    required this.onSelect,
    required this.body,
  });

  final int index;
  final ValueChanged<int> onSelect;
  // Give this a GlobalKey (a router shell's navigator has one): crossing 600
  // moves it to another place in the tree, which would reset its state.
  final Widget body;

  static const _items = [
    (icon: Icons.home_outlined, label: 'Home'),
    (icon: Icons.receipt_long_outlined, label: 'Trips'),
    (icon: Icons.person_outline, label: 'Account'),
  ];

  @override
  Widget build(BuildContext context) {
    if (context.windowSize == WindowSize.compact) {
      return Scaffold(
        body: body,
        bottomNavigationBar: NavigationBar(
          selectedIndex: index,
          onDestinationSelected: onSelect,
          destinations: [
            for (final i in _items)
              NavigationDestination(icon: Icon(i.icon), label: i.label),
          ],
        ),
      );
    }
    return Scaffold(
      body: Row(
        children: [
          NavigationRail(
            selectedIndex: index,
            onDestinationSelected: onSelect,
            // Labels always visible once there is room.
            labelType: NavigationRailLabelType.all,
            destinations: [
              for (final i in _items)
                NavigationRailDestination(
                  icon: Icon(i.icon),
                  label: Text(i.label),
                ),
            ],
          ),
          const VerticalDivider(width: 1),
          Expanded(child: body),
        ],
      ),
    );
  }
}
```

### A bottom sheet that respects the keyboard

```dart
class PromoCodeSheet extends StatelessWidget {
  const PromoCodeSheet({super.key});

  @override
  Widget build(BuildContext context) {
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      // Lift content above the keyboard; a sheet has no Scaffold to do it.
      padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + keyboard),
      child: const Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(decoration: InputDecoration(labelText: 'Promo code')),
        ],
      ),
    );
  }
}

// showModalBottomSheet(context: context, isScrollControlled: true,
//     builder: (_) => const PromoCodeSheet());
```

### Bounding text scale for one constrained component

```dart
class PriceBadge extends StatelessWidget {
  const PriceBadge({super.key, required this.price});
  final String price;

  @override
  Widget build(BuildContext context) {
    // Allow growth up to 1.5x inside this fixed-size badge only.
    final scaler = MediaQuery.textScalerOf(context)
        .clamp(maxScaleFactor: 1.5);
    return MediaQuery(
      data: MediaQuery.of(context).copyWith(textScaler: scaler),
      child: Text(price, style: Theme.of(context).textTheme.labelLarge),
    );
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I check `Platform.isIOS` to decide the layout." `Platform` from `dart:io` throws on web and says nothing about window size. Use `Theme.of(context).platform` for platform conventions (which also respects overrides in tests) and window size for layout.

> [!TRAP]
> "Phone or tablet" detection from the screen's shortest side at startup. With split screen, foldables and desktop windows, size changes at runtime. Make every layout decision from the current size, every build.

> [!WARNING]
> Hard-coded `Colors.white` and `Colors.black` in widgets break dark mode and rebranding. Use `colorScheme` roles and `ThemeExtension` tokens; enforce with a lint or code review checklist.

> [!TRAP]
> Clamping text scale globally to 1.0 to "fix" overflow. It removes an accessibility feature for the users who need it most and can fail store accessibility reviews. Fix the layouts; clamp only specific fixed-size components, with a reasonable maximum.

> [!WARNING]
> After migrating to `material_ui`, an unmigrated dependency's `InkWell` or `ListTile` cannot find a `Material` ancestor of the new type. In debug you see "No Material widget found"; in release it can surface later as a null-check error when tapped. Test migrated flows in debug mode and upgrade or locally wrap those dependencies.

## Interview questions

### Q1. How does Theme.of(context) work, and what happens when the theme changes?

`Theme` is an inherited widget placed by `MaterialApp`. `Theme.of` finds the nearest one and registers the calling element as a dependent, so it rebuilds when the `ThemeData` changes. `MaterialApp` wraps it in an `AnimatedTheme`, so switching light and dark interpolates all values with `ThemeData.lerp` over a short duration. Custom `ThemeExtension`s join that interpolation through their `lerp` method.

### Q2. What is ColorScheme.fromSeed and why use it?

It generates a complete Material 3 colour scheme, with every role and its "on" colour, from a single seed colour, using tonal palettes chosen so that each role and its "on" colour contrast well. It gives you consistent light and dark schemes from one input, which is ideal for theming per brand. The trade-off is that generated tones may not match brand guidelines exactly; you can choose a different `dynamicSchemeVariant` or override specific roles with `copyWith` after generating.

### Q3. When do you use ThemeExtension instead of ThemeData fields?

When a token is part of your design language but not of Material's: success and warning colours, spacing scales, radii, elevations, motion durations, brand gradients. A `ThemeExtension` keeps them typed, scoped to the theme (so light and dark can differ), overridable per subtree, and animated during theme changes through `lerp`. The alternative, static constants, cannot vary per brand or brightness.

### Q4. What changed with material_ui and cupertino_ui in Flutter 3.50, and how would you migrate a large app?

The in-framework Material and Cupertino libraries are deprecated, not removed, in favour of the standalone packages, which release independently of the SDK. Migration is mostly mechanical: `dart fix --apply --code=migrate_design_widgets` rewrites imports and you add the packages to `pubspec.yaml`. The hard part is dependencies: the old and new libraries are different Dart types. I would audit dependencies first, upgrade those that have migrated, use `MaterialUiCompatibilityBridge` temporarily for those that only read theme and localisations from context, and isolate any that pass Material types in their public API until they migrate. Localisation setup changes to `GlobalMaterialLocalizations.delegates`. Then I would run the full widget and golden suite and manually test migrated flows in debug mode, because missing-ancestor assertions do not fire in release.

### Q5. What does the package split mean for a company design system?

Two things. First, component fixes and new Material components arrive as package updates, so the design system can pin and upgrade Material independently of the Flutter SDK. That independence has a limit: each package version has a minimum SDK (`material_ui` 1.14 needs Flutter 3.47), so a team far behind on Flutter still has to upgrade it first. Second, the framework is heading towards a style-neutral core, so a design system that is visually far from Material can build primarily on `package:flutter/widgets.dart` and depend on `material_ui` only for the components it reuses. For a published internal package, the import change is a breaking change and should be a major version.

### Q6. How would you build a white-label app with several brands?

Separate what varies per brand into data: a `BrandConfig` with seed colour, fonts, tokens, logos, feature flags and copy overrides. A single `buildTheme(brand, brightness)` function produces `ThemeData` from it, including component themes and `ThemeExtension`s. Brands are selected per build with flavors (`--flavor` plus `--dart-define` or an entrypoint per brand), with native assets (app icons, splash, bundle ids) per flavor. Widgets only read roles and tokens, never brand constants. Golden tests run per brand to catch visual regressions, and tokens are ideally generated from the design tool's token export so design and code cannot drift.

### Q7. Responsive vs adaptive: what is the difference?

Responsive design adapts layout to the space available: one column on a narrow window, two panes on a wide one. Adaptive design adapts behaviour and components to the platform and input: Cupertino-style controls on iOS, hover and right-click menus with a mouse, keyboard shortcuts and focus traversal on desktop, larger touch targets on touch screens. A good app does both, and the decisions use different inputs: size from `MediaQuery.sizeOf` or `LayoutBuilder`, platform from `Theme.of(context).platform`, input from pointer device kinds.

### Q8. Why prefer MediaQuery.sizeOf over MediaQuery.of(context).size?

`MediaQuery.of` creates a dependency on the whole `MediaQueryData`, so the widget rebuilds when anything changes: keyboard insets while typing, text scale, brightness, padding. `MediaQuery.sizeOf` uses an aspect-based dependency and only rebuilds when the size changes. In a page with a text field, using `MediaQuery.of(context).size` at the top means the whole page rebuilds on every keyboard animation frame.

### Q9. How do you support foldables?

Treat window size as dynamic and use breakpoints, so the app reflows when unfolded. Read `MediaQuery.displayFeaturesOf(context)` to find hinges and folds, and in two-pane layouts split along the hinge rather than placing content under it. Use `DisplayFeatureSubScreen` for content like dialogs that should sit on one side. Test with foldable emulators in both postures, and make sure state survives the configuration change when the device folds or unfolds.

### Q10. How do you handle text scaling without breaking layouts?

Design for it: let text wrap, avoid fixed heights around text, use `Expanded` and `maxLines` with ellipsis where truncation is acceptable, and switch layouts from rows to columns when space runs out. Test with large scales in widget tests by overriding `textScaler` in `MediaQuery`, and in golden tests. Only clamp scaling for specific fixed-size components, with a generous maximum, using `TextScaler.clamp`. Never set a global maximum of 1.0.

### Q11. What are viewInsets, viewPadding and padding?

`viewPadding` is the area covered by system UI like the status bar and home indicator. `viewInsets` is the area fully obscured, mostly by the keyboard. `padding` is `viewPadding` minus the insets, so when the keyboard covers the home indicator area the bottom padding becomes zero. `SafeArea` uses `padding`; keyboard avoidance uses `viewInsets`. `Scaffold` applies the keyboard inset automatically, but bottom sheets and custom overlays must handle it themselves.

### Q12. How do you implement dark mode correctly?

Provide `theme` and `darkTheme`, both built from the same function with different brightness, and set `themeMode` to `system` by default with an in-app override persisted in preferences. Every colour in widgets comes from `colorScheme` or tokens, never literals. Images and illustrations may need dark variants. Check contrast in both modes, and run golden tests for both brightness values.

> [!SENIOR]
> The senior part of theming is governance. Decide where design decisions live (tokens and component themes in a design-system package), how they reach code (generated from the design tool, reviewed like code), and how drift is prevented (lints against literal colours and `MediaQuery.of(context).size`, golden tests per brand and brightness, a component catalogue app). On a multi-team app this matters more than any single API.

### Q13. A designer asks for a pixel-perfect iOS look on iOS and Material on Android, from one codebase. How do you approach it?

First align on what really needs to differ: usually navigation transitions, a few controls (switches, pickers, dialogs), scroll physics and typography. Platform behaviour for those can come from `.adaptive` constructors, `pageTransitionsTheme` and default scroll physics, which already follow the platform. For custom components, a small adaptive layer in the design system picks the variant from `Theme.of(context).platform`, so feature code calls one API. I would push back on fully separate UIs per platform because they double maintenance, test matrices and design work, and instead agree on a brand-consistent design with platform conventions where users notice them.

## Recap

- `Theme` is inherited; theme changes animate via `ThemeData.lerp`, so extensions need `lerp`.
- Material 3 is default; use `ColorScheme` roles and `ColorScheme.fromSeed`, never literal colours.
- Component themes with `WidgetStateProperty` are where shapes, sizes and states are decided.
- `ThemeExtension` carries custom tokens per brand and brightness.
- Flutter 3.50 deprecates built-in Material and Cupertino for `material_ui` and `cupertino_ui`; migrate with `dart fix --apply --code=migrate_design_widgets`, watch for type mismatches and missing ancestors.
- Responsive adapts to space, adaptive adapts to platform and input.
- Use Material window size classes (600, 840, 1200, 1600) and `MediaQuery.sizeOf`.
- Foldables: `displayFeaturesOf`, split along hinges, size is dynamic.
- `TextScaler` replaces `textScaleFactor`; fix layouts, clamp only locally.
- `viewInsets` for the keyboard, `padding` and `SafeArea` for system UI.
