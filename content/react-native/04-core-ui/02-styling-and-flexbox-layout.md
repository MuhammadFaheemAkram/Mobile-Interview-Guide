---
title: Styling and Flexbox Layout
summary: How styles are objects not CSS, StyleSheet and style arrays, Yoga's Flexbox and the defaults that differ from the web, sizing, absolute positioning, gap and aspectRatio, shadows with boxShadow and elevation, gradients and filters, theming and dark mode, and how to choose between NativeWind, Unistyles and Tamagui.
level: core
tags: [react-native, styling, flexbox, yoga, stylesheet, shadows, theming, dark-mode, nativewind, unistyles]
checked: 2026-12-23
---

## Overview

React Native has no CSS engine. Styles are plain JavaScript objects passed to a `style` prop, written in camelCase (`backgroundColor`, not `background-color`), with unitless numbers that mean density-independent points. There are no selectors, no cascade, no classes and no media queries in the core. What you do get is a large, CSS-inspired subset of properties and a real Flexbox implementation, **Yoga**, written in C++ and shared by iOS and Android.

Layout is where engineers from the web and from native platforms both get caught. Web developers expect `flexDirection: 'row'` and shrinking items; React Native defaults to a column and does not shrink. Native developers expect constraints or explicit frames; React Native expects every view to be a Flexbox container. Interviews probe exactly these defaults ("why does my text push the price off screen in a row?"), the difference between `flex: 1` and `flexGrow: 1`, absolute positioning, shadows that look different on each platform, theming and dark mode, and at senior level how you would pick a styling approach for a large team.

This topic covers styles and layout. Platform differences, screen sizes and RTL are in the Platform-Specific Code and Responsive Design topic. How Yoga runs inside Fabric's commit is in the Fabric Renderer and Yoga topic.

> [!NOTE]
> **Coming from Flutter or iOS:** a React Native `View` with `flexDirection: 'column'` is a Flutter `Column` or a SwiftUI `VStack`; `'row'` is a `Row` or `HStack`. `flex: 1` on a child is Flutter's `Expanded` or a SwiftUI view with `.frame(maxWidth: .infinity)`; an empty `View` with `flex: 1` is a `Spacer`. Two differences bite: the cross-axis default is **stretch** (Flutter's `Column` centres children by default, SwiftUI stacks centre too), and children do not shrink by default, so overflow is silent rather than a yellow-and-black stripe or a compressed view.

## How it works under the hood

### Styles are objects, StyleSheet is a convention

```tsx
const styles = StyleSheet.create({
  card: { padding: 16, borderRadius: 12, backgroundColor: 'white' },
  title: { fontSize: 18, fontWeight: '600' },
});
```

In early React Native, `StyleSheet.create` registered styles once and replaced them with numeric IDs to save bridge traffic. That story is outdated: today it essentially returns the object you pass. The reasons to keep using it are still good:

- **Stable references.** Styles are created once at module load, not on every render, so memoised children see the same object.
- **Type checking.** TypeScript checks every property against `ViewStyle`, `TextStyle` or `ImageStyle`, and catches typos such as `fontweight` or a `color` on a `View`.
- **Readability.** Static styles at the bottom, dynamic values inline, is the convention every reviewer recognises.

The `style` prop also accepts **arrays**, resolved left to right with later entries winning, and with `false`, `null` and `undefined` ignored. That is how you compose conditional styles:

```tsx
<View style={[styles.card, isSelected && styles.selected, { width }]} />
```

`StyleSheet.flatten(style)` merges an array into one object (useful when a component must read a resolved value), `StyleSheet.compose(a, b)` combines two style props, `StyleSheet.hairlineWidth` is a thin line in whole physical pixels (one pixel on most phones), and `StyleSheet.absoluteFill` is shorthand for a view that covers its parent.

### Units: points, percentages, nothing else

All numbers are **density-independent units**: points on iOS, dp on Android. A `width: 100` is 100 points on an iPhone with a 3x screen (300 physical pixels) and 100 dp on an Android phone with a 2.75x screen. There are no `px`, `em`, `rem`, `vh` or `vw` units and no `calc()`. Percentages are supported for sizes, margins, paddings, insets and (on the New Architecture) gaps, and they resolve against the parent. To get physical pixels, use `PixelRatio` (covered in the Platform-Specific Code and Responsive Design topic).

### Yoga: every View is a flex container

Every `View` lays out its children with Flexbox. There is no block layout, no inline layout (except text inside `Text`), no grid and no floats. `display` accepts only `'flex'`, `'none'` and, since 0.77 on the New Architecture, `'contents'` (the view produces no box and its children are laid out as if they belonged to its parent).

The defaults differ from the web in ways you must know by heart:

| Property | React Native default | Web default | What it means in practice |
| --- | --- | --- | --- |
| `flexDirection` | `'column'` | `row` | Children stack vertically unless you say `'row'` |
| `flexShrink` | `0` | `1` | Children do not shrink: long text in a row takes the whole row width and pushes its siblings out |
| `alignContent` | `'flex-start'` | `normal` (behaves like `stretch`) | Wrapped lines pack at the start |
| `alignItems` | `'stretch'` | `normal` (stretch) | Children fill the cross axis unless they have a size |
| `flex` | A single number | A shorthand of three values | `flex: 1` means grow 1, shrink 1, basis 0 |
| `position` | `'relative'` | `static` | Every view is a containing block for absolute children |
| `boxSizing` | `'border-box'` | `content-box` | Width includes padding and border |
| Minimum size of flex items | No automatic minimum | `min-width: auto` | Items can shrink to zero if you let them |
| Margin collapsing | None | Vertical margins collapse | Margins always add up |

The `flex` number has its own semantics in React Native:

- **Positive** (`flex: 1`, `flex: 2`): the item is flexible. It behaves like `flexGrow: n, flexShrink: 1, flexBasis: 0`, so siblings share space in proportion to their numbers regardless of content size.
- **`0`**: inflexible; sized by `width` and `height`.
- **`-1`**: sized by `width` and `height`, but may shrink down to `minWidth` and `minHeight` when space runs out.

That is why `flex: 1` and `flexGrow: 1` are not the same: `flexGrow: 1` keeps the content size as the basis and adds leftover space; `flex: 1` throws the content size away (basis 0) and splits all space by weight.

### Axes, alignment and wrapping

The **main axis** is `flexDirection`; the **cross axis** is the other one.

- `justifyContent` distributes children along the main axis: `flex-start`, `center`, `flex-end`, `space-between`, `space-around`, `space-evenly`.
- `alignItems` aligns children on the cross axis: `stretch` (default), `flex-start`, `center`, `flex-end`, `baseline`. A child can override with `alignSelf`.
- `flexWrap: 'wrap'` lets children flow onto new lines, and `alignContent` positions those lines. Wrapping does not combine well with the default `alignItems: 'stretch'`; set `alignItems: 'flex-start'` on wrapped containers.
- `gap`, `rowGap` and `columnGap` (since 0.71) put space between children only, not at the edges. Prefer them to margins on children, which leak spacing decisions into every child.

### How Yoga sizes a node

For each container Yoga runs the Flexbox algorithm roughly as follows:

```mermaid
flowchart TD
  A["Determine available space from parent"] --> B["Compute each child's flex basis"]
  B --> C["Measure leaves: Text, Image, native components"]
  C --> D["Sum bases plus gaps on the main axis"]
  D --> E{"Free space left?"}
  E -->|"Positive"| F["Grow children by flexGrow"]
  E -->|"Negative"| G["Shrink children by flexShrink"]
  F --> H["Apply min and max clamps"]
  G --> H
  H --> I["Align on cross axis: stretch or alignItems"]
  I --> J["Position children, then absolute children"]
```

Leaves that Yoga cannot size itself, such as text and native components, have a **measure function** that asks the platform "how big are you for this width?". Text is the expensive one, so Yoga caches measurements. In Fabric, layout runs in C++ during the commit, usually on the JavaScript thread but it can run on a background thread, and the computed frames are then mounted on the main thread. Your code can read results through `onLayout` (asynchronous, after mount) or synchronously through the DOM-like node APIs on refs such as `getBoundingClientRect()` added in 0.82, covered in the Refs and Imperative APIs topic.

### Sizing

- `width` and `height` accept numbers or percentages. `minWidth`, `maxWidth`, `minHeight` and `maxHeight` clamp the result.
- `aspectRatio` sets the missing dimension from the known one: an image with `width: '100%', aspectRatio: 16 / 9` gets its height from its width (a bundled image already has a height, so add `height: undefined`). Since 0.71 it also accepts strings like `'16/9'`.
- `flexBasis` is the starting size on the main axis before grow and shrink.
- A view with no size, no flex and no content is zero by zero. In a column, a child gets the parent's width (stretch) but a height of zero unless it has content or a height.

### Positioning and stacking

- `position: 'absolute'` takes a child out of the flow and positions it with `top`, `right`, `bottom`, `left` (or the logical `start` and `end`, which flip in RTL), relative to the parent's padding box. On the New Architecture you also have `inset`, `insetBlock` and `insetInline` shorthands. `position: 'static'` ignores insets and does not act as a containing block for absolute descendants.
- `zIndex` orders siblings. Later siblings draw on top by default. A transform, opacity or `isolation: 'isolate'` (0.77, New Architecture) creates a stacking context, so a child's `zIndex` cannot escape its parent's.
- `overflow` defaults to `'visible'`. Set `'hidden'` to clip children to the parent's bounds and its rounded corners.

### Visual styling

**Borders and corners.** `borderWidth`, `borderColor`, `borderRadius` and per-corner variants (`borderTopLeftRadius`, logical `borderTopStartRadius`), plus `borderStyle` (`solid`, `dotted`, `dashed`). On iOS, `borderCurve: 'continuous'` gives Apple's squircle corners, which match system UI.

**Transforms.** `transform` takes an array (`[{ translateX: 10 }, { rotate: '45deg' }, { scale: 1.1 }]`) or a CSS-like string (`'rotate(45deg) scale(1.1)'`), applied in order. `transformOrigin` changes the pivot. Transforms do not affect layout: siblings still see the untransformed frame.

**Colours.** Named colours, hex (`#rgb`, `#rrggbb`, `#rrggbbaa`), `rgb()`, `rgba()`, `hsl()`, `hsla()`, `hwb()`, plus two native escape hatches: `PlatformColor('systemBackground')` on iOS or `PlatformColor('?android:attr/colorBackground')` on Android reads a system colour that adapts automatically (on Android, a name that your app's theme doesn't define throws), and `DynamicColorIOS({ light, dark })` picks per appearance natively.

### Shadows: three systems

Shadows are where the platforms differ the most, and the answer changed with the New Architecture.

| Approach | Platforms | How it works | Notes |
| --- | --- | --- | --- |
| `shadowColor`, `shadowOffset`, `shadowOpacity`, `shadowRadius` | iOS (and `shadowColor` on Android 9+ for elevation) | Core Animation layer shadow | Needs a background colour to be cheap; otherwise iOS computes the shadow from the content's alpha and React Native warns |
| `elevation` | Android | Material elevation shadow from the light source | Not configurable in offset or blur; looks different from iOS |
| `boxShadow` | iOS and Android, New Architecture only (0.76+) | CSS-style shadows, including spread, inset and multiple shadows | Outset shadows need Android 9+, inset shadows Android 10+ |

`boxShadow` accepts a CSS string (`'0 4px 12px rgba(0, 0, 0, 0.15)'`) or an array of objects, and because the New Architecture is mandatory since 0.82, it is now the default answer for a cross-platform card shadow that looks the same on both platforms.

### Filters, gradients, blending and outlines

Recent releases added a set of web-aligned visual props, all New Architecture only:

- **`filter`** (0.76): `brightness` and `opacity` work on both platforms. `blur`, `contrast`, `dropShadow`, `grayscale`, `hueRotate`, `invert`, `sepia` and `saturate` are Android-only, and `blur` and `dropShadow` need Android 12+. On Android, a filter also clips children, like `overflow: 'hidden'`. For a cross-platform blur, use a native blur view (for example `expo-blur`) or Skia.
- **`backgroundImage`**: CSS `linear-gradient()` (since 0.76) and `radial-gradient()` (since 0.80). It was called `experimental_backgroundImage` until it lost the prefix in 0.87; `backgroundSize`, `backgroundPosition` and `backgroundRepeat` followed in 0.88. Before that, gradients needed `expo-linear-gradient` or `react-native-linear-gradient`, which you will still see in most codebases.
- **`mixBlendMode`** (0.77, Android 10+) blends a view with what is behind it inside its stacking context; `isolation: 'isolate'` limits it.
- **Outline props** (0.77): `outlineWidth`, `outlineColor`, `outlineStyle`, `outlineOffset`. Drawn outside the border without affecting layout, useful for focus rings on keyboards and TV.

### Theming and dark mode

The core gives you two primitives:

- `useColorScheme()` returns `'light'`, `'dark'` or `null` and re-renders when the system appearance changes.
- `Appearance.setColorScheme('light' | 'dark' | 'auto')` overrides the scheme for your app only, including native elements such as alerts and pickers. `'auto'` returns to following the system (the older `'unspecified'` is deprecated).

Everything else is your design. The standard architecture is **design tokens** (colour roles like `background`, `surface`, `text`, `primary`; spacing and radius scales; typography variants), two or more **themes** that map roles to values, and a provider that exposes the active theme. Components read roles, never raw hex values.

Platform configuration matters too. On iOS, Info.plist's `UIUserInterfaceStyle` can lock the app to light. In Expo, `userInterfaceStyle` in app config must be `'automatic'` for dark mode to follow the system (the default locks to light), and Android also needs `expo-system-ui` installed for it to work. On Android, the activity must declare `uiMode` in `configChanges` (the template does) so a theme change updates the app instead of recreating the activity.

> [!NOTE]
> **Coming from Flutter or iOS:** tokens plus a theme context is Flutter's `ThemeData` with `ColorScheme` and `Theme.of(context)`, or SwiftUI's environment with asset-catalog colours. The difference is that React Native has no built-in theme object at all: the core only tells you the scheme. Styling libraries exist largely to fill that gap.

### Styling libraries

| Approach | How it works | Strengths | Costs |
| --- | --- | --- | --- |
| `StyleSheet` plus a theme context | Plain objects; theme through context or a hook | No dependency, fully typed, easy to debug | Theme switches re-render every consumer; you build variants and breakpoints yourself |
| **NativeWind** | Tailwind classes in `className`, compiled to style objects | Familiar to web teams, fast to write, shared with web | Another build step; v4 is the stable line on Tailwind 3; v5, rebuilt on Tailwind 4 and the `react-native-css` engine, was still a release candidate in early December 2026 |
| **Unistyles 3** | `StyleSheet.create` replacement whose styles are functions of theme and runtime (insets, breakpoints); a C++ core built on Nitro Modules | Theme and breakpoint changes update the native views from C++ without re-rendering React components; close to the core API | New Architecture only; native dependency; Babel plugin required |
| **Tamagui** | Design-system primitives plus an optimising compiler that flattens styled components to plain `View`s at build time | Tokens, themes, variants, media queries, and web output from the same code | Large surface area, compiler setup, steeper learning curve |
| **Restyle** (Shopify) | Typed theme and primitive components (`Box`, `Text`) driven by props | Strong typing, simple mental model | Prop-heavy JSX; runtime style resolution |
| **styled-components / Emotion** | CSS-in-JS template literals parsed at runtime | Familiar from the web | Runtime parsing cost and weaker types; rarely chosen for new React Native apps |

> [!SENIOR]
> The library choice is a team decision, not a taste decision. I ask four questions: does the team share code or people with a web app (NativeWind or Tamagui shine); how often does the theme or breakpoint change at runtime, and do we care about re-renders when it does (Unistyles' C++ updates); how much native dependency risk can we absorb during React Native upgrades (plain `StyleSheet` has none); and who owns the design system. Whatever we pick, components must consume **tokens**, not raw values, so that the library can be swapped behind the design-system layer later.

## Code examples

### Rows that truncate instead of overflowing

```tsx
import { Image, StyleSheet, Text, View } from 'react-native';

export function ContactRow({ name, subtitle, avatarUrl, time }: {
  name: string;
  subtitle: string;
  avatarUrl: string;
  time: string;
}) {
  return (
    <View style={styles.row}>
      <Image source={{ uri: avatarUrl }} style={styles.avatar} />
      {/* flex: 1 lets this column take the remaining width AND shrink,
          so long text truncates instead of pushing the time off screen. */}
      <View style={styles.texts}>
        <Text style={styles.name} numberOfLines={1}>{name}</Text>
        <Text style={styles.subtitle} numberOfLines={1}>{subtitle}</Text>
      </View>
      <Text style={styles.time}>{time}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',     // default is column
    alignItems: 'center',     // default stretch would stretch the avatar vertically
    gap: 12,                  // spacing between children only
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  avatar: { width: 44, height: 44, borderRadius: 22 },
  texts: { flex: 1 },         // grow into free space, allowed to shrink
  name: { fontSize: 16, fontWeight: '600' },
  subtitle: { fontSize: 14, color: '#666' },
  time: { fontSize: 12, color: '#999' }, // fixed content size, never shrinks
});
```

### A card with a cross-platform shadow

```tsx
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';

export function Card({ style, ...rest }: ViewProps) {
  return <View style={[styles.card, style]} {...rest} />;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'white',
    borderRadius: 16,
    padding: 16,
    // New Architecture (0.76+): one shadow definition for both platforms.
    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.12)',
    ...Platform.select({
      ios: { borderCurve: 'continuous' }, // squircle corners like system UI
      default: {},
    }),
  },
});
```

```tsx
// What you will still see in older code: two systems side by side.
const legacyShadow = Platform.select({
  ios: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
  },
  android: { elevation: 4 }, // offset and blur are not configurable
});
```

### Absolute overlay: a badge on an avatar

```tsx
import { StyleSheet, Text, View } from 'react-native';

export function AvatarWithBadge({ count }: { count: number }) {
  return (
    <View style={styles.wrapper}>
      <View style={styles.avatar} />
      {count > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{count > 99 ? '99+' : count}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Every view is position: relative, so the wrapper is the containing block.
  wrapper: { width: 48, height: 48 },
  avatar: { flex: 1, borderRadius: 24, backgroundColor: '#ccd' },
  badge: {
    position: 'absolute',
    top: -4,
    end: -4,                  // logical edge: flips to the left in RTL
    minWidth: 20,
    height: 20,
    paddingHorizontal: 5,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: 'white',
    backgroundColor: '#e53935',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: 'white', fontSize: 11, fontWeight: '700' },
});
```

### A gradient header with the `backgroundImage` style

```tsx
import { StyleSheet, Text, View } from 'react-native';

export function GradientHeader({ title }: { title: string }) {
  return (
    <View style={styles.header}>
      <Text style={styles.title}>{title}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    height: 160,
    justifyContent: 'flex-end',
    padding: 20,
    // React Native 0.87+: no prefix; before 0.87 it was experimental_backgroundImage.
    backgroundImage: 'linear-gradient(160deg, #4f46e5 0%, #9333ea 100%)',
  },
  title: { color: 'white', fontSize: 28, fontWeight: '800' },
});
```

### A typed theme with dark mode and a user override

```tsx
// theme.tsx
import { createContext, use, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Appearance, useColorScheme } from 'react-native';

const palette = {
  indigo600: '#4f46e5',
  grey50: '#f8fafc',
  grey900: '#0f172a',
  grey800: '#1e293b',
  white: '#ffffff',
} as const;

export type Theme = {
  dark: boolean;
  colors: { background: string; surface: string; text: string; primary: string; onPrimary: string };
  space: (step: 1 | 2 | 3 | 4 | 6 | 8) => number;
  radius: { sm: number; md: number; lg: number };
};

const base = {
  space: (step: number) => step * 4,      // 4-point grid
  radius: { sm: 6, md: 12, lg: 20 },
};

const light: Theme = {
  ...base,
  dark: false,
  colors: { background: palette.grey50, surface: palette.white, text: palette.grey900, primary: palette.indigo600, onPrimary: palette.white },
};

const dark: Theme = {
  ...base,
  dark: true,
  colors: { background: palette.grey900, surface: palette.grey800, text: palette.grey50, primary: palette.indigo600, onPrimary: palette.white },
};

type Preference = 'system' | 'light' | 'dark';
type ThemeContextValue = { theme: Theme; preference: Preference; setPreference: (p: Preference) => void };

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children, initial = 'system' }: { children: ReactNode; initial?: Preference }) {
  const [preference, setPreference] = useState<Preference>(initial); // persist it with your storage layer
  const system = useColorScheme(); // re-renders when the OS appearance changes

  // Keep native UI (alerts, pickers, keyboard) in sync with the app,
  // also on the first render when a stored preference is passed in.
  useEffect(() => {
    Appearance.setColorScheme(preference === 'system' ? 'auto' : preference);
  }, [preference]);

  const scheme = preference === 'system' ? system ?? 'light' : preference;
  const value = useMemo(
    () => ({ theme: scheme === 'dark' ? dark : light, preference, setPreference }),
    [scheme, preference],
  );

  // React 19: the context itself is the provider.
  return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme(): Theme {
  const ctx = use(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx.theme;
}
```

```tsx
// A component that turns theme tokens into styles once per theme.
import { StyleSheet, Text, View } from 'react-native';
import { useMemo } from 'react';
import { useTheme, type Theme } from './theme';

const makeStyles = (t: Theme) =>
  StyleSheet.create({
    container: { backgroundColor: t.colors.surface, padding: t.space(4), borderRadius: t.radius.md },
    title: { color: t.colors.text, fontSize: 18, fontWeight: '600' },
  });

export function SettingsCard({ title }: { title: string }) {
  const theme = useTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]); // rebuilt only on theme change
  return (
    <View style={styles.container}>
      <Text style={styles.title}>{title}</Text>
    </View>
  );
}
```

### The same component with Unistyles 3 and NativeWind

```tsx
// Unistyles 3: styles are a function of theme and runtime; the C++ core
// updates them on theme or breakpoint change without a React re-render.
import { StyleSheet } from 'react-native-unistyles';
import { Text, View } from 'react-native';

export function SettingsCard({ title }: { title: string }) {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>{title}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme, rt) => ({
  container: {
    backgroundColor: theme.colors.surface,
    padding: theme.space(4),
    borderRadius: theme.radius.md,
    // Breakpoint-aware value, resolved natively.
    marginHorizontal: { xs: 16, md: 64 },
    paddingBottom: theme.space(4) + rt.insets.bottom,
  },
  title: { color: theme.colors.text, fontSize: 18, fontWeight: '600' },
}));
// Themes and breakpoints are registered once with StyleSheet.configure(...)
// before the app renders, and typed through module augmentation.
```

```tsx
// NativeWind: Tailwind classes compiled to style objects.
import { Text, View } from 'react-native';

export function SettingsCard({ title }: { title: string }) {
  return (
    <View className="rounded-xl bg-white p-4 dark:bg-slate-800 md:mx-16">
      <Text className="text-lg font-semibold text-slate-900 dark:text-slate-50">{title}</Text>
    </View>
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Long text in a row pushes its siblings off screen.** `flexShrink` defaults to `0`. Yoga measures a `Text` in a `flexDirection: 'row'` against the full row width, so long text wraps at the width of the **whole row**, not at the space left beside its siblings, and then does not shrink. Give the text container `flex: 1` or `flexShrink: 1`, and use `numberOfLines` if it must stay on one line.

> [!TRAP]
> **"`flex: 1` and `flexGrow: 1` are the same."** `flex: 1` sets basis 0, so siblings split space by weight regardless of content. `flexGrow: 1` keeps the content size as the basis and only shares leftover space. Two columns with `flex: 1` are equal widths; with `flexGrow: 1` the one with more text is wider.

> [!TRAP]
> **Expecting `flex: 1` to fill the screen when an ancestor has no size.** `flex: 1` fills the parent. If the parent has no height (for example an unsized wrapper in the root, or a `ScrollView`'s content container), the child gets nothing or the content size. Trace the chain up to a sized ancestor.

> [!TRAP]
> **Percentage widths plus `gap` overflow.** Three children at `width: '33.33%'` with `columnGap: 8` need 100% plus 16 points and wrap to two lines. React Native has no `calc()`. Compute the width from the container width (`onLayout` or `useWindowDimensions`), or use `flexBasis` with `flexGrow` and accept a stretched last row.

> [!WARNING]
> **Shadows on iOS without a background colour.** A view with shadow props but a transparent background makes Core Animation compute the shadow from the rendered content's alpha every frame. It is slow (visible in lists) and React Native logs a warning. Give shadowed views an opaque background, or put the shadow on a wrapper that has one.

> [!TRAP]
> **`zIndex` that "does not work".** `zIndex` only orders siblings within the same stacking context. A transform, opacity below 1 or `isolation: 'isolate'` on an ancestor creates a new context, and on Android `elevation` also affects drawing order. Move the overlay up the tree (or into a portal-like host) instead of escalating `zIndex` values.

> [!TRAP]
> **Assuming `filter: 'blur(10px)'` works on iOS.** On iOS only `brightness` and `opacity` filters are implemented. Blur and drop shadow filters are Android-only (Android 12+). Use a native blur view for cross-platform blur.

> [!WARNING]
> **Dark mode that never activates in an Expo app.** If `userInterfaceStyle` is not `'automatic'` in the app config, the app is locked to light, `useColorScheme()` keeps returning `'light'`, and native controls stay light. The same happens on bare iOS with `UIUserInterfaceStyle` set to `Light` in Info.plist.

## Interview questions

### Q1. How is styling in React Native different from CSS on the web?

There is no CSS engine. Styles are JavaScript objects with camelCase keys, passed to each component's `style` prop. There are no selectors, classes, cascade or specificity, and no media queries in the core. Composition happens with style arrays, where later entries override earlier ones and falsy entries are ignored. Text styles inherit only inside a `Text` subtree; nothing inherits from a `View`.

Units are unitless density-independent points, plus percentages; there are no `px`, `em`, `rem`, `vh` or `calc()`. Layout is always Flexbox through Yoga, with different defaults from the web. The vocabulary is CSS-like, and since the New Architecture more web features arrived (`boxShadow`, `filter`, gradients via `backgroundImage`, `display: 'contents'`, outlines), but the model is "style objects per component", not stylesheets.

### Q2. What does `StyleSheet.create` actually do today? Is it faster than inline styles?

Today it essentially returns the object you pass it. The old explanation, that it sends styles to native once and replaces them with IDs, described the legacy bridge and is no longer accurate.

The practical benefits are a **stable reference** (created once at module load, not per render, which helps `memo`ised children and avoids allocating objects on every render), **type checking** against `ViewStyle`, `TextStyle` and `ImageStyle`, and convention. Inline objects are not slow to apply, but they are new objects every render, which defeats shallow comparison. With the React Compiler enabled, inline static objects get memoised automatically, so the gap narrows. My rule: static styles in `StyleSheet.create`, dynamic values (a width from state, a theme colour) inline or in a memoised style factory.

### Q3. Which Flexbox defaults differ between React Native and the web?

`flexDirection` defaults to `'column'`, not `row`. `flexShrink` defaults to `0`, not 1, so items do not shrink to fit. `alignContent` defaults to `'flex-start'`. `flex` takes one number with React Native semantics (positive means grow n, shrink 1, basis 0; 0 means inflexible; -1 means shrink to min size only). `position` defaults to `'relative'`, so every view is a containing block for absolute children. `boxSizing` defaults to `'border-box'`. There is no automatic minimum size for flex items and no margin collapsing. And `display` supports only `flex`, `none` and `contents`.

The one that causes the most bugs is `flexShrink: 0`: in a row, long text wraps only at the full width of the row, ignoring its siblings, and pushes them off screen. The fix is `flex: 1` or `flexShrink: 1` on the text's container.

> [!NOTE]
> **Coming from Flutter or iOS:** in Flutter, a `Text` in a `Row` that is too long throws a visible overflow error, and the fix is wrapping it in `Expanded` or `Flexible`. React Native's fix is the same idea (`flex: 1` is `Expanded`, `flexShrink: 1` is `Flexible`), but there is no stripe telling you about it.

### Q4. What is the difference between `flex: 1`, `flexGrow: 1` and `flex: -1`?

`flex: 1` makes the item flexible with a basis of 0: it grows into free space, can shrink, and its content size is ignored when distributing space. Two siblings with `flex: 1` are exactly equal; `flex: 2` next to `flex: 1` is twice as large.

`flexGrow: 1` keeps the default basis (`auto`, the content size) and only distributes the **leftover** space. Two siblings with `flexGrow: 1` and different content end up different sizes. And since `flexShrink` stays 0, it still will not shrink below content size.

`flex: -1` means "use my width and height, but if space runs out, shrink down to my min size". It is rarely used, but it is the React Native way of saying "shrink only".

### Q5. What renders?

```tsx
<View style={{ height: 200 }}>
  <View style={{ flex: 1, backgroundColor: 'red' }} />
  <View style={{ height: 50, backgroundColor: 'blue' }} />
  <View style={{ flex: 2, backgroundColor: 'green' }} />
</View>
```

A column 200 points tall (column is the default) and as wide as its parent (stretch). The blue view takes its fixed 50 points. The remaining 150 points are split by flex weight 1 to 2: red is 50 points tall, green is 100 points. All three are full width because `alignItems` defaults to `'stretch'`.

If the outer view had no `height` and no `flex`, it would size to its content: red and green have no content and a basis of 0, so they would be 0 tall and only the blue 50-point strip would show.

### Q6. How would you lay out a three-column grid with equal gaps?

Options in order of preference:

1. **A list with columns.** For data, `FlatList` with `numColumns={3}` (or FlashList) handles virtualisation and rows. Spacing goes in `columnWrapperStyle={{ gap: 8 }}` and the row separator.
2. **Computed width.** For a static grid: read the container width from `onLayout` (or `useWindowDimensions` minus padding), then item width is `(width - gap * 2) / 3`, with `flexDirection: 'row'`, `flexWrap: 'wrap'`, `gap`, and `alignItems: 'flex-start'`.
3. **Percentages without gaps.** Each item `width: '33.333%'` with internal padding for the visual gap. It avoids measurement but puts spacing inside items.

What does not work is `width: '33%'` plus `gap`, because percentages plus gaps exceed 100% and React Native has no `calc()`. Rounding also matters: use `PixelRatio.roundToNearestPixel` on the computed width to avoid a hairline gap on some densities.

### Q7. How does absolute positioning work in React Native?

`position: 'absolute'` removes the view from Flexbox flow and positions it using `top`, `right`, `bottom`, `left` (or logical `start` and `end`) relative to its parent's padding box. Because every view defaults to `position: 'relative'`, the parent is always the containing block; you do not need to set anything on it. You can use `position: 'static'` on an intermediate view so it is skipped as a containing block, and on the New Architecture the `inset` shorthands.

Absolute children are still sized by their own `width`, `height`, or by insets on both sides (`left: 0, right: 0` stretches). They draw over in-flow siblings in tree order, modified by `zIndex` within the stacking context. Common uses: badges, overlays, a full-screen backdrop with `StyleSheet.absoluteFill`, and floating buttons positioned with safe-area insets.

### Q8. What is wrong with this layout?

```tsx
<View style={{ flexDirection: 'row', padding: 16 }}>
  <Text style={{ fontSize: 16 }}>{longProductName}</Text>
  <Text style={{ fontSize: 16, fontWeight: '700' }}>{price}</Text>
</View>
```

With a long product name the first `Text` takes the full inner width of the row (it wraps there, because Yoga measures it against the whole row) and does not shrink (`flexShrink` is 0), so the price starts where the row ends and lands off screen. On the web, the default `flex-shrink: 1` would have hidden this.

Fix: let the name take the remaining space and wrap or truncate, and keep the price fixed.

```tsx
<View style={{ flexDirection: 'row', padding: 16, gap: 8, alignItems: 'baseline' }}>
  <Text style={{ flex: 1, fontSize: 16 }} numberOfLines={2}>{longProductName}</Text>
  <Text style={{ fontSize: 16, fontWeight: '700' }}>{price}</Text>
</View>
```

`alignItems: 'baseline'` lines the two texts up on their first baseline, and `gap` replaces a margin on one of the children.

### Q9. How do you add shadows that look the same on iOS and Android?

On the New Architecture, which is mandatory since 0.82, use `boxShadow`: a CSS-style shadow (`'0 4px 12px rgba(0,0,0,0.12)'`, with spread, inset and multiple layers) supported on both platforms since 0.76. Outset shadows need Android 9+, inset shadows Android 10+.

Before that there were two systems: iOS layer shadows (`shadowColor`, `shadowOffset`, `shadowOpacity`, `shadowRadius`) and Android `elevation`, which follows Material's light model and cannot be tuned for offset or blur. Codebases still have `Platform.select` blocks with both, and the senior move during an upgrade is to replace them with a single `elevation` token in the design system that maps to `boxShadow`.

Performance still matters: give a view with the older iOS `shadow*` props an opaque background (`boxShadow` doesn't need one, because React Native passes the shadow's outline to Core Animation), avoid animating shadow values on large lists, and be careful with many large blurred shadows in scrolling content, which cost GPU time on low-end Android devices.

### Q10. What new styling features came with the New Architecture, and what are their platform limits?

From 0.76: `boxShadow` (both platforms; Android 9+ for outset, 10+ for inset) and `filter` (only `brightness` and `opacity` on iOS; the rest are Android-only, `blur` and `dropShadow` on Android 12+). Linear gradients via `backgroundImage` also started in 0.76 behind an `experimental_` prefix, radial gradients came in 0.80, and the prefix was dropped in 0.87, with `backgroundSize`, `backgroundPosition` and `backgroundRepeat` following in 0.88. From 0.77: `display: 'contents'`, `boxSizing`, `mixBlendMode` (Android 10+), `isolation`, and outline props.

The senior point is that these remove dependencies (`react-native-linear-gradient`, shadow libraries) and make styles closer to the web, which helps teams sharing code with React DOM. But I check the platform matrix before relying on one: a blur filter that silently does nothing on iOS is a design bug that QA catches late.

### Q11. How do you implement dark mode properly?

Three layers.

1. **Detect and override.** `useColorScheme()` gives the system scheme and re-renders on change. For an in-app setting (system, light, dark), keep the preference in state, persist it, and call `Appearance.setColorScheme('light' | 'dark' | 'auto')` so native UI (alerts, pickers, the keyboard) matches the app.
2. **Tokens and themes.** Components use semantic roles (`background`, `surface`, `text`, `border`, `primary`), never raw colours. Two theme objects map roles to values. Exposed through a context or a library like Unistyles.
3. **Platform configuration.** Expo needs `userInterfaceStyle: 'automatic'`; bare iOS must not force `UIUserInterfaceStyle`; Android's activity needs `uiMode` in `configChanges`. Images and icons need dark variants or tint colours, and status bar icons must flip with the theme.

Where native colours must follow the system exactly (for example to match system sheets), `PlatformColor` or `DynamicColorIOS` resolve natively without a re-render.

### Q12. What is the performance cost of theme switching, and how do libraries differ?

With a plain theme context, switching themes changes the context value, so **every component that reads the theme re-renders** and rebuilds its styles. For a big app that is a visible hitch, though theme changes are rare, so many teams accept it. Memoising style factories per theme (`useMemo(() => makeStyles(theme), [theme])`) keeps the cost to one rebuild per component.

Libraries attack it differently. Unistyles 3 keeps styles in its C++ core and, on a theme or breakpoint change, updates the affected native views through the shadow tree without re-rendering React components. NativeWind and Tamagui compile much of the styling ahead of time, so static styles cost nothing at runtime, but dynamic `dark:` variants still need a runtime decision. `PlatformColor` and `DynamicColorIOS` push the decision to the platform entirely. The trade-off is native dependencies and build tooling versus a re-render you may never notice.

### Q13. How would you choose a styling approach for a new app with a 20-person team?

I start from constraints rather than preference. If the team also ships a React web app and wants shared components, NativeWind (Tailwind) or Tamagui make sense, because the same styling vocabulary works on both. If it is mobile only and the team values a small dependency surface, `StyleSheet` with a typed token system, or Unistyles for theming, breakpoints and insets with minimal re-renders, are strong defaults. I check New Architecture support, maintenance activity and the upgrade history of each candidate, because styling libraries touch every file and are expensive to remove. As of December 2026, NativeWind v5 (Tailwind 4) is still a release candidate, so a new project would either start on v4 and plan the migration or accept the RC risk.

Then I protect the decision: the design system is the only layer that knows about the library, components accept tokens and variants rather than raw styles, and there is a documented escape hatch for one-off styles. That keeps a future change of library to a design-system project rather than an app-wide rewrite.

### Q14. What is `display: 'contents'` useful for?

A view with `display: 'contents'` (0.77, New Architecture) generates no layout box: its children are laid out as if they were direct children of its parent. It still exists in the React tree, but Fabric always flattens it, so there is no native view behind it.

Uses: wrapper components that need an element but no box (a wrapper a library or a shared component insists on) without breaking the parent's Flexbox layout, for example inside a row with `gap` where an extra wrapper would otherwise become one flex item. Because a box-less view has no frame, styles like background, border and padding do nothing on it. Do not use it for a pressable (nothing to measure), for an accessibility group (no native element for the screen reader) or where native code expects a real view.

### Q15. What does `aspectRatio` do, and where do you use it?

It sets one dimension from the other: `width / height = aspectRatio`. With `width: '100%', aspectRatio: 16 / 9`, the height is computed from the width. It respects min and max constraints and works with flex: in a row, `height: 48, aspectRatio: 1` gives a 48 by 48 square. Since 0.71 it also accepts a string like `'16/9'`.

Typical uses: images and video players, where you know the ratio from the API but not the screen width, so the layout does not jump when the image loads; cards in a grid; and placeholders and skeletons that must match the final content's shape. Combined with remote images, it removes most "layout shift" bugs, which the Images, Media and Assets topic covers.

### Q16. How do `gap`, margins and padding interact? Which do you prefer?

`padding` is space inside a view, around its children. `margin` is space outside a child, and in React Native margins never collapse, so two 8-point margins between siblings make 16. `gap`, `rowGap` and `columnGap` (since 0.71) are set on the container and put space only **between** children, not at the edges.

I prefer `gap` for spacing between siblings because the parent owns the spacing decision and children stay reusable: a `Button` should not carry `marginBottom: 12` that only makes sense in one form. Margins are still right for one-off offsets, negative overlap effects, and `marginLeft: 'auto'` style pushes (auto margins absorb free space, like a spacer). Padding is for the container's own inner spacing, and for safe-area insets.

### Q17. What is wrong with this code?

```tsx
function Tag({ label, selected }: { label: string; selected: boolean }) {
  return (
    <View style={[styles.tag, selected ? styles.selected : {}, { margin: 4 }]}>
      <Text style={selected && styles.selectedText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: '#eee' },
  selected: { backgroundColor: '#4f46e5' },
  selectedText: { color: 'white' },
});
```

Functionally it works, but three things are off. `selected ? styles.selected : {}` allocates an empty object every render; `selected && styles.selected` is idiomatic because `false` is ignored in style arrays. The inline `{ margin: 4 }` is a new object every render and puts spacing into the tag; the parent should use `gap`. And the unselected text has no colour or font style, so it uses the platform default text colour, which does not follow your theme in dark mode. The tag should also expose `role="button"` and `aria-selected` if it is interactive. Corrected, with a new `text` style that holds the theme's text colour:

```tsx
<View style={[styles.tag, selected && styles.selected]}>
  <Text style={[styles.text, selected && styles.selectedText]}>{label}</Text>
</View>
```

### Q18. Why does an iOS card list with shadows scroll badly, and how do you fix it?

Likely the shadowed views have no opaque background, or the shadow is on a view whose content changes. Core Animation then computes the shadow shape from the alpha of the rendered content, offscreen, for every frame that the layer needs redrawing. With dozens of cards on screen this burns GPU time and drops frames, and React Native logs a "cannot calculate shadow efficiently" warning.

Fixes: give the view with the shadow an opaque `backgroundColor` so the shadow can use its rounded rectangle; put the shadow on a wrapper and the clipped content (`overflow: 'hidden'` with an image inside) on an inner view, because `overflow: 'hidden'` on the shadowed view also clips the shadow; reduce blur radius and the number of layered shadows; and verify with the Core Animation instrument or the frame timeline in React Native DevTools, rather than guessing.

### Q19. How do you build responsive styles without media queries?

The core gives you numbers, not breakpoints: `useWindowDimensions()` returns the current window width, height, scale and font scale, and re-renders on rotation, split screen and foldable changes. You define breakpoints yourself (for example `compact` under 600, `medium` under 840, `expanded` above, aligned with Material's window size classes) and derive layout from them: number of columns, max content width, side navigation versus tabs.

Libraries make this declarative: Unistyles has breakpoints as style values (`{ xs: 16, md: 64 }`) resolved natively, NativeWind and Tamagui support `md:` style prefixes and media props. Whatever the tool, base breakpoints on the window, not the device type, because an iPad in split view or an unfolded phone is a different window size from the same device. Details are in the Platform-Specific Code and Responsive Design topic.

### Q20. A designer asks for a 1-pixel divider. What do you use, and why can it look blurry?

`StyleSheet.hairlineWidth`, a thin line that is always a whole number of physical pixels: 0.4 points rounded to the pixel grid, which is one pixel on most phones (about 0.33 points on a 3x screen) and two on a 4x one. Using `height: 1` gives a line three physical pixels thick on a 3x device, which looks heavy.

Blurriness comes from fractional positions: if a line or a view edge lands between physical pixels, the platform anti-aliases it across two pixels. That happens with computed sizes such as `width / 3`. Round computed sizes with `PixelRatio.roundToNearestPixel()` so edges align to the pixel grid.

### Q21. Your app has hundreds of hard-coded colours and spacings. How do you migrate to a design system without freezing feature work?

I would do it in layers, each shippable.

1. **Inventory and tokens.** Extract the colours and spacings in use (a codemod or a simple script over `StyleSheet.create` calls), cluster them into a small token set with design, and publish typed tokens plus light and dark themes.
2. **Primitives first.** Build `AppText`, `Box`/`Stack`, `Button` and `Card` on the tokens. New features must use them; lint rules flag raw hex values and numeric spacings outside the design-system package, starting as warnings.
3. **Codemods for the mechanical part.** Replace exact matches (`'#4f46e5'` to `theme.colors.primary`, `padding: 16` to `space(4)`) automatically, and leave a report of near-misses for humans.
4. **Screen-by-screen migration** when teams touch a screen anyway, tracked by a lint-warning count that goes down each sprint, then flip the lint rule to an error.

Visual regression tests (screenshot tests on key screens) protect against accidental changes. The outcome is that dark mode, a rebrand or a styling-library change becomes a theme edit rather than a project. This connects with the Design Systems and Component Libraries topic.

## Problem solving

### Problem 1: A chat bubble layout

Build a message bubble that sits on the right for outgoing messages and on the left for incoming ones, is at most 75% of the row width, wraps long text, shows the time at the bottom right of the bubble, and never stretches to full width for short messages.

#### Solution

```tsx
import { StyleSheet, Text, View } from 'react-native';

type Message = { id: string; text: string; time: string; outgoing: boolean };

export function MessageBubble({ message }: { message: Message }) {
  return (
    <View style={[styles.row, message.outgoing ? styles.rowOut : styles.rowIn]}>
      <View style={[styles.bubble, message.outgoing ? styles.bubbleOut : styles.bubbleIn]}>
        <Text style={[styles.text, message.outgoing && styles.textOut]}>{message.text}</Text>
        <Text style={[styles.time, message.outgoing && styles.textOut]}>{message.time}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Row is a full-width line; alignment decides the side.
  row: { flexDirection: 'row', paddingHorizontal: 12, paddingVertical: 2 },
  rowOut: { justifyContent: 'flex-end' },
  rowIn: { justifyContent: 'flex-start' },
  bubble: {
    maxWidth: '75%',           // percentage of the row's width
    flexShrink: 1,             // safety net if you add a sibling such as an avatar
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 18,
  },
  bubbleOut: { backgroundColor: '#4f46e5', borderBottomRightRadius: 4 },
  bubbleIn: { backgroundColor: '#ececf1', borderBottomLeftRadius: 4 },
  text: { fontSize: 16, lineHeight: 21, color: '#111' },
  textOut: { color: 'white' },
  time: { fontSize: 11, color: '#666', alignSelf: 'flex-end', marginTop: 2 },
});
```

Why it works: in a row, the bubble's width is its content width (basis `auto`), so short messages stay short. `maxWidth: '75%'` caps it, and the text inside wraps at that cap because it is stretched to the bubble's width. `flexShrink: 1` changes nothing while the bubble is alone in the row, but as soon as an avatar or a status icon sits beside it, it lets the bubble give up space instead of pushing them out. `alignSelf: 'flex-end'` on the time overrides the default stretch for that one child. Using `justifyContent` on the row rather than `alignSelf` on the bubble keeps RTL behaviour correct automatically, because `flex-start` and `flex-end` flip with layout direction.

### Problem 2: An exact three-column photo grid

Render a static grid of thumbnails with exactly three columns, an 8-point gap between items and a 16-point screen padding, square cells, no hairline seams on any device, and correct behaviour on rotation and split screen.

#### Solution

```tsx
import { useState } from 'react';
import { Image, PixelRatio, StyleSheet, View, type LayoutChangeEvent } from 'react-native';

const COLUMNS = 3;
const GAP = 8;

export function PhotoGrid({ uris }: { uris: string[] }) {
  const [width, setWidth] = useState(0);

  // Measure the actual container, not the window: the grid may sit in a
  // split view, a sheet or a tablet side panel.
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);

  const raw = (width - GAP * (COLUMNS - 1)) / COLUMNS;
  // Snap DOWN to a whole physical pixel: edges stay on the pixel grid (no
  // anti-aliased seams) and the row can never exceed the container width.
  const scale = PixelRatio.get();
  const size = Math.floor(raw * scale) / scale;

  return (
    <View style={styles.container} onLayout={onLayout}>
      {width > 0 &&
        uris.map((uri) => (
          <Image key={uri} source={{ uri }} style={{ width: size, height: size, borderRadius: 4 }} />
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginHorizontal: 16,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start', // stretch and wrap do not mix
    gap: GAP,
  },
});
```

`onLayout` fires again when the container changes size (rotation, split view, foldable), so the grid recomputes. Rounding down to a physical pixel guarantees three items plus two gaps never exceed the width, which would push the third item onto a new row. For more than a few dozen photos this belongs in `FlatList` or FlashList with `numColumns`, covered in the Lists topic, with images from `expo-image` and server-side thumbnails, covered in the Images, Media and Assets topic.

### Problem 3: A token-based elevation system

The codebase has dozens of `Platform.select` shadow blocks with slightly different values. Design a small, typed elevation API for the design system that gives the same look on both platforms on the New Architecture, and write it.

#### Solution

```tsx
// elevation.ts
import type { ViewStyle } from 'react-native';

export type ElevationLevel = 0 | 1 | 2 | 3 | 4;

// One source of truth agreed with design: offset, blur and opacity per level.
const levels: Record<ElevationLevel, { y: number; blur: number; alpha: number }> = {
  0: { y: 0, blur: 0, alpha: 0 },
  1: { y: 1, blur: 3, alpha: 0.12 },
  2: { y: 3, blur: 8, alpha: 0.14 },
  3: { y: 6, blur: 16, alpha: 0.16 },
  4: { y: 12, blur: 28, alpha: 0.2 },
};

export function elevation(level: ElevationLevel, dark = false): ViewStyle {
  if (level === 0) return {};
  const { y, blur, alpha } = levels[level];
  // Shadows read poorly on dark backgrounds: deepen them in dark mode.
  const a = dark ? Math.min(alpha * 2, 0.5) : alpha;
  return {
    // Two layers: a tight contact shadow and a soft ambient one.
    boxShadow: [
      { offsetX: 0, offsetY: Math.ceil(y / 3), blurRadius: Math.ceil(blur / 3), color: `rgba(0,0,0,${a})` },
      { offsetX: 0, offsetY: y, blurRadius: blur, color: `rgba(0,0,0,${a * 0.8})` },
    ],
  };
}
```

```tsx
// Usage inside a themed component
const styles = useMemo(
  () =>
    StyleSheet.create({
      card: { backgroundColor: theme.colors.surface, borderRadius: 16, ...elevation(2, theme.dark) },
    }),
  [theme],
);
```

Design decisions to explain: a small set of levels that designers name, not arbitrary values; `boxShadow` as one cross-platform implementation (New Architecture only, which every supported React Native version now is); dark mode handled centrally; and an opaque surface colour always paired with the shadow, so the card looks solid (for performance only the older iOS `shadow*` props need it). A codemod can replace the old `Platform.select` blocks by mapping their values to the nearest level, and a lint rule can ban raw `shadow*` and `elevation` props outside this file.

## Recap

- Styles are camelCase JS objects with unitless points and percentages; no cascade, no selectors, no `calc()`. Compose with arrays: later wins, falsy ignored.
- `StyleSheet.create` today mainly gives stable references and type checking; the "IDs over the bridge" explanation is outdated.
- Yoga defaults: column direction, `flexShrink: 0`, `alignItems: 'stretch'`, `alignContent: 'flex-start'`, `position: 'relative'`, `boxSizing: 'border-box'`, no margin collapsing, no automatic min size.
- `flex: n` means grow n, shrink 1, basis 0; `flexGrow` keeps content size as the basis. Text in a row needs `flex: 1` or `flexShrink: 1` to wrap beside its siblings.
- Use `gap` for spacing between children, `aspectRatio` for media, `StyleSheet.hairlineWidth` and `PixelRatio.roundToNearestPixel` for crisp lines.
- Shadows: `boxShadow` on both platforms since 0.76 (New Architecture); legacy iOS `shadow*` and Android `elevation` still in old code; give views with the iOS `shadow*` props an opaque background.
- `filter` is mostly Android-only (iOS: brightness and opacity); `backgroundImage` gradients lost the `experimental_` prefix in 0.87; `display: 'contents'`, `boxSizing`, `mixBlendMode` and outlines arrived in 0.77.
- Dark mode: tokens and themes, `useColorScheme`, `Appearance.setColorScheme('auto' | 'light' | 'dark')`, plus Expo `userInterfaceStyle: 'automatic'` and Android `uiMode`.
- Libraries: NativeWind (v4 stable, v5 on Tailwind 4 still an RC in December 2026), Unistyles 3 (C++ updates without re-renders, New Architecture only), Tamagui (compiler and web), Restyle. Hide the choice behind design-system tokens.
