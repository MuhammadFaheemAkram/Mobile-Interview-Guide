---
title: Accessibility & Localisation
summary: How React Native maps accessibility props to VoiceOver and TalkBack, role and aria-* props versus the older accessibility* props, grouping, state, actions, focus and announcements with AccessibilityInfo, font scaling, reduce motion, testing, and localisation with i18next, Lingui and expo-localization, including plurals, Hermes Intl gaps, right-to-left layout and per-app languages.
level: advanced
tags: [react-native, accessibility, a11y, voiceover, talkback, aria, accessibilityinfo, font-scaling, i18n, localisation, i18next, lingui, expo-localization, rtl, intl]
checked: 2026-12-23
---

## Overview

Accessibility (often written a11y) means people can use your app with assistive technology and settings: screen readers (VoiceOver on iOS, TalkBack on Android), larger text, switch control, voice control, reduced motion, higher contrast. Localisation (l10n) means the app speaks the user's language and follows their conventions: translated text, plural rules, dates, numbers, currencies and layout direction. Internationalisation (i18n) is the engineering work that makes localisation possible.

Both topics share a theme: the app must not assume one kind of user. Both are also increasingly legal requirements. The European Accessibility Act has applied to many consumer apps sold in the EU since 28 June 2025, and accessibility lawsuits under the ADA are common in the United States.

React Native renders real native views, so VoiceOver and TalkBack see real native accessibility elements. Your job is to give those elements the right name, role, state and grouping through props. Interviewers ask about this because many React Native apps ship with unlabelled icon buttons, `Pressable` rows that announce nothing useful, text that breaks at large font sizes and strings concatenated in code that cannot be translated.

This topic covers accessibility props and APIs, testing, and the i18n stack. Design-system level accessibility (baking these rules into shared components) is covered in the Design Systems and Component Libraries topic, and responsive layout and right-to-left basics in the Platform-Specific Code and Responsive Design topic.

> [!NOTE]
> **Coming from Flutter or iOS:** in SwiftUI you write `.accessibilityLabel`, `.accessibilityAddTraits(.isButton)` and `.accessibilityElement(children: .combine)`; in Flutter you wrap widgets in `Semantics` and `MergeSemantics`. In React Native the same ideas are props on core components: `accessibilityLabel` or `aria-label`, `role`, `accessible={true}` to merge children into one element, `accessibilityState` or `aria-*` for state. There is no separate semantics tree to build: Fabric creates native views and React Native sets the native accessibility properties on them.

## How it works under the hood

### From props to the native accessibility tree

When Fabric mounts a host component such as `View`, `Text` or `Pressable`, React Native creates a native view (`UIView` subclass on iOS, `View` subclass on Android) and copies accessibility props onto it:

- On iOS, `accessible` maps to `isAccessibilityElement`, `accessibilityLabel` to `accessibilityLabel`, `role` to accessibility traits, and so on. VoiceOver walks the `UIAccessibility` hierarchy.
- On Android, `accessible` maps to focusability for accessibility, the label becomes the content description, and roles and state are exposed through `AccessibilityNodeInfo` via an accessibility delegate. TalkBack walks that node tree.

```mermaid
flowchart LR
  A["JSX with role and label props"] --> B["Fabric shadow tree"]
  B --> C["Native view on iOS"]
  B --> D["Native view on Android"]
  C --> E["UIAccessibility properties"]
  D --> F["AccessibilityNodeInfo"]
  E --> G["VoiceOver"]
  F --> H["TalkBack"]
```

Two consequences matter. First, view flattening: Fabric removes layout-only `View`s from the native tree, but a view with `accessible`, `nativeID`, a live region or a hidden or modal flag is kept. A label or role alone does not keep it: `<View aria-label="Total">` without `accessible` can be flattened away and the label lost. Second, platform differences leak through: some props are iOS-only or Android-only, and the same props can sound different on each screen reader. You must test on both.

### The core props

| Concept | Modern prop | Older equivalent | Notes |
| --- | --- | --- | --- |
| Is this one element? | `accessible` | same | Merges children into one focusable element. `Pressable` and touchables are accessible by default. |
| Name | `aria-label` | `accessibilityLabel` | If omitted, the label is built from child `Text` content. |
| Extra guidance | (none) | `accessibilityHint` | iOS reads it only if hints are on; Android always reads it. Keep it short or skip it. |
| Purpose | `role` | `accessibilityRole` | `role` takes precedence. Value names differ: `heading` vs `header`, `img` vs `image`, `slider` vs `adjustable`, `searchbox` vs `search`. |
| State | `aria-checked`, `aria-disabled`, `aria-selected`, `aria-expanded`, `aria-busy` | `accessibilityState` | `aria-checked` accepts `'mixed'`. |
| Value | `aria-valuemin`, `aria-valuemax`, `aria-valuenow`, `aria-valuetext` | `accessibilityValue` | For sliders, progress, steppers. |
| Hide | `aria-hidden` | `accessibilityElementsHidden` (iOS), `importantForAccessibility="no-hide-descendants"` (Android) | `aria-hidden` covers both platforms. |
| Modal | `aria-modal` (iOS) | `accessibilityViewIsModal` (iOS) | Android needs the background hidden instead. |
| Live region | `aria-live` (Android) | `accessibilityLiveRegion` (Android) | On iOS, use announcements. |
| Labelled by | `aria-labelledby` (Android) | `accessibilityLabelledBy` (Android) | References another element's `nativeID`. |
| Actions | (none) | `accessibilityActions` with `onAccessibilityAction` | Standard actions such as `activate`, `increment`, `decrement`, plus custom named actions. |

The `role` and `aria-*` props were added to align React Native with web standards, which makes shared components between React Native and React Native Web easier. Both families work; pick one per codebase and enforce it with lint rules. In this guide the examples prefer `role` and `aria-*` where an equivalent exists.

### Grouping: one card, one announcement

Without grouping, a product card with an image, a title, a price and a rating makes the screen reader stop on each piece. With `accessible={true}` on the container, the platform treats the whole card as one element and reads the children's text as one label. Better still, write an explicit label that reads naturally ("Blue running shoes, 89 pounds, rated 4.5 out of 5"), because concatenated text often reads badly ("4.5", "(212)").

Grouping has a cost: interactive children inside a grouped container are no longer reachable individually with VoiceOver (TalkBack can still stop on nested accessible views, so there the group is not one clean stop). For a row with a main action and a secondary button (favourite, delete), keep the main element grouped and expose the secondary actions as **accessibility actions** on it. That is how native apps do swipe actions for screen readers, and it is the React Native equivalent of SwiftUI's `.accessibilityAction(named:)`.

### Focus, announcements and screen changes

Screen readers keep their own focus. When content changes, they do not move by themselves, so you sometimes need to help:

- **Announcements:** `AccessibilityInfo.announceForAccessibility('Item added to basket')` speaks a message. `announceForAccessibilityWithOptions` takes `queue` (iOS) so the message waits behind current speech instead of interrupting.
- **Moving focus:** `AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus')` moves screen reader focus to a host component. The older `setAccessibilityFocus` is deprecated. The target needs `accessible={true}`.
- **Live regions (Android):** `aria-live="polite"` on a view announces its content when it changes, for example a validation message.
- **Modals:** the built-in `Modal` component traps focus natively. A custom overlay built from absolutely positioned views does not, so screen reader users can wander behind it. Use `aria-modal` on iOS and hide the background with `aria-hidden` on Android, or prefer a native modal or native bottom sheet.
- **Focus order:** follows the native view order, which is roughly reading order. When visual order and tree order disagree (absolute positioning, `flexDirection: 'row-reverse'`), reorder the tree. An `experimental_accessibilityOrder` prop exists to set an explicit order with `nativeID`s, but it is experimental, so treat it as such.

Navigation libraries using native stacks (native-stack in React Navigation, Expo Router's stack) get native screen transitions, which move screen reader focus to the new screen like a native app. JavaScript-driven transitions may not, which is one more reason to prefer native navigators.

### Reading the user's settings: AccessibilityInfo

`AccessibilityInfo` exposes the user's settings and lets you subscribe to changes:

| Method or event | Platform | Use |
| --- | --- | --- |
| `isScreenReaderEnabled()`, `screenReaderChanged` | Both | Adjust behaviour, for example pause auto-advancing carousels |
| `isReduceMotionEnabled()`, `reduceMotionChanged` | Both | Replace large motion with fades; on Android also true when animations are off in developer options |
| `prefersCrossFadeTransitions()` | iOS | Prefer cross-fades |
| `isBoldTextEnabled()`, `isGrayscaleEnabled()`, `isInvertColorsEnabled()`, `isReduceTransparencyEnabled()`, `isDarkerSystemColorsEnabled()` | iOS | Adjust visuals, for example solid backgrounds instead of blur |
| `isHighTextContrastEnabled()` | Android | Increase contrast |
| `getRecommendedTimeoutMillis(ms)` | Android | Respect the user's "time to take action" setting for toasts and auto-dismiss |
| `isAccessibilityServiceEnabled()` | Android | True for any accessibility service, not only TalkBack |

Do not branch your whole UI on "screen reader on". Build one accessible UI; use these settings for specific behaviour such as timing and motion. Reanimated also has a `useReducedMotion()` hook and per-animation reduce-motion settings.

### Text size and font scaling

Users set a preferred text size in system settings. React Native's `Text` and `TextInput` scale with it by default (`allowFontScaling` is `true`). The current factor is available as `useWindowDimensions().fontScale` or `PixelRatio.getFontScale()`. Common, wrong fix: `allowFontScaling={false}` everywhere because a layout broke. That removes a feature low-vision users rely on, and app review guidelines and accessibility laws expect text to scale.

The right approach:

- Design layouts that grow: no fixed heights on text containers, `flexWrap` where rows may overflow, `numberOfLines` only with a way to read the full text.
- Switch layouts at large scales (stack horizontally arranged items vertically when `fontScale` is above a threshold).
- Cap scaling only for specific elements that cannot grow (a tab bar label, a badge) with `maxFontSizeMultiplier`, never globally.
- On iOS, `accessibilityShowsLargeContentViewer` shows the large content viewer on long press for small controls such as tab bar items, like native apps.

### Touch targets, contrast and colour

- **Target size:** at least 44 by 44 points on iOS and 48 by 48 dp on Android. Use `hitSlop` to enlarge the touchable area of a small icon without changing the layout.
- **Contrast:** WCAG AA asks for 4.5 to 1 for normal text and 3 to 1 for large text and meaningful UI parts (icons, focus outlines). Check both light and dark themes.
- **Colour alone:** never encode meaning only in colour (red for error). Add text or an icon, and expose the state to the screen reader.

### Localisation: the moving parts

```mermaid
flowchart LR
  A["Device locales"] --> B["Pick the best supported locale"]
  B --> C["Load messages for that locale"]
  C --> D["Translate with plural and select rules"]
  B --> E["Intl formatters for dates, numbers, money"]
  B --> F["Layout direction LTR or RTL"]
  D --> G["UI"]
  E --> G
  F --> G
```

1. **Detect the user's locales.** `expo-localization` returns `getLocales()` (an ordered list with `languageTag`, `languageCode`, `regionCode`, `textDirection`, currency and measurement information) and `getCalendars()` (calendar, first weekday, time zone, 24-hour clock), with `useLocales()` and `useCalendars()` hooks that update when settings change. `react-native-localize` is the main alternative outside Expo.
2. **Pick a supported locale.** Match the user's ordered preferences against what you ship, with a fallback chain (`pt-BR` to `pt` to `en`). Do not use only the first locale; users often list several.
3. **Translate messages** with a library that handles interpolation, plurals and context.
4. **Format values** with `Intl` APIs, not string concatenation.
5. **Set layout direction** for right-to-left languages.

### Libraries: i18next, Lingui and FormatJS

| Library | Model | Strengths | Watch out for |
| --- | --- | --- | --- |
| i18next with react-i18next | Runtime key lookup, JSON resources, `t('checkout.title')` | Huge ecosystem, namespaces, lazy loading backends, type-safe keys through TypeScript declaration merging | Keys drift from source text; plurals rely on `Intl.PluralRules` |
| Lingui | Messages written in source through macros, extracted and compiled at build time, ICU MessageFormat | Source text in code, small compiled catalogues, good translator workflow | Needs a Babel or SWC macro plugin in the Metro pipeline; `<Plural>` needs `Intl.PluralRules` too |
| FormatJS (react-intl) | ICU MessageFormat with `FormattedMessage` and `useIntl` | Standards-based, rich formatting | Depends on many `Intl` APIs that need polyfills on Hermes |

All three work in React Native. i18next is the most common choice; Lingui is attractive for teams that prefer writing English in the code and extracting it.

### Plurals are rules, not "add an s"

Languages have different plural categories defined by Unicode CLDR: `zero`, `one`, `two`, `few`, `many`, `other`. English uses `one` and `other`. Polish uses `one`, `few`, `many` and `other`. Arabic uses all six. Japanese uses only `other`. Plural selection therefore needs `Intl.PluralRules` or a library that ships the rules.

i18next uses suffixed keys (`items_one`, `items_other`, `items_few`, ...) and selects with `Intl.PluralRules`; recent versions rely on it completely. Lingui and FormatJS use ICU syntax (`{count, plural, one {# item} other {# items}}`).

### Hermes and Intl

Hermes implements part of `Intl`, backed by platform APIs: `Intl.Collator`, `Intl.NumberFormat`, `Intl.DateTimeFormat`, `Intl.getCanonicalLocales` and the `toLocaleString` family, with some option gaps (for example compact notation in `NumberFormat` is missing on iOS, and `formatToParts` on `NumberFormat` is Android-only). Hermes does not provide `Intl.PluralRules`, `Intl.RelativeTimeFormat`, `Intl.ListFormat`, `Intl.Locale` or `Intl.DisplayNames`. So:

- i18next and Lingui plurals need the `@formatjs/intl-pluralrules` polyfill (plus `@formatjs/intl-getcanonicallocales` and `@formatjs/intl-locale` it depends on) on Hermes. Without it i18next picks wrong forms and Lingui's `<Plural>` throws.
- FormatJS-based code needs the matching polyfills, loaded with only the locale data you ship.
- Check each formatter you rely on in a release build on both platforms. A `NumberFormat` option that works in Node during tests may be ignored on iOS Hermes.

### Right-to-left layout

React Native supports right-to-left (RTL) layout through `I18nManager`. When RTL is active, Yoga mirrors the layout: `flexDirection: 'row'` flows right to left, `start` and `end` based styles (`marginStart`, `paddingEnd`, `start`) follow the direction. By default `left` and `right` are swapped too; `I18nManager.swapLeftAndRightInRTL(false)` keeps them physical.

Important details:

- RTL is decided at **startup**. `I18nManager.forceRTL(true)` and `I18nManager.allowRTL(true)` take full effect only after the app reloads: before that, iOS changes nothing, and Android can already mirror new layouts while `I18nManager.isRTL` still says `false`. Switching between English and Arabic inside the app therefore needs a reload (for example `Updates.reloadAsync()` from `expo-updates` in production).
- Expo's `expo-localization` config plugin has `supportsRTL` (default true) and `forcesRTL` options.
- Use `start` and `end` styles instead of `left` and `right` in shared components.
- Mirror directional icons (back arrows, chevrons), but not icons that represent real-world objects or time (a clock, a play button stays the same in most guidelines).
- Text alignment follows the writing direction of the text when you leave `textAlign` unset or use `'auto'`. Mixed text (an English product name inside Arabic text) follows Unicode bidirectional rules.

### Per-app language

Both platforms let users choose a language per app in system settings: Android 13 and later through per-app language preferences, iOS when the app declares its supported localisations. `expo-localization` has a `supportedLocales` config plugin option that sets this up for both platforms. Prefer the system setting to an in-app language picker where you can, because it also localises native parts (permission dialogs, date pickers, the app name).

### Testing localisation

- **Pseudo-localisation:** a fake locale that accents every character and adds about 30 to 40 percent length ("[Ŝéţţîñĝš ~~~~]"). It finds hard-coded strings (they stay plain), truncation and layout that cannot grow.
- **A real RTL locale** (Arabic or Hebrew) in a QA build.
- **Long locales** such as German and Finnish for truncation.
- **Unit tests** for plural keys and formatter outputs for the locales you ship.
- **CI checks** that every key in the base language exists in each catalogue, and that no translation drops an interpolation variable.

## Code examples

### An accessible icon button

```tsx
// components/IconButton.tsx
import { Pressable, StyleSheet } from 'react-native';
import type { ReactNode } from 'react';

type IconButtonProps = {
  icon: ReactNode;
  label: string;              // required: an icon has no text to read
  onPress: () => void;
  disabled?: boolean;
};

export function IconButton({ icon, label, onPress, disabled = false }: IconButtonProps) {
  return (
    <Pressable
      role="button"
      aria-label={label}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={onPress}
      // Enlarge the touch area to at least 44 by 44 without changing layout.
      hitSlop={10}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      {icon}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { padding: 4, borderRadius: 8 },
  pressed: { opacity: 0.6 },
});
```

Making `label` a required prop in the design system means nobody can ship an unlabelled icon button.

### A grouped list row with custom actions

```tsx
// features/inbox/MessageRow.tsx
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

type Message = { id: string; sender: string; subject: string; unread: boolean; receivedAt: Date };

type Props = {
  message: Message;
  onOpen: (id: string) => void;
  onArchive: (id: string) => void;
  onToggleRead: (id: string) => void;
};

export function MessageRow({ message, onOpen, onArchive, onToggleRead }: Props) {
  const { t, i18n } = useTranslation();
  const time = new Intl.DateTimeFormat(i18n.language, { hour: 'numeric', minute: '2-digit' })
    .format(message.receivedAt);

  // One natural sentence instead of four separate stops.
  const label = t('inbox.rowLabel', {
    sender: message.sender,
    subject: message.subject,
    time,
    context: message.unread ? 'unread' : undefined,
  });

  return (
    <Pressable
      role="button"
      aria-label={label}
      onPress={() => onOpen(message.id)}
      // Secondary actions are reachable without separate buttons inside the group.
      accessibilityActions={[
        { name: 'archive', label: t('inbox.archive') },
        { name: 'toggleRead', label: message.unread ? t('inbox.markRead') : t('inbox.markUnread') },
      ]}
      onAccessibilityAction={(event) => {
        switch (event.nativeEvent.actionName) {
          case 'archive':
            onArchive(message.id);
            break;
          case 'toggleRead':
            onToggleRead(message.id);
            break;
        }
      }}
      style={styles.row}
    >
      <View style={styles.text}>
        <Text style={[styles.sender, message.unread && styles.unread]}>{message.sender}</Text>
        <Text numberOfLines={1}>{message.subject}</Text>
      </View>
      <Text style={styles.time}>{time}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', paddingVertical: 12, paddingHorizontal: 16, gap: 12 },
  text: { flex: 1 },
  sender: { fontSize: 16 },
  unread: { fontWeight: '700' },
  time: { fontSize: 13 },
});
```

The English resources use i18next's context feature for the unread variant:

```json
{
  "inbox": {
    "rowLabel": "Message from {{sender}}, {{subject}}, {{time}}",
    "rowLabel_unread": "Unread message from {{sender}}, {{subject}}, {{time}}",
    "archive": "Archive",
    "markRead": "Mark as read",
    "markUnread": "Mark as unread"
  }
}
```

### Moving focus and announcing results

```tsx
// features/search/SearchResultsHeader.tsx
import { useEffect } from 'react';
import { AccessibilityInfo, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

export function SearchResultsHeader({ count, loading }: { count: number; loading: boolean }) {
  const { t } = useTranslation();
  useEffect(() => {
    if (loading) return;
    // Tell screen reader users the result without moving them away from the search field.
    AccessibilityInfo.announceForAccessibilityWithOptions(
      t('search.resultsCount', { count }),
      { queue: true },
    );
  }, [count, loading, t]);

  return (
    <View accessible role="heading">
      <Text>{t('search.resultsCount', { count })}</Text>
    </View>
  );
}

// Elsewhere, after an error, move focus to the first invalid field:
// AccessibilityInfo.sendAccessibilityEvent(firstErrorRef.current!, 'focus');
```

### Respecting reduce motion

```tsx
// hooks/useReduceMotion.ts
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) setReduceMotion(value);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  return reduceMotion;
}

// Usage: replace a slide-in with a fade, or skip a parallax effect.
// const reduceMotion = useReduceMotion();
// const entering = reduceMotion ? FadeIn : SlideInRight;
```

### A layout that adapts to large text

```tsx
// components/PriceRow.tsx
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';

export function PriceRow({ label, price }: { label: string; price: string }) {
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale >= 1.5;   // switch layout instead of truncating

  return (
    <View style={[styles.row, stacked && styles.stacked]}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.price}>{price}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  label: { flexShrink: 1, fontSize: 16 },
  price: { fontSize: 16, fontWeight: '600' },
});
```

### Setting up i18next with Expo localisation and typed keys

```typescript
// i18n/index.ts
// Hermes has no Intl.PluralRules, which i18next needs for plurals. Polyfill first.
import '@formatjs/intl-getcanonicallocales/polyfill.js';
import '@formatjs/intl-locale/polyfill.js';
import '@formatjs/intl-pluralrules/polyfill.js';
import '@formatjs/intl-pluralrules/locale-data/en.js';
import '@formatjs/intl-pluralrules/locale-data/pl.js';
import '@formatjs/intl-pluralrules/locale-data/ar.js';

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';
import en from './locales/en.json';
import pl from './locales/pl.json';
import ar from './locales/ar.json';

export const resources = { en: { translation: en }, pl: { translation: pl }, ar: { translation: ar } } as const;
const supported = Object.keys(resources);

// Walk the user's ordered preferences and pick the first language we ship.
function pickLanguage(): string {
  for (const locale of getLocales()) {
    if (locale.languageCode && supported.includes(locale.languageCode)) {
      return locale.languageCode;
    }
  }
  return 'en';
}

void i18n.use(initReactI18next).init({
  resources,
  lng: pickLanguage(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },   // React already escapes output
});

export default i18n;
```

```typescript
// i18n/i18next.d.ts: compile-time checking of keys and interpolation names.
import 'i18next';
import type en from './locales/en.json';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof en };
  }
}
```

### Plural resources for English and Polish

```json
{
  "basket": {
    "itemCount_one": "{{count}} item",
    "itemCount_other": "{{count}} items"
  }
}
```

```json
{
  "basket": {
    "itemCount_one": "{{count}} produkt",
    "itemCount_few": "{{count}} produkty",
    "itemCount_many": "{{count}} produktów",
    "itemCount_other": "{{count}} produktu"
  }
}
```

`t('basket.itemCount', { count: 5 })` picks `many` in Polish ("5 produktów") and `other` in English ("5 items"). The selection comes from `Intl.PluralRules`, which is why the polyfill matters on Hermes.

### The same message with Lingui

```tsx
// features/basket/BasketSummary.tsx
import { Text } from 'react-native';
import { Plural, Trans, useLingui } from '@lingui/react/macro';

export function BasketSummary({ count, total }: { count: number; total: string }) {
  const { t } = useLingui();
  return (
    <>
      {/* Extracted at build time as an ICU message with plural rules. */}
      <Text>
        <Plural value={count} one="# item" other="# items" />
      </Text>
      <Text aria-label={t`Basket total ${total}`}>
        <Trans>Total: {total}</Trans>
      </Text>
    </>
  );
}
```

### Formatting with Intl instead of concatenation

```typescript
// i18n/format.ts
export function formatMoney(amountMinor: number, currency: string, locale: string): string {
  // Work in minor units (pence, cents) to avoid floating-point errors, convert at the edge.
  const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency });
  // Not every currency has two decimals: JPY has 0, KWD has 3.
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(amountMinor / 10 ** digits);
}

export function formatShortDate(date: Date, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone }).format(date);
}

// formatMoney(123456, 'EUR', 'de-DE') -> "1.234,56 €"
// formatMoney(123456, 'EUR', 'en-IE') -> "€1,234.56"
```

### RTL-safe styles and switching direction

```tsx
// components/ListItemWithChevron.tsx
import { I18nManager, StyleSheet, Text, View } from 'react-native';
import { ChevronIcon } from './icons';

export function ListItemWithChevron({ title }: { title: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.title}>{title}</Text>
      {/* A directional icon must point the other way in RTL. */}
      <ChevronIcon style={{ transform: [{ scaleX: I18nManager.isRTL ? -1 : 1 }] }} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingStart: 16, paddingEnd: 8 },
  title: { flex: 1, marginEnd: 8 },   // start and end, never left and right
});
```

```typescript
// i18n/applyDirection.ts
import { I18nManager } from 'react-native';
import * as Updates from 'expo-updates';
import i18n from './index';
import { saveLanguage } from './languageStorage';

const RTL_LANGUAGES = new Set(['ar', 'he', 'fa', 'ur']);

export async function changeLanguage(language: string): Promise<void> {
  // Persist first. i18n/index.ts must read the saved language before getLocales(),
  // or the reload below goes back to the device language.
  await saveLanguage(language);
  await i18n.changeLanguage(language);
  const shouldBeRTL = RTL_LANGUAGES.has(language);
  if (I18nManager.isRTL !== shouldBeRTL) {
    I18nManager.allowRTL(shouldBeRTL);
    I18nManager.forceRTL(shouldBeRTL);
    // Only a reload applies the direction everywhere.
    await Updates.reloadAsync();
  }
}
```

### Testing accessibility with React Native Testing Library

```tsx
// components/__tests__/IconButton.test.tsx
import { render, screen, userEvent } from '@testing-library/react-native';
import { IconButton } from '../IconButton';

test('icon button is reachable by role and name', async () => {
  const onPress = jest.fn();
  await render(<IconButton icon={null} label="Add to favourites" onPress={onPress} />);

  // Querying by role and accessible name tests what a screen reader would expose.
  const button = screen.getByRole('button', { name: 'Add to favourites' });
  await userEvent.press(button);
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('disabled state is exposed', async () => {
  await render(<IconButton icon={null} label="Delete" onPress={jest.fn()} disabled />);
  expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
});
```

## Pitfalls and interview traps

> [!TRAP]
> "The icon has a `testID`, so it is accessible." `testID` is for test automation and is not read by screen readers. An icon-only control needs `aria-label` or `accessibilityLabel`. Keep both: one for tests, one for people.

> [!TRAP]
> "`accessible={true}` on every view makes the app more accessible." It merges children, so with VoiceOver interactive children inside become unreachable, and it adds focus stops for decorative views. Group deliberately, and hide decoration with `aria-hidden`.

> [!TRAP]
> "We set `allowFontScaling={false}` because large text broke the layout." That breaks the app for people who need large text and can fail accessibility audits. Fix the layout, adapt at large scales, and cap only specific elements with `maxFontSizeMultiplier`.

> [!TRAP]
> "Plurals are `count === 1 ? 'item' : 'items'`." That is wrong for most languages. Use CLDR plural rules through your i18n library, and remember Hermes needs an `Intl.PluralRules` polyfill, for i18next and for Lingui.

> [!TRAP]
> "We translate by concatenating pieces: `t('hello') + ' ' + name + '!'`." Word order differs between languages, and translators cannot see the full sentence. Use interpolation in one message: `t('greeting', { name })`.

> [!TRAP]
> "`I18nManager.forceRTL(true)` flips the layout immediately." It applies fully only on the next app start or reload; until then iOS shows no change and Android can show a mix. Plan a reload when the user switches between LTR and RTL languages.

> [!WARNING]
> Custom modals and bottom sheets built from absolutely positioned views do not trap screen reader focus. Users can swipe to controls behind the overlay. Use native modals, or set `aria-modal` on iOS and hide the background with `aria-hidden` on Android.

> [!WARNING]
> `Intl` behaviour in Jest (Node with full ICU) differs from Hermes on devices. A formatter that passes tests can ignore options on iOS Hermes. Test critical formatting in release builds on both platforms.

> [!SENIOR]
> A senior answer treats accessibility and localisation as system properties, not tickets: required props in design system components, lint rules, automated checks in tests, manual screen reader passes in the release checklist, pseudo-localisation in QA builds, and translation pipelines in CI. It also names the legal context (European Accessibility Act, ADA) and the business case (larger market, fewer support tickets, better store ratings).

## Interview questions

### Q1. How does VoiceOver or TalkBack know what is on a React Native screen?

React Native renders real native views, and the screen reader reads their native accessibility properties, exactly like a native app. Fabric creates a `UIView` or Android `View` for each host component that survives view flattening, and React Native copies our accessibility props onto it: on iOS `isAccessibilityElement`, label, traits and value; on Android focusability, content description and node info through an accessibility delegate.

So there is no separate accessibility tree we build in JavaScript. We describe name, role, state, value and grouping with props, and the platform does the rest. A view with `accessible` is never flattened away, but a plain `View` with only a label or role can be, so I set `accessible` on any `View` that should be an element. The practical consequence is that we must test on both platforms, because the two screen readers phrase things differently and some props are platform-specific.

### Q2. What is the difference between `accessibilityRole` and `role`, and between `accessibilityLabel` and `aria-label`?

They do the same job with different naming. The `role` and `aria-*` props were added to align React Native with web standards, which helps code shared with React Native Web and makes web developers productive. `role` takes precedence over `accessibilityRole` if both are set. Some value names differ: `heading` versus `header`, `img` versus `image`, `slider` versus `adjustable`, `searchbox` versus `search`.

State follows the same pattern: `aria-checked`, `aria-disabled`, `aria-selected`, `aria-expanded` and `aria-busy` replace fields of `accessibilityState`, and `aria-valuemin`, `aria-valuemax`, `aria-valuenow` and `aria-valuetext` replace `accessibilityValue`. Some `aria-*` props are platform-specific, for example `aria-live` and `aria-labelledby` are Android, `aria-modal` is iOS. I pick one style per codebase and enforce it with lint rules so components do not mix both.

### Q3. How would you make a product card with an image, title, price, rating and a favourite button accessible?

The card should be one stop for the screen reader, with a natural label, and the favourite button should still be reachable. I set `accessible` on the card container with `role="button"` if tapping opens the product, and write an explicit label: "Blue running shoes, 89 pounds, rated 4.5 out of 5, 212 reviews". Concatenated child text would read "4.5", "(212)" which is unclear.

Grouping makes the favourite button unreachable with VoiceOver, so I expose it as an accessibility action on the card: `accessibilityActions` with a "Add to favourites" or "Remove from favourites" label and an `onAccessibilityAction` handler. VoiceOver offers it in the actions rotor, TalkBack in its actions menu. The image inside is decorative in this context, so it does not need its own label. And I check the touch targets and that the price uses `Intl` formatting for the user's locale.

### Q4. When do you need `AccessibilityInfo.announceForAccessibility` and when do you move focus instead?

Announcements are for transient feedback where the user should stay where they are: "Item added to basket", "Saved", "12 results". I use `announceForAccessibilityWithOptions` with `queue: true` on iOS so it does not cut off what VoiceOver is reading. On Android, a live region with `aria-live="polite"` on the message view is often more natural.

Moving focus is for when the user's next task is somewhere else: after a form submission fails, focus the first invalid field; after opening a custom panel, focus its heading. I use `AccessibilityInfo.sendAccessibilityEvent(ref.current, 'focus')`, since `setAccessibilityFocus` is deprecated, and the target must be `accessible`. I avoid moving focus for every update, because unexpected jumps disorient users more than silence.

### Q5. What is wrong with this code?

```tsx
<View style={styles.row}>
  <Image source={heartIcon} />
  <TouchableOpacity onPress={toggle} testID="favourite">
    <Image source={liked ? heartFilled : heartOutline} style={{ width: 16, height: 16 }} />
  </TouchableOpacity>
</View>
```

Several things. The touchable has no label and no role, so TalkBack says only "Unlabelled" and VoiceOver has no name or role to read, and `testID` is not read by screen readers. The state is invisible: liked versus not liked is only a different image, so it needs exposed state: a `switch` role with `aria-checked`, or a label that changes with the state. The target is 16 by 16 points, far below 44 by 44, so it needs padding or `hitSlop`. The first `Image` is decorative; images are not accessibility elements by default, so leave it that way rather than adding a label. And `TouchableOpacity` works but `Pressable` is the current primitive.

```tsx
<Pressable
  role="switch"
  aria-label="Favourite"
  aria-checked={liked}
  onPress={toggle}
  hitSlop={14}
  testID="favourite"
>
  <Image source={liked ? heartFilled : heartOutline} style={{ width: 16, height: 16 }} />
</Pressable>
```

### Q6. How do you support large text sizes properly?

Let text scale, which is the default, and design layouts that grow: no fixed heights on text containers, wrapping rows, flexible spacing, and enough vertical room in lists. Read the scale with `useWindowDimensions().fontScale` and switch layouts above a threshold, for example stack a label and value vertically at 1.5 and above. For the few elements that truly cannot grow, such as tab bar labels, set `maxFontSizeMultiplier` on that element, and on iOS consider `accessibilityShowsLargeContentViewer` so a long press shows the enlarged label.

What I push back on is `allowFontScaling={false}` globally through `Text.defaultProps` or a wrapper. It breaks the app for exactly the users who need it, and it is the kind of shortcut that fails an accessibility audit. In the design system I add a Storybook or screenshot test at the largest accessibility text size so regressions are visible.

### Q7. How should an app respond to reduce motion?

Reduce motion is a request to avoid large movement such as parallax, sliding or zooming transitions and auto-playing animations, which can cause discomfort or nausea for people with vestibular disorders. It does not mean "no animation": short fades and colour changes are fine.

I read it with `AccessibilityInfo.isReduceMotionEnabled()` and subscribe to `reduceMotionChanged`, or use Reanimated's `useReducedMotion()`, and put it in a theme or motion context so components choose a calm variant. On Android the value is also true when developers turn animations off, which is convenient for testing. iOS also offers `prefersCrossFadeTransitions()` for apps that want to follow that preference precisely.

### Q8. How do you test accessibility in a React Native app?

At several levels. In unit and component tests, React Native Testing Library's queries by role and accessible name (`getByRole('button', { name: 'Delete' })`) double as accessibility checks: if a test cannot find a control by role and name, neither can a screen reader. Matchers such as `toBeDisabled` and `toBeChecked` check state.

Statically, an ESLint plugin for React Native accessibility catches missing labels and invalid roles. In the design system, required label props on icon-only components make the mistake impossible.

Manually, a VoiceOver and TalkBack pass through key flows before each release, plus the largest text size, bold text, reduce motion, dark mode and RTL. Tools help: Xcode's Accessibility Inspector and Google's Accessibility Scanner on Android. For high-stakes apps, sessions with users who rely on assistive technology find things no checklist does.

### Q9. How do you handle custom modals and bottom sheets for screen readers?

The issue is focus containment. The built-in `Modal` creates a native presentation, so VoiceOver and TalkBack treat it as modal and the background is unreachable. A custom overlay made of absolutely positioned views is just another view in the same hierarchy, so screen reader users can swipe out of it to controls behind.

For custom overlays I set `aria-modal` (or `accessibilityViewIsModal`) on the overlay container for iOS, and hide the rest of the screen with `aria-hidden` or `importantForAccessibility="no-hide-descendants"` on Android while it is open. I move focus to the sheet's title when it opens and back to the trigger when it closes, support the iOS escape gesture with `onAccessibilityEscape`, and make sure there is a visible, labelled close button. Where possible I prefer native sheet implementations, which get this right for free.

### Q10. What does this render for screen readers, and how would you fix it?

```tsx
<View>
  <Text style={styles.label}>Email</Text>
  <TextInput value={email} onChangeText={setEmail} />
  {error && <Text style={styles.error}>{error}</Text>}
</View>
```

The text field has no accessible name tied to it. On iOS the visible "Email" text is a separate element, so VoiceOver reads "text field" with no name; on Android it may read the placeholder if any. The error message appears silently and is not associated with the field.

Fix: give the input a name with `aria-label="Email"` (or on Android link it with `aria-labelledby` to the label's `nativeID`), make the error part of what the field announces or announce it when it appears with a live region on Android and an announcement on iOS, and move focus to the first invalid field after a failed submit. Also set `autoComplete="email"`, `keyboardType="email-address"` and `textContentType="emailAddress"` so assistive features and password managers work.

### Q11. How do you choose between i18next and Lingui for a React Native app?

Both are good; the difference is workflow. i18next uses keys: the code says `t('checkout.payButton')` and JSON files hold the text per language. It has a big ecosystem, namespaces and lazy loading, and TypeScript declaration merging gives type-safe keys and interpolation names. The downside is that keys and English text drift apart, and unused keys accumulate.

Lingui puts the source text in the code through macros (`<Trans>Pay now</Trans>`, `` t`Pay now` ``), extracts messages with a CLI, and compiles catalogues at build time using ICU MessageFormat. Developers read real text in the code and translators get context, and compiled catalogues are small. The cost is a Babel or SWC macro plugin in the Metro pipeline and an extract-and-compile step in CI.

For a team with existing i18next experience and a translation management system built around keys, I would stay with i18next. For a new app where developers write most source copy, Lingui is attractive. Either way I would add CI checks for missing translations.

### Q12. Why do plurals break on React Native with Hermes, and how do you fix them?

Plural selection depends on CLDR rules: English has `one` and `other`, Polish `one`, `few`, `many` and `other`, Arabic six categories. Libraries ask `Intl.PluralRules` which category a number falls into; recent i18next versions rely on it entirely. Hermes implements `Intl.Collator`, `NumberFormat` and `DateTimeFormat` with platform backing, but it does not provide `Intl.PluralRules`.

So the fix is to load the FormatJS polyfills (`@formatjs/intl-pluralrules` and its dependencies `intl-getcanonicallocales` and `intl-locale`) at startup before i18next initialises, importing locale data only for the languages we ship to keep the bundle small. Then I add tests for each shipped language with values like 0, 1, 2, 5, 22 and 1.5, because those exercise different categories.

### Q13. What does this print with `pl` as the language, assuming the Polish resources shown earlier?

```typescript
console.log(t('basket.itemCount', { count: 1 }));
console.log(t('basket.itemCount', { count: 3 }));
console.log(t('basket.itemCount', { count: 5 }));
console.log(t('basket.itemCount', { count: 22 }));
```

With a working `Intl.PluralRules` it prints "1 produkt" (`one`), "3 produkty" (`few`), "5 produktów" (`many`) and "22 produkty" (`few`, because Polish numbers ending in 2 to 4, except 12 to 14, are `few`).

Without the polyfill on Hermes, current i18next versions silently fall back to a simple rule, `one` for 1 and `other` for everything else, so you get "3 produktu" and "5 produktu" with no warning. Jest runs on Node, which has full `Intl`, so tests pass while the device shows the wrong forms. That is why the polyfills are imported in the app entry and plural behaviour is checked on a device build.

### Q14. How do you support right-to-left languages in React Native?

React Native mirrors layout through `I18nManager`. When RTL is on, Yoga lays out `row` from right to left, and `start` and `end` styles follow the direction. So I write shared components with `marginStart`, `paddingEnd` and `start` instead of `left` and `right`, mirror directional icons like back arrows and chevrons with a `scaleX` transform based on `I18nManager.isRTL`, and leave `textAlign` unset or `auto` so text follows its writing direction.

Direction is set up at startup: `I18nManager.allowRTL` and `forceRTL` take full effect only after a reload, so switching between English and Arabic in the app needs a reload, which I do with `Updates.reloadAsync()` in Expo apps. In Expo, the localisation config plugin has `supportsRTL` and `forcesRTL`. And I test with a real RTL language in QA builds, including gestures such as swipe-back and carousels, which often assume left to right.

### Q15. Why should you use `Intl` formatters instead of building strings for dates, numbers and money?

Because conventions vary: decimal and grouping separators, currency symbol position, date order, 12 or 24-hour time, calendars and numbering systems. `Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })` gives "1.234,56 €" while the same amount for Irish English is "€1,234.56". Hand-built strings get these wrong and are untranslatable.

I keep money in minor units as integers and format at the edge, always pass the currency explicitly instead of inferring it from the locale, and pass a time zone for dates that must show in a specific zone (a flight's local departure). On Hermes, `NumberFormat` and `DateTimeFormat` exist with some option gaps per platform, so critical formats get a release-build test on both platforms.

### Q16. How do you let users change the app language, and should you build an in-app picker?

The preferred path is the system's per-app language setting: Android 13 and later and iOS both let users choose a language per app in Settings, and `expo-localization`'s `supportedLocales` config plugin option declares the supported languages so the setting appears. This also localises native parts such as permission prompts and system date pickers, and the app simply reads the chosen locale.

An in-app picker is still useful when users expect it (travel apps, language learning) or when supporting older Android versions. Then I store the choice, call `i18n.changeLanguage`, update the `Intl` locale passed to formatters, and reload the app if direction changes. I also make sure the server knows the language through an `Accept-Language` header so text and emails produced by the server match.

### Q17. How do you catch untranslated strings and layout problems before release?

Automation first. A lint rule flags raw string literals inside `Text` in feature code. A CI script checks that every key in the base catalogue exists in every other catalogue and that interpolation variables match. Typed keys with i18next's `CustomTypeOptions` make unknown keys a compile error.

Then a pseudo-locale build: every string is accented and lengthened by roughly a third, so any plain English text on screen is a hard-coded string, and truncation and fixed-width layouts show up immediately. QA also runs a long language such as German or Finnish, a real RTL language, and the largest text size, ideally captured in screenshot tests per locale for key screens.

### Q18. As a lead, how would you make accessibility and localisation part of the definition of done?

By making the right thing the default and the wrong thing visible. In the design system, interactive components require labels, expose roles and states correctly, enforce minimum target sizes and use `start` and `end` styles, so feature teams inherit good behaviour. Lint rules and tests (queries by role and name) catch regressions in review.

In the process, the definition of done includes: copy goes through the translation pipeline, no hard-coded strings, a screen reader check of the new flow on both platforms, the largest text size and RTL checked in screenshots, and reduce motion respected for new animations. Each release has a short manual accessibility pass on the main journeys.

I would also measure: track accessibility bugs as a category, include assistive-technology users in research when possible, and explain the business and legal context, since the European Accessibility Act applies to many apps sold in the EU from June 2025. That makes it a product priority, not an engineer's side project.

## Problem solving

### Problem 1: Make a booking card accessible and localisable

A teammate wrote this card. Make it accessible and translatable without changing its look.

```tsx
export function BookingCard({ booking, onCancel }: { booking: Booking; onCancel: () => void }) {
  return (
    <TouchableOpacity onPress={() => openBooking(booking.id)} style={styles.card}>
      <Image source={{ uri: booking.hotelImage }} style={styles.image} />
      <Text style={styles.title}>{booking.hotelName}</Text>
      <Text>{booking.nights + ' nights - $' + booking.price}</Text>
      <Text>{booking.checkIn.toDateString()}</Text>
      <TouchableOpacity onPress={onCancel}>
        <Image source={closeIcon} style={{ width: 14, height: 14 }} />
      </TouchableOpacity>
    </TouchableOpacity>
  );
}
```

#### Solution

Issues: no explicit label, so the outer touchable joins its texts into one stop with the raw price and date ("Sea View, 2 nights - $240, Tue Jan 05 2027"); a nested, unlabelled 14-point cancel button that VoiceOver cannot reach, because the outer touchable groups its children; string concatenation that cannot be translated, with an English-only plural; and a hard-coded dollar sign and `toDateString()` that ignore the locale.

```tsx
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatMoney, formatShortDate } from '../i18n/format';

const closeIcon = require('../assets/close.png');

type Booking = {
  id: string;
  hotelName: string;
  hotelImage: string;
  nights: number;
  priceMinor: number;
  currency: string;
  checkIn: Date;
  timeZone: string;
};

export function BookingCard({
  booking,
  onOpen,
  onCancel,
}: {
  booking: Booking;
  onOpen: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const price = formatMoney(booking.priceMinor, booking.currency, i18n.language);
  const date = formatShortDate(booking.checkIn, i18n.language, booking.timeZone);
  const nights = t('booking.nights', { count: booking.nights });   // plural-aware

  return (
    <Pressable
      role="button"
      aria-label={t('booking.cardLabel', { hotel: booking.hotelName, nights, price, date })}
      onPress={() => onOpen(booking.id)}
      accessibilityActions={[{ name: 'cancel', label: t('booking.cancel') }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'cancel') onCancel(booking.id);
      }}
      style={styles.card}
    >
      {/* Images are not accessibility elements unless made accessible, so no extra stop here. */}
      <Image source={{ uri: booking.hotelImage }} style={styles.image} />
      <Text style={styles.title}>{booking.hotelName}</Text>
      <Text>{t('booking.summary', { nights, price })}</Text>
      <Text>{date}</Text>
      {/* Visible button for touch users; screen reader users get the custom action. */}
      <Pressable
        onPress={() => onCancel(booking.id)}
        hitSlop={15}
        aria-label={t('booking.cancel')}
        role="button"
        style={styles.cancel}
      >
        <Image source={closeIcon} style={{ width: 14, height: 14 }} />
      </Pressable>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, borderRadius: 12, gap: 4 },
  image: { height: 120, borderRadius: 8 },
  title: { fontSize: 17, fontWeight: '600' },
  cancel: { position: 'absolute', top: 8, end: 8 },   // end, not right, for RTL
});
```

Resources (English):

```json
{
  "booking": {
    "nights_one": "{{count}} night",
    "nights_other": "{{count}} nights",
    "summary": "{{nights}}, {{price}}",
    "cardLabel": "{{hotel}}, {{nights}}, {{price}}, check-in {{date}}",
    "cancel": "Cancel booking"
  }
}
```

The card reads as one natural sentence, cancel is reachable as an action (TalkBack may also stop on the labelled button), the visible button has a large enough target, and every string, plural, price and date follows the user's locale.

### Problem 2: Fix the localisation bugs

Find the bugs in this setup and explain the fix for each.

```typescript
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import * as Localization from 'expo-localization';

i18n.use(initReactI18next).init({
  resources,
  lng: Localization.getLocales()[0].languageTag,   // e.g. "pt-BR"
});

export const greet = (name: string) => i18n.t('hello') + ', ' + name;
export const items = (n: number) => `${n} ${n === 1 ? i18n.t('item') : i18n.t('items')}`;
export const switchToArabic = () => {
  i18n.changeLanguage('ar');
  I18nManager.forceRTL(true);
};
```

#### Solution

1. **No fallback, and only the first language counts.** i18next tries `pt` for `pt-BR` by itself, but there is no `fallbackLng` and the user's second choice is never tried, so a user whose first language is not in `resources` sees keys. Match the user's ordered locales against supported languages (`languageTag`, then `languageCode`) and set `fallbackLng: 'en'`.
2. **No `Intl.PluralRules` polyfill.** On Hermes, i18next plural resolution needs it. Import the FormatJS polyfills and locale data before `init`.
3. **Concatenation in `greet`.** Word order and punctuation vary by language. Use one message with interpolation: `"greeting": "Hello, {{name}}"` and `t('greeting', { name })`.
4. **Hand-rolled plurals in `items`.** Wrong for most languages. Use `t('itemCount', { count: n })` with `_one`, `_few`, `_many`, `_other` keys per language.
5. **RTL switch without reload.** `forceRTL` applies fully only after a restart, so until the next launch the Arabic text appears in a left-to-right layout on iOS and can appear in a partly mirrored one on Android. Call `allowRTL(true)`, `forceRTL(true)` and then reload (`Updates.reloadAsync()`), and do it only when the direction actually changes.
6. **Non-reactive helpers.** `greet` and `items` read `i18n.t` outside React, so components using their results will not re-render on language change. Use `useTranslation()` inside components, or re-render the tree on `languageChanged`.

## Recap

- React Native renders native views, so VoiceOver and TalkBack read native accessibility properties set from props. Test on both platforms.
- Name, role, state, value: `aria-label`, `role`, `aria-checked` and friends, or the older `accessibility*` props. `role` wins over `accessibilityRole`. Pick one style and lint for it.
- Group cards with `accessible`, write natural labels, and expose secondary controls as accessibility actions.
- Announce transient results, move focus with `sendAccessibilityEvent(ref, 'focus')` only when the task moves, and contain focus in custom overlays.
- Respect user settings with `AccessibilityInfo`: screen reader, reduce motion, bold text, contrast, timeouts. Never disable font scaling globally; adapt layouts.
- Targets of 44 points or 48 dp, WCAG contrast, never colour alone.
- i18next (keys, huge ecosystem, typed keys) or Lingui (source text, compiled ICU catalogues). Detect locales with `expo-localization` or `react-native-localize`, with a fallback chain.
- Plurals follow CLDR categories; Hermes lacks `Intl.PluralRules`, so polyfill it. Format with `Intl` and test formats on device.
- RTL: `start` and `end` styles, mirrored directional icons, reload after changing direction. Prefer per-app language settings.
- Pseudo-localisation, CI catalogue checks and screen reader passes make both topics part of the definition of done.
