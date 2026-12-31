---
title: Accessibility & Localization
summary: How TalkBack and other assistive services read your UI through the accessibility tree, semantics in Views and Compose (labels, roles, merging, traversal, actions), touch targets, font scaling to 200%, contrast, automated accessibility testing, and localization from resources and plurals to RTL, per-app languages and locale-aware formatting.
level: advanced
tags: [android, kotlin, accessibility, talkback, semantics, compose, font-scaling, localization, i18n, rtl, plurals, per-app-language]
checked: 2026-12-23
---

## Overview

Accessibility and localization are two halves of the same question: does the app work for everyone who installs it, whatever their abilities, language, script or regional conventions? Both are cheap when designed in and expensive to retrofit, and both are now legal and commercial requirements rather than nice-to-haves. The European Accessibility Act has applied to many consumer digital services (banking, e-commerce, transport, e-books) in the EU since 28 June 2025, and most apps that grow internationally hit RTL scripts and complex plural rules quickly.

Interviewers ask because the answers reveal how well you understand the UI toolkit itself: how Compose turns modifiers into a semantics tree, why `Modifier.clickable` merges its children, why a fixed `height` breaks at 200% font scale, how Android picks a resource for `sr-Latn-RS`, and why the per-app language picker shows a language Play never installed. At senior level they also want process: how you make a team ship accessible, translated features by default, and how you test them in CI.

## How it works under the hood

### How TalkBack sees your app

Assistive technologies (TalkBack, Switch Access, Voice Access, Select to Speak, braille displays) are **accessibility services**. They never see your pixels or your composables. They see a tree of `AccessibilityNodeInfo` objects that the system builds from your app on request, and a stream of `AccessibilityEvent`s (focus moved, content changed, window state changed).

```mermaid
flowchart LR
  A["Views: View.onInitializeAccessibilityNodeInfo and AccessibilityDelegate"] --> C["AccessibilityNodeInfo tree"]
  B["Compose: semantics modifiers build the semantics tree"] --> D["AndroidComposeView accessibility delegate"]
  D --> C
  C --> E["system_server: AccessibilityManagerService"]
  E --> F["TalkBack, Switch Access, Voice Access"]
  F -->|"actions: click, scroll, custom"| E
  E -->|"performAction"| A
  E -->|"performAction"| D
```

- In **Views**, each `View` fills in its own node: text, `contentDescription`, class name (which TalkBack turns into a role such as "Button"), checked state, actions. You customise it with `AccessibilityDelegateCompat` or the `ViewCompat` helpers.
- In **Compose**, there is one `AndroidComposeView` in the View hierarchy. Composables contribute **semantics** through modifiers (`clickable`, `toggleable`, `semantics`, text and image composables), which form a **semantics tree** alongside the layout tree. A delegate inside `AndroidComposeView` translates semantics nodes into virtual `AccessibilityNodeInfo`s and routes actions back to the right `onClick` or custom action.

When TalkBack focuses a node it reads the state ("checked", "expanded", or your `stateDescription`), the label (text or content description) and the role, by default in that order (the user can change the order in TalkBack's verbosity settings), then hints such as "Double-tap to activate" or the click label you supplied.

### Semantics properties in Views and Compose

| Concept | Views | Compose | TalkBack reads |
| --- | --- | --- | --- |
| Label | `android:text`, `android:contentDescription`, `android:labelFor` | `Text`, `contentDescription` on `Icon`/`Image`, `semantics { contentDescription = ... }` | "Delete message" |
| Role | Class name (`Button`, `CheckBox`), `AccessibilityNodeInfoCompat.roleDescription` | `Role.Button`, `Role.Switch`, `Role.Checkbox`, `Role.Tab`, `Role.Image` | "Switch" |
| State | `isChecked`, `ViewCompat.setStateDescription` | `toggleable`/`selectable` state, `stateDescription` | "On", "Selected", "3 of 5 stars" |
| Heading | `android:accessibilityHeading`, `ViewCompat.setAccessibilityHeading` | `semantics { heading() }` | "Heading", and lets users jump between headings |
| Click label | `ViewCompat.replaceAccessibilityAction(ACTION_CLICK, label)` | `clickable(onClickLabel = ...)` | "Double-tap to open details" |
| Custom actions | `ViewCompat.addAccessibilityAction` | `semantics { customActions = ... }` | Listed in TalkBack's actions menu |
| Live region | `android:accessibilityLiveRegion="polite"` | `semantics { liveRegion = LiveRegionMode.Polite }` | Announces changes without moving focus |
| Pane title | `ViewCompat.setAccessibilityPaneTitle` | `semantics { paneTitle = ... }` | Announces when a pane appears |
| Hidden | `importantForAccessibility="no"` | `semantics { hideFromAccessibility() }`, `clearAndSetSemantics { }` | Nothing |
| Error | `TextInputLayout.error` | `semantics { error("...") }` | "Error: invalid email" |

Decorative images take `contentDescription = null` in Compose (or `importantForAccessibility="no"` in Views). Do not put "image of" or "button" in labels: the role already says it.

### Merging and grouping

Screen reader users move one focusable item at a time, so a list row made of an avatar, a name, a timestamp and an unread badge should be **one stop**, not four. Grouping controls that:

- In Compose, `Modifier.semantics(mergeDescendants = true) { }` merges the semantics of all descendants into this node. `clickable`, `toggleable` and `selectable` **merge by default**, which is why a clickable `Row` reads all its texts as one item. A child that is itself clickable or merges (a nested button) stays a separate stop.
- `Modifier.clearAndSetSemantics { contentDescription = "..." }` replaces everything below with exactly what you set, useful for a custom rating bar or a chart whose children would read as noise.
- In Views, make the container `focusable` (or `screenReaderFocusable` on API 28+, via `ViewCompat.setScreenReaderFocusable`) and its children non-important, or let `ViewGroup` aggregate child text.

Compose tests can inspect both trees: the **merged** tree (what TalkBack sees, the default for finders) and the **unmerged** tree (`useUnmergedTree = true`), where each `Text` is still its own node.

### Traversal order

By default TalkBack moves top to bottom, then start to end, based on node bounds. That fails for layouts where visual reading order differs from geometry: a card with a floating action button, a two-column form, an overlay. Fixes:

- Compose: `semantics { isTraversalGroup = true }` makes a container a unit that is fully traversed before moving on; `semantics { traversalIndex = -1f }` moves a node earlier within its group (lower values first, default 0).
- Views: `android:accessibilityTraversalBefore` and `android:accessibilityTraversalAfter`, or reorganise the hierarchy.

The best fix is often structural: put elements in the layout in the order you want them read.

### Actions instead of gestures

Swipe-to-delete, long-press menus and drag-to-reorder are invisible to screen reader and switch users, because their gestures are captured by the service. Every gesture-only feature needs an **accessibility action**: a custom action ("Delete", "Archive", "Move up") that TalkBack lists in its actions menu and that Switch Access and Voice Access can trigger. In Compose, `customActions`; in Views, `ViewCompat.addAccessibilityAction`.

### Announcements and dynamic content

When content changes without a focus change (a validation error, a cart total, a download finishing), users need to hear it. Prefer **semantic** mechanisms:

- A **live region** on the text that changes (`Polite` waits for current speech, `Assertive` interrupts and should be rare).
- A **pane title** on dialogs, bottom sheets and screens so their appearance is announced.
- Moving accessibility focus to a newly shown error field.

`View.announceForAccessibility` was deprecated in Android 16 (API 36): the spoken announcement can interrupt or be missed, and it gives nothing lasting to assistive technologies other than speech. Treat it as a last resort in legacy code.

### Touch targets

Material and the Android accessibility guidelines ask for touch targets of at least **48 x 48 dp**, even when the visible icon is 24 dp. Compose already extends the touch area of a smaller `clickable` to 48 dp, but it reserves no layout space, so neighbouring targets can overlap. Material 3 components add `Modifier.minimumInteractiveComponentSize()`, which reserves the space (controlled by `LocalMinimumInteractiveComponentSize`). Custom clickable composables do not reserve it automatically: add the modifier, or use `IconButton`. In Views, set `minWidth`/`minHeight` or padding, or extend the hit area with a `TouchDelegate`. Accessibility Scanner flags anything smaller.

### Font scaling to 200% and non-linear scaling

Users pick a font size in settings, multiplied into `Configuration.fontScale`. Text sized in **sp** follows it; text in dp does not, and must not be used for content.

Android 14 raised the maximum font scale to **200%** and made scaling **non-linear**: small text grows by the full factor while large text (headlines that are already big) grows less, so a 200% setting does not make a 32 sp title twice as tall. The conversion lives in a `FontScaleConverter` chosen by the system; in Views use `TypedValue.applyDimension(COMPLEX_UNIT_SP, ...)` (and `TypedValue.deriveDimension` on API 34+ to convert back), never `sp * fontScale`, and in Compose convert with `TextUnit.toDp()` / `toPx()` from `Density`, which apply the same curve. Set line heights in sp too, or they will clip.

What breaks at 200%:

- Fixed heights on rows, buttons and app bars clip text. Use `heightIn(min = ...)` and let content grow.
- Horizontal rows of text overflow. Allow wrapping, or switch to a vertical layout when the text does not fit (`FlowRow`, or measuring with constraints).
- Text inside images cannot scale at all.
- Truncation with ellipsis hides essential information; prefer wrapping and scrolling.

Display size (density) also changes: test with the largest display size and the largest font together.

### Colour and contrast

WCAG 2.x (the standard most accessibility laws reference) asks for a contrast ratio of at least **4.5:1** for normal text and **3:1** for large text (about 18 pt regular or 14 pt bold) and for meaningful non-text elements such as icons and input borders. Accessibility Scanner checks these ratios on real screens.

Two design rules matter as much as ratios: never use colour as the only signal (an error field needs an icon or text, not just red), and check both light and dark themes and dynamic colour, where the wallpaper decides your palette. Android 14 added a system contrast preference (`UiModeManager.getContrast()`); Material 3 colour schemes can be generated at standard, medium and high contrast to respect it.

### Other assistive settings

- **Switch Access and keyboards**: every action must be reachable by focus traversal; in Compose, make sure custom controls are `focusable` and react to key events, and that focus order makes sense with `Tab` and D-pad.
- **Voice Access**: users say the visible label ("tap Send"), so the accessibility label should contain the visible text rather than a different phrase.
- **Remove animations**: when the user disables animations, `ValueAnimator.areAnimatorsEnabled()` returns false; avoid conveying meaning only through motion and skip autoplaying carousels.
- **Timeouts**: `AccessibilityManager.getRecommendedTimeoutMillis()` gives the user's preferred minimum for auto-dismissing UI such as snackbars with actions.

### Testing accessibility

| Tool | What it finds | When |
| --- | --- | --- |
| Android Lint | Missing `contentDescription` on `ImageView`, `ClickableViewAccessibility`, hard-coded text | Every build |
| Accessibility Test Framework in Espresso (`AccessibilityChecks.enable()`) | Small targets, missing labels, low contrast, duplicate labels, during every Espresso action | Instrumented tests |
| Compose `enableAccessibilityChecks()` (`ui-test-junit4-accessibility`, Compose 1.8+) | The same ATF checks on Compose nodes when tests perform actions | Compose UI tests |
| Accessibility Scanner app | ATF checks on any screen on a real device, with suggestions | Manual and QA passes |
| Screenshot tests at font scale 2.0 and RTL | Clipping, overflow, mirroring regressions | CI |
| TalkBack, Switch Access, Voice Access by hand | Reading order, announcements, whether a flow actually makes sense | Feature sign-off |

Automated checks find the mechanical problems; whether "Button, unlabelled" or a confusing reading order makes a checkout unusable only shows up when someone completes the flow with TalkBack.

### How Android picks localized resources

Resources live in qualified directories: `values-fr`, `values-es-rMX`, `values-b+sr+Latn` (BCP 47 form for scripts), `values-ldrtl` for right-to-left layouts. Since Android 7 (API 24) the user has an ordered **locale list**, and resolution uses ICU's knowledge of language relationships:

```mermaid
flowchart TD
  A["User locale list: es-MX, then en-GB"] --> B["values-es-rMX exists?"]
  B -->|"yes"| C["Use es-MX"]
  B -->|"no"| D["Parents es-419 then es, or another region such as es-rUS?"]
  D -->|"yes"| E["Use the closest Spanish"]
  D -->|"no"| F["Next locale en-GB: values-en-rGB or values-en?"]
  F -->|"yes"| G["Use English"]
  F -->|"no"| H["Default values directory"]
```

Rules that follow from this:

- The **default** `values/strings.xml` must contain every string; a string missing from the default and from the matched locale crashes with `Resources.NotFoundException`.
- Region-specific folders override only what differs; put the bulk in the language folder.
- The language of the default folder should be declared (`resources.properties` with `unqualifiedResLocale`) so tools and the per-app language list know it.

### Strings, plurals and messages

- **Never concatenate** translated fragments (`getString(R.string.hello) + name`). Word order differs between languages. Use format arguments (`%1$s`), positional so translators can reorder them.
- **Plurals** follow CLDR rules with six categories: `zero`, `one`, `two`, `few`, `many`, `other`. English uses `one` and `other`; Polish uses `one`, `few`, `many`, `other`; Arabic uses all six; Japanese uses only `other`. Write `<plurals>` and call `getQuantityString(id, count, count)` (the count twice: once to choose the form, once to format). Do not use plurals to special-case zero in English ("No messages"): `zero` is a grammatical category that English never selects, so use a separate string.
- **Gender and selection**: `android.icu.text.MessageFormat` (API 24+) supports ICU `select` and `plural` inside one message for sentences like "{name} liked {gender, select, female {her} male {his} other {their}} photo". Android 14 added the Grammatical Inflection API, which lets an app declare the user's grammatical gender so languages such as French pick correctly inflected resources.
- Mark non-translatable strings with `translatable="false"`, and protect placeholders and brand names with `<xliff:g>` so translators do not change them.
- Give translators **context**: a comment on each string, screenshots, and maximum length where a layout is tight. Text in many languages is noticeably longer than English, and some (German, Finnish) have long compound words that cannot wrap.

### Locale-aware formatting

Numbers, currencies, dates, times, units and lists must be formatted for the user's locale, not hard-coded:

| Value | Wrong | Right |
| --- | --- | --- |
| Number | `"%.2f".format(x)` with default locale assumptions, or string concatenation | `NumberFormat.getInstance(locale)`, `android.icu.text.NumberFormat` |
| Money | `"$" + amount` | `NumberFormat.getCurrencyInstance(locale)` with the currency from the server, `BigDecimal` amounts |
| Date | `SimpleDateFormat("MM/dd/yyyy")` | `DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)`, `DateFormat.getBestDateTimePattern(locale, "MMMd")` |
| Time | Always 12-hour | `DateFormat.is24HourFormat(context)` to choose the skeleton `"Hm"` or `"hm"` (`"jm"` follows the locale, not the user's 24-hour setting) |
| Relative time | "3 days ago" hard-coded | `DateUtils.getRelativeTimeSpanString`, `android.icu.text.RelativeDateTimeFormatter` |
| Lists | `joinToString(", ")` | `android.icu.text.ListFormatter.getInstance(locale)` |

Use `Locale.US` (or `Locale.ROOT`) deliberately for machine formats: protocol strings, file names, `toLowerCase` of identifiers. The classic bug is `"TITLE".lowercase()` with the default locale in Turkish, where `I` lowercases to the dotless `ı`.

Android 14 added **regional preferences** (temperature unit, first day of week, numbering system) that users set separately from language. They are added to the locale as extensions; AndroidX `LocalePreferences` reads them (and the hour cycle and calendar type). ICU formatters follow the numbering system, but you apply the temperature unit and first day of week yourself.

### Right-to-left layouts

Arabic, Hebrew, Persian and Urdu run right to left, and the whole layout mirrors: navigation icons, back arrows, progress, padding.

- Declare `android:supportsRtl="true"` and use `start`/`end` instead of `left`/`right` (Lint flags `RtlHardcoded`). Compose layouts mirror automatically through `LocalLayoutDirection`; `Modifier.padding(start = ...)` and `Modifier.offset(x = ...)` follow it, while `absolutePadding`, `absoluteOffset`, `graphicsLayer { translationX }` and `Canvas` coordinates do not.
- Mirror directional icons (`android:autoMirrored="true"` on vector drawables; Material's `Icons.AutoMirrored` set in Compose). Do not mirror icons that represent real objects or time (a clock, a play button in most guidelines, a checkmark).
- **Bidirectional text**: a user name in Latin script inside an Arabic sentence, or a phone number, can render in the wrong order. Wrap inserted values with `BidiFormatter.unicodeWrap` or use isolates (`\u2068 ... \u2069`).
- Test with the **pseudolocales**: `en-XA` (accented, expanded English, finds hard-coded and truncated strings) and `ar-XB` (mirrored, finds RTL problems), enabled with `isPseudoLocalesEnabled = true` on a debug build type.

### Per-app language preferences

Since Android 13 (API 33) users can choose a language per app in system settings, and apps can offer an in-app picker through `LocaleManager.setApplicationLocales`. AppCompat 1.6+ backports the API: `AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags("fr"))` works back to older versions (with `AppCompatActivity`, and with the `autoStoreLocales` metadata so AppCompat persists the choice).

```mermaid
sequenceDiagram
  participant User
  participant App
  participant LM as LocaleManager
  participant Play as Play language splits
  User->>App: "Pick French in the in-app picker"
  App->>Play: "If fr split not installed, request it"
  Play-->>App: "fr resources installed"
  App->>LM: "setApplicationLocales fr"
  LM-->>App: "Configuration change: locale and layout direction"
  App->>App: "Activities recreated with French resources"
```

Details interviewers probe:

- The system settings page lists only languages the app declares in a `LocaleConfig` (`res/xml/locales_config.xml` referenced by `android:localeConfig`), which AGP 8.1+ can generate from your resource folders with `generateLocaleConfig = true`.
- Android 14 lets the app change that list at runtime (`LocaleManager.setOverrideLocaleConfig`), for example when languages are server-driven.
- **App Bundle language splits**: by default Play installs only the resources for the device's languages. If the user picks another language in your picker, its strings are not on the device. Either request the language split with `SplitInstallManager` (`SplitInstallRequest.newBuilder().addLanguage(locale)`) before switching, or disable language splitting for small apps.
- A locale change is a configuration change (`locale` and `layoutDirection`); activities are recreated unless they handle it, and anything cached with old strings (notification channels' names, widgets, strings stored in a ViewModel) must refresh. Notification channel names are user-visible and need updating on locale change.
- Server content must follow the app language, not only the device language: send the app's locale in an `Accept-Language` header built from the per-app locale list.

## Code examples

### An accessible list row in Compose

```kotlin
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.Icon
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp

data class Conversation(val id: String, val name: String, val preview: String, val unread: Int, val starred: Boolean)

@Composable
fun ConversationRow(
    item: Conversation,
    onOpen: () -> Unit,
    onToggleStar: (Boolean) -> Unit,
    onArchive: () -> Unit,
    onDelete: () -> Unit,
) {
    val unreadText = pluralStringResource(R.plurals.unread_count, item.unread, item.unread)
    val archiveLabel = stringResource(R.string.action_archive)
    val deleteLabel = stringResource(R.string.action_delete)

    Row(
        modifier = Modifier
            // clickable merges descendants: name, preview and unread count read as one stop.
            .clickable(onClickLabel = stringResource(R.string.action_open_conversation), onClick = onOpen)
            .semantics {
                if (item.unread > 0) stateDescription = unreadText
                // Swipe gestures are invisible to TalkBack: expose them as actions.
                customActions = listOf(
                    CustomAccessibilityAction(archiveLabel) { onArchive(); true },
                    CustomAccessibilityAction(deleteLabel) { onDelete(); true },
                )
            }
            .heightIn(min = 72.dp) // a minimum, never a fixed height: text can grow to 200%
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(item.name, style = MaterialTheme.typography.titleMedium)
            Text(item.preview, style = MaterialTheme.typography.bodyMedium, maxLines = 2)
        }
        // A separate focus stop: it has its own action, so it does not merge into the row.
        IconToggleButton(checked = item.starred, onCheckedChange = onToggleStar) {
            Icon(
                imageVector = if (item.starred) Icons.Filled.Star else Icons.Outlined.StarOutline,
                contentDescription = stringResource(R.string.action_star), // state is read by the toggle
            )
        }
    }
}
```

With default settings TalkBack reads the row roughly as "3 unread messages, Ana Silva, See you at six, double-tap to open conversation, actions available", then the star as "Not checked, Star, checkbox" (the toggle's role is `Role.Checkbox`). `IconToggleButton` already enforces a 48 dp touch target.

### Headings, traversal groups, live regions and decorative content

```kotlin
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex

@Composable
fun CheckoutSummary(totalText: String, errorText: String?, onPay: () -> Unit) {
    Column(Modifier.semantics { paneTitle = "Checkout" }) {
        // Decorative illustration: null description, so TalkBack skips it.
        Image(painterResource(R.drawable.checkout_art), contentDescription = null)

        Text("Order summary", modifier = Modifier.semantics { heading() })

        // Each column is read completely before the next one, instead of row by row.
        Row {
            Column(Modifier.semantics { isTraversalGroup = true }) {
                Text("Subtotal")
                Text("Delivery")
            }
            Column(Modifier.semantics { isTraversalGroup = true }) {
                Text("£24.00")
                Text("£2.50")
            }
        }

        // The total changes when a coupon applies: announce it politely without moving focus.
        Text(totalText, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })

        if (errorText != null) {
            // Already before the button in the layout; -1f moves it to the very front, before the heading.
            Text(errorText, modifier = Modifier.semantics {
                liveRegion = LiveRegionMode.Polite
                traversalIndex = -1f
            })
        }
        Button(onClick = onPay) { Text("Pay now") }
    }
}
```

A two-column label and value table like this one is better modelled as rows (`Row { Text("Subtotal"); Text("£24.00") }` merged with `semantics(mergeDescendants = true)`), so "Subtotal, £24.00" is read together. The traversal group version shows the API; the row version is the better design.

### A custom control with `clearAndSetSemantics`

```kotlin
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.selectable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import kotlin.math.roundToInt

@Composable
fun RatingBar(rating: Int, onRatingChange: (Int) -> Unit, max: Int = 5) {
    Row(
        Modifier.clearAndSetSemantics {
            // One node that behaves like a slider instead of five unlabelled stars.
            contentDescription = "Rating"
            stateDescription = "$rating of $max stars"
            progressBarRangeInfo = ProgressBarRangeInfo(rating.toFloat(), 0f..max.toFloat(), steps = max - 1)
            setProgress { target ->
                onRatingChange(target.roundToInt().coerceIn(0, max))
                true
            }
        },
    ) {
        for (index in 1..max) {
            Icon(
                imageVector = if (index <= rating) Icons.Filled.Star else Icons.Outlined.StarOutline,
                contentDescription = null,
                modifier = Modifier.selectable(selected = index == rating, onClick = { onRatingChange(index) }),
            )
        }
    }
}
```

With `progressBarRangeInfo` and `setProgress`, TalkBack users adjust the rating with volume keys or swipe up and down, as on a native slider. Real code would use string resources with plurals for "of N stars".

### Views: actions, headings and state descriptions

```kotlin
import android.view.View
import android.widget.TextView
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat

fun bindMessageRow(row: View, title: TextView, isUnread: Boolean, onDelete: () -> Unit) {
    ViewCompat.setAccessibilityHeading(title, false)
    ViewCompat.setStateDescription(row, if (isUnread) "Unread" else null)

    // Better hint than "Double-tap to activate".
    ViewCompat.replaceAccessibilityAction(
        row, AccessibilityActionCompat.ACTION_CLICK, "Open message", null,
    )
    // Swipe-to-delete exposed as an action; returns an id you can remove on rebind.
    ViewCompat.addAccessibilityAction(row, "Delete") { _, _ ->
        onDelete()
        true
    }
}

/** Makes a custom View report itself as a switch with an on/off state. */
class SwitchLikeDelegate(private val isOn: () -> Boolean) : AccessibilityDelegateCompat() {
    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfoCompat) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        info.className = "android.widget.Switch"
        info.isCheckable = true
        info.isChecked = isOn()
    }
}
```

In a `RecyclerView`, adding an action with the same label replaces the old one, so rebinding "Delete" is safe. An action whose label changes ("Mute Ana") or that the new item does not support stays on the recycled row: keep its id and call `ViewCompat.removeAccessibilityAction(row, id)`. A view can hold at most 32 actions added this way.

### Automated accessibility checks in tests

```kotlin
import androidx.compose.ui.test.junit4.accessibility.enableAccessibilityChecks
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.espresso.accessibility.AccessibilityChecks
import org.junit.BeforeClass
import org.junit.Rule
import org.junit.Test

class CheckoutAccessibilityTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<CheckoutActivity>()

    @Test
    fun payFlowPassesAccessibilityChecks() {
        // ATF checks (touch target size, labels, contrast) run on every action from here on.
        composeRule.enableAccessibilityChecks()
        composeRule.onNodeWithText("Pay now").performClick()
    }

    companion object {
        @JvmStatic
        @BeforeClass
        fun enableEspressoChecks() {
            // For View-based screens tested with Espresso.
            AccessibilityChecks.enable().setRunChecksFromRootView(true)
        }
    }
}
```

```kotlin
// build.gradle.kts (app)
dependencies {
    androidTestImplementation("androidx.compose.ui:ui-test-junit4-accessibility")
    androidTestImplementation("androidx.test.espresso:espresso-accessibility:3.6.1")
}
```

Pair these with screenshot tests rendered at `fontScale = 2f` and in `ar-XB`, so clipping and mirroring regressions fail CI. `@PreviewFontScale` and a `@Preview(locale = "ar")` show the same cases while developing.

### Plurals, formatting and bidi-safe insertion

```xml
<!-- res/values/strings.xml (default, English) -->
<resources xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2">
    <plurals name="unread_count">
        <item quantity="one">%d unread message</item>
        <item quantity="other">%d unread messages</item>
    </plurals>
    <string name="no_unread">No unread messages</string>
    <!-- Positional arguments let translators reorder them -->
    <string name="sent_by">Sent by <xliff:g id="name" example="Ana">%1$s</xliff:g> on %2$s</string>
    <string name="brand_name" translatable="false">Acme</string>
</resources>

<!-- res/values-pl/strings.xml: Polish needs one, few, many and other -->
<resources>
    <plurals name="unread_count">
        <item quantity="one">%d nieprzeczytana wiadomość</item>
        <item quantity="few">%d nieprzeczytane wiadomości</item>
        <item quantity="many">%d nieprzeczytanych wiadomości</item>
        <item quantity="other">%d nieprzeczytanej wiadomości</item>
    </plurals>
</resources>
```

The `xliff` namespace must be declared on `<resources>` (`xmlns:xliff="urn:oasis:names:tc:xliff:document:1.2"`).

```kotlin
import android.content.Context
import androidx.core.text.BidiFormatter
import java.math.BigDecimal
import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Currency
import java.util.Locale

class Formatters(private val context: Context) {

    private val locale: Locale get() = context.resources.configuration.locales[0]

    fun unread(count: Int): String =
        if (count == 0) context.getString(R.string.no_unread)
        else context.resources.getQuantityString(R.plurals.unread_count, count, count)

    fun price(amount: BigDecimal, currencyCode: String): String =
        NumberFormat.getCurrencyInstance(locale).apply {
            currency = Currency.getInstance(currencyCode) // currency comes from data, not locale
            // Setting the currency keeps the locale's decimals: JPY needs 0, KWD needs 3.
            val digits = currency.defaultFractionDigits.coerceAtLeast(0)
            minimumFractionDigits = digits
            maximumFractionDigits = digits
        }.format(amount)

    fun date(date: LocalDate): String =
        DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).format(date)

    fun sentBy(userName: String, date: LocalDate): String {
        // A Latin name inside an Arabic sentence (or the reverse) keeps its own direction.
        val safeName = BidiFormatter.getInstance(locale).unicodeWrap(userName)
        return context.getString(R.string.sent_by, safeName, date(date))
    }
}
```

`price(BigDecimal("1234.5"), "EUR")` gives "€1,234.50" in `en-IE`, "1.234,50 €" in `de-DE` and "1 234,50 €" in `fr-FR` (with a narrow no-break space). Hard-coded formats are wrong in at least two of the three.

### An in-app language picker with AppCompat and language splits

```kotlin
// build.gradle.kts (app)
android {
    androidResources {
        generateLocaleConfig = true // builds locales_config from res/values-* folders
    }
    buildTypes {
        getByName("debug") { isPseudoLocalesEnabled = true } // en-XA and ar-XB for testing
    }
    bundle {
        language {
            // Keep splits (smaller downloads) and request missing languages on demand.
            enableSplit = true
        }
    }
}
```

```text
# res/resources.properties: the language of the default values folder
unqualifiedResLocale=en-GB
```

```xml
<!-- AndroidManifest.xml: lets AppCompat persist the choice below API 33 -->
<service
    android:name="androidx.appcompat.app.AppLocalesMetadataHolderService"
    android:enabled="false"
    android:exported="false">
    <meta-data android:name="autoStoreLocales" android:value="true" />
</service>
```

```kotlin
import android.content.Context
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.os.LocaleListCompat
import com.google.android.play.core.splitinstall.SplitInstallManagerFactory
import com.google.android.play.core.splitinstall.SplitInstallRequest
import com.google.android.play.core.splitinstall.SplitInstallStateUpdatedListener
import com.google.android.play.core.splitinstall.model.SplitInstallSessionStatus
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.tasks.await
import java.util.Locale

class LanguageSwitcher(private val context: Context) {

    private val splitInstall = SplitInstallManagerFactory.create(context)
    private val endStates = setOf(
        SplitInstallSessionStatus.INSTALLED,
        SplitInstallSessionStatus.FAILED,
        SplitInstallSessionStatus.CANCELED,
    )

    /** Null tag means "follow the system language". */
    suspend fun switchTo(languageTag: String?) {
        if (languageTag == null) {
            AppCompatDelegate.setApplicationLocales(LocaleListCompat.getEmptyLocaleList())
            return
        }
        val locale = Locale.forLanguageTag(languageTag)
        if (locale.language !in splitInstall.installedLanguages) {
            // The resources for this language were never installed from the bundle.
            installLanguage(locale) // throws if it fails: the caller keeps the old language
        }
        // Recreates activities with the new locale; persisted by the system or AppCompat.
        AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(languageTag))
    }

    private suspend fun installLanguage(locale: Locale) {
        val finished = CompletableDeferred<Int>()
        val listener = SplitInstallStateUpdatedListener { state ->
            val ours = state.languages().any { Locale.forLanguageTag(it).language == locale.language }
            if (ours && state.status() in endStates) finished.complete(state.status())
        }
        splitInstall.registerListener(listener) // before the request, so no update is missed
        try {
            val request = SplitInstallRequest.newBuilder().addLanguage(locale).build()
            splitInstall.startInstall(request).await() // only means "request accepted"
            check(finished.await() == SplitInstallSessionStatus.INSTALLED) { "Language install failed" }
        } finally {
            splitInstall.unregisterListener(listener)
        }
    }

    fun current(): String? = AppCompatDelegate.getApplicationLocales().toLanguageTags().ifEmpty { null }
}
```

Call `setApplicationLocales` from the main thread, after the language split is installed. Activities also need `SplitCompat.installActivity(this)` in `attachBaseContext` to see a split that arrived while the app was running. On API 33+ `setApplicationLocales` delegates to `LocaleManager` and the choice also appears in system settings.

## Pitfalls and interview traps

> [!TRAP]
> **"Add a `contentDescription` to everything."** Text composables and `TextView`s already provide their label; adding a description duplicates or overrides it. Decorative images take `null`. Labels should not include the role ("Delete button") because TalkBack reads the role itself.

> [!TRAP]
> **"Accessibility Scanner passes, so we are accessible."** Automated tools find mechanical issues: sizes, missing labels, contrast. They cannot tell you that the reading order of a checkout is confusing or that a swipe-only feature has no alternative. A manual TalkBack and Switch Access pass of each critical flow is part of the definition of done.

> [!TRAP]
> **"Use `zero` in plurals for the empty state."** `zero` is a CLDR grammatical category used by languages such as Arabic and Latvian; English never selects it, so the "No messages" text never appears. Check `count == 0` and use a separate string.

> [!TRAP]
> **"Concatenate the name and the translated text."** Word order, gender agreement and spacing differ between languages. Use one string resource with positional arguments, and let translators move them.

> [!TRAP]
> **"Font scaling is just `textSize * fontScale`."** Since Android 14 scaling is non-linear up to 200%, so manual multiplication is wrong for large text. Use sp and the platform conversions (`TypedValue.applyDimension`, `Density.toDp` in Compose).

> [!TRAP]
> **"Locale and language are the same thing."** A user can read English with German number formats and Monday as the first day of week. Language picks resources; the locale with its regional preferences picks formats, and the app's locale can differ from the system's since Android 13.

> [!WARNING]
> **Fixed heights clip text at large font sizes.** A 48 dp `height` on a button or list row looks fine at 100% and cuts off half the label at 200%. Use `heightIn(min = ...)` or `minHeight`, and include a 200% screenshot test for core screens.

> [!WARNING]
> **The in-app language picker can switch to a language whose resources are not installed.** With App Bundle language splits, Play installs only the device's languages. The app silently shows the default language. Request the split with `SplitInstallManager` first, or disable language splits.

> [!WARNING]
> **`String.lowercase()` and `format` with the default locale break machine formats.** Turkish turns `I` into dotless `ı`; Arabic and Persian locales may format digits with non-Latin numerals. Use `Locale.ROOT` or `Locale.US` for protocol strings, keys and file names.

## Interview questions

### Q1. How does TalkBack know what is on the screen?

TalkBack is an accessibility service. It asks the system for a tree of `AccessibilityNodeInfo` objects describing the active window, and listens to `AccessibilityEvent`s such as focus and content changes. Views fill in their own nodes (`onInitializeAccessibilityNodeInfo`); Compose builds a semantics tree from modifiers, and `AndroidComposeView`'s delegate exposes it as virtual nodes. When the user double-taps, TalkBack calls `performAction(ACTION_CLICK)` on the node, which the delegate routes to your `onClick`.

So accessibility is about the **information** each node carries: label, role, state, actions and grouping. Pixels do not matter to a screen reader; semantics do.

### Q2. What is the semantics tree in Compose, and what is the difference between the merged and unmerged tree?

Compose keeps a semantics tree alongside the layout tree. Each semantics modifier contributes key-value properties (content description, role, state, actions) to a node. When a node sets `mergeDescendants = true` (explicitly, or implicitly through `clickable`, `toggleable`, `selectable`), the properties of its descendants are merged into it, and accessibility services see one focusable item.

The **merged** tree is what TalkBack sees and what Compose test finders use by default. The **unmerged** tree keeps every node separate, which tests access with `useUnmergedTree = true` when they need to assert on one `Text` inside a clickable row. A descendant that is itself clickable or merges keeps its own node in both trees.

### Q3. How do you group elements so TalkBack reads a card or list row as one item?

In Compose, make the container clickable (which merges) or use `Modifier.semantics(mergeDescendants = true) {}`; for full control, `clearAndSetSemantics { contentDescription = ... }` replaces children's semantics with exactly what you set. Keep interactive children (a favourite button) separate so they stay reachable. Add `stateDescription` for status ("3 unread") and custom actions for secondary actions.

In Views, mark the container `focusable` or screen-reader focusable and let it aggregate child text, or set its content description and mark children `importantForAccessibility="no"`.

The goal is fewer, meaningful stops: a list of 50 rows with five stops each is 250 swipes.

### Q4. A user cannot delete items with TalkBack, though sighted users swipe to delete. How do you fix it?

Swipe gestures are consumed by TalkBack for navigation, so a swipe-only action is unreachable. Expose the action through the accessibility API: in Compose, `semantics { customActions = listOf(CustomAccessibilityAction("Delete") { delete(); true }) }` on the row; in Views, `ViewCompat.addAccessibilityAction(row, "Delete") { _, _ -> delete(); true }`. TalkBack lists custom actions in its actions menu, and Switch Access and Voice Access can trigger them too.

For destructive actions, keep the undo snackbar, and make its timeout respect `AccessibilityManager.getRecommendedTimeoutMillis()` so screen reader users have time to reach it.

### Q5. How do you control TalkBack's reading order?

Default order follows geometry, top to bottom and start to end. When that is wrong, first fix the structure so the layout order matches the reading order. Then, in Compose, use `isTraversalGroup = true` on containers that should be read completely before moving on, and `traversalIndex` to move an element earlier or later within its group (lower first, default 0). In Views, `accessibilityTraversalBefore/After`.

A classic case is a floating action button that should be read after the list content, or a form in two columns that geometry reads row by row.

### Q6. When content changes without user action, how do you announce it?

Use a **live region** on the content that changes: `liveRegion = LiveRegionMode.Polite` in Compose or `android:accessibilityLiveRegion="polite"` in Views. TalkBack reads the new content after current speech, without moving focus. Use `Assertive` only for urgent interruptions. For new dialogs and sheets, set a **pane title** so their appearance is announced, and move accessibility focus to error fields after a failed submit.

`announceForAccessibility` is deprecated since Android 16 because a one-off spoken announcement is easily missed or interrupts, and does not serve non-speech assistive technologies; it is a last resort in legacy code.

### Q7. What are the touch target rules and how do Compose and Views handle them?

Touch targets should be at least 48 x 48 dp, regardless of the icon's visual size, with enough spacing that adjacent targets do not overlap. Compose Material 3 components apply `minimumInteractiveComponentSize()`, which reserves at least 48 dp of layout space; Compose itself extends the pointer input area of small targets, but without reserved space neighbours can overlap, so custom clickable composables need the modifier added explicitly. In Views, use `minWidth`/`minHeight`, padding, or a `TouchDelegate` on the parent to extend the hit area of a small view. Accessibility Scanner and the ATF checks in Espresso and Compose tests flag small targets.

### Q8. What changed with font scaling in Android 14, and how do you build layouts that survive 200%?

Android 14 raised the maximum font scale to 200% and made scaling non-linear: small text scales by the full factor, large text by less, so headlines stay proportionate. The platform applies a `FontScaleConverter`, so the only correct way to convert sp is through platform APIs (`TypedValue.applyDimension`, Compose `Density`), never by multiplying by `fontScale`.

Layouts that survive: text in sp including line heights; minimum heights instead of fixed heights; wrapping instead of ellipsis for essential text; flexible containers (`FlowRow`, vertical fallback when horizontal content does not fit); scrollable screens; no text baked into images. Verify with previews (`@PreviewFontScale`), screenshot tests at 2.0 and the largest display size, because density and font scale compound.

> [!SENIOR]
> Mention that design must own this too: a design system with tokens in sp, components specified with minimum rather than fixed heights, and a "200% review" step in design critique prevents most bugs before code.

### Q9. What contrast and colour rules do you follow?

WCAG contrast: at least 4.5:1 for normal text and 3:1 for large text and meaningful non-text elements such as icons and field borders. Never use colour alone to carry meaning: errors get an icon and text, charts get patterns or labels. Check every theme: light, dark, and dynamic colour where the palette comes from the wallpaper. Android 14 adds a user contrast preference; Material 3 can generate medium and high contrast schemes, so a design system should provide them.

Accessibility Scanner measures contrast on device; design tools measure it during design. The cheapest fix is at the token level in the design system.

### Q10. How do you test accessibility, and what can automation not catch?

Layers: Lint for missing descriptions and hard-coded text; Accessibility Test Framework checks in instrumented tests (`AccessibilityChecks.enable()` for Espresso, `enableAccessibilityChecks()` for Compose rules, Compose 1.8+), which fail tests on small targets, missing labels and low contrast while flows run; screenshot tests at 200% font scale and in an RTL pseudolocale; Accessibility Scanner on real screens; and manual passes with TalkBack, Switch Access and Voice Access on critical flows.

Automation cannot judge meaning: whether a label makes sense out of context ("Click here", "Button 3"), whether reading order is logical, whether an announcement is useful or noisy, or whether a complex custom control is operable. Those need humans, ideally including users who rely on assistive technology.

> [!SENIOR]
> Senior answers turn this into process: accessibility acceptance criteria on tickets, a checklist in PR templates, ATF checks enabled in the shared test base class so every UI test runs them, and a periodic audit of the top flows with results tracked like any other bug.

### Q11. How does Android choose which localized resources to use?

The user has an ordered locale list (Android 7+). For each locale in order, the resource system looks for the best matching qualified folder: exact language and region, then its parent locales in ICU's data (`es-MX` goes to `es-419`, then `es`), then another region of the same language. If nothing matches the first locale, it tries the next one, and finally the default unqualified folder. Scripts use the BCP 47 folder form (`values-b+sr+Latn`). The default folder must therefore contain every string, or a lookup that falls through crashes.

### Q12. How do plurals work, and what goes wrong?

Plural forms follow CLDR rules: each language uses some of the categories `zero`, `one`, `two`, `few`, `many`, `other`. You declare a `<plurals>` resource with the categories the language needs and call `getQuantityString(id, count, count)` (or `pluralStringResource` in Compose), passing the count once for selection and once for formatting.

Mistakes: using `zero` for English empty states (never selected), forgetting the format argument so the number does not appear, building "1 item" and "2 items" with `if (count == 1)` (wrong for Polish, Arabic, Russian), translating only `one` and `other` for languages that need `few` and `many`, and mixing plurals with gender in concatenated strings instead of an ICU `MessageFormat`.

### Q13. How do you support right-to-left languages?

`android:supportsRtl="true"`; `start`/`end` everywhere instead of `left`/`right` (Lint enforces it); Compose mirrors automatically through `LocalLayoutDirection`, so avoid `absolutePadding`, `absoluteOffset` and raw `translationX`. Auto-mirror directional icons (back arrows, chevrons, "send"), but not icons of real objects. Wrap user-provided or mixed-direction text with `BidiFormatter` so names, numbers and URLs render in the right order. Animations and gestures that imply direction (a swipe-to-go-back hint, a carousel) must flip too.

Test with the `ar-XB` pseudolocale in debug builds, which mirrors the layout and reveals hard-coded directions without needing translations.

### Q14. How do per-app language preferences work, and what do you need to implement?

Since Android 13, each app can have its own locale list, set by the user in system settings or by the app through `LocaleManager.setApplicationLocales`. AppCompat 1.6+ backports it through `AppCompatDelegate.setApplicationLocales`, storing the choice itself below API 33 when `autoStoreLocales` is enabled. Setting it triggers a configuration change and activities are recreated with the new locale.

To implement: declare supported languages in a `LocaleConfig` (generated by AGP with `generateLocaleConfig` and `resources.properties`), offer an in-app picker that calls the AppCompat API, make sure language splits for the chosen language are installed (`SplitInstallManager`) or disable language splits, refresh anything cached with old strings (notification channel names, widgets, server content), and send the app locale to the backend in `Accept-Language`. Android 14 adds `setOverrideLocaleConfig` when the supported list is dynamic.

### Q15. How do you format numbers, prices and dates correctly for every locale?

Never hard-code a pattern. Use locale-aware formatters: `NumberFormat.getInstance` and `getCurrencyInstance` (with the currency code from the data, since a user in Germany can pay in pounds), `DateTimeFormatter.ofLocalizedDate` or skeletons through `DateFormat.getBestDateTimePattern`, `DateFormat.is24HourFormat` for times, ICU `RelativeDateTimeFormatter`, `ListFormatter` and `MeasureFormat` for relative times, lists and units. Keep money in `BigDecimal` or minor units, never `Double`.

Use the app's locale from the current configuration (which respects per-app language), and use `Locale.ROOT` for machine-readable output. Respect Android 14 regional preferences such as first day of week and temperature unit: read them with `LocalePreferences`, because converting a temperature or laying out a calendar is your code's job.

### Q16. How would you build a localization pipeline for a team shipping every two weeks?

Engineers add strings only to the default `values/strings.xml`, with a description comment and placeholders protected by `xliff:g`. CI exports new or changed strings to a translation management system; translators get context (comments, screenshots, maximum lengths); translated files come back as a pull request before string freeze. Missing translations fall back to the default language, never crash, and a check reports coverage per language. Pseudolocales in debug builds catch hard-coded text and truncation before translation even starts.

For server-driven content, the backend localizes using the app's locale header, and feature flags can hold a feature back in languages whose translations are incomplete.

> [!SENIOR]
> The senior point is time: translations are on the critical path of a release train. A string freeze a few days before branch cut, and the rule that features without translations ship dark in those locales, keeps releases on schedule without English fragments in a French UI.

### Q17. How would you make accessibility and localization part of the definition of done in a large team?

Make it default rather than heroic. Put it in the design system: components with labels, roles, 48 dp targets, sp typography, minimum heights, contrast-checked tokens, RTL-aware icons. Put it in tooling: Lint rules as errors (missing descriptions, hard-coded text, `RtlHardcoded`), ATF checks enabled in the shared test base class, screenshot tests at 200% and in `ar-XB` for core screens. Put it in process: acceptance criteria on tickets, a PR checklist, a TalkBack walkthrough at feature sign-off, translation context as part of the string review. Then measure: an audit of the top flows each quarter with issues tracked by severity, and in regulated markets a conformance statement against WCAG 2.1 or 2.2 AA (the level most EU and US rules reference).

> [!SENIOR]
> Leads tie it to business and risk: the European Accessibility Act applies to many consumer apps in the EU since June 2025, and accessibility bugs in payment or booking flows are both legal exposure and lost revenue. That argument gets time in the roadmap.

### Q18. What happens to a running app when the user changes language or font size, and how do you handle it?

Both are configuration changes (`locale`/`layoutDirection` and `fontScale`). By default the activity is recreated, which reloads resources and is the right behaviour for these changes: do not opt out with `configChanges` unless you are prepared to reload every string and dimension yourself. Android 17 stops restarting activities by default for some changes (keyboard, navigation, touchscreen, and colour mode in the HDR or wide-gamut sense) for apps targeting 37, but locale and font scale still recreate.

What you must handle: state survives through `ViewModel` and saved state; anything holding resolved strings outside the UI (ViewModels holding formatted text, notification channel names, widgets, cached server responses in the old language) must refresh. A good rule is that ViewModels expose data and resource IDs, and the UI layer resolves strings, so recreation picks up the new language automatically.

## Problem solving

### Problem 1: Audit and fix an inaccessible checkout screen

A Compose checkout screen fails an accessibility audit: icon-only buttons are unlabelled, the quantity stepper reads as "minus", "2", "plus" with no context, the total update is silent, the "Apply coupon" link is 32 dp tall, and the Pay button is cut off at 200% font scale.

#### Solution

Work through each finding with the mechanism, not just the patch:

```kotlin
@Composable
fun QuantityStepper(name: String, quantity: Int, onChange: (Int) -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.semantics(mergeDescendants = true) {
            // The group's own stop: "2, Coffee beans quantity", adjustable with custom actions.
            contentDescription = "$name quantity"
            stateDescription = quantity.toString()
            customActions = listOf(
                CustomAccessibilityAction("Increase") { onChange(quantity + 1); true },
                CustomAccessibilityAction("Decrease") { onChange((quantity - 1).coerceAtLeast(0)); true },
            )
        },
    ) {
        IconButton(onClick = { onChange((quantity - 1).coerceAtLeast(0)) }) {
            Icon(Icons.Filled.Remove, contentDescription = "Decrease $name quantity")
        }
        Text(quantity.toString(), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        IconButton(onClick = { onChange(quantity + 1) }) {
            Icon(Icons.Filled.Add, contentDescription = "Increase $name quantity")
        }
    }
}
```

1. **Unlabelled icons**: every `IconButton` gets a `contentDescription` that names the action and its object.
2. **Stepper context**: a merged node with a label, a state description and increase or decrease actions. The two buttons are clickable, so they keep their own stops, now with full labels.
3. **Silent total**: a `Polite` live region on the total text.
4. **Small coupon link**: make it a `TextButton` or add `minimumInteractiveComponentSize()`, which reserves a 48 dp target.
5. **Clipped Pay button**: remove the fixed `height(48.dp)`, use the default Material button (minimum height), put the screen content in a `verticalScroll` with the button in a bottom bar that can grow.
6. **Prevent regressions**: `enableAccessibilityChecks()` in the checkout UI test, a screenshot test at `fontScale = 2f`, and a TalkBack walkthrough in the PR description.

Trade-off: the stepper costs three stops (the group and two buttons). Hiding the buttons with `clearAndSetSemantics { }` leaves one stop with custom actions, but other services such as Switch Access and Voice Access then lose the visible buttons too. Real code uses string resources and plurals for every label.

### Problem 2: Add an in-app language picker to an app shipped as an App Bundle

The app supports English, Spanish, Arabic and Polish. Product wants an in-app picker, and support reports that users who switch to Arabic sometimes still see English.

#### Solution

The English symptom is language splits: users whose device has only English never received the Arabic resources. Plan:

1. Generate the `LocaleConfig` with `generateLocaleConfig = true` and `unqualifiedResLocale=en`, so the system settings page lists exactly the four languages.
2. Add the AppCompat backport service with `autoStoreLocales`, and make all activities `AppCompatActivity` (or call through `LocaleManager` on API 33+ only).
3. In the picker, check `SplitInstallManager.installedLanguages`; if the language is missing, request it, show progress, and only call `setApplicationLocales` once its state is `INSTALLED`. Handle failure (offline) by keeping the current language and explaining. For a small app, disabling language splits is a valid simpler choice: a few hundred kilobytes of strings is cheaper than the install flow.
4. Arabic is RTL: confirm `supportsRtl`, run the `ar-XB` screenshot suite, and wrap user names with `BidiFormatter`.
5. Polish plurals: verify every `<plurals>` has `one`, `few`, `many` and `other` in `values-pl`, with a CI check that compares plural categories per language against CLDR requirements.
6. Server content: send `Accept-Language` from `AppCompatDelegate.getApplicationLocales()` (falling back to the system list), and refresh cached content and notification channel names after a change.

Complexity is small in code and large in testing: the matrix is languages times API levels (below and above 33) times install source (Play versus sideloaded universal APK for QA).

### Problem 3: Format a cart line correctly in every supported locale

Show "2 items, €1,234.50, delivered by Tue, 9 Dec" in English, and the right equivalent in German, Arabic and Polish.

#### Solution

```kotlin
class CartLineFormatter(private val context: Context) {

    fun format(itemCount: Int, total: BigDecimal, currencyCode: String, deliveryDate: LocalDate): String {
        val locale = context.resources.configuration.locales[0]
        val items = context.resources.getQuantityString(R.plurals.cart_items, itemCount, itemCount)
        val price = NumberFormat.getCurrencyInstance(locale)
            .apply {
                currency = Currency.getInstance(currencyCode)
                val digits = currency.defaultFractionDigits.coerceAtLeast(0) // JPY 0, EUR 2, KWD 3
                minimumFractionDigits = digits
                maximumFractionDigits = digits
            }
            .format(total)
        val pattern = android.text.format.DateFormat.getBestDateTimePattern(locale, "EEEMMMd")
        val date = DateTimeFormatter.ofPattern(pattern, locale).format(deliveryDate)
        // One translatable sentence with positional arguments; translators control order and separators.
        return context.getString(R.string.cart_line, items, price, date)
    }
}
```

```xml
<string name="cart_line">%1$s, %2$s, delivered by %3$s</string>
```

Why each piece: plurals pick "2 Artikel" or the Polish `few` form; the currency formatter places the symbol and separators per locale ("1.234,50 €" in German) while the currency comes from the data; the date skeleton `EEEMMMd` produces the locale's own order and abbreviations ("Di., 9. Dez." in German); the sentence is a single resource so Arabic can reorder the parts and use its own comma (،). In Arabic locales digits may be Arabic-Indic depending on the locale's numbering system; that is correct for display, which is why the same formatter must never be used for values sent to the server.

## Recap

- Assistive services read a tree of `AccessibilityNodeInfo`s: Views fill their own nodes, Compose translates its semantics tree through `AndroidComposeView`'s delegate.
- Every interactive element needs a label, role and state; decorative images take `null`; labels never repeat the role.
- Merge rows into one stop (`clickable` merges by default, `mergeDescendants`, `clearAndSetSemantics`), and expose gestures as custom actions.
- Fix reading order with structure first, then `isTraversalGroup` and `traversalIndex`; announce changes with live regions and pane titles, not `announceForAccessibility` (deprecated in Android 16).
- 48 dp touch targets, sp text that survives non-linear scaling up to 200% (Android 14), minimum heights instead of fixed heights, 4.5:1 and 3:1 contrast, never colour alone.
- Test in layers: Lint, ATF checks in Espresso and Compose tests, screenshot tests at 2.0 font scale and `ar-XB`, Accessibility Scanner, and manual TalkBack passes of critical flows.
- Resources resolve through the user's locale list with ICU-aware fallback; the default folder must be complete.
- Use positional format arguments, CLDR plurals (`zero` is not English's empty state), ICU `MessageFormat` for gender and selection, and locale-aware formatters for numbers, money and dates.
- RTL: `supportsRtl`, start and end, auto-mirrored icons, `BidiFormatter` for mixed text.
- Per-app languages (Android 13, AppCompat backport) need a `LocaleConfig`, installed language splits, refreshed caches and an `Accept-Language` header that follows the app locale.
