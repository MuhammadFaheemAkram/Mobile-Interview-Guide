---
title: Design Systems & Component Libraries
summary: Building a React Native design system that scales across teams and apps, from design tokens and theming to primitives, typed variants, built-in accessibility, Storybook for React Native, visual testing, performance, and versioning and governance of a shared library.
level: senior
tags: [architecture, design-system, design-tokens, theming, dark-mode, components, variants, accessibility, storybook, versioning, unistyles, tamagui, nativewind]
checked: 2026-12-23
---

## Overview

A design system is the shared language between design and engineering, delivered as code. In a React Native app it usually has five layers:

| Layer | What it is | Example |
| --- | --- | --- |
| **Tokens** | Named design decisions: colours, spacing, radii, typography, elevation, motion durations | `color.text.primary`, `space.4`, `radius.lg`, `duration.fast` |
| **Theme** | A set of token values for a context: light, dark, high contrast, a brand | `lightTheme`, `darkTheme`, `partnerBrandTheme` |
| **Primitives** | Low-level building blocks that only accept token values | `Box`, `Stack`, `Text`, `Icon`, `PressableSurface` |
| **Components** | Product-level building blocks with variants, states and accessibility built in | `Button`, `TextField`, `ListItem`, `BottomSheet`, `Toast` |
| **Patterns and docs** | How components combine, with usage rules and examples | "Empty states", "Form validation", Storybook, guidelines |

Interviewers ask about design systems at senior level because they sit at the intersection of architecture, performance, accessibility and team scaling. The questions are rarely "how do I make a button". They are: how do tokens flow from design tools into code, how does theming work without re-rendering the whole app, how do you guarantee accessibility instead of hoping for it, how do you evolve a library used by eight teams and three apps without breaking them, and which styling approach you choose and why.

> [!NOTE]
> **Coming from Flutter or iOS:** tokens and themes are Flutter's `ThemeData` with `ThemeExtension`, or SwiftUI's environment values and asset catalog colours. A React Native primitive such as `Text variant="body"` plays the role of a SwiftUI `ViewModifier` or a Flutter `TextTheme` style. The main difference: React Native has no built-in theme system or cascading styles. Theming is either your own React context, native dynamic colours, or a styling library that adds it.

## How it works under the hood

### Token tiers

Tokens are layered so that a design change happens at the right level:

```mermaid
flowchart LR
  P["Primitive: blue.600, grey.900, space.4"] --> S["Semantic: color.action.primary, color.text.primary"]
  S --> C["Component: button.primary.background"]
  C --> UI["Button component"]
  Theme["Theme: light or dark"] --> S
```

- **Primitive tokens** are the raw palette and scales. They have no meaning: `blue.600` is just a colour.
- **Semantic tokens** describe intent: `color.text.primary`, `color.surface.raised`, `color.feedback.danger`. Themes map semantic tokens to primitives. Components should use **semantic** tokens, so dark mode is a theme swap, not a code change.
- **Component tokens** are optional overrides for one component: `button.primary.background`. They help when a brand needs a different button colour without changing the global action colour, at the cost of more tokens to maintain.

A rule worth stating in interviews: **product code never uses primitive tokens or hex values directly.** A lint rule can enforce it.

### The token pipeline

In a mature setup, tokens have one source of truth and are generated for every platform:

```mermaid
flowchart LR
  Figma["Design tool variables"] --> JSON["Token JSON in the repo"]
  JSON --> SD["Build step, for example Style Dictionary"]
  SD --> TS["tokens.ts for React Native"]
  SD --> Swift["Swift or asset catalog for native iOS"]
  SD --> Kotlin["Kotlin or XML for native Android"]
  SD --> Web["CSS variables for web"]
```

The JSON usually follows the W3C Design Tokens Community Group format, which tools such as Style Dictionary can read. The generated TypeScript file is committed or generated in CI, and **token changes are reviewed like code**: a renamed semantic token is a breaking change for every consumer.

For a React Native-only team, the pipeline can be as simple as a hand-maintained `tokens.ts`. The pipeline earns its cost when the same tokens feed native screens in a brownfield app, a web app, or marketing pages.

### How theming works in React Native

React Native has no CSS cascade and, natively, no CSS variables. A style object is resolved to native view properties when the component renders. So "switch to dark mode" can be implemented in three fundamentally different ways:

| Approach | How a theme change reaches the screen | Cost of a theme change | Notes |
| --- | --- | --- | --- |
| **Theme context** | Components read the theme from context and build styles; a change re-renders consumers | Re-renders every themed component | Simple, no dependency; needs care to avoid recreating styles every render |
| **Native dynamic colours** | iOS resolves `PlatformColor` and `DynamicColorIOS` again when the appearance changes; Android resolves a `PlatformColor` when the style reaches the native view | No JavaScript re-render on iOS | Only for colours; follows the system setting, not an in-app toggle on its own. On Android, test a theme switch while the screen is open |
| **Styling library with a native or compiled theme layer** | The library updates styles without a React re-render, or precompiles styles | Low | Adds a dependency and its build integration |

The library landscape in late 2026:

| Library | Model | Strengths | Trade-offs |
| --- | --- | --- | --- |
| **Unistyles 3** | `StyleSheet.create` replacement with themes, breakpoints and variants; updates styles through its C++ core on theme or runtime changes without re-rendering | Near-zero re-render cost for theme changes, familiar `StyleSheet` API | New Architecture only; depends on Nitro Modules; library-specific mental model |
| **Tamagui** | Typed tokens, themes and styled components, with an optional compiler that flattens static styles | Rich design-system tooling, shares code with web | Larger surface to learn; compiler adds build complexity |
| **NativeWind** | Tailwind CSS classes compiled to React Native styles, with `dark:` and responsive variants | Fast authoring, familiar to web teams, utility tokens | Class strings are untyped unless tooled; design-system components still need wrapping |
| **Restyle** (Shopify) | Typed theme and style props on primitives (`<Box padding="m" backgroundColor="surface">`) | Type-safe tokens in props, small API | Theme changes re-render through context |
| **Hand-rolled** | Context plus memoised `StyleSheet` per theme | No dependency, full control | You build variants, responsive helpers and tooling yourself |

The Styling & Flexbox Layout topic compares these libraries from the styling point of view. Here the question is architectural: the design system's **public API** (tokens, primitives, components) should not leak the styling library, so that the library can be changed later without rewriting every feature.

### Primitives constrain the design space

A primitive accepts only token values, so it is impossible to use an off-scale spacing or a raw colour:

```tsx
<Box padding="4" gap="2" background="surface.raised" radius="lg">
  <Text variant="title">Your ride</Text>
  <Text variant="body" color="text.secondary">Arriving in 4 minutes</Text>
</Box>
```

Primitives encode decisions that individual engineers would otherwise make inconsistently: the typography scale (with line heights), how text scales with the user's font size, the default text colour, and the spacing scale. Higher-level components are then compositions of primitives, which keeps them consistent.

### Variants as typed data

A variant API describes a component's visual options as data: `variant: 'primary' | 'secondary' | 'danger'`, `size: 'sm' | 'md' | 'lg'`. Implementing variants as **typed maps** rather than nested conditionals keeps them exhaustive and reviewable:

```typescript
const buttonVariants = {
  primary: { background: 'action.primary', foreground: 'text.onAction', border: null },
  secondary: { background: 'surface.raised', foreground: 'text.primary', border: 'border.default' },
  danger: { background: 'feedback.danger', foreground: 'text.onAction', border: null },
} as const satisfies Record<string, { background: ColorToken; foreground: ColorToken; border: ColorToken | null }>;
```

`satisfies` checks every entry against the token types while keeping literal keys, so `keyof typeof buttonVariants` is the exact variant union.

### Accessibility as a property of the system

If every team implements accessibility per screen, it is inconsistent and often missing. A design system makes it **structural**:

| Concern | Built into the system |
| --- | --- |
| Roles and states | Components set `role` and `aria-*` props (`aria-disabled`, `aria-busy`, `aria-checked`, `aria-expanded`) from their own props, so callers cannot forget |
| Labels | Types require a label where none can be inferred: an icon-only button must receive `accessibilityLabel` |
| Touch targets | Minimum 44 by 44 points on iOS and 48 by 48 density-independent pixels on Android, using padding or `hitSlop` for visually small controls |
| Text scaling | Text respects the user's font size by default; `maxFontSizeMultiplier` is applied only where layout truly cannot grow, such as a tab label |
| Contrast | Token pairs (foreground on background) are checked against WCAG AA ratios (4.5:1 for body text, 3:1 for large text and UI components) when tokens change |
| Motion | Animations check the reduced-motion setting (`AccessibilityInfo.isReduceMotionEnabled`, or Reanimated's `useReducedMotion`) |
| Focus and announcements | Toasts and inline errors announce themselves (`aria-live` on Android, `AccessibilityInfo.announceForAccessibility` on iOS; `role="alert"` alone does not trigger an announcement); modals and sheets trap focus |

The Accessibility & Localisation topic covers the platform details; the design system's job is to make the accessible path the default path.

### Storybook as the workshop and the test fixture

Storybook for React Native renders components in isolation on a device or simulator. Version 10 keeps its configuration in a `.rnstorybook` folder, integrates with Metro through a `withStorybook` wrapper that can exclude Storybook from production bundles, and uses Component Story Format with `Meta` and `StoryObj` types from `@storybook/react-native`. On-device addons provide controls, actions, backgrounds and notes.

Stories are more than documentation:

- each story is a **fixture**: a named, reproducible state of a component (default, loading, disabled, long text, right-to-left, dark theme, largest font size);
- the same fixtures drive **interaction tests** and **screenshot tests**, so visual regressions are caught in CI;
- designers review stories instead of screenshots in chat.

### Versioning and distribution

| Model | How apps consume it | Good for | Costs |
| --- | --- | --- | --- |
| **Source in the monorepo** | Workspace package, transpiled by each app's Metro | One repository, apps released together | A design-system change can break every app at once; needs strong CI |
| **Published package** | Versioned on a private registry, semantic versioning | Several repositories, independent app release cycles | Release process, version drift between apps, slower fixes |
| **Hybrid** | Source in the monorepo, plus published snapshots for external consumers | A main app plus partner or brownfield apps | Two distribution paths to maintain |

Whatever the model, breaking changes need a **deprecation path**: the old API keeps working with a development-only warning for at least one release, a codemod migrates call sites automatically where possible, and a changelog explains the migration. A token rename is breaking; a token value change is a visual change that should be reviewed with screenshots.

## Code examples

### Tokens and themes

```typescript
// design-system/src/tokens/primitives.ts
export const palette = {
  grey: { 0: '#FFFFFF', 50: '#F5F6F8', 200: '#D9DCE1', 500: '#7A808A', 800: '#2B2F36', 900: '#15171B', 1000: '#000000' },
  green: { 500: '#2EB872', 600: '#1F9A5D', 300: '#7FD8A8' },
  red: { 500: '#E5484D', 300: '#FF8A8D' },
  blue: { 500: '#3D7EFF', 300: '#8DB4FF' },
} as const;

export const space = { 0: 0, 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32, 10: 40 } as const;
export const radius = { sm: 6, md: 10, lg: 16, full: 999 } as const;

export const typography = {
  display: { fontSize: 32, lineHeight: 40, fontWeight: '700' },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 24, fontWeight: '400' },
  label: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
} as const;
```

```typescript
// design-system/src/tokens/themes.ts
import { palette } from './primitives';

// The semantic contract every theme must satisfy.
export interface ColorTokens {
  'surface.base': string;
  'surface.raised': string;
  'text.primary': string;
  'text.secondary': string;
  'text.onAction': string;
  'action.primary': string;
  'action.primaryPressed': string;
  'border.default': string;
  'feedback.danger': string;
  'feedback.success': string;
}
export type ColorToken = keyof ColorTokens;

export const lightColors = {
  'surface.base': palette.grey[0],
  'surface.raised': palette.grey[50],
  'text.primary': palette.grey[900],
  'text.secondary': palette.grey[500],
  'text.onAction': palette.grey[0],
  'action.primary': palette.green[600],
  'action.primaryPressed': palette.green[500],
  'border.default': palette.grey[200],
  'feedback.danger': palette.red[500],
  'feedback.success': palette.green[600],
} satisfies ColorTokens;

export const darkColors = {
  'surface.base': palette.grey[1000],
  'surface.raised': palette.grey[900],
  'text.primary': palette.grey[50],
  'text.secondary': palette.grey[200],
  'text.onAction': palette.grey[1000],
  'action.primary': palette.green[300],
  'action.primaryPressed': palette.green[500],
  'border.default': palette.grey[800],
  'feedback.danger': palette.red[300],
  'feedback.success': palette.green[300],
} satisfies ColorTokens;

export interface Theme {
  name: 'light' | 'dark';
  colors: ColorTokens;
}

export const themes: Record<Theme['name'], Theme> = {
  light: { name: 'light', colors: lightColors },
  dark: { name: 'dark', colors: darkColors },
};
```

`satisfies ColorTokens` makes the compiler reject a theme that forgets a semantic token, which is the most common dark-mode bug.

### A contrast check on tokens

```typescript
// design-system/src/tokens/__tests__/contrast.test.ts
import { themes, type ColorToken } from '../themes';

// Relative luminance and contrast ratio as defined by WCAG 2.x.
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const pairs: Array<[foreground: ColorToken, background: ColorToken, minimum: number]> = [
  ['text.primary', 'surface.base', 4.5],
  ['text.secondary', 'surface.base', 4.5],
  ['text.onAction', 'action.primary', 4.5],
  ['border.default', 'surface.base', 1.5], // decorative borders have a lower bar
];

describe.each(Object.values(themes))('$name theme contrast', (theme) => {
  it.each(pairs)('%s on %s meets %d:1', (fg, bg, min) => {
    expect(contrast(theme.colors[fg], theme.colors[bg])).toBeGreaterThanOrEqual(min);
  });
});
```

Running this in CI turns "is dark mode accessible?" from a manual audit into a failing test whenever someone changes a token. With the illustrative palette above, the dark theme passes and the light theme fails three pairs: `text.secondary` on the surface (3.98), white on `action.primary` (3.60) and the border (1.37). Those are exactly the issues this test exists to catch.

### Theme provider: system appearance, user override and stable values

```tsx
// design-system/src/theme/ThemeProvider.tsx
import { createContext, use, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { themes, type Theme } from '../tokens/themes';

type Preference = 'system' | 'light' | 'dark';

const ThemeContext = createContext<Theme>(themes.light);
const ThemePreferenceContext = createContext<{ preference: Preference; setPreference: (p: Preference) => void } | null>(null);

export function ThemeProvider({ children, initialPreference = 'system' }: { children: ReactNode; initialPreference?: Preference }) {
  const system = useColorScheme(); // 'light' | 'dark' | null; re-renders on OS change
  const [preference, setPreference] = useState<Preference>(initialPreference);

  const name = preference === 'system' ? (system === 'dark' ? 'dark' : 'light') : preference;
  const theme = themes[name]; // stable object per theme: consumers re-render only on an actual switch

  // Separate context for the preference, so components that only read colours do not depend on it.
  const preferenceValue = useMemo(() => ({ preference, setPreference }), [preference]);

  return (
    <ThemePreferenceContext value={preferenceValue}>
      <ThemeContext value={theme}>{children}</ThemeContext>
    </ThemePreferenceContext>
  );
}

export const useTheme = () => use(ThemeContext);

export function useThemePreference() {
  const ctx = use(ThemePreferenceContext);
  if (!ctx) throw new Error('useThemePreference must be used inside ThemeProvider');
  return ctx;
}
```

If the in-app preference should also change native UI that React Native does not render (system alerts, the keyboard appearance, date pickers), call `Appearance.setColorScheme` with the chosen scheme so native components follow it, and with `'auto'` when the user goes back to "system" (until then `useColorScheme` returns the override, not the system value). Persist the preference (for example in MMKV) and read it synchronously before the first render to avoid a flash of the wrong theme.

### Styles created once per theme

Building `StyleSheet.create` inside every render, or inline style objects in list rows, creates garbage and defeats memoisation. A small helper caches a style sheet per theme object:

```typescript
// design-system/src/theme/makeStyles.ts
import { StyleSheet, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native';
import { useTheme } from './ThemeProvider';
import type { Theme } from '../tokens/themes';

export function makeStyles<T extends Record<string, ViewStyle | TextStyle | ImageStyle>>(factory: (theme: Theme) => T) {
  const cache = new WeakMap<Theme, T>(); // one sheet per theme object; garbage-collected with it
  return function useStyles(): T {
    const theme = useTheme();
    let styles = cache.get(theme);
    if (!styles) {
      styles = StyleSheet.create(factory(theme)) as T;
      cache.set(theme, styles);
    }
    return styles;
  };
}
```

```tsx
// Usage in a component file: the factory runs at most once per theme.
const useStyles = makeStyles((t) => ({
  card: { backgroundColor: t.colors['surface.raised'], borderRadius: 16, padding: 16, gap: 8 },
  title: { color: t.colors['text.primary'] },
}));
```

A theme switch still re-renders themed components, because their styles change. For an app where theme switches must be instant across very large trees, a library that updates styles without re-rendering (Unistyles 3) or native dynamic colours are the alternatives.

### The Text primitive

```tsx
// design-system/src/primitives/Text.tsx
import { Text as RNText, type TextProps as RNTextProps } from 'react-native';
import { typography } from '../tokens/primitives';
import type { ColorToken } from '../tokens/themes';
import { useTheme } from '../theme/ThemeProvider';

type Variant = keyof typeof typography;

export type TextProps = Omit<RNTextProps, 'style'> & {
  variant?: Variant;
  color?: ColorToken;
  align?: 'auto' | 'left' | 'center' | 'right';
  // A narrow escape hatch: layout only, never colour or font.
  layout?: { flex?: number; marginTop?: number; marginBottom?: number };
};

// Variants where layout cannot grow indefinitely get a cap; body text never does.
const maxScale: Partial<Record<Variant, number>> = { caption: 1.6, label: 1.8 };

export function Text({ variant = 'body', color = 'text.primary', align = 'auto', layout, ...rest }: TextProps) {
  const theme = useTheme();
  return (
    <RNText
      {...rest}
      maxFontSizeMultiplier={rest.maxFontSizeMultiplier ?? maxScale[variant]}
      style={[typography[variant], { color: theme.colors[color], textAlign: align }, layout]}
    />
  );
}
```

Removing `style` from the public props and offering a narrow `layout` escape hatch is a deliberate API choice: product code can position text, but cannot change its typography or colour outside the system. Some teams allow `style` and enforce token use with lint rules instead; both are defensible, and the decision should be written down.

### A Button with variants, states and accessibility built in

```tsx
// design-system/src/components/Button.tsx
import type { Ref } from 'react';
import { ActivityIndicator, Platform, Pressable, View, type ViewInstance } from 'react-native';
import { Text } from '../primitives/Text';
import { Icon, type IconName } from '../primitives/Icon';
import { useTheme } from '../theme/ThemeProvider';
import type { ColorToken } from '../tokens/themes';

const variants = {
  primary: { background: 'action.primary', pressed: 'action.primaryPressed', foreground: 'text.onAction', border: null },
  secondary: { background: 'surface.raised', pressed: 'border.default', foreground: 'text.primary', border: 'border.default' },
  danger: { background: 'feedback.danger', pressed: 'feedback.danger', foreground: 'text.onAction', border: null },
} as const satisfies Record<string, { background: ColorToken; pressed: ColorToken; foreground: ColorToken; border: ColorToken | null }>;

const sizes = {
  md: { height: 48, paddingHorizontal: 20, iconSize: 20 },
  sm: { height: 36, paddingHorizontal: 14, iconSize: 16 }, // visually 36, hit area extended below
} as const;

const MIN_TARGET = Platform.OS === 'android' ? 48 : 44;

type CommonProps = {
  variant?: keyof typeof variants;
  size?: keyof typeof sizes;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  testID?: string;
  ref?: Ref<ViewInstance>; // React 19: ref is a regular prop, no forwardRef needed
};

// A text button may have an icon; an icon-only button must have an accessibility label.
export type ButtonProps =
  | (CommonProps & { label: string; icon?: IconName; accessibilityLabel?: string })
  | (CommonProps & { label?: never; icon: IconName; accessibilityLabel: string });

export function Button(props: ButtonProps) {
  const { variant = 'primary', size = 'md', onPress, disabled = false, loading = false, testID, ref } = props;
  const theme = useTheme();
  const v = variants[variant];
  const s = sizes[size];
  const inactive = disabled || loading;

  // Extend the hit area to the platform minimum even for the small size.
  const extra = Math.max(0, (MIN_TARGET - s.height) / 2);

  return (
    <Pressable
      ref={ref}
      testID={testID}
      role="button"
      aria-label={props.accessibilityLabel ?? props.label}
      aria-disabled={inactive}
      aria-busy={loading}
      disabled={inactive}
      onPress={onPress}
      hitSlop={{ top: extra, bottom: extra, left: 0, right: 0 }}
      style={({ pressed }) => ({
        minHeight: s.height,
        paddingHorizontal: s.paddingHorizontal,
        borderRadius: 999,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        backgroundColor: theme.colors[pressed ? v.pressed : v.background],
        borderWidth: v.border ? 1 : 0,
        borderColor: v.border ? theme.colors[v.border] : undefined,
        opacity: disabled ? 0.5 : 1,
      })}
    >
      {loading ? (
        <ActivityIndicator color={theme.colors[v.foreground]} />
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {props.icon ? <Icon name={props.icon} size={s.iconSize} color={v.foreground} /> : null}
          {props.label ? <Text variant="label" color={v.foreground}>{props.label}</Text> : null}
        </View>
      )}
    </Pressable>
  );
}
```

What the API guarantees:

- An icon-only button without `accessibilityLabel` is a **compile error**, thanks to the discriminated union.
- Role, disabled and busy states are always announced correctly, because callers cannot set them.
- The hit area reaches 44 points on iOS and 48 dp on Android, whatever the visual size, as long as the layout leaves that space around it: where it overlaps a later sibling, that sibling gets the touch, and an ancestor with `overflow: 'hidden'` cuts it off.
- Loading disables presses once it has rendered. A handler that pays or books still needs its own synchronous guard against a fast second tap.
- Colours come only from semantic tokens, so dark mode and brand themes work without changes.

The `style` callback creates a new object per render; for a button that is fine. In a list row rendered hundreds of times, use the cached-styles helper and pick precomputed styles by pressed state instead.

### Storybook stories as fixtures

```tsx
// design-system/src/components/Button.stories.tsx
import type { Meta, StoryObj } from '@storybook/react-native';
import { View } from 'react-native';
import { Button } from './Button';

const meta = {
  title: 'Components/Button',
  component: Button,
  args: { label: 'Book ride', onPress: () => {} },
  decorators: [
    (Story) => (
      <View style={{ padding: 16, alignItems: 'flex-start' }}>
        <Story />
      </View>
    ),
  ],
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof Button>;   // not typeof meta: with this button's union props its args become `never`

export const Primary: Story = {};
export const Secondary: Story = { args: { variant: 'secondary' } };
export const Danger: Story = { args: { variant: 'danger', label: 'Cancel ride' } };
export const Loading: Story = { args: { loading: true } };
export const Disabled: Story = { args: { disabled: true } };
export const LongLabel: Story = { args: { label: 'Confirm pickup at Gate 3, Terminal 1 arrivals' } };
export const IconOnly: Story = { args: { label: undefined, icon: 'close', accessibilityLabel: 'Close' } };
```

```javascript
// apps/rider/metro.config.js (excerpt)
const { withStorybook } = require('@storybook/react-native/metro/withStorybook');

module.exports = withStorybook(config, {
  // Storybook is removed from the bundle unless this is true.
  enabled: process.env.STORYBOOK_ENABLED === 'true',
});
```

A global decorator in `.rnstorybook/preview.tsx` wraps every story in `ThemeProvider` with a toolbar control for light and dark, and in the test dependency provider from the Dependency Injection & Modularisation topic, so stories never hit the network.

### Contract tests for every interactive component

```tsx
// design-system/src/components/__tests__/Button.test.tsx
import { render, screen, userEvent } from '@testing-library/react-native';
import { Button } from '../Button';
import { ThemeProvider } from '../../theme/ThemeProvider';

// render is async in Testing Library 14, so every call is awaited.
const renderButton = (ui: React.ReactElement) => render(<ThemeProvider>{ui}</ThemeProvider>);

it('is announced as a button with its label', async () => {
  await renderButton(<Button label="Book ride" onPress={() => {}} />);
  expect(screen.getByRole('button', { name: 'Book ride' })).toBeOnTheScreen();
});

it('uses the accessibility label for icon-only buttons', async () => {
  await renderButton(<Button icon="close" accessibilityLabel="Close" onPress={() => {}} />);
  expect(screen.getByRole('button', { name: 'Close' })).toBeOnTheScreen();
});

it('ignores presses while loading and reports busy', async () => {
  const user = userEvent.setup();
  const onPress = jest.fn();
  await renderButton(<Button label="Pay" loading onPress={onPress} />);
  const button = screen.getByRole('button', { name: 'Pay' });
  await user.press(button);
  expect(onPress).not.toHaveBeenCalled();
  expect(button).toBeBusy();
});

// @ts-expect-error: an icon-only button without accessibilityLabel must not compile.
const _invalid = <Button icon="close" onPress={() => {}} />;
```

The `@ts-expect-error` line is a **type test**: if someone loosens the props so that the invalid call compiles, type-checking fails because the expected error is missing.

### Deprecating an API without breaking consumers

```typescript
// design-system/src/components/Button.tsx (during a migration release)
type LegacyProps = { kind?: 'primary' | 'secondary' | 'destructive' };

const warned = new Set<string>();
function deprecate(key: string, message: string) {
  if (__DEV__ && !warned.has(key)) {
    warned.add(key);
    console.warn(`[design-system] ${message}`);
  }
}

export function normaliseLegacyProps<P extends LegacyProps & { variant?: string }>(props: P) {
  if (props.kind) {
    deprecate('Button.kind', 'Button "kind" is deprecated; use "variant". "destructive" is now "danger". Run the button-variant codemod.');
    return { ...props, variant: props.variant ?? (props.kind === 'destructive' ? 'danger' : props.kind) };
  }
  return props;
}
```

Paired with a codemod (for example with jscodeshift) that rewrites `kind="destructive"` to `variant="danger"` across the monorepo, consumers migrate in one pull request, and the legacy prop is removed in the next major version.

## Pitfalls and interview traps

> [!TRAP]
> "Dark mode is a second set of hex values in each component." Components should reference **semantic** tokens; dark mode is a theme mapping. Per-component colour branches (`isDark ? '#000' : '#fff'`) multiply, drift and are missed in new components.

> [!TRAP]
> "Disable font scaling so the layout does not break." Setting `allowFontScaling={false}` globally excludes users who need larger text and fails accessibility reviews. Let text scale by default, design layouts that wrap and grow, and cap `maxFontSizeMultiplier` only on a few constrained elements such as tab labels.

> [!WARNING]
> Putting the theme and frequently changing app state in the same context, or creating a new theme object on every render of the provider, re-renders every themed component on unrelated changes. Keep themes as stable objects, one per theme, and split contexts.

> [!TRAP]
> "Our design system is the styling library." Tamagui, NativeWind or Unistyles are implementation choices. If product code imports the library's primitives directly everywhere, changing library later means touching every screen. Expose your own primitives and components, implemented with the library.

> [!WARNING]
> A `style` prop that accepts anything turns every component into a one-off. Decide on a policy: either no `style` (with narrow escape hatches like `layout`), or `style` allowed with lint rules banning raw colours, font sizes and off-scale spacing in product code.

> [!TRAP]
> "Accessibility is the screen team's job." Screen teams can add labels, but roles, states, focus behaviour, hit areas and reduced motion are component behaviour. If the design system gets them wrong, every screen inherits the bug; if it gets them right, every screen inherits the fix.

> [!TRAP]
> "Snapshot tests of the component tree protect the design system." JSON tree snapshots break on every harmless refactor and do not show what users see. Prefer behaviour tests for interaction and accessibility, plus screenshot tests of stories for visual regressions.

## Interview questions

### Q1. What is a design system, and what does it contain in a React Native codebase?

It is the shared language of design and engineering delivered as code and documentation. In a React Native codebase it has tokens (named decisions: colours, spacing, typography, radii, motion), themes (sets of token values for light, dark, brands or high contrast), primitives (`Box`, `Stack`, `Text`, `Icon`) that accept only token values, components (`Button`, `TextField`, `ListItem`, `BottomSheet`) with variants, states and accessibility built in, and documentation, usually Storybook plus usage guidelines.

Its purpose is not only visual consistency. It speeds up feature teams because common UI is solved once, it makes accessibility and dark mode structural rather than per-screen work, and it lets the product rebrand or add a theme by changing tokens instead of code. In a multi-app company it is often the most shared package, so its API design and versioning matter as much as its look.

### Q2. Explain primitive, semantic and component tokens. Why should components use semantic tokens?

Primitive tokens are the raw scales: `green.600`, `grey.900`, `space.4`. They carry no meaning. Semantic tokens describe intent: `action.primary`, `text.secondary`, `surface.raised`, `feedback.danger`. A theme maps each semantic token to a primitive. Component tokens are optional overrides for one component, such as `button.primary.background`.

Components should use semantic tokens because intent is stable while values change. Dark mode maps `text.primary` to a light grey instead of near-black; a partner brand maps `action.primary` to its own colour; an accessibility theme raises contrast. None of those require touching component code. If a component used `grey.900` directly, every theme would need a code change, and a missed component becomes an unreadable screen in dark mode. Component tokens add flexibility for brands at the cost of more tokens to maintain, so I introduce them only where a real brand requirement exists.

### Q3. How do you implement theming and dark mode in React Native, and what are the performance trade-offs?

There are three mechanisms. A **theme context**: components read the current theme and build styles from it; switching themes re-renders themed components. It is simple and dependency-free; the work is keeping theme objects stable and caching style sheets per theme so a switch costs one re-render, not continuous recomputation. **Native dynamic colours** with `PlatformColor` and `DynamicColorIOS`: iOS resolves the colour again when the system appearance changes, with no JavaScript re-render, but this covers colours only, follows the system setting, and is less automatic on Android, where the colour is resolved when the style is applied. **A styling library** that updates styles without re-rendering, such as Unistyles 3, which pushes new styles through its C++ layer on theme changes, or one that precompiles styles, such as Tamagui's compiler.

For most apps, a context-based theme with stable theme objects and cached styles is fast enough, because users switch theme rarely. I would reach for a library when the app needs instant switches across very large trees, responsive breakpoints and variants at scale, or when the team wants that tooling anyway. I keep the design system's own API independent of the library so the choice can change later.

### Q4. How would you support both the system appearance and an in-app theme setting?

Read the system scheme with `useColorScheme()`, which re-renders when the OS appearance changes, and store a user preference of `system`, `light` or `dark`. The effective theme is the preference unless it is `system`, in which case it is the system scheme. Persist the preference in synchronous storage such as MMKV and read it before the first render, so the app does not flash the wrong theme on launch.

Native UI that React Native does not render, such as alerts, date pickers and the keyboard, follows the system appearance unless you call `Appearance.setColorScheme` with the user's choice, so I call it whenever the preference changes, and pass `'auto'` for `system` to remove the override. I also set the status bar style from the theme, and check that the splash screen and launch background match both themes, which is a native configuration on each platform.

### Q5. What is wrong with this component from a design-system point of view?

```tsx
export function PriceTag({ amount, isDark }: { amount: string; isDark: boolean }) {
  return (
    <View style={{ backgroundColor: isDark ? '#1C1C1E' : '#F2F2F7', padding: 7, borderRadius: 5 }}>
      <Text style={{ fontSize: 13, color: isDark ? '#FFF' : '#000' }} allowFontScaling={false}>
        {amount}
      </Text>
    </View>
  );
}
```

Almost everything bypasses the system. Colours are raw hex values with a per-component dark-mode branch, so a new theme (high contrast, a brand) needs a code change here, and the `isDark` prop has to be threaded through by every caller. Padding 7 and radius 5 are off the spacing and radius scales. Font size 13 is not a typography variant, and the line height is unspecified. `allowFontScaling={false}` ignores the user's text size, an accessibility failure.

The fix is to use primitives and semantic tokens: `<Box padding="2" radius="sm" background="surface.raised"><Text variant="caption" color="text.primary">{amount}</Text></Box>`, with the theme coming from context. If it is used widely, it becomes a design-system component with its own variants.

### Q6. How do you build accessibility into a component library rather than leaving it to screens?

By making the accessible behaviour the only behaviour. Components set `role` and `aria-*` states from their own props, so a disabled or loading button is always announced correctly. Types require labels where none can be inferred: an icon-only button's props are a union member where `accessibilityLabel` is required, so a missing label is a compile error. Hit areas are guaranteed: visually small controls get padding or `hitSlop` up to 44 points or 48 dp. Text primitives scale with the user's font size, with caps only on constrained elements. Animations check reduced motion. Toasts and inline errors announce themselves, and sheets and modals manage focus.

Then I test it: a contract test per interactive component for role, name, state and disabled behaviour; token contrast tests in CI; stories at the largest font size and in right-to-left so visual checks catch truncation; and a periodic manual pass with VoiceOver and TalkBack, because automated checks do not catch everything, such as reading order.

### Q7. How do you design a component API that is flexible without becoming a prop explosion?

I prefer **composition** over configuration for structure and **typed variants** for appearance. A `ListItem` exposes slots (`leading`, `trailing`, `title`, `subtitle`) instead of 25 props like `showChevron`, `leadingIconName` and `leadingAvatarUri`. Appearance options are a small set of variants and sizes defined as typed maps, so adding a variant is a reviewed change to one map rather than another boolean. Behaviour follows React conventions: controlled props with uncontrolled defaults (`value` and `onChangeText`, or `defaultValue`), callbacks named for intents, and `ref` passed through for focus and measurement (a plain prop since React 19).

For escape hatches I have a written policy. Either no `style` prop with narrow, typed escape hatches such as layout margins, or a `style` prop with lint rules that ban raw colours and off-scale values in product code. Without a policy, every component becomes a one-off within a year. I also make invalid states unrepresentable with union types, such as icon-only requires a label, or `loading` and `disabled` combined consistently.

### Q8. Which styling library would you choose for a new design system in 2026, and why?

It depends on team and constraints, so I would state the criteria first: theme switch cost, type safety of tokens, support for variants and breakpoints, New Architecture compatibility, web sharing, build complexity, and how many engineers already know it.

For a mobile-only app on the New Architecture that wants a familiar `StyleSheet` API with themes, breakpoints and variants and minimal re-render cost, Unistyles 3 is a strong fit; its dependency on Nitro Modules and the New Architecture is fine on current React Native. If the company also ships a web app and wants shared components and a compiler, Tamagui makes sense, at the price of a larger API. If the team comes from Tailwind on the web, NativeWind gives fast authoring, but I would still wrap utilities in typed design-system components. A hand-rolled context plus cached `StyleSheet` is perfectly viable for a smaller app. Whatever I choose, product code imports our primitives and components, not the library, so the decision stays reversible.

### Q9. What is wrong with this theme provider?

```tsx
export function ThemeProvider({ children }: { children: ReactNode }) {
  const scheme = useColorScheme();
  const [fontScale, setFontScale] = useState(1);
  const theme = {
    colors: scheme === 'dark' ? darkColors : lightColors,
    spacing,
    fontScale,
    setFontScale,
  };
  return <ThemeContext value={theme}>{children}</ThemeContext>;
}
```

The `theme` object is recreated on every render of the provider, so every themed component re-renders whenever the provider re-renders for any reason, even if the scheme did not change, and any memoised style keyed on the theme object is thrown away. It also mixes static tokens (`spacing`), the derived theme, a piece of mutable state (`fontScale`) and a setter in one value, so changing the font scale re-renders everything that only reads colours. And storing font scale in app state duplicates the operating system's setting, which React Native already applies to `Text`.

Fix: keep one stable theme object per scheme (`themes[name]`), put spacing and other static tokens in a plain imported module, drop the custom font scale or move a genuine user preference into its own context with a memoised value, and let `Text` scale with the system setting.

### Q10. How do you use Storybook in a React Native design system, and what does it give beyond documentation?

Storybook for React Native renders components in isolation on a simulator or device. In version 10 it lives in a `.rnstorybook` folder, hooks into Metro through `withStorybook` with an `enabled` flag so it is excluded from production bundles, and uses Component Story Format with `Meta` and `StoryObj` types. On-device addons give controls, actions and backgrounds. I add global decorators for the theme provider (with a light and dark toggle) and for a fake dependency provider.

Beyond documentation, stories are **fixtures**: each named state (loading, error, long text, right-to-left, largest font size, dark theme) is a reproducible input. The same fixtures feed interaction tests, screenshot tests in CI to catch visual regressions, and design reviews, where designers look at real components on real devices. Writing the story first also forces a component API that can be driven from props alone, which is a good test of its design.

### Q11. How would you catch visual regressions in a React Native component library?

Behaviour tests do not catch a wrong colour or a broken layout, so I add **screenshot tests driven by stories**. One approach renders stories on iOS and Android simulators in CI, captures screenshots and compares them with approved baselines with a small tolerance; Maestro flows or Detox can drive the Storybook app for this. Another renders the library through React Native Web and uses a web visual-testing service; it is cheaper and faster, but it is not pixel-identical to native rendering, so it suits layout and colour checks more than platform-specific details.

The practicalities matter more than the tool: fix fonts, disable animations and the blinking cursor, freeze dates, use a fixed device model and OS version, and capture the important matrix (light and dark, default and largest font size, left-to-right and right-to-left) rather than every combination. Diffs go into the pull request for design review, and baselines are updated deliberately, never automatically.

### Q12. How do you version and distribute a design system used by three apps?

If the apps live in one monorepo and release together, I consume the design system as source through a workspace package: every change is tested against every app in CI, and there is no version drift. If apps live in different repositories or release independently, I publish versioned packages to a private registry with semantic versioning and generated changelogs (for example with Changesets).

Either way: native dependencies such as SVG or Reanimated are peer dependencies, with a documented compatible range per React Native version. Breaking changes follow a deprecation path: the old API keeps working with a development-only warning for at least one release, a codemod migrates call sites, and the old API is removed in the next major. Token renames count as breaking; token value changes are visual changes reviewed with screenshots. I publish a support policy, such as the current and previous major receive fixes, so app teams can plan upgrades.

### Q13. Senior question: how do you get eight feature teams to adopt the design system instead of building their own components?

By making the design system the fastest path and by making deviation visible. Fast path: components cover the common cases well, Storybook shows them with copy-pasteable examples, the team that owns the system responds to requests within days, and there is a clear contribution model so feature teams can add a component with review rather than waiting. Visibility: lint rules flag raw colours, raw font sizes and direct imports of React Native `Text` and `Pressable` in product code, with a dashboard of violations per team that trends down over time.

I also involve feature teams in decisions: a rotating representative in design-system planning, RFCs for new components, and adoption tracked as a shared goal rather than a mandate. When a team needs something the system does not have, a local component is acceptable if it is built from primitives and registered as a candidate for promotion. Mandates without a good fast path produce workarounds; a good fast path makes the mandate unnecessary.

### Q14. What does this render on a device where the user has set the largest accessibility text size?

```tsx
<View style={{ height: 40, flexDirection: 'row', alignItems: 'center' }}>
  <Text style={{ fontSize: 16 }}>Estimated arrival: 4 minutes</Text>
</View>
```

The text scales up with the user's font setting, which can be more than three times larger at the largest accessibility size on iOS (about two times on Android), but the container is fixed at 40 points. At that size the text also wraps onto several lines. It overflows the container and overlaps neighbouring content, or it is clipped if a parent clips overflow. The design looked fine at the default size, which is why this bug survives reviews.

The fix is to avoid fixed heights on containers of text: use `minHeight: 40` with vertical padding, let rows wrap or stack vertically at large sizes (`useWindowDimensions().fontScale` can switch a horizontal layout to vertical), and add a Storybook story and screenshot test at the largest font size. Capping `maxFontSizeMultiplier` is acceptable only for a few constrained elements, never for body text like this.

### Q15. How do you keep a design system fast in long lists?

Most cost in lists comes from per-row work, so I keep row components cheap. Styles are created once per theme with `StyleSheet.create` and cached, never rebuilt in render, and variant styles are precomputed and selected by key. Primitives are thin: a `Box` should map props to a style object without extra wrapper views, and should not subscribe to several contexts. Theme reads come from one stable context; values that change often, such as the current time or network state, are not in the theme. Pressed states use `Pressable`'s style callback or a native-driven animation, not React state per row.

I measure with the React DevTools profiler and the frames view in the DevTools performance panel rather than guessing, and I keep a benchmark story (a list of 500 `ListItem`s) in Storybook so regressions in primitives show up before they reach feature teams. If the React Compiler is enabled, it reduces the need for manual memoisation in components, but it does not remove extra views or extra context subscriptions.

### Q16. How do you keep design and code in sync?

With one source of truth for tokens and a short feedback loop for components. Tokens live in the design tool as variables and are exported to JSON in the repository, then generated into TypeScript (and into native and web formats if needed) by a build step such as Style Dictionary; token changes arrive as pull requests that designers and engineers review together. Component specs reference the same token names that code uses, so "use `surface.raised`" means the same thing in both.

For components, Storybook on a device is the review surface, and screenshot diffs are attached to pull requests. Designers sign off on new variants in Storybook, not in static mock-ups. Drift is checked periodically: an audit of components that exist in design but not in code and vice versa, and usage analytics from the codebase (which components and props are used) inform what the design team prioritises.

### Q17. Senior question: the company is adding a second brand with its own colours, typography and corner radii. How do you extend the system?

If components use semantic tokens consistently, most of the work is a new theme. I would add a brand dimension to themes, so the matrix is brand by appearance (brand A light, brand A dark, brand B light, brand B dark), each satisfying the same `ColorTokens` and typography and radius contracts. Fonts are bundled per app variant with the build configuration, and the font family is a token, not a hard-coded name.

Then I look for the places where brands differ in **structure**, not just values, such as a pill button in one brand and a squared button in another. Those become component tokens or a small number of brand variants, not `if (brand === 'B')` branches inside components. The contrast tests run for every theme in the matrix, and the screenshot suite gains the new brand's themes. Brand selection happens at build time per app variant if the brands ship as separate apps, or at runtime from configuration if one app serves both, in which case the theme object is chosen in the composition root and nothing else changes.

## Problem solving

### Problem 1: A TextField with built-in accessibility and validation display

Design the props and implementation outline for a `TextField` design-system component that supports a label, helper text, an error message, a disabled state and secure entry. Requirements: the label is always associated with the input for screen readers, errors are announced when they appear, the hit area is at least 44 points, and product code cannot render an input without a label.

#### Solution

```tsx
// design-system/src/components/TextField.tsx
import { useEffect, useId, useRef, type Ref } from 'react';
import { AccessibilityInfo, TextInput, View, type TextInputInstance, type TextInputProps } from 'react-native';
import { Text } from '../primitives/Text';
import { useTheme } from '../theme/ThemeProvider';

export type TextFieldProps = Omit<TextInputProps, 'style' | 'editable' | 'placeholderTextColor'> & {
  label: string;                // required: no unlabeled inputs
  helperText?: string;
  errorMessage?: string;        // when present, the field is invalid
  disabled?: boolean;
  ref?: Ref<TextInputInstance>;
};

export function TextField({ label, helperText, errorMessage, disabled = false, ref, ...inputProps }: TextFieldProps) {
  const theme = useTheme();
  const id = useId();
  const previousError = useRef<string | undefined>(undefined);

  // Announce a new or changed error once, not on every render.
  useEffect(() => {
    if (errorMessage && errorMessage !== previousError.current) {
      AccessibilityInfo.announceForAccessibility(`${label}: ${errorMessage}`);
    }
    previousError.current = errorMessage;
  }, [errorMessage, label]);

  const describedBy = errorMessage ?? helperText;

  return (
    <View style={{ gap: 4, opacity: disabled ? 0.5 : 1 }}>
      <Text variant="label" nativeID={`${id}-label`}>{label}</Text>
      <TextInput
        {...inputProps}
        ref={ref}
        editable={!disabled}
        aria-labelledby={`${id}-label`}               // associates the visible label (used by Android)
        accessibilityLabel={label}                    // explicit label for iOS VoiceOver
        accessibilityHint={describedBy}               // helper or error read after the label
        aria-disabled={disabled}
        placeholderTextColor={theme.colors['text.secondary']}
        style={{
          minHeight: 48,                              // comfortably above 44 points
          paddingHorizontal: 12,
          borderRadius: 10,
          borderWidth: errorMessage ? 2 : 1,          // not colour alone: thickness changes too
          borderColor: theme.colors[errorMessage ? 'feedback.danger' : 'border.default'],
          color: theme.colors['text.primary'],
          backgroundColor: theme.colors['surface.base'],
        }}
      />
      {describedBy ? (
        <Text variant="caption" color={errorMessage ? 'feedback.danger' : 'text.secondary'}>
          {errorMessage ? `Error: ${describedBy}` : describedBy}
        </Text>
      ) : null}
    </View>
  );
}
```

Design notes: `label` is required by type; the visible label is linked with `aria-labelledby` (supported on Android) and also provided as `accessibilityLabel` so iOS reads it; the error is announced once when it appears or changes; the invalid state is signalled by border thickness and an "Error:" prefix, not colour alone; `style`, `editable` and placeholder colour are owned by the component; `ref` passes through for focus management in forms. Stories cover empty, filled, helper, error, disabled, secure entry, largest font size and right-to-left. A contract test checks the accessible name and that the announcement fires once per new error.

### Problem 2: Theme switch freezes the app for half a second

Users with large ride histories report a visible freeze when they toggle dark mode in settings. Profiling shows every row in a 300-row list re-rendering, and each row calling `StyleSheet.create` with an inline factory. Propose fixes, from cheapest to most involved.

#### Solution

1. **Stop recreating styles.** Replace per-render `StyleSheet.create(factory(theme))` with the cached `makeStyles` helper, so each component builds its sheet once per theme. That removes most of the JavaScript work in the switch.
2. **Make sure the theme object is stable** (one object per theme) and that the theme context contains only the theme, so the switch is the only thing that triggers these re-renders.
3. **Reduce what re-renders.** Memoise list rows so that only rows whose props changed re-render on data updates; for the theme switch itself every themed row must update, so the next steps reduce the per-row cost.
4. **Move colours to native dynamic colours where the switch follows the system**: `PlatformColor` and `DynamicColorIOS` let iOS update colours without any JavaScript re-render (on Android check that open screens follow). For an in-app toggle, combine with `Appearance.setColorScheme` so the native appearance changes, and the dynamic colours follow.
5. **Adopt a styling layer that updates without re-rendering**, such as Unistyles 3, if instant switches across very large trees are a product requirement.
6. **Hide the remaining cost**: run the preference change inside a transition (`startTransition`) so the settings toggle responds immediately, and keep off-screen screens from re-rendering until they are visible, for example with the navigator's lazy loading and freeze-on-blur options.

Measure after each step with the DevTools profiler. Steps 1 and 2 usually fix the freeze; steps 4 and 5 are for apps where theme changes must be instant everywhere.

### Problem 3: Plan a breaking token rename across three apps

The design team renames `color.brand` to `action.primary` and splits `color.background` into `surface.base` and `surface.raised`. The design system is consumed as source by two apps in the monorepo and as a published package by a brownfield partner app. Plan the change.

#### Solution

- **Release N (minor): add and alias.** Add the new semantic tokens. Keep `color.brand` as an alias of `action.primary`, marked deprecated in its type definition (`/** @deprecated use action.primary */`) so editors strike it through, and log a development-only warning on first access if tokens are accessed through a function. `color.background` aliases `surface.base`, because a split cannot be aliased exactly: list the usages that should become `surface.raised`.
- **Codemod.** Write a codemod that rewrites `color.brand` to `action.primary` automatically, and flags (rather than rewrites) every `color.background` usage, because choosing between base and raised needs a human. Run it on both monorepo apps in one pull request per app, with screenshot diffs for review.
- **Lint.** Add a rule that errors on the deprecated tokens in the monorepo once it is clean, so they cannot come back.
- **Published package.** Ship release N to the partner with a migration guide and the codemod. Agree a date.
- **Release N+1 (major): remove.** Remove the aliases in the next major, after the partner confirms migration or after the agreed support window, keeping N's line patched for critical fixes until then.

Mention verification: contrast tests run on the new tokens for every theme; the screenshot suite should show no visual change for the renamed tokens and intended changes only where `surface.raised` was chosen. And communicate: a changelog entry, a short note in the engineering channel, and the design file updated to the new names on the same day so design and code do not drift.

## Recap

- A design system is tokens, themes, primitives, components and documentation, delivered as code with an owner and a versioning policy.
- Use three token tiers; components use semantic tokens so themes and brands are mappings, not code changes. Enforce "no raw hex values" with lint.
- Theming options: context (simple, re-renders), native dynamic colours (no re-render, colours only), or a library such as Unistyles 3 or Tamagui. Keep theme objects stable and cache styles per theme.
- Support system appearance plus an in-app preference; persist it, read it before first render, and call `Appearance.setColorScheme` for native UI.
- Primitives constrain the design space; typed variant maps with `satisfies` keep variants exhaustive.
- Build accessibility in: roles and states from props, required labels via union types, 44 point or 48 dp hit areas, text that scales, reduced motion, announced errors, contrast tests on tokens.
- Do not leak the styling library through the public API; the choice should stay reversible.
- Storybook for React Native stories are fixtures for docs, interaction tests and screenshot tests.
- Version with a deprecation path: aliases, development warnings, codemods, then removal in the next major. Token renames are breaking; value changes are visual reviews.
- Adoption comes from a fast path and visible deviation, not mandates.
