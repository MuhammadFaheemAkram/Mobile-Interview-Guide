---
title: Platform-Specific Code and Responsive Design
summary: Platform.OS and Platform.select, platform file extensions and how Metro and TypeScript resolve them, window dimensions versus screen, PixelRatio and font scaling, platform font differences, orientation and Android 17's large-screen rules, tablets and foldables with breakpoints, safe areas in landscape, and right-to-left layout.
level: core
tags: [react-native, platform, responsive, dimensions, pixelratio, fonts, orientation, tablets, foldables, rtl]
checked: 2026-12-23
---

## Overview

React Native lets you share most of your code across iOS and Android, but not all of it. Platforms differ in fonts, shadows, navigation conventions, permissions, back buttons, haptics and system UI. Devices differ even more: a small phone, a large phone at 200% font size, an iPad in split view, an unfolded foldable, a Chromebook window being resized. Production apps need a deliberate strategy for both.

This topic covers the tools: `Platform` for branching in code, platform file extensions for branching whole modules, `useWindowDimensions` and `PixelRatio` for sizes and densities, font scaling and font naming, orientation, breakpoints for tablets and foldables, safe areas in landscape, and right-to-left (RTL) layout.

Interviewers ask practical questions here: when to use `Platform.select` versus a `.ios.tsx` file, why `Dimensions.get` at module scope is a bug, how you would support iPad and foldables, what happens to an orientation lock on a large Android screen in 2026, how you handle RTL without a restart, and how you would structure platform differences in a large codebase. A senior answer talks about windows rather than devices and about keeping platform branches from spreading through the code.

> [!NOTE]
> **Coming from Flutter or iOS:** `Platform.OS` is Flutter's `Platform.isIOS` or `defaultTargetPlatform`; `useWindowDimensions` is `MediaQuery.sizeOf(context)` in Flutter or the size from `GeometryReader` and horizontal size classes in SwiftUI; `PixelRatio.get()` is `devicePixelRatio` or `UIScreen.scale`. One difference: React Native's `.ios.tsx` and `.android.tsx` files are resolved by the bundler, so the other platform's code is not even in the bundle, which Flutter has no direct equivalent for.

## How it works under the hood

### The Platform module

`Platform` is a small module with constants filled in natively at startup:

| API | iOS | Android |
| --- | --- | --- |
| `Platform.OS` | `'ios'` | `'android'` |
| `Platform.Version` | A string, for example `'18.2'` | A number: the API level, for example `36` |
| `Platform.isPad` | `true` on iPad | Not defined (iOS-only property) |
| `Platform.isTV` | Apple TV | Android TV |
| `Platform.constants` | `interfaceIdiom`, `osVersion`, `systemName`, and more | `Brand`, `Model`, `Release`, `uiMode`, and more |
| `Platform.select({...})` | Returns the `ios` key, else `native`, else `default` | Returns the `android` key, else `native`, else `default` |

Out-of-tree platforms (React Native Windows and macOS, react-native-web) report `'windows'`, `'macos'` and `'web'`, which is why `Platform.select` has `native` (any mobile platform) and `default` (anything else) keys.

Comparing `Platform.Version` needs care because the type differs per platform: `Platform.Version >= 33` is meaningful on Android only, and on iOS you parse the string (`parseInt(Platform.Version, 10) >= 17`).

When Metro builds a release bundle for one platform, it **inlines** `Platform.OS` (and simple `Platform.select` calls) as constants. A branch like `if (Platform.OS === 'ios') { ... }` becomes `if (false) { ... }` in the Android bundle and Metro removes it. So simple platform checks cost nothing at runtime in production and do not ship the other platform's branch. A constant in the same file (`const isIOS = Platform.OS === 'ios'`) is folded too. Indirect checks (a flag imported from another file, a property of an object, a computed key) are not.

### Platform-specific files

When you import `./Button`, Metro looks for files in this order for an iOS build:

```mermaid
flowchart TD
  A["import Button from ./Button"] --> B{"Button.ios.tsx exists?"}
  B -->|"Yes"| C["Use the iOS file"]
  B -->|"No"| D{"Button.native.tsx exists?"}
  D -->|"Yes"| E["Use the native file"]
  D -->|"No"| F["Use Button.tsx"]
```

The Android build checks `Button.android.tsx` first instead. `.native.tsx` is shared by both mobile platforms and is how libraries separate native code from a `.tsx` (or `.web.tsx`) used by react-native-web.

Each platform's bundle contains only its own file. That makes platform files the right tool when the **implementation** differs substantially (a date picker using different native components, a module wrapping `ActionSheetIOS` on iOS and a bottom sheet on Android), while the **interface** is the same.

TypeScript does not know about Metro's resolution. Importing `./Button` with only `Button.ios.tsx` and `Button.android.tsx` present is a type error. Three fixes:

1. Keep a `Button.tsx` (or `Button.d.ts`) that declares the shared types and acts as the fallback.
2. Use `moduleSuffixes` in `tsconfig.json` (TypeScript 4.7+), for example `[".ios", ".native", ""]`, and run the type checker once per platform suffix list in CI.
3. Export a shared `ButtonProps` type from a separate file that both implementations import, so they cannot drift.

### Platform-only APIs

Some core APIs exist on only one platform and must be guarded: `BackHandler`, `ToastAndroid` and `PermissionsAndroid` on Android; `ActionSheetIOS`, `DynamicColorIOS` and `Alert.prompt` on iOS. Many props are platform-specific too and are documented with a platform tag: `android_ripple`, `elevation`, `ios_backgroundColor`, `borderCurve`, `fadeDuration`. Passing an iOS-only prop on Android is ignored, not an error, which is why platform bugs hide until QA tests the other platform.

### Windows, screens and dimensions

React Native exposes two sizes:

- **window**: the size of the area your app's root view occupies.
- **screen**: the size of the physical display.

They differ on iPad split view, Stage Manager, Android multi-window, freeform windows on tablets and Chromebooks, and on foldables. Historically, Android's window also excluded parts of the system bars; with edge-to-edge (mandatory for apps targeting Android 16), the app draws behind them, so system bars are handled through safe-area insets instead. **Layout should be based on the window, never on the screen.**

There are two ways to read the window:

- `useWindowDimensions()` returns `{ width, height, scale, fontScale }` and **re-renders** when any of them changes: rotation, split view, unfolding, font size changes. This is the default choice.
- `Dimensions.get('window')` returns the current value once. Calling it at module scope (`const { width } = Dimensions.get('window')` at the top of a file) captures the value at import time and never updates, which is the classic rotation and split-screen bug. `Dimensions.addEventListener('change', ...)` exists for non-React code.

For the size of a specific container (a panel, a sheet, a grid inside a split layout), use `onLayout` on that container, or the synchronous DOM-like node APIs (`getBoundingClientRect()`) available on refs since 0.82.

### Density and PixelRatio

Layout units are points (iOS) or dp (Android). The **pixel ratio** converts them to physical pixels.

| Device class | Typical ratio |
| --- | --- |
| Older Android mdpi and hdpi | 1 and 1.5 |
| Common Android phones | 2.625 to 3.5 |
| iPhone (non-Plus older models) | 2 |
| Recent iPhones | 3 |
| iPads | 2 |

`PixelRatio` provides:

- `PixelRatio.get()`: the device's ratio.
- `PixelRatio.getPixelSizeForLayoutSize(points)`: points to physical pixels, rounded. Use it to request correctly sized images from a CDN.
- `PixelRatio.roundToNearestPixel(points)`: snap a computed size to the physical pixel grid to avoid blurry or seamed edges.
- `PixelRatio.getFontScale()`: the user's font size setting (also `fontScale` from `useWindowDimensions`).

### Font scaling

`Text` and `TextInput` respect the system font size by default (`allowFontScaling` is `true`). On iOS that is Dynamic Type, which goes well beyond 200% in the accessibility sizes. Android 14 introduced non-linear font scaling up to 200%, where large text grows less than small text so headings do not explode. Your `fontSize` is multiplied by the scale for that text.

Design for it rather than disabling it:

- Avoid fixed heights on anything containing text; use `minHeight` and let it grow.
- Cap scaling with `maxFontSizeMultiplier` per text style only where the layout truly cannot grow (tab labels, chart axis labels).
- Switch layouts at high scales, for example stacking side-by-side buttons vertically when `fontScale > 1.5`.
- Test at the largest sizes on both platforms. Screenshots at 200% are a cheap regression test.

### Fonts across platforms

System fonts differ: San Francisco on iOS, Roboto (or the manufacturer's font) on Android. Metrics differ too, so the same `fontSize` and `lineHeight` produce slightly different text heights. Custom fonts remove most of that difference but bring their own platform rules:

- On iOS, `fontFamily` is a name **embedded in the font file**, never the file name: either the family name (`Inter`, and `fontWeight` picks the face) or one face's PostScript name (`Inter-Bold`).
- On Android, `fontFamily` historically matched the **file name** in `assets/fonts`. With separate files per weight, `fontWeight: '700'` does not automatically select `Inter-Bold`; you either use the exact family name per weight (`fontFamily: 'Inter-Bold'`) or define an XML font family in `res/font` that maps weights to files.
- `fontWeight` and `fontStyle` with custom fonts are the most common "works on iOS, wrong on Android" bug. Expo's font config plugin and well-made design systems hide it behind typography tokens.
- Variable fonts can be tuned with `fontVariationSettings` since React Native 0.88.

How fonts are bundled and loaded (Expo's config plugin, runtime loading and the flash of unstyled text) is covered in the Images, Media and Assets topic.

### Orientation

Orientation is declared at app level and optionally locked at runtime:

- iOS: `UISupportedInterfaceOrientations` (and the iPad variant) in Info.plist.
- Android: `android:screenOrientation` on the activity.
- Expo: `orientation` in app config, and `expo-screen-orientation` for runtime locks (for example landscape for a video player).

In 2026 the important change is on large Android screens. For apps targeting **Android 17 (API 37)**, the system **ignores** orientation, resizability and aspect-ratio restrictions (`screenOrientation`, `resizeableActivity="false"`, `minAspectRatio`, `maxAspectRatio`, `setRequestedOrientation()`) on displays whose smallest width is 600 dp or more. Android 16 offered a temporary opt-out; Android 17 removes it. Games declared with `android:appCategory` are exempt, and users can choose an app's default behaviour in the device's aspect-ratio settings. React Native 0.89 targets SDK 37, so a "portrait-only" app running on a tablet or unfolded foldable will be shown in landscape and resized freely. Apps that were never tested in landscape or at tablet widths need responsive layouts now, not later.

On iPad, an app that supports multitasking must handle arbitrary window sizes anyway (split view, Slide Over, Stage Manager), so the same conclusion applies: design for window sizes, not orientations.

### Breakpoints, tablets and foldables

React Native has no size classes or media queries in the core. You define breakpoints yourself. A widely used set is Material's window size classes:

| Class | Window width | Typical layout |
| --- | --- | --- |
| Compact | Under 600 dp | Phone portrait: single column, bottom tabs |
| Medium | 600 to 839 dp | Large phone landscape, small tablet, unfolded foldable: two columns or a navigation rail |
| Expanded | 840 dp and up | Tablet landscape, desktop windows: list and detail side by side, side navigation |

Base the class on `useWindowDimensions().width`, so it updates on rotation, split view and folding. Then adapt **structure**, not just sizes: number of columns, list-detail versus push navigation, tabs versus rail, maximum readable content width (around 600 to 720 points for text).

Foldables add a hinge and postures (book, tabletop). Detecting them needs Jetpack WindowManager on the native side, exposed through a native module; most apps only need to react correctly to window size changes, which `useWindowDimensions` already gives you. When the device unfolds, Android may recreate the activity or resize it depending on its `configChanges`; React Native's template declares `screenSize`, `smallestScreenSize` and `screenLayout` changes, so the app resizes and React re-renders rather than restarting.

### Safe areas in landscape

Safe areas are not only top and bottom. On a notched iPhone in landscape, the left or right inset is large (the sensor housing) and the bottom inset still exists for the home indicator. On Android, display cutouts and the navigation bar can be on any edge, and with three-button navigation in landscape the bar can sit on the side. Use all four values from `useSafeAreaInsets()` or `edges` on the library `SafeAreaView`, and let backgrounds extend edge to edge while content stays within insets. The safe-area libraries and edge-to-edge are covered in the Core Components topic.

### Right-to-left layout

React Native mirrors layout automatically when the app runs in an RTL locale (Arabic, Hebrew, Persian, Urdu):

- `flexDirection: 'row'` lays children out from right to left.
- **Logical properties** flip: `start` and `end` for positions, `marginStart`, `paddingEnd`, `borderStartWidth`, `borderTopStartRadius` and so on.
- By default, `I18nManager.swapLeftAndRightInRTL(true)` also swaps physical `left` and `right` style properties. You can turn that off if you want `left` to mean left.
- Text alignment follows the layout direction when `textAlign` is unset (`'auto'`). Explicit `'left'` and `'right'` are a common source of platform differences in RTL, so prefer leaving it unset or test both platforms.
- Directional icons (back arrows, chevrons, progress) must be mirrored, typically with `transform: [{ scaleX: I18nManager.isRTL ? -1 : 1 }]`. Non-directional ones (a clock, a checkmark, media play buttons by convention) must not.

`I18nManager.isRTL` tells you the current direction. The direction is decided by the native side at startup. `I18nManager.allowRTL(true)` lets the app follow RTL locales, and `I18nManager.forceRTL(true)` forces it, but **you can only rely on them after the app restarts** (a JavaScript reload in development, or a native restart such as `expo-updates`' reload in production). For the native side to enable RTL, Android's manifest needs `android:supportsRtl="true"` (the template has it), and iOS needs the app to declare a localisation for an RTL language.

The broader localisation story (translations, plurals, number and date formats) is in the Accessibility and Localisation topic.

> [!SENIOR]
> Platform and device differences are a code-organisation problem before they are a styling problem. I keep branches in three places only: design-system components (which hide `Platform.select` for ripples, shadows and fonts), small platform files behind a shared interface for genuinely different implementations, and a `useLayoutClass()` hook for breakpoints. Feature code never checks `Platform.OS` or the window width directly. That makes it possible to add a platform (web, iPad, Android XR) or change a breakpoint without touching every screen, and it keeps the test matrix explicit.

## Code examples

### Platform.select and guarded platform APIs

```tsx
import { BackHandler, Platform, StyleSheet, ToastAndroid, Alert } from 'react-native';
import { useEffect } from 'react';

// Styles: one object, per-platform values.
const styles = StyleSheet.create({
  title: {
    fontSize: 20,
    ...Platform.select({
      ios: { fontWeight: '600', letterSpacing: -0.4 },   // closer to iOS large titles
      android: { fontFamily: 'sans-serif-medium' },       // Roboto Medium
      default: { fontWeight: '600' },                     // web and others
    }),
  },
});

// A platform-only API, safely wrapped behind one cross-platform function.
export function notify(message: string) {
  if (Platform.OS === 'android') {
    ToastAndroid.show(message, ToastAndroid.SHORT);
  } else {
    Alert.alert(message);
  }
}

// Android back handling, a no-op on iOS.
export function useAndroidBack(handler: () => boolean) {
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    // Return true from the handler to stop the default back behaviour.
    const sub = BackHandler.addEventListener('hardwareBackPress', handler);
    return () => sub.remove();
  }, [handler]);
}

// Version checks: the type of Platform.Version differs per platform.
export const supportsBlurFilter =
  Platform.OS === 'android' && typeof Platform.Version === 'number' && Platform.Version >= 31;
```

### Platform files behind one interface

```tsx
// DatePickerField.types.ts: the contract both implementations follow.
export type DatePickerFieldProps = {
  label: string;
  value: Date;
  onChange: (date: Date) => void;
  minimumDate?: Date;
};
```

```tsx
// DatePickerField.ios.tsx: inline compact picker, the iOS convention.
import DateTimePicker from '@react-native-community/datetimepicker';
import { StyleSheet, Text, View } from 'react-native';
import type { DatePickerFieldProps } from './DatePickerField.types';

export function DatePickerField({ label, value, onChange, minimumDate }: DatePickerFieldProps) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <DateTimePicker
        value={value}
        mode="date"
        display="compact"
        minimumDate={minimumDate}
        onValueChange={(_, date) => onChange(date)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { fontSize: 16 },
});
```

```tsx
// DatePickerField.android.tsx: a field that opens the Material dialog.
import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { Pressable, Text } from 'react-native';
import type { DatePickerFieldProps } from './DatePickerField.types';

export function DatePickerField({ label, value, onChange, minimumDate }: DatePickerFieldProps) {
  const open = () =>
    DateTimePickerAndroid.open({
      value,
      mode: 'date',
      minimumDate,
      onValueChange: (_, date) => onChange(date), // not called when the user cancels
    });

  return (
    <Pressable onPress={open} role="button" aria-label={`${label}, ${value.toLocaleDateString()}`}>
      <Text>{label}: {value.toLocaleDateString()}</Text>
    </Pressable>
  );
}
```

```tsx
// DatePickerField.tsx: fallback for TypeScript and for other platforms.
export { DatePickerField } from './DatePickerField.android';
export type { DatePickerFieldProps } from './DatePickerField.types';
```

The fallback file means TypeScript resolves `./DatePickerField` normally. On iOS and Android, Metro picks the platform file first, so the fallback is never bundled on mobile.

### A layout-class hook and an adaptive list-detail screen

```tsx
// useLayoutClass.ts
import { useWindowDimensions } from 'react-native';

export type LayoutClass = 'compact' | 'medium' | 'expanded';

export function useLayoutClass(): LayoutClass {
  // Re-renders on rotation, split view, unfolding and window resizing.
  const { width } = useWindowDimensions();
  if (width >= 840) return 'expanded';
  if (width >= 600) return 'medium';
  return 'compact';
}
```

```tsx
// InboxScreen.tsx
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useLayoutClass } from './useLayoutClass';
import { MessageList } from './MessageList';
import { MessageDetail, EmptyDetail } from './MessageDetail';

export function InboxScreen() {
  const layout = useLayoutClass();
  const navigation = useNavigation();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (layout === 'expanded') {
    // Tablet landscape, desktop windows: list and detail side by side.
    return (
      <View style={styles.split}>
        <View style={styles.listPane}>
          <MessageList selectedId={selectedId} onSelect={setSelectedId} />
        </View>
        <View style={styles.detailPane}>
          {selectedId ? <MessageDetail id={selectedId} /> : <EmptyDetail />}
        </View>
      </View>
    );
  }

  // Phones and medium widths: push the detail screen.
  return (
    <MessageList
      selectedId={null}
      onSelect={(id) => navigation.navigate('MessageDetail', { id })}
    />
  );
}

const styles = StyleSheet.create({
  split: { flex: 1, flexDirection: 'row' },
  listPane: { width: 360, borderEndWidth: StyleSheet.hairlineWidth, borderEndColor: '#ddd' },
  detailPane: { flex: 1 },
});
```

When the window shrinks from expanded to compact (the user drags a split-view divider) while a message is selected, a production version would also push the detail screen so the selection is not lost.

### Font-scale-aware layout

```tsx
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { Button } from './Button';

export function ConfirmActions({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const { fontScale, width } = useWindowDimensions();
  // Side by side only when the buttons' labels comfortably fit.
  const stacked = fontScale > 1.4 || width < 340;

  return (
    <View style={[styles.base, stacked ? styles.stacked : styles.inline]}>
      <View style={!stacked && styles.inlineItem}>
        <Button title="Cancel" variant="secondary" onPress={onCancel} />
      </View>
      <View style={!stacked && styles.inlineItem}>
        <Button title="Confirm" onPress={onConfirm} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  base: { gap: 12 },
  inline: { flexDirection: 'row' },
  stacked: { flexDirection: 'column-reverse' }, // primary action on top when stacked
  inlineItem: { flex: 1 },
});
```

### Requesting correctly sized images

```tsx
import { PixelRatio } from 'react-native';

// Ask the CDN for exactly the pixels the device needs, not the original.
export function cdnImageUrl(baseUrl: string, layoutWidth: number, layoutHeight: number) {
  const w = PixelRatio.getPixelSizeForLayoutSize(layoutWidth);   // points to pixels
  const h = PixelRatio.getPixelSizeForLayoutSize(layoutHeight);
  const url = new URL(baseUrl);
  url.searchParams.set('w', String(w));
  url.searchParams.set('h', String(h));
  url.searchParams.set('fit', 'crop');
  return url.toString();
}
// A 120 by 120 point thumbnail on a 3x phone requests 360 by 360 pixels.
```

### RTL-aware icons and direction changes

```tsx
import { I18nManager, Image, StyleSheet } from 'react-native';
import * as Updates from 'expo-updates';

// Directional icons mirror in RTL; non-directional ones must not.
export function BackChevron() {
  return (
    <Image
      source={require('./assets/chevron-left.png')}
      style={[styles.icon, I18nManager.isRTL && styles.mirrored]}
    />
  );
}

// Switching language direction needs a restart of the React Native root.
export async function applyLanguageDirection(isRTLLanguage: boolean) {
  if (I18nManager.isRTL === isRTLLanguage) return;
  I18nManager.allowRTL(isRTLLanguage);
  I18nManager.forceRTL(isRTLLanguage);
  // Persist the chosen language first, then reload so the native side
  // initialises with the new direction.
  await Updates.reloadAsync();
}

const styles = StyleSheet.create({
  icon: { width: 24, height: 24 },
  mirrored: { transform: [{ scaleX: -1 }] },
});
```

## Pitfalls and interview traps

> [!TRAP]
> **`const { width } = Dimensions.get('window')` at the top of a file.** It runs once at import, so rotation, split view, unfolding and Stage Manager resizing never update it. Use `useWindowDimensions()` in components, or `onLayout` for a container's size.

> [!TRAP]
> **Basing layout on "is this a tablet?".** An iPad in a third-width split view is phone-sized; an unfolded foldable is tablet-sized; a Chromebook window can be any size. `Platform.isPad` and device-model checks answer the wrong question. Use the window width.

> [!WARNING]
> **Relying on a portrait lock on large Android screens.** For apps targeting Android 17 (API 37), which React Native 0.89 does by default, the system ignores `screenOrientation`, `resizeableActivity` and aspect-ratio limits on displays with a smallest width of 600 dp or more, and there is no developer opt-out. An untested landscape layout will ship to tablets and foldables.

> [!TRAP]
> **`Platform.Version >= 13` on iOS.** `Platform.Version` is a string on iOS and a number on Android. Comparing a string to a number coerces, which happens to work for some values and fails for others. Branch on `Platform.OS` first and parse on iOS.

> [!TRAP]
> **Platform files without a fallback.** With only `Foo.ios.tsx` and `Foo.android.tsx`, Metro is happy but TypeScript reports "cannot find module './Foo'", and the two implementations can drift apart. Add a shared types file and a fallback `Foo.tsx`, or configure `moduleSuffixes`.

> [!TRAP]
> **Custom font weights on Android.** `fontFamily: 'Inter', fontWeight: '700'` renders bold Inter on iOS. On Android, with one file per weight in `assets/fonts`, React Native looks for `Inter_bold.ttf`, does not find it and shows the **system font** in bold; a single font file loaded at runtime with `expo-font` gets a faux bold instead. Use per-weight family names or an Android XML font family, and test both platforms.

> [!TRAP]
> **Expecting `I18nManager.forceRTL(true)` to flip the UI immediately.** On iOS nothing changes until the app reloads. On Android the next layout can already be mirrored while `I18nManager.isRTL` still says `false`, so the layout and your icons disagree. Either way, an in-app language switch must persist the choice and restart.

> [!WARNING]
> **Disabling font scaling globally** (`Text.defaultProps.allowFontScaling = false`, which also no longer works for function components). It breaks accessibility for users who need large text, fails accessibility audits, and hides layout bugs instead of fixing them. Cap scaling per style with `maxFontSizeMultiplier` and design layouts that grow.

## Interview questions

### Q1. When do you use `Platform.select`, `Platform.OS` checks, or platform-specific files?

They solve different sizes of difference. `Platform.select` is for small value differences inside one implementation, usually styles or constants: a different font weight, shadow or hit slop. `Platform.OS` checks are for small behaviour differences, such as calling `ToastAndroid` versus `Alert`, or skipping `BackHandler` on iOS. Platform files (`Foo.ios.tsx`, `Foo.android.tsx`) are for when the implementation is substantially different but the interface is the same: a date picker that is inline on iOS and a dialog on Android, or a module wrapping different native APIs.

My rule of thumb: if more than a few lines of a component are inside platform branches, split it into platform files behind a shared props type. And keep all of these inside design-system or infrastructure code, so feature code is platform-agnostic.

### Q2. How does Metro resolve `.ios.tsx`, `.android.tsx` and `.native.tsx` files?

For a given import, Metro tries the platform extension first (`.ios.tsx` when building for iOS, `.android.tsx` for Android), then `.native.tsx`, then the plain `.tsx`, across all configured source extensions. Each platform's bundle contains only the file it resolved, so the other platform's code is never shipped.

`.native.tsx` exists mostly for libraries that support react-native-web: native platforms resolve `.native.tsx` while the web bundler resolves the plain file or `.web.tsx`. TypeScript knows nothing about this, so you need a fallback file or the `moduleSuffixes` compiler option, and you should type-check each platform configuration in CI so that a type error in the Android file is not hidden by the iOS one.

### Q3. Does `if (Platform.OS === 'ios')` cost anything at runtime or ship iOS code to Android?

Not in production builds. Metro inlines `Platform.OS`, and simple `Platform.select` calls, as constants when it builds a release bundle for one platform. The condition becomes `if (false)` and Metro removes the dead branch, so neither the check nor the other platform's code ships. In development builds the check is evaluated at runtime, which is negligible.

The caveat is that inlining only works for direct, static usage. An `isIOS` flag imported from another file, or a computed key such as `Platform[key]`, is not inlined, so both branches ship. And a large iOS-only dependency imported at the top of a shared file can still be bundled for Android even if the code path is dead, because the import itself is not conditional. That is how Expo's default setup behaves; the Community CLI turns on inline requires, which drop the import when only the dead branch uses it. Put platform-heavy imports in platform files.

### Q4. What is the difference between `useWindowDimensions` and `Dimensions.get`?

`Dimensions.get('window')` reads the current value once; it does not subscribe to changes. `useWindowDimensions()` is a hook that subscribes and re-renders the component when the window's width, height, scale or font scale change: rotation, iPad split view and Stage Manager, Android multi-window and freeform, unfolding a foldable, or a font size change.

So inside components, always use the hook. `Dimensions.get` is fine in event handlers where you need the value at that moment, and `Dimensions.addEventListener('change', ...)` is for non-React code. The classic bug is calling `Dimensions.get('window')` at module scope to build a `StyleSheet`: the value is captured at import time and the layout breaks on rotation. For a specific container's size, prefer `onLayout` over the window size.

### Q5. What is the difference between window and screen dimensions, and which do you use for layout?

The screen is the physical display. The window is the area your app's root view occupies. They differ whenever the app does not own the whole display: iPad split view and Slide Over, Stage Manager, Android multi-window and freeform, desktop-style windows on tablets and Chromebooks, and some foldable postures. Historically Android's window also excluded some system bar areas, but with mandatory edge-to-edge the app draws behind the bars and you handle them with safe-area insets.

Layout always uses the window (or a container's own size). Screen dimensions are only useful for things like deciding the size of a full-screen media capture. Using the screen for layout gives an app that renders a phone layout clipped inside a split-view window.

### Q6. Explain `PixelRatio` and give real uses.

`PixelRatio.get()` is the number of physical pixels per layout point: 2 on most iPads, 3 on recent iPhones, and anywhere from about 1.5 to 3.5 on Android. React Native layout is in points, so the ratio matters whenever you deal with real pixels.

Real uses: requesting images at the right resolution from a CDN with `getPixelSizeForLayoutSize(width)` (a 100-point thumbnail needs 300 pixels on a 3x phone, not the 4,000-pixel original); snapping computed sizes with `roundToNearestPixel` so grid cells and dividers do not get blurry anti-aliased edges; and drawing the thinnest possible line (`StyleSheet.hairlineWidth`, one physical pixel on most phones). `getFontScale()` returns the user's font size multiplier, used to adapt layouts for large text.

### Q7. How do you support users with very large font sizes?

First, do not turn scaling off: it is an accessibility feature that some users depend on, and it is checked in accessibility reviews. `allowFontScaling` defaults to true, and iOS Dynamic Type accessibility sizes can go well beyond 200%; Android 14 added non-linear scaling up to 200%.

Then design for it: no fixed heights on text containers; rows that wrap; `numberOfLines` only where truncation is acceptable; `maxFontSizeMultiplier` on a small set of typography styles where growth would break the layout (tab bar labels, dense tables); and layout switches driven by `fontScale`, such as stacking buttons vertically above 1.4. Put these rules in the `AppText` component and typography tokens, and add screenshot tests at the largest scale for key screens. Many "bugs" reported by users with large text are actually fixed heights in one shared component.

### Q8. Why do custom fonts work on iOS but render the wrong weight on Android?

Because the platforms look fonts up differently. iOS looks `fontFamily` up as a family name inside the installed fonts (or as one face's PostScript name) and then picks the weight and style from the family's faces, so `fontFamily: 'Inter', fontWeight: '700'` finds Inter Bold if it is registered. Android has historically matched `fontFamily` against the asset's file name, and with one file per weight it does not know that `Inter-Bold.ttf` is the bold face of `Inter`. Below weight 700 it uses the regular file. From 700 it looks for `Inter_bold.ttf` and, when that is missing, shows the system font in bold. A single file loaded at runtime with `expo-font` gets a synthesised faux bold instead.

Fixes: use per-weight family names everywhere (`Inter-Regular`, `Inter-Bold`) through typography tokens, so components never set `fontWeight` and `fontFamily` independently; or define an Android XML font family in `res/font` that maps weights to files; or use a variable font with `fontVariationSettings` (React Native 0.88+). Expo's font tooling helps with registration, but the weight mapping is still a design-system decision.

### Q9. How do you lock orientation, and what changed on Android 17?

At app level: `UISupportedInterfaceOrientations` in Info.plist on iOS, `android:screenOrientation` on the Android activity, or `orientation` in Expo's app config. At runtime: `expo-screen-orientation`'s `lockAsync` (for example landscape while a video plays) and `unlockAsync` afterwards.

On Android, for apps targeting Android 17 (API 37), the system ignores orientation locks, `resizeableActivity="false"`, min and max aspect ratios and `setRequestedOrientation()` on displays with a smallest width of 600 dp or more, which covers tablets and most unfolded foldables. Android 16 had a temporary opt-out; Android 17 removed it. Games are exempt via `android:appCategory`, and users can opt an app back into its declared behaviour in aspect-ratio settings, but developers cannot. React Native 0.89 targets SDK 37, so upgrading means your portrait-only app must look right in landscape and at arbitrary sizes on large screens. Phones (under 600 dp) keep the lock.

### Q10. How would you make a phone app work well on tablets and foldables?

I treat it as window-size adaptation, not as "a tablet version".

1. **Breakpoints from the window**: a `useLayoutClass()` hook with compact, medium and expanded classes based on `useWindowDimensions().width`, updated live.
2. **Structural changes**: list-detail side by side in expanded, a navigation rail or side bar instead of bottom tabs, multi-column grids, and a maximum readable width for text and forms so a 1,200-point-wide input does not stretch edge to edge.
3. **Continuity**: when the window changes class (unfolding, split view resize, rotation), keep state and selection; for example, if the user unfolds while viewing a detail screen, show it in the detail pane.
4. **Input**: keyboard and pointer support (hover states with `Pressable`'s hover events, focus outlines with outline props).
5. **Testing**: emulators and simulators for split view, resizable Android emulator, foldable emulator, and screenshot tests per class.

This matters more now because Android 17 forces resizability on large screens for apps targeting it, and Google Play surfaces large-screen quality.

### Q11. What do safe areas look like in landscape, and how do you handle them?

In landscape on a notched or Dynamic Island iPhone, the sensor housing is on the left or right, so that side has a large inset, and the bottom still has a home indicator inset. On Android, cutouts, the status bar and the navigation bar can be on different edges depending on rotation and navigation mode; three-button navigation in landscape often sits on a side edge.

So use all four insets: the library `SafeAreaView` with appropriate `edges`, or `useSafeAreaInsets()` for custom layouts (adding `insets.left` and `insets.right` to horizontal padding of content, not of full-bleed backgrounds). Lists should let backgrounds run edge to edge but keep row content inside the insets. The library's native `SafeAreaView` updates in the same frame as rotation, while hook-based padding re-renders after, which can show a brief jump; that is one reason to prefer the component when you only need padding.

### Q12. How does React Native support right-to-left languages?

React Native mirrors layout when running in RTL: `flexDirection: 'row'` flows right to left, and logical properties (`start`, `end`, `marginStart`, `paddingEnd`, `borderStartWidth`, `borderTopStartRadius`) map to the correct physical side. By default, physical `left` and `right` style props are swapped too (`swapLeftAndRightInRTL`), which can be turned off. Text aligns by direction when `textAlign` is left unset.

What you still own: mirroring directional icons with `scaleX: -1`, not mirroring things that should not flip (media controls, clocks, numbers, phone numbers and code snippets that stay left to right), animations and gestures that assume a direction (swipe-to-delete, carousels), and charts. `I18nManager.allowRTL` and `forceRTL` need a restart: before it, iOS changes nothing and Android only part of the layout. The native side also has to allow RTL: `android:supportsRtl="true"` in the manifest and an RTL localisation declared in the iOS app.

### Q13. A user switches the app language from English to Arabic. How do you apply RTL?

Save the language choice to persistent storage, call `I18nManager.allowRTL(true)` and `I18nManager.forceRTL(true)`, then restart the React Native root: `Updates.reloadAsync()` with expo-updates, or a restart library in bare apps (in development, `DevSettings.reload()`). On the next start, read the stored language before rendering, initialise the i18n library with it, and the layout comes up mirrored.

Without the reload the switch stays incomplete: iOS keeps the old direction, and on Android a new layout can be mirrored while `I18nManager.isRTL`, which is read at startup, still says `false`. (The style `direction: 'rtl'` does flip a subtree live, but `isRTL` does not follow it either.) A senior answer mentions the user experience around that: confirm the switch ("the app will restart"), restore navigation state after restart if possible, and make sure the reload works in release builds, where `DevSettings` is not available.

### Q14. What renders in RTL?

```tsx
<View style={{ flexDirection: 'row', paddingLeft: 24 }}>
  <Text>A</Text>
  <Text>B</Text>
  <View style={{ position: 'absolute', left: 0, width: 8, height: 8, backgroundColor: 'red' }} />
</View>
```

With default settings in an RTL locale: the row lays out from the right, so `A` is at the right edge and `B` to its left. Because `swapLeftAndRightInRTL` is on by default, `paddingLeft: 24` is applied on the right side (so `A` is 24 points from the right edge), and the red square's `left: 0` is applied as `right: 0`, putting it at the right edge.

That is usually what you want, but it surprises people who expect `left` to be physical. Writing `paddingStart` and `start` instead makes the intent explicit and does not depend on the swap setting. If the app disables the swap, only the logical properties flip, and `left` really means left.

### Q15. What is wrong with this code?

```tsx
import { Dimensions, StyleSheet, View } from 'react-native';

const { width } = Dimensions.get('window');
const isTablet = width > 600;

export function Gallery() {
  return <View style={styles.grid}>{/* ... */}</View>;
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: isTablet ? 48 : 16 },
});
```

The width is read once, when the module is imported, and the styles are built from it once. Rotating, entering split view, unfolding a foldable or resizing a window never changes `isTablet` or the padding; a phone rotated to landscape is treated as a tablet forever, and an iPad in split view keeps tablet padding in a narrow window. It also names the concept wrongly: it is not "a tablet", it is "a wide window".

Fix: compute inside the component from `useWindowDimensions()` (or a `useLayoutClass()` hook), with static styles in `StyleSheet.create` and the window-dependent value applied inline or through a memoised style.

### Q16. How do you structure platform differences in a large codebase?

I keep them out of feature code. Three layers:

1. **Design system**: components hide visual platform differences (ripple versus opacity, shadows, fonts, haptics) with `Platform.select` internally. Feature code renders `<Button>` and never asks which platform it is on.
2. **Platform adapters**: anything with a genuinely different implementation (pickers, share sheets, payments, biometrics, background work) is a module with a shared TypeScript interface and `.ios.ts` and `.android.ts` implementations, or a native module with one JS API.
3. **Capabilities, not platforms**: when feature code needs to branch, it asks a capability (`supportsLiveActivities`, `hasHardwareBack`, `layoutClass`) rather than `Platform.OS`, so adding iPad, web or a new OS version changes one place.

Lint rules can ban `Platform.OS` and `Dimensions` imports outside those layers. CI type-checks each platform's resolution and runs tests for both platforms, because platform bugs otherwise surface only in manual QA of the other platform.

### Q17. How do you handle the Android back button and predictive back?

`BackHandler.addEventListener('hardwareBackPress', handler)` registers a handler; returning `true` consumes the event, `false` lets the next handler or the default (navigator back, then leaving the app) run. Handlers run newest first. In a navigation app, register it per screen on focus (for example with `useFocusEffect`) so it is active only while that screen is visible, and remember that while a `Modal` is open, back goes to the modal's `onRequestClose` instead.

Since React Native 0.81, apps targeting Android 16 get predictive back enabled by default: the system can show a preview animation of where back will go. `BackHandler` keeps working for most cases, but custom native back handling that overrides `onBackPressed()` needs migrating to the AndroidX back callbacks. Using a native-stack navigator lets the navigator integrate with the system gesture rather than fighting it.

### Q18. What renders on a 3x iPhone and on a 2.625x Android phone?

```tsx
const size = PixelRatio.getPixelSizeForLayoutSize(100);
const snapped = PixelRatio.roundToNearestPixel(33.4);
```

On the 3x iPhone, `size` is 300 (100 points times 3) and `snapped` is 33.333..., because the nearest physical pixel boundary to 33.4 points is pixel 100, which is 100 / 3 points. On the 2.625x Android phone, `size` is 263 (262.5 rounded) and `snapped` is about 33.524, the point value of pixel 88 (88 / 2.625), which is the closest to 33.4 x 2.625 = 87.675 pixels.

The lesson is that layout values are in points but rendering happens in pixels, and a value that looks round in points is often fractional in pixels. Snapping computed sizes keeps edges crisp and makes grids add up exactly.

### Q19. Your team supports iOS, Android, and now wants iPad and Android tablets with the same codebase. What is your plan and what are the risks?

Plan in phases. First, make the app correct at any window size without new features: replace module-scope `Dimensions` reads, introduce the layout-class hook, set maximum content widths, check safe areas in landscape, and enable all orientations on iPad (multitasking requires handling any size anyway). On Android, targeting API 37 already forces this on large screens. Second, add structural adaptations to the screens that benefit most (inbox, settings, product browsing as list-detail; rail navigation in expanded). Third, add input polish: keyboard shortcuts, pointer hover, focus outlines.

Risks: third-party libraries that assume phone sizes (bottom sheets, carousels, camera screens), navigation state when the layout changes between push and split while the user is mid-flow, performance with more items visible at once (larger list windows, bigger images), and a test matrix that doubles. I mitigate with screenshot tests per layout class, a resizable emulator in CI, and a design-system review for every component at the three classes before screens adopt them.

### Q20. How do you decide between a native-feeling UI per platform and an identical branded UI?

It is a product decision with engineering consequences. Native-feeling means following each platform's conventions: navigation transitions, back behaviour, pickers, action sheets, typography, haptics. It feels right to users and often comes for free from native components (native stack, `Switch`, platform date pickers). An identical branded UI means custom components that look the same everywhere: consistent brand and simpler design and QA, but more work to make them accessible and to avoid feeling foreign on one platform.

Most successful apps mix: branded content and visual identity, native behaviour for system-level interactions (navigation, back, sheets, text selection, keyboard, permissions). In React Native that maps to the design system choosing native-backed primitives for behaviour and custom styling for content. I avoid both extremes: fully custom navigation (which fights predictive back and iOS swipe gestures) and per-platform designs for every screen (which doubles design and QA cost).

## Problem solving

### Problem 1: A responsive product grid

Write a `ProductGrid` that shows 2 columns on compact windows, 3 on medium and 4 on expanded, never makes cards narrower than 150 points (fall back to fewer columns), caps the content width at 1,200 points centred on very wide windows, and updates on rotation and split view.

#### Solution

```tsx
import { FlatList, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ProductCard, type Product } from './ProductCard';

const GAP = 12;
const PADDING = 16;
const MAX_CONTENT = 1200;
const MIN_CARD = 150;

// Defined once: an inline arrow would be a new component type on every render.
const RowGap = () => <View style={{ height: GAP }} />;

function columnsFor(contentWidth: number) {
  const preferred = contentWidth >= 840 ? 4 : contentWidth >= 600 ? 3 : 2;
  // Reduce columns until each card is at least MIN_CARD wide.
  for (let cols = preferred; cols > 1; cols--) {
    const card = (contentWidth - GAP * (cols - 1)) / cols;
    if (card >= MIN_CARD) return cols;
  }
  return 1;
}

export function ProductGrid({ products }: { products: Product[] }) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  const available = width - insets.left - insets.right - PADDING * 2;
  const contentWidth = Math.min(available, MAX_CONTENT);
  const columns = columnsFor(contentWidth);
  const cardWidth = (contentWidth - GAP * (columns - 1)) / columns;

  return (
    <FlatList
      // numColumns cannot change on the fly: a new key remounts the list.
      key={`grid-${columns}`}
      data={products}
      numColumns={columns}
      keyExtractor={(p) => p.id}
      contentContainerStyle={[
        styles.content,
        // Margins, so the content is centred between the insets, not under a cutout.
        { width: contentWidth + PADDING * 2, marginLeft: insets.left, marginRight: insets.right },
      ]}
      style={styles.list}
      columnWrapperStyle={columns > 1 ? { gap: GAP } : undefined}
      ItemSeparatorComponent={RowGap}
      renderItem={({ item }) => (
        <View style={{ width: cardWidth }}>
          <ProductCard product={item} />
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  // Centre the capped content on very wide windows.
  content: { alignSelf: 'center', paddingHorizontal: PADDING, paddingVertical: 16 },
});
```

Points to explain: the window drives the class, the safe-area insets are subtracted so landscape notches do not clip cards, the minimum card width overrides the preferred column count for odd sizes such as a narrow split view, and `numColumns` requires remounting the list (a changing `key`) because `FlatList` does not support changing it on the fly. In a long list, FlashList would be the better choice; see the Lists topic.

### Problem 2: A cross-platform haptics and share adapter

Product wants haptic feedback on key actions and a share button. Design a module API that feature code uses without platform checks, with platform-specific implementations, and that degrades gracefully where a capability is missing.

#### Solution

```typescript
// platform/haptics.types.ts
export type HapticKind = 'selection' | 'success' | 'warning' | 'error' | 'impactLight';
export interface Haptics {
  trigger(kind: HapticKind): void;
}
```

```typescript
// platform/haptics.ts: one implementation using expo-haptics, which maps
// to UIFeedbackGenerator on iOS and the Vibrator and haptic constants on Android.
import * as ExpoHaptics from 'expo-haptics';
import type { Haptics, HapticKind } from './haptics.types';

const run: Record<HapticKind, () => Promise<void>> = {
  selection: () => ExpoHaptics.selectionAsync(),
  success: () => ExpoHaptics.notificationAsync(ExpoHaptics.NotificationFeedbackType.Success),
  warning: () => ExpoHaptics.notificationAsync(ExpoHaptics.NotificationFeedbackType.Warning),
  error: () => ExpoHaptics.notificationAsync(ExpoHaptics.NotificationFeedbackType.Error),
  impactLight: () => ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Light),
};

export const haptics: Haptics = {
  trigger(kind) {
    // Haptics are a nicety: never let a failure surface to the user.
    run[kind]().catch(() => {});
  },
};
```

```tsx
// platform/share.ts: the core Share API already wraps the native share sheet
// (UIActivityViewController on iOS, an ACTION_SEND chooser on Android).
import { Platform, Share } from 'react-native';

export async function shareLink(url: string, title: string): Promise<'shared' | 'dismissed'> {
  const result = await Share.share(
    // iOS uses url separately; Android only shares the message text.
    Platform.OS === 'ios' ? { url, title } : { message: `${title}\n${url}`, title },
    { dialogTitle: title }, // Android chooser title
  );
  // Android always reports sharedAction, so 'dismissed' is only ever seen on iOS.
  return result.action === Share.sharedAction ? 'shared' : 'dismissed';
}
```

```tsx
// Feature code: no platform checks at all.
import { haptics } from '@/platform/haptics';
import { shareLink } from '@/platform/share';

async function onSharePress(product: Product) {
  haptics.trigger('selection');
  try {
    const outcome = await shareLink(product.url, product.name);
    // On Android this means "the sheet was opened", not "the link was sent".
    if (outcome === 'shared') analytics.track('product_shared', { id: product.id });
  } catch (error) {
    analytics.track('product_share_failed', { id: product.id, reason: String(error) });
  }
}
```

The design points: an interface owned by the app, not by a library, so the implementation can change (a different haptics library, a native module) without touching features; platform differences (Android's `Share` ignoring `url`) live in one place; and failures in non-essential capabilities such as haptics are swallowed rather than shown. If the two platforms needed completely different code, `haptics.ios.ts` and `haptics.android.ts` would implement the same interface.

### Problem 3: Audit a screen for device and platform bugs

Review this screen and list every bug that will show up on some device, platform or setting. Then fix it.

```tsx
const { width, height } = Dimensions.get('window');

export function OnboardingScreen() {
  return (
    <View style={{ width, height, paddingTop: 44 }}>
      <Image source={require('./hero.png')} style={{ width, height: 300 }} />
      <Text style={{ fontFamily: 'Inter', fontWeight: 'bold', fontSize: 28, height: 34 }}>
        Welcome
      </Text>
      <View style={{ position: 'absolute', bottom: 20, left: 20, flexDirection: 'row' }}>
        <Image source={require('./arrow-right.png')} />
        <Text>Next</Text>
      </View>
    </View>
  );
}
```

#### Solution

Bugs:

1. Module-scope `Dimensions.get`: wrong after rotation, split view, unfolding.
2. Fixed `width` and `height` on the root instead of `flex: 1`; on Android edge-to-edge and iPad windows the numbers do not match the real root size.
3. `paddingTop: 44` hard-codes an iPhone notch height: wrong on Dynamic Island devices, Android status bars and iPad.
4. Fixed `height: 34` on a 28-point title clips it at large font sizes.
5. `fontFamily: 'Inter', fontWeight: 'bold'` falls back to the bold system font on Android with per-weight font files.
6. `bottom: 20` places the button under the home indicator or Android navigation bar.
7. The right-pointing arrow does not mirror in RTL. `left: 20` is swapped to the right by default (`swapLeftAndRightInRTL`), but `start` or `end` says so explicitly and does not depend on that setting.
8. The "Next" control is not pressable and has no role or label.
9. The hero image's height is fixed regardless of width, so it distorts or crops badly on tablets.

```tsx
import { I18nManager, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export function OnboardingScreen({ onNext }: { onNext: () => void }) {
  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
      <Image source={require('./hero.png')} style={styles.hero} resizeMode="cover" />
      <Text style={styles.title} maxFontSizeMultiplier={1.6}>
        Welcome
      </Text>
      <View style={styles.footer}>
        <Pressable onPress={onNext} role="button" aria-label="Next" hitSlop={8} style={styles.next}>
          <Text style={styles.nextLabel}>Next</Text>
          <Image
            source={require('./arrow-right.png')}
            style={[styles.arrow, I18nManager.isRTL && styles.mirrored]}
          />
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'white' },
  // A bundled image brings its own width and height: clear the height, or aspectRatio has no effect on it.
  hero: { width: '100%', height: undefined, aspectRatio: 4 / 3, maxHeight: 420 }, // scales with the window
  title: { fontFamily: 'Inter-Bold', fontSize: 28, marginTop: 24, marginHorizontal: 20 },
  footer: { flex: 1, justifyContent: 'flex-end', alignItems: 'flex-end', padding: 20 },
  next: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 },
  nextLabel: { fontFamily: 'Inter-SemiBold', fontSize: 17 },
  arrow: { width: 20, height: 20 },
  mirrored: { transform: [{ scaleX: -1 }] },
});
```

The fixed version has no device-specific numbers, lets text grow, places the button with Flexbox inside safe areas (and `alignItems: 'flex-end'` flips to the left in RTL automatically), and works at any window size.

## Recap

- `Platform.OS`, `Platform.select` (`ios`, `android`, `native`, `default`) and `Platform.Version` (string on iOS, API number on Android). Metro inlines simple checks in release bundles, so dead branches are removed.
- Platform files resolve `.ios`/`.android`, then `.native`, then the plain file. Add a shared types file and a fallback (or `moduleSuffixes`) for TypeScript.
- Use the **window**, not the screen or the device type. `useWindowDimensions()` re-renders on rotation, split view and folding; module-scope `Dimensions.get` is a bug.
- `PixelRatio`: `getPixelSizeForLayoutSize` for CDN image sizes, `roundToNearestPixel` for crisp edges, `getFontScale` for large text.
- Respect font scaling (Dynamic Type, Android 14 non-linear up to 200%); cap with `maxFontSizeMultiplier` per style, never globally.
- Custom fonts: iOS uses names inside the font file (family or PostScript), Android file names; map weights through tokens or XML font families. Variable fonts via `fontVariationSettings` since 0.88.
- Android 17 (API 37, React Native 0.89's target) ignores orientation and resizability limits on displays of 600 dp and wider, with no developer opt-out.
- Breakpoints from window width (compact under 600, medium to 839, expanded 840+) drive structure: list-detail, rail navigation, max content width.
- RTL mirrors `row` layouts and logical props; physical `left`/`right` swap by default; mirror directional icons; `forceRTL` needs a restart.
