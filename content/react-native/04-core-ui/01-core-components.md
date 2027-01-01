---
title: Core Components
summary: What View, Text, Image, TextInput, Pressable, ScrollView, Modal, StatusBar, ActivityIndicator and Switch become on iOS and Android, the text rule, touch handling with Pressable, safe areas after SafeAreaView's deprecation, and the deprecated components to stop using.
level: core
tags: [react-native, core-components, view, text, pressable, scrollview, modal, safe-area, statusbar]
checked: 2026-12-23
---

## Overview

React Native ships a small set of **core components**: `View`, `Text`, `Image`, `TextInput`, `ScrollView`, `Pressable`, `Modal`, `Switch`, `ActivityIndicator`, `StatusBar`, `RefreshControl`, plus the list components (`FlatList`, `SectionList`, `VirtualizedList`). Each one is a thin JavaScript wrapper over a real platform view. When you write `<View>` you get a `UIView` subclass on iOS and an Android `ViewGroup` subclass on Android. Nothing is drawn by React Native itself.

Everything else you use, your own `Button`, `Card` or `Avatar`, is a **composite component** built out of these. So knowing what each core component does natively, what it cannot do, and where its sharp edges are is the foundation for every UI question that follows.

Interviewers use this topic to check fundamentals quickly: why does a string outside `<Text>` fail, why is `Pressable` preferred over `TouchableOpacity`, why does a long `ScrollView` use so much memory, how do you handle the notch and the home indicator now that `SafeAreaView` is deprecated, how does a `Modal` interact with the Android back button, and why does the status bar colour no longer change on Android 15. A senior answer adds the native mapping, the version in which things changed, and what you would standardise across a team.

This topic covers the components themselves. Flexbox and styling are in the Styling and Flexbox Layout topic, `Platform`, dimensions and RTL in the Platform-Specific Code and Responsive Design topic, lists in the Lists topic, `TextInput` in depth in the Forms, Text Input and Keyboard topic, and `Image` in depth in the Images, Media and Assets topic.

> [!NOTE]
> **Coming from Flutter or iOS:** core components are closest to UIKit, not to Flutter. A `View` really is a native view object, like a `UIView`, and the platform renders it. Flutter widgets are configuration that Flutter paints itself with Impeller. SwiftUI sits in between: you describe views, and SwiftUI decides what platform objects (if any) back them. In React Native, your component tree describes native views, and Fabric creates, updates and deletes them for you.

## How it works under the hood

### Host components and composite components

React distinguishes two kinds of components:

- **Host components** are the leaves that the renderer knows how to create: in React Native, the native-backed primitives such as `View`, `Text` and `Image` (internally named `RCTView`, `RCTText`, `RCTImageView` and so on).
- **Composite components** are your functions. They return other elements and never produce a native view themselves.

When React renders, composite components run and return elements; host components become nodes in Fabric's C++ **shadow tree**, which Yoga lays out; then the mount phase creates or updates the matching native views on the main thread. The full pipeline is in the How React Native Works and Fabric Renderer and Yoga topics. Here, what matters is which native view each host component becomes.

| Core component | iOS (Fabric) | Android (Fabric) | Notes |
| --- | --- | --- | --- |
| `View` | `RCTViewComponentView` (a `UIView`) | `ReactViewGroup` (a `ViewGroup`) | May be flattened away entirely |
| `Text` | `RCTParagraphComponentView`, drawn from an attributed string | `ReactTextView`, drawn from a `Spannable` | Nested `Text` becomes spans, not views |
| `Image` | `RCTImageComponentView` with RN's image loader | `ReactImageView` backed by Fresco | Remote images need explicit size |
| `TextInput` | `UITextField` (single line) or `UITextView` (multiline) | `ReactEditText`, an `EditText` | Text state lives natively |
| `ScrollView` | `UIScrollView` | `ReactScrollView` or `ReactHorizontalScrollView` | Renders every child, no virtualisation |
| `Switch` | `UISwitch` | A Material switch | Fully native control |
| `ActivityIndicator` | `UIActivityIndicatorView` | A `ProgressBar` | Numeric `size` only works on Android |
| `Modal` | A presented `UIViewController` | A `Dialog` with its own window | A separate native root |
| `Pressable` | No native view of its own | No native view of its own | A `View` plus a JS state machine |

### View flattening

Fabric does not create a native view for every `View` you write. A `View` that only affects layout (no background, border, transform, opacity, event handler, accessibility or `nativeID`) is **flattened**: Yoga still uses it to position its children, but the mount phase skips it and places the children directly into the nearest non-flattened ancestor. A typical screen with deep wrapper Views ends up with a much shallower native hierarchy.

You can opt out with `collapsable={false}`, which you need when native code must find that exact view (for example a native module that measures it or attaches a gesture to it).

> [!NOTE]
> **Coming from Flutter or iOS:** flattening is the same idea as SwiftUI not creating platform views for layout-only containers, or Flutter's `Padding` and `Align` existing only as render objects, never as separate layers. The difference is that React Native decides per view at mount time, so adding a `backgroundColor` to a wrapper silently turns it back into a real native view.

### The text rule

React Native has one rule that surprises everyone coming from the web: **every string must be rendered inside a `<Text>`**. A string or number that appears as a child of a `View` gives the error `Text strings must be rendered within a <Text> component`. In current versions a development build reports it with `console.error` (LogBox) and the text is simply not drawn, in development or in release; older React Native versions threw and crashed the screen, and component tests still throw.

The reason is structural. A native `UIView` or `ViewGroup` has no concept of raw text. Text must be laid out by the platform's text engine (TextKit on iOS, `StaticLayout` on Android). So React Native only creates a **raw text** node when its host context says it is inside a `Text`. The `Text` component tells the renderer "you are now inside text"; outside that, a string has nowhere to go, so the renderer reports the error and no native view is created for it.

Inside a `Text`, nesting works differently from everything else:

- A nested `<Text>` does **not** create a native view. The outer `Text` builds one attributed string (`NSAttributedString` on iOS, `Spannable` on Android), and inner `Text` elements become styled ranges of it. That is why you can bold one word inline.
- Styles **inherit** down a `Text` subtree (`color`, `fontSize`, `fontFamily`, `fontWeight`, `lineHeight` and so on). Styles never inherit from a `View` to a `Text`. There is no CSS cascade.
- Yoga cannot measure text, so a `Text` node is a Yoga **leaf with a measure function**: Yoga asks the native text layout "how big are you if you get this width?" and caches the answer.
- You can nest a `View` inside a `Text` (an inline view, for example an icon in a sentence). Give it an explicit size; it is positioned as an inline attachment, so keep it simple.

```mermaid
flowchart TD
  A["Text: outer paragraph"] --> B["raw text: Hello "]
  A --> C["Text: bold span"]
  C --> D["raw text: world"]
  A --> E["raw text: !"]
  A --> F["One native paragraph view"]
  F --> G["Attributed string with three ranges"]
```

### Touch handling: Pressable and the Pressability state machine

React Native's touchables are not native buttons. `Pressable` renders a `View`, and a JavaScript state machine called **Pressability** listens to that view's touch events and decides when to call `onPressIn`, `onPress`, `onLongPress` and `onPressOut`:

```mermaid
stateDiagram-v2
  [*] --> NotResponder
  NotResponder --> PressedIn: touch starts inside hit area
  PressedIn --> LongPressed: held past delayLongPress
  PressedIn --> NotResponder: released inside, onPress fires
  PressedIn --> PressedOut: finger leaves retention area
  PressedOut --> PressedIn: finger moves back
  PressedOut --> NotResponder: released outside, no onPress
  LongPressed --> NotResponder: released after onLongPress
```

Key behaviour:

- `hitSlop` enlarges the area where a touch can **start**, without changing layout. Use it to reach the 44 by 44 point (iOS) or 48 by 48 dp (Android) minimum touch target on small icons.
- `pressRetentionOffset` enlarges the area the finger can move within **while pressed** before the press is cancelled.
- `delayLongPress` defaults to 500 ms. If `onLongPress` fires, `onPress` does not.
- `style` and `children` can be functions of `{ pressed }`, which is how you give press feedback without extra state.
- `android_ripple` draws the native Material ripple. The platform animates it, but `Pressable` starts it from JavaScript when `onPressIn` runs.

Because the state machine runs in JavaScript, a JS thread that is busy for 300 ms delays `onPress` and press feedback by 300 ms. That includes the start of the Android ripple, because JavaScript tells the native view that it is pressed; once started, the ripple animates natively. For gestures that must track the finger at frame rate (swipes, drags, pinches), use React Native Gesture Handler, which recognises gestures natively; that is covered in the Gesture Handler topic.

The older `TouchableOpacity`, `TouchableHighlight` and `TouchableWithoutFeedback` are built on the same Pressability machinery with a baked-in animation. They are not formally deprecated, but the documentation tells you to use `Pressable` for "a more extensive and future-proof way to handle touch-based input". New code should use `Pressable` (or your design system's button built on it).

Since React Native 0.88, events are dispatched with W3C-style capture and bubble phases by default (`EventTarget` semantics). Most app code does not notice, but it matters if you nest pressables or stop propagation; details are in the Fabric Renderer and Yoga topic.

### ScrollView renders everything

`ScrollView` lays out and mounts **every child**, visible or not. It is the right tool for a screen of bounded content (a settings page, a form, a profile with a few sections). It is the wrong tool for anything that grows with data: 500 rows in a `ScrollView` means 500 rows of native views, all images decoded, all text laid out. Use `FlatList` or FlashList, which virtualise (covered in the Lists topic).

Two props confuse newcomers:

- `style` sizes the scroll view itself (the viewport). `contentContainerStyle` styles the inner content view. To centre content that might be shorter than the screen, use `contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}`, not `flex: 1` (which would stop the content from growing past the viewport).
- `keyboardShouldPersistTaps` decides what a tap does while the keyboard is open: `'never'` (default) dismisses the keyboard and swallows the tap, `'handled'` lets children that handle the tap receive it, `'always'` never dismisses. Forms almost always want `'handled'`.

### Modal is a separate native root

`Modal` does not render inside your view hierarchy. On iOS it presents a new view controller; on Android it opens a `Dialog` with its own window. React keeps the content in the same React tree (context, state and props flow in as usual), but natively it is a different root. Consequences:

- `onRequestClose` is required on Android, where it is called for the back button (and while a modal is open, `BackHandler` listeners are not called). On iOS it is called when the user swipes down a `pageSheet` or `formSheet`; the swipe dismisses the sheet only if `allowSwipeDismissal` is `true` (default `false`).
- Providers that rely on native views at the root, such as `GestureHandlerRootView` on Android or a safe-area provider, may need to be repeated inside the modal.
- Stacking two React Native `Modal`s at once is fragile on iOS, because UIKit presents one controller from another; the second can fail to appear while the first is still visible or dismissing.
- `presentationStyle` (iOS) chooses `fullScreen`, `pageSheet`, `formSheet` or `overFullScreen`; `transparent` switches to `overFullScreen` so you can draw your own backdrop. `backdropColor` sets the container colour when the modal is not transparent.
- On Android, `statusBarTranslucent` and `navigationBarTranslucent` let the modal draw under the system bars, which you want for a full-bleed sheet in an edge-to-edge app.

For whole screens presented modally, prefer your navigator's modal presentation (native stack `presentation: 'modal'` or `'formSheet'`), which integrates with navigation state, deep links and the back stack. Use `Modal` for local overlays: a confirmation dialog, a picker, a small sheet.

### Safe areas after SafeAreaView

The built-in `SafeAreaView` was **deprecated in React Native 0.81**. It was iOS-only, it ignored any padding you set on it, and it was not compatible with Android's edge-to-edge rendering, which became mandatory for apps targeting Android 16 (API 36). The replacement is the community library **react-native-safe-area-context**:

- `SafeAreaProvider` at the root measures the insets natively and provides them through context.
- `SafeAreaView` from the library is a native view that applies insets as padding (or margin with `mode="margin"`), works on both platforms, and lets you choose `edges` (`['top']`, `['bottom']`, and so on). Your own padding is added on top.
- `useSafeAreaInsets()` returns `{ top, right, bottom, left }` for custom layouts, for example padding a floating button above the home indicator.

The library's native `SafeAreaView` applies insets without a round trip through JavaScript, so it updates in the same frame as a rotation. The hook re-renders your component with new numbers, which can lag a frame behind on rotation. Prefer the component for simple padding and the hook for computed layouts. Expo includes the library, and React Navigation already wraps screens and headers with it, so inside a navigator with a header you usually only need the bottom inset.

### StatusBar is a stack

`<StatusBar>` does not render a view. Each mounted instance pushes its props onto a stack, and the top entry wins; unmounting pops it. That lets nested screens set their own style. The static API (`StatusBar.setBarStyle`, `pushStackEntry`, `popStackEntry`) works without rendering anything, but mixing both for the same prop is unreliable: the component overwrites static calls on its next render.

Edge-to-edge changed what you can do on Android. Since Android 15 (API 35), `backgroundColor` and `translucent` have **no effect** when the app is edge-to-edge, and React Native 0.87 removed both props: the status bar is always transparent and your content draws behind it. You colour that area by drawing your own content (a header with `paddingTop: insets.top`), and you control only the icon colour with `barStyle` (`'light-content'` or `'dark-content'`). On iOS, the Info.plist key `UIViewControllerBasedStatusBarAppearance` decides whether the component works, and the rule flipped with React Native 0.88.1. Before that it had to be `NO`. Now use `YES` (also the default when the key is missing): UIKit asks the root view controller, and React Native's own one returns your style, so a custom root view controller must return React Native's status bar values too. `NO` still selects the old app-level status bar API, which does nothing on iOS 27 in an app built with the iOS 27 SDK. A wrong value is the usual reason `barStyle` is ignored.

In a navigation app, set the status bar per screen when the screen gains focus (for example with `useFocusEffect`), not on mount, because stack screens stay mounted underneath each other. On iOS that is no longer enough since React Native 0.88.1: inside a navigator UIKit asks the screens of react-native-screens, and version 4.31 answers without looking at `StatusBar` (an open issue). Set the native stack's own screen option `statusBarStyle` (`'light'` or `'dark'`) on every screen as well; it works on both platforms.

### The smaller controls

- `ActivityIndicator`: native spinner. `size` is `'small'` or `'large'`; a number works only on Android. Pass `color` from your theme.
- `Switch`: native toggle, controlled with `value` and `onValueChange`. Colours via `trackColor` and `thumbColor` (and `ios_backgroundColor`).
- `RefreshControl`: the native pull-to-refresh control, passed to the `refreshControl` prop of a `ScrollView` or list, with `refreshing` and `onRefresh`.
- `Alert.alert`: a native alert dialog, not a component. `Alert.prompt` is iOS-only.

### Deprecated and removed components

| Component | Status | Use instead |
| --- | --- | --- |
| `SafeAreaView` | Deprecated in 0.81, warns in DevTools | `react-native-safe-area-context` |
| `ImageBackground` | Deprecated in 0.87 | A `View` with an absolutely positioned `Image`, or `backgroundImage` gradients |
| `InputAccessoryView` | Deprecated in 0.88 | `react-native-keyboard-controller` |
| `DrawerLayoutAndroid` | Deprecated in 0.87 | `react-native-drawer-layout`, or React Navigation's drawer |
| `TouchableOpacity` and friends | Not deprecated, docs recommend `Pressable` | `Pressable` |
| `Picker`, `AsyncStorage`, `WebView`, `Slider`, `DatePickerIOS` and others | Removed from core years ago ("lean core") | Community packages such as `@react-native-picker/picker`, `react-native-webview` |

> [!SENIOR]
> A senior engineer treats core components as raw materials, not as the app's UI kit. The team wraps them once in a design system (`AppText`, `Button`, `Screen`, `Sheet`) that bakes in typography, font scaling limits, accessibility roles, safe areas and press feedback. Then a deprecation like `SafeAreaView` in 0.81 is a one-file change instead of a 200-file migration, and a lint rule (`no-restricted-imports`) stops people importing the raw `Text` or deprecated components directly.

## Code examples

### A screen shell with safe areas and a per-screen status bar

```tsx
// Screen.tsx: every screen in the app renders inside this.
import { type ReactNode, useCallback, useLayoutEffect } from 'react';
import { ScrollView, StatusBar, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { useTheme } from './theme';

type ScreenProps = {
  children: ReactNode;
  scroll?: boolean;
  // Screens with a navigator header only need the bottom edge.
  edges?: readonly Edge[];
  statusBar?: 'light-content' | 'dark-content';
};

export function Screen({
  children,
  scroll = false,
  edges = ['bottom'],
  statusBar,
}: ScreenProps) {
  const theme = useTheme();
  const navigation = useNavigation();
  const barStyle = statusBar ?? (theme.dark ? 'light-content' : 'dark-content');

  // Set the bar style when this screen gains focus, and restore on blur.
  // Stack screens stay mounted, so mount and unmount are the wrong moments.
  useFocusEffect(
    useCallback(() => {
      const entry = StatusBar.pushStackEntry({ barStyle, animated: true });
      return () => StatusBar.popStackEntry(entry);
    }, [barStyle]),
  );

  // iOS: a native stack ignores StatusBar and follows its own screen option.
  useLayoutEffect(() => {
    navigation.setOptions({ statusBarStyle: barStyle === 'light-content' ? 'light' : 'dark' });
  }, [navigation, barStyle]);

  const content = scroll ? (
    <ScrollView
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled" // taps on buttons work while typing
      contentInsetAdjustmentBehavior="never" // we handle insets ourselves
    >
      {children}
    </ScrollView>
  ) : (
    <View style={styles.fill}>{children}</View>
  );

  return (
    <SafeAreaView
      edges={edges}
      style={[styles.fill, { backgroundColor: theme.colors.background }]}
    >
      {content}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // flexGrow, not flex: short content fills the screen, long content scrolls.
  scrollContent: { flexGrow: 1, padding: 16, gap: 12 },
});
```

```tsx
// App.tsx: the provider goes once at the root (Expo Router adds it for you).
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';

export default function App() {
  return (
    // Without initialMetrics nothing renders until the insets are measured.
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <RootNavigator />
    </SafeAreaProvider>
  );
}
```

### A design-system button on Pressable

```tsx
// Button.tsx
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from './theme';

type ButtonProps = {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  loading?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
};

export function Button({
  title,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  accessibilityHint,
}: ButtonProps) {
  const { colors } = useTheme();
  const isDisabled = disabled || loading;
  const background = variant === 'primary' ? colors.primary : colors.surface;
  const foreground = variant === 'primary' ? colors.onPrimary : colors.text;

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      hitSlop={8} // larger touch target without changing layout
      role="button"
      aria-label={title}
      aria-disabled={isDisabled}
      aria-busy={loading}
      accessibilityHint={accessibilityHint}
      // Native Material ripple on Android, started when JS handles the press.
      android_ripple={{ color: colors.ripple, foreground: true }}
      style={({ pressed }) => [
        styles.base,
        { backgroundColor: background },
        // iOS has no ripple, so fade on press instead.
        Platform.OS === 'ios' && pressed && styles.pressed,
        isDisabled && styles.disabled,
      ]}
    >
      <View style={styles.row}>
        {loading ? <ActivityIndicator color={foreground} /> : null}
        <Text style={[styles.label, { color: foreground }]} numberOfLines={1}>
          {title}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: 48, // meets both platforms' minimum touch target
    paddingHorizontal: 20,
    borderRadius: 12,
    justifyContent: 'center',
    overflow: 'hidden', // keeps the Android ripple inside the rounded corners
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  label: { fontSize: 16, fontWeight: '600' },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.5 },
});
```

### Text: nesting, truncation and font scaling

```tsx
import { Linking, Text, StyleSheet } from 'react-native';

export function TermsLine() {
  return (
    // One native paragraph; the nested Text elements become styled ranges.
    <Text style={styles.body} maxFontSizeMultiplier={1.6}>
      By continuing you accept our{' '}
      <Text
        style={styles.link}
        role="link"
        onPress={() => Linking.openURL('https://example.com/terms')}
      >
        terms
      </Text>
      {' '}and{' '}
      <Text style={styles.bold}>privacy policy</Text>.
    </Text>
  );
}

export function Title({ children }: { children: string }) {
  return (
    <Text
      style={styles.title}
      numberOfLines={2}
      ellipsizeMode="tail"
      // Honour Dynamic Type and Android font scale, but cap it so the
      // header cannot grow past its container.
      maxFontSizeMultiplier={1.4}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 14, lineHeight: 20, color: '#3a3a3c' },
  link: { color: '#0a66c2', textDecorationLine: 'underline' }, // inherits fontSize
  bold: { fontWeight: '700' },
  title: { fontSize: 22, fontWeight: '700' },
});
```

### A confirmation modal that handles back and safe areas

```tsx
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from './Button';

type ConfirmSheetProps = {
  visible: boolean;
  title: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmSheet({ visible, title, message, onConfirm, onCancel }: ConfirmSheetProps) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent // we draw our own dimmed backdrop
      animationType="fade"
      statusBarTranslucent // Android: draw under the status bar
      navigationBarTranslucent // Android: and under the navigation bar
      onRequestClose={onCancel} // Android back button and iOS sheet swipe
    >
      {/* Tapping the backdrop cancels. */}
      <Pressable style={styles.backdrop} onPress={onCancel} aria-label="Dismiss" />
      <View
        style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]}
        role="alert"
      >
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.message}>{message}</Text>
        <Button title="Confirm" onPress={onConfirm} />
        <Button title="Cancel" variant="secondary" onPress={onCancel} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: 12,
    padding: 16,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    backgroundColor: 'white',
  },
  title: { fontSize: 18, fontWeight: '700' },
  message: { fontSize: 15, color: '#555' },
});
```

The insets hook works inside the modal here because the modal's React content is still under the root `SafeAreaProvider` in the React tree. If you put a library `SafeAreaView` inside a modal and it reports zero insets, add a `SafeAreaProvider` inside the modal so it measures its own native root.

## Pitfalls and interview traps

> [!TRAP]
> **`{count && <Badge />}` is an error when `count` is 0.** `0 && x` evaluates to `0`, React renders the number `0`, and a number outside `<Text>` gives "Text strings must be rendered within a `<Text>` component". On the web this shows a stray "0"; in React Native 0.89 it logs that error in development and draws nothing, while older versions crashed and component tests still throw. Use `{count > 0 && ...}` or `{count ? <Badge /> : null}`. An empty string is skipped by React and gives no error, which makes the bug look random.

> [!TRAP]
> **"Styles cascade like CSS."** They do not. A `color` on a `View` does nothing for the `Text` inside it. Inheritance only happens inside a `Text` subtree, from outer `Text` to nested `Text`. Typography belongs on a shared `AppText` component, not on containers.

> [!TRAP]
> **Using `ScrollView` for a feed.** It mounts every child. With a few hundred items you pay for every row's native views and decoded images up front, which shows up as slow first render and memory warnings. Bounded content goes in a `ScrollView`; data goes in a virtualised list.

> [!TRAP]
> **`flex: 1` on `contentContainerStyle`.** It pins the content to the viewport height, so long content stops scrolling or gets clipped. Use `flexGrow: 1` to fill short content and still allow growth.

> [!WARNING]
> **Forgetting `onRequestClose` on Android.** Without it the hardware back button does nothing while the modal is visible, because the modal's window consumes the event and `BackHandler` is not called. Users get stuck. The docs mark it as required on Android for that reason, but the TypeScript type is optional, so the compiler will not remind you.

> [!TRAP]
> **Setting `StatusBar backgroundColor` and wondering why it is ignored.** Since Android 15 (API 35), edge-to-edge is enforced for apps targeting it, and for apps targeting Android 16 there is no opt-out. `backgroundColor` and `translucent` had no effect there, and React Native 0.87 removed them. Paint the area behind the status bar with your own header and use `barStyle` for icon colour.

> [!TRAP]
> **Keeping the core `SafeAreaView`.** It is deprecated since 0.81, iOS-only, ignores your padding, and does nothing for Android edge-to-edge, so content slides under the Android status and navigation bars. Use `react-native-safe-area-context`.

> [!WARNING]
> **Expecting `onPress` to fire instantly while the JS thread is busy.** Pressability runs in JavaScript. A heavy render or a synchronous loop delays press feedback and the handler. If buttons "feel laggy", profile the JS thread before blaming the touchable.

## Interview questions

### Q1. What happens when you render `<View>` in React Native? Is it like a `div`?

It looks like a `div` but it is a native view. `View` is a host component: when React commits, Fabric creates a node in its C++ shadow tree, Yoga computes its frame, and the mount phase creates or updates a real `UIView` subclass on iOS (`RCTViewComponentView`) or a `ViewGroup` on Android (`ReactViewGroup`) on the main thread. Its style props map to native layer properties: background colour, border, corner radius, opacity, transforms.

Two differences from a `div` matter in interviews. First, every `View` is a Flexbox container with React Native's defaults (column direction, no shrinking by default). Second, not every `View` becomes a native view: Fabric flattens layout-only Views, so a wrapper with only padding never reaches UIKit or the Android view system. Add a background colour or an event handler and it becomes real again. `collapsable={false}` forces a native view when native code needs to find it.

### Q2. Why must every string be inside `<Text>`? What exactly reports the error?

Because native container views have no way to display raw text. Text must be laid out by the platform's text system, which React Native exposes only through `Text`. The renderer creates a raw text node only when its host context says "we are inside a `Text`"; anywhere else, when React asks the renderer to create a text instance, the development renderer reports "Text strings must be rendered within a `<Text>` component". In 0.89 that is a `console.error`, not an exception, and the text is not drawn; a release build drops it silently. Older versions threw, which is why many people remember it as a crash.

The common real-world causes are not literal strings but values: a number from `count && <X />` when count is 0, a stray space or semicolon in JSX after a refactor, or a translation function that returns a string used as a child of a `View`. Empty strings are skipped by React, so they give no error, which is why the bug appears only for some data. The fix is to render conditionals with explicit booleans or ternaries and to wrap all text in a shared `AppText` component.

### Q3. How does nested `Text` work, and how is it different from nested `View`?

A nested `Text` is not a separate view. The outermost `Text` produces one native paragraph view, and its children, both raw strings and nested `Text` elements, are flattened into a single attributed string: `NSAttributedString` on iOS, `Spannable` on Android. Each nested `Text` becomes a styled range, so you can bold one word or make one word tappable, and line wrapping flows across the ranges like inline HTML.

Styles inherit inside that subtree: a nested `Text` takes the outer `fontSize`, `color` and `fontFamily` unless it overrides them. Nested `View`s are the opposite: each is its own Flexbox box with no inheritance at all, and they are laid out by Yoga, not by the text engine. Yoga treats a `Text` as a leaf with a measure function that asks the native text layout for its size at a given width.

> [!NOTE]
> **Coming from Flutter or iOS:** nested `Text` is Flutter's `Text.rich` with `TextSpan` children, or SwiftUI's `Text` concatenation and `AttributedString`. The inheritance inside the subtree is like `DefaultTextStyle` in Flutter, but limited to the `Text` tree.

### Q4. `Pressable` or `TouchableOpacity`? Why?

`Pressable` for new code. Both are built on the same Pressability state machine, but `TouchableOpacity` hard-codes one kind of feedback (an opacity animation) and wraps its child in an animated view. `Pressable` gives you the press state as data: `style` and `children` can be functions of `{ pressed }`, so feedback is whatever your design system says. It also adds `android_ripple` for the native Material ripple, hover events for pointer devices, `unstable_pressDelay`, and consistent `hitSlop` and `pressRetentionOffset`.

The documentation does not formally deprecate the `Touchable*` components; it recommends `Pressable` as the future-proof API. In an existing codebase I would not churn every touchable at once: I would build the shared `Button` on `Pressable`, lint new imports of `Touchable*`, and migrate as screens are touched.

### Q5. What is the difference between `hitSlop` and `pressRetentionOffset`?

`hitSlop` extends the area in which a touch can **begin** a press, outside the view's bounds, without changing layout. It is how a 24-point icon gets a 44-point touch target. `pressRetentionOffset` extends the area in which an **already pressed** touch stays pressed as the finger drifts. If the finger leaves that area, the press moves to "pressed out" and releasing does not fire `onPress`; moving back in re-activates it.

On the New Architecture, hit slop also works outside the parent's bounds, unless an ancestor has `overflow: 'hidden'` (the docs still say that it never extends past the parent). What limits it in a tight row is the neighbours: where two hit areas overlap, the later sibling gets the touch, so an icon there can still be hard to hit. The fix is real padding, and design-system components should own these values rather than every screen choosing its own.

### Q6. Walk me through what happens between a finger touching a `Pressable` and `onPress` running.

The native view receives the touch on the main thread. React Native's touch handling turns it into a pointer or touch event and dispatches it to the JavaScript thread, where Pressability (a state machine in JS) moves from "not responder" to "pressed in", calls `onPressIn` and sets `pressed` to true, which re-renders the style. If the finger is held past `delayLongPress` (500 ms by default), it calls `onLongPress`. On release inside the retention area it calls `onPress`, unless `onLongPress` already fired, and `onPressOut`. Do not depend on the order of those two: `onPressOut` is held back so that a press lasts at least 130 ms, so on a quick tap it runs after `onPress`.

Because those steps happen in JavaScript, a blocked JS thread delays both the visual feedback and the handler. That is why a list that re-renders heavily on scroll can make buttons feel unresponsive, and `android_ripple` does not escape it, because JavaScript starts the ripple even though the platform animates it. When a press must feel immediate under load, keep the JS thread free or move the feedback to the UI thread with Reanimated and Gesture Handler. Since 0.88 the events use W3C capture and bubble dispatch, which matters when pressables are nested.

### Q7. When would you use `ScrollView` and when a list component?

`ScrollView` when the content is bounded and known: a settings screen, a form, a product detail page with a fixed number of sections. It is simple, supports any children, and handles keyboard taps and sticky headers well.

A virtualised list (`FlatList`, `SectionList`, or FlashList) whenever the number of items depends on data. `ScrollView` creates every child up front: with 1,000 messages you get 1,000 rows of native views, laid-out text and decoded images, which costs startup time and memory. Lists create only what is near the viewport and recycle or unmount the rest. The rule I use in review: if the children come from `array.map`, it should probably be a list. Nesting a vertical list inside a vertical `ScrollView` is also a warning sign, because the list then renders all its items and virtualisation is lost.

### Q8. What is the difference between `style` and `contentContainerStyle` on a `ScrollView`?

`style` applies to the scroll view itself: the viewport that has a fixed size on screen and clips. `contentContainerStyle` applies to the inner content view that scrolls, whose height (or width for horizontal) is determined by its children.

The classic question is "how do I centre content in a `ScrollView` when it is shorter than the screen, but still scroll when it is longer?" Answer: `contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}`. `flexGrow: 1` lets the content container be at least as tall as the viewport; `flex: 1` would fix it to exactly the viewport height and break scrolling. Padding for the scrolled content belongs on `contentContainerStyle` too, otherwise it pads the viewport and the content scrolls under it.

### Q9. What does `keyboardShouldPersistTaps` do, and which value do you use?

It controls what happens when the user taps inside a `ScrollView` while the keyboard is open. `'never'`, the default, dismisses the keyboard and **does not deliver the tap** to the child, so the user has to tap a "Submit" button twice. `'handled'` delivers the tap to a child that handles it (a button), and dismisses the keyboard only when the tap lands on nothing interactive. `'always'` never dismisses the keyboard on tap.

Forms should use `'handled'`. It also has to be set on every ancestor scroll view, including the ones that lists render internally, or a nested scroll view will swallow the tap. Keyboard avoidance itself is covered in the Forms, Text Input and Keyboard topic.

### Q10. How do you handle safe areas today? What happened to `SafeAreaView`?

The core `SafeAreaView` was deprecated in React Native 0.81. It only worked on iOS, ignored padding you set on it, and did nothing for Android, which matters because Android 15 enforced edge-to-edge for apps targeting it and Android 16 removed the opt-out. React Native 0.81 targets Android 16, so apps now draw behind both system bars on Android too.

The standard is `react-native-safe-area-context`. You put `SafeAreaProvider` at the root (Expo Router and React Navigation setups often already have it). For simple screens you use its `SafeAreaView` with `edges` to choose which sides to pad; it applies the insets natively, so it updates in the same frame on rotation. For custom layouts you use `useSafeAreaInsets()`, for example to add `insets.bottom` to a floating action button. Inside a navigator with a header, the header already handles the top inset, so screens usually only need `edges={['bottom']}`. Getting this wrong typically means double padding at the top or a button hidden behind the home indicator.

### Q11. Why does `StatusBar backgroundColor` not work on my Android 15 device?

Because the app is edge-to-edge. On Android 15 (API 35), apps that target it are edge-to-edge by default: the system bars are transparent and the app draws behind them. `backgroundColor` and `translucent` have no effect there, and React Native 0.87 removed both props together with `StatusBar.setBackgroundColor`. For apps targeting Android 16 the edge-to-edge opt-out is gone completely.

The fix is a mental model change: the status bar has no colour, your content does. Draw a header that extends under the status bar (`paddingTop: insets.top` on a coloured view) and control the icon colour with `barStyle`. The same applies to the navigation bar at the bottom: pad scrollable content with `insets.bottom`.

### Q12. `<StatusBar>` is mounted in three screens with different styles. Which one wins, and what goes wrong in a stack navigator?

`StatusBar` keeps a stack of prop sets. Each mounted component pushes its entry and the most recently mounted (top) entry wins; unmounting pops it and the previous one applies. That works for nested components.

In a stack navigator it goes wrong because pushing a new screen does not unmount the previous one: screen A stays mounted under screen B. If both render `<StatusBar>`, the order of mounting decides, and going back from B to A pops B's entry only when B unmounts, sometimes after the transition. The robust pattern is to apply the style on **focus**: `useFocusEffect` with `StatusBar.pushStackEntry` on focus and `popStackEntry` on blur, or render `<StatusBar>` only when `useIsFocused()` is true. On iOS neither has an effect inside a navigator since React Native 0.88.1, because UIKit asks react-native-screens, which ignores `StatusBar`. There, declare the style in the native stack's screen options (`statusBarStyle: 'light'`), which also works on Android.

### Q13. How does `Modal` work natively, and what are its limitations?

A `Modal` is a separate native root. On iOS, React Native presents a view controller over the current one; on Android, it shows a `Dialog` with its own window. The React content stays in your React tree, so context and state work normally, but natively it lives in a different hierarchy.

Limitations follow from that. `onRequestClose` is required on Android, because there the dialog consumes the back button and `BackHandler` listeners do not run while it is open. Anything that needs a native root, such as Gesture Handler's root view on Android, may need to be added inside the modal. Two simultaneous modals are fragile on iOS because UIKit can only present one controller from a given presenter at a time. Native presentation styles are limited: `pageSheet` and `formSheet` are iOS-only. For full screens I use the navigator's modal presentation, which participates in deep linking and back handling; `Modal` is for small, local overlays such as a confirmation or a picker.

### Q14. What renders?

```tsx
function Cart({ items }: { items: string[] }) {
  return (
    <View>
      {items.length && <Text>{items.length} items</Text>}
    </View>
  );
}

<Cart items={[]} />;
```

An empty `View` and an error. `items.length` is `0`, so `items.length && ...` evaluates to the number `0`, and React renders `0` as a child of `View`. A number outside `Text` gives "Text strings must be rendered within a `<Text>` component": in 0.89 a `console.error` in development and nothing on screen, in older versions a thrown error that crashed the screen, and still a thrown error in component tests. With one or more items it renders correctly, which is why this bug ships.

Fix: `{items.length > 0 && <Text>...</Text>}` or a ternary returning `null`. Many teams enable a lint rule (for example `react-native/no-raw-text`, or a rule against non-boolean `&&` in JSX) to catch it statically.

### Q15. What is wrong with this code?

```tsx
function PriceRow({ price }: { price: number }) {
  return (
    <View style={{ color: 'green', fontSize: 18 }}>
      <Text>Price: </Text>
      <Text>{price.toFixed(2)}</Text>
    </View>
  );
}
```

Three things. First, `color` and `fontSize` on a `View` do nothing: there is no style inheritance from a `View` to its `Text` children, and TypeScript should flag them because they are not `ViewStyle` properties. Second, two sibling `Text` components inside a `View` are two separate paragraphs laid out by Flexbox in a column, so "Price:" and the number appear on separate lines, and they will not wrap together as one sentence. Third, the style object is recreated every render, which is harmless here but noisy.

```tsx
function PriceRow({ price }: { price: number }) {
  return (
    <Text style={styles.price}>
      Price: <Text style={styles.amount}>{price.toFixed(2)}</Text>
    </Text>
  );
}
const styles = StyleSheet.create({
  price: { color: 'green', fontSize: 18 },
  amount: { fontWeight: '700' }, // inherits colour and size
});
```

In production, prices should also go through `Intl.NumberFormat` for currency and locale.

### Q16. Why do text sizes look different on a user's phone than on yours, and what do you do about it?

Because `Text` respects the system font size by default: `allowFontScaling` is `true`, so iOS Dynamic Type and Android's font scale multiply your `fontSize`. A user at 200% sees text twice as large, which can overflow fixed-height rows, truncate buttons and break layouts that assumed one line.

You should not disable scaling globally: it is an accessibility requirement and app-store reviewers and accessibility audits notice. Instead, design for it: avoid fixed heights on text containers, use `minHeight`, allow wrapping, and cap scaling per component with `maxFontSizeMultiplier` where the layout truly cannot grow (tab bar labels, a dense data table). `PixelRatio.getFontScale()` tells you the current scale if a layout must switch (for example stacking two buttons vertically at large sizes). The shared `AppText` component is the right place for these defaults. More on this in the Platform-Specific Code and Responsive Design topic.

### Q17. How do you show a loading spinner and a switch that look native on both platforms?

Use the core `ActivityIndicator` and `Switch`, which are real native controls: `UIActivityIndicatorView` and `UISwitch` on iOS, Material progress and switch on Android. They automatically look like each platform, support accessibility out of the box, and cost almost nothing to render.

Details that come up: `ActivityIndicator` accepts `'small'` or `'large'`, and a numeric `size` only on Android, so size it by wrapping if you need exact pixels on iOS. Pass `color` explicitly from your theme, because default colours differ between platforms and do not follow your dark theme. `Switch` is controlled: you must update `value` in `onValueChange`, otherwise it snaps back. If your design calls for a custom-looking toggle, build it on `Pressable` and Reanimated, but give it `role="switch"` and `aria-checked` so screen readers still announce it correctly.

### Q18. Which core components are deprecated, and how would you manage deprecations across a large app?

Currently: `SafeAreaView` (deprecated in 0.81, replaced by react-native-safe-area-context), `ImageBackground` (deprecated in 0.87; use a `View` with an absolutely positioned `Image`, or the `backgroundImage` style for gradients), `InputAccessoryView` (deprecated in 0.88 in favour of react-native-keyboard-controller), and `DrawerLayoutAndroid` (deprecated in 0.87; use `react-native-drawer-layout` or the navigation drawer). The `Touchable*` family is not deprecated, but `Pressable` is recommended. Many older components, such as `Picker`, `WebView` and `AsyncStorage`, left core years ago in the lean-core effort and live in community packages.

Managing it at scale is the senior part. I make the design system the only place that imports raw core components, so a deprecation is a change in one wrapper. I add `no-restricted-imports` rules with a message pointing to the replacement, so new usage fails CI. I read each release's changelog during the upgrade cycle (a new minor roughly every two months) and treat DevTools deprecation warnings as backlog items, because React Native has been removing legacy code release by release since the New Architecture became mandatory in 0.82.

### Q19. How do accessibility props work on core components?

Core components map accessibility props to the native accessibility APIs: VoiceOver's `UIAccessibility` properties on iOS and `AccessibilityNodeInfo` on Android. The modern, web-aligned props are `role` (for example `'button'`, `'header'`, `'switch'`, `'link'`), `aria-label`, `aria-disabled`, `aria-checked`, `aria-busy`, `aria-hidden` and `aria-live`, alongside the older `accessibilityRole` and `accessibilityState` forms. `accessible={true}` groups a view's children into one focusable element; `Text` and `Pressable` are accessible by default.

The common gaps are icon-only buttons without a label, custom toggles without a `switch` role and checked state, and pressables nested inside another accessible container so the screen reader never focuses them. A senior answer says these defaults belong in the design system, and that we test them with the platform screen readers and automated checks in component tests; the full treatment is in the Accessibility and Localisation topic.

### Q20. Your team's app shows content under the Android navigation bar after upgrading React Native. What happened and how do you fix it systematically?

The upgrade moved the app's `targetSdk` to Android 15 or later, so the app is now edge-to-edge: the status and navigation bars are transparent overlays and layouts extend under them. React Native 0.81 targeted Android 16, where edge-to-edge cannot be turned off, and 0.89 targets API 37. Screens that relied on the system reserving that space (or on the core `SafeAreaView`, which is iOS-only) now have buttons under the gesture bar or three-button navigation.

The systematic fix: make sure `react-native-safe-area-context`'s provider is at the root, give every screen a `Screen` wrapper that applies the right `edges`, pad scroll content and floating elements with `insets.bottom`, and check custom headers draw under the status bar with `insets.top`. For brownfield or older targets, the `edgeToEdgeEnabled` Gradle property (added in 0.81) makes Android versions below 16 behave the same way, so you test one behaviour everywhere. I would also add a screenshot test on a device with three-button navigation, because gesture navigation hides the problem.

### Q21. How would you design the base component layer for a 30-engineer React Native app?

I would build a thin, opinionated layer over the core components and make it the only allowed import for UI:

- **Typography**: `AppText` with variants (`title`, `body`, `caption`), font family, `maxFontSizeMultiplier` per variant, theme colours, and RTL-aware alignment.
- **Layout**: `Screen` (safe areas, background, status bar on focus, keyboard-aware scrolling), `Stack` and `Row` helpers with `gap` tokens.
- **Touch**: `Button`, `IconButton` and `ListItem` on `Pressable`, with minimum touch targets, `hitSlop`, ripple on Android and opacity on iOS, loading and disabled states, and roles and labels required by the types (an `IconButton` cannot compile without `aria-label`).
- **Overlays**: one `Sheet` and one `Dialog` implementation, so there is one place that handles back buttons, safe areas and focus.

Enforcement matters as much as the components: lint rules ban direct imports of `Text`, `TouchableOpacity` and deprecated components outside the design-system package; Storybook documents usage; and component tests check accessibility roles. The pay-off is consistency for users and the ability to absorb platform changes, like edge-to-edge or a new font-scaling rule, in one place. The design-system side is covered in more depth in the Design Systems and Component Libraries topic.

## Problem solving

### Problem 1: Fix the text error and the layout

A product card reports a text error for some products (and crashed on an older React Native version), and it shows the discount on a separate line. Find every problem and fix it.

```tsx
function ProductCard({ product }: { product: Product }) {
  return (
    <TouchableOpacity onPress={() => open(product.id)}>
      <View style={{ fontWeight: 'bold' }}>
        <Text>{product.name}</Text>
        {product.discount && <Text>-{product.discount}%</Text>}
        {product.reviews.length && <Text>{product.reviews.length} reviews</Text>}
      </View>
    </TouchableOpacity>
  );
}
```

#### Solution

Problems:

1. `product.discount && ...` renders `0` when the discount is 0, and `product.reviews.length && ...` renders `0` for products without reviews. Both break the text rule.
2. `fontWeight` on a `View` is ignored: styles do not inherit from views to text.
3. The discount should flow inline with the name, so it must be a nested `Text`, not a sibling.
4. `TouchableOpacity` works but our design system uses `Pressable`, and the card has no accessibility role or label.

```tsx
import { Pressable, StyleSheet, Text, View } from 'react-native';

type Product = { id: string; name: string; discount: number; reviews: { id: string }[] };

export function ProductCard({ product, onOpen }: { product: Product; onOpen: (id: string) => void }) {
  const reviewCount = product.reviews.length;

  return (
    <Pressable
      onPress={() => onOpen(product.id)}
      role="button"
      aria-label={`${product.name}${product.discount > 0 ? `, ${product.discount} percent off` : ''}`}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <Text style={styles.name}>
        {product.name}
        {product.discount > 0 ? (
          <Text style={styles.discount}> -{product.discount}%</Text>
        ) : null}
      </Text>
      {reviewCount > 0 ? (
        <Text style={styles.meta}>{reviewCount} reviews</Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, borderRadius: 12, backgroundColor: 'white', gap: 4 },
  pressed: { opacity: 0.7 },
  name: { fontSize: 16, fontWeight: '700' },
  discount: { color: '#c62828' }, // inherits size and weight
  meta: { fontSize: 13, color: '#666' },
});
```

Booleans are explicit, typography lives on `Text`, the discount is an inline span, and the card is announced as one button with a meaningful label. Pluralisation ("1 reviews") would go through the i18n library in a real app.

### Problem 2: A bottom action bar that respects safe areas and the keyboard

Build a `BottomActionBar` that sits at the bottom of a screen above the home indicator on iOS and above the navigation bar on Android (edge-to-edge), with a 16-point gap, and that does not add a double inset when the screen already uses a bottom-edge `SafeAreaView`.

#### Solution

```tsx
import { type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type BottomActionBarProps = {
  children: ReactNode;
  // Set to false when an ancestor already pads the bottom edge.
  applyBottomInset?: boolean;
};

export function BottomActionBar({ children, applyBottomInset = true }: BottomActionBarProps) {
  const insets = useSafeAreaInsets();
  // Some devices report a zero bottom inset (home button, or Android
  // three-button navigation inside some windows), so keep a base padding.
  const bottom = 16 + (applyBottomInset ? insets.bottom : 0);

  return (
    <View
      style={[
        styles.bar,
        { paddingBottom: bottom, paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right },
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    paddingTop: 12,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#ddd',
    backgroundColor: 'white',
  },
});
```

```tsx
// Usage: the Screen wrapper must not also pad the bottom edge.
<Screen edges={[]}>
  <ProductDetails />
  <BottomActionBar>
    <Button title="Add to cart" onPress={addToCart} />
  </BottomActionBar>
</Screen>
```

Why the hook here: the bar's own padding must combine a design gap with the inset, and it also needs left and right insets for landscape on notched iPhones. The `applyBottomInset` flag makes double padding an explicit decision. For keyboard behaviour, wrap the bar with react-native-keyboard-controller's `KeyboardStickyView`, covered in the Forms, Text Input and Keyboard topic.

### Problem 3: A status bar that follows the focused screen

In a stack navigator, screen A has a dark header (light icons) and screen B has a white header (dark icons). Each screen calls `StatusBar.setBarStyle(...)` in a `useEffect` with an empty dependency array. Users report that going back from B to A leaves dark icons on A's dark header. Explain the cause and write a reusable hook.

#### Solution

The cause is that the effect runs once, on mount. Pushing B mounts B and sets dark icons, which is correct, but A stays mounted underneath. Going back unmounts B and only reveals A: nothing on A mounts again, so its effect does not run and B's style stays. Rendering `<StatusBar>` in both screens is better, because B's entry is popped when B unmounts, but that happens late, after the transition, and it does not help between tabs, where every visited screen stays mounted and the last mounted entry wins. The status bar should follow **focus**, not mount.

```tsx
// useStatusBarStyle.ts
import { useCallback, useLayoutEffect } from 'react';
import { StatusBar } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';

export function useStatusBarStyle(style: 'light-content' | 'dark-content') {
  const navigation = useNavigation();

  useFocusEffect(
    useCallback(() => {
      // Runs when the screen gains focus, including when returning via back.
      const entry = StatusBar.pushStackEntry({ barStyle: style, animated: true });
      return () => {
        // Runs on blur: remove exactly the entry we added.
        StatusBar.popStackEntry(entry);
      };
    }, [style]),
  );

  // iOS: a native stack ignores StatusBar and follows its own screen option.
  useLayoutEffect(() => {
    navigation.setOptions({ statusBarStyle: style === 'light-content' ? 'light' : 'dark' });
  }, [navigation, style]);
}

// ScreenA.tsx
export function ScreenA() {
  useStatusBarStyle('light-content');
  return <DarkHeaderLayout />;
}
```

`useFocusEffect` runs the effect on focus and its cleanup on blur, so the stack always reflects the focused screen. Using `pushStackEntry` and `popStackEntry` with the returned entry, rather than `setBarStyle`, means overlays that also push entries (a modal, a photo viewer) restore correctly when they close. On iOS, a native stack ignores those entries since React Native 0.88.1, so the hook also sets the stack's `statusBarStyle` option. That option belongs to the screen, so it follows focus by itself. Tab screens have no such option: set it on the parent stack (`navigation.getParent()`) when the tab gains focus.

## Recap

- Core components are native views: `View` becomes a `UIView` or `ViewGroup`, and Fabric flattens layout-only Views away; `collapsable={false}` keeps one.
- Every string and number must be inside `<Text>`. `count && <X />` with 0 is an error (logged and not drawn in 0.89, a crash in older versions); use explicit booleans.
- Nested `Text` becomes one attributed string with styled ranges; styles inherit only inside a `Text` subtree, never from a `View`.
- `Pressable` is the touch primitive: a JS state machine with `hitSlop`, `pressRetentionOffset`, `delayLongPress` (500 ms), `{ pressed }` styles and native `android_ripple`. `Touchable*` still work but are not recommended.
- `ScrollView` mounts every child: bounded content only. Use `contentContainerStyle` with `flexGrow: 1` and `keyboardShouldPersistTaps="handled"`.
- `Modal` is a separate native root: `onRequestClose` handles Android back, providers may need repeating inside it, prefer navigator modals for screens.
- Core `SafeAreaView` is deprecated since 0.81; use `react-native-safe-area-context` (native `SafeAreaView` with `edges`, or `useSafeAreaInsets`).
- Android 15+ is edge-to-edge (no opt-out from Android 16): `StatusBar` `backgroundColor` and `translucent` were removed in 0.87; draw behind the bars and set `barStyle` on screen focus. Inside a native stack iOS only follows the screen option `statusBarStyle`.
- Deprecated: `SafeAreaView` (0.81), `ImageBackground` and `DrawerLayoutAndroid` (0.87), `InputAccessoryView` (0.88). Wrap core components in a design system and lint raw imports.
