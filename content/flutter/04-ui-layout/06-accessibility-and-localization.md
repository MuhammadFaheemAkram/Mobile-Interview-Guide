---
title: Accessibility and Localisation
summary: The semantics tree, labels and merging, tap targets and contrast, screen reader testing and guideline tests; gen-l10n with ARB, plurals, intl formatting, RTL and runtime locale switching.
level: advanced
tags: [flutter, accessibility, semantics, a11y, localization, l10n, rtl]
checked: 2026-12-23
---

## Overview

Accessibility and localisation are often treated as polish, and that is exactly why senior interviews ask about them. An app used across many countries, like a ride-hailing app, needs right-to-left layouts, correct plurals and currency in every market, and must be usable with TalkBack and VoiceOver. Regulations such as the European Accessibility Act, in force since June 2025, also make accessibility a legal requirement for many consumer apps in the EU.

Interviewers want to see that you understand how Flutter exposes UI to assistive technologies (the **semantics tree**), how to fix the common problems (unlabelled icons, fragmented nodes, tiny targets), how to test it automatically, and how to set up localisation so that adding a language is a translation task, not an engineering one.

## How it works under the hood

### The semantics tree

Flutter draws pixels itself, so the platform has no native views to inspect. Instead, the framework builds a parallel **semantics tree** from the render tree. Each `RenderObject` can contribute through `describeSemanticsConfiguration`: a label, value, hint, flags (button, header, selected, checked, enabled) and actions (tap, long press, scroll, increase, decrease). The `SemanticsOwner` merges these into `SemanticsNode`s and sends updates to the engine, which translates them into Android accessibility nodes and iOS `UIAccessibilityElement`s.

```mermaid
flowchart LR
  A["Widget tree"] --> B["Render tree"]
  B -->|"describeSemanticsConfiguration"| C["Semantics tree"]
  C --> D["Engine"]
  D --> E["Android AccessibilityNodeInfo"]
  D --> F["iOS UIAccessibility elements"]
```

The semantics tree is only built when something needs it: an enabled screen reader, Voice Access, Switch Access, an automation tool, or a test that calls `ensureSemantics`. That keeps it free when unused, and it is why a missing label does not show up in normal use.

### Shaping the tree

| Widget | Effect |
| --- | --- |
| `Semantics` | Adds or overrides properties: `label`, `value`, `hint`, `button`, `header`, `image`, `selected`, `enabled`, `liveRegion`, `onTap`, `sortKey`, `identifier` |
| `MergeSemantics` | Merges all descendants into one node, so a row reads as one item |
| `ExcludeSemantics` | Removes a subtree, for decorative content |
| `BlockSemantics` | Hides nodes painted before it, used by modal barriers so the screen reader cannot reach content behind a dialog |
| `IndexedSemantics` | Gives list items an index so "item 3 of 20" is announced |

Many widgets already contribute semantics: `Text` provides its string as a label, buttons set the button flag and tap action, `Icon` and `Image` take a `semanticLabel`. Material buttons and list tiles merge their children by default.

`Semantics(container: true)` forces a new node boundary. `Semantics(identifier: ...)` sets a stable id that native test tools can find (resource id on Android, accessibility identifier on iOS), separate from the human-readable label.

### Labels, hints and values

- **label**: what the element is ("Cancel ride", "Driver photo"). Short, no role word, because the role is announced from the flag ("button").
- **value**: current state that changes ("3 of 5 stars", "40 percent").
- **hint**: what happens on activation, used sparingly ("Double tap to call the driver" is often redundant).
- **liveRegion**: announces changes to the node automatically, for status text such as "Driver arriving in 2 minutes".

### Tap targets and contrast

Material recommends a minimum touch target of 48 by 48 logical pixels; Apple's guidelines say 44 by 44 points. Material components pad themselves to 48 with `MaterialTapTargetSize.padded` (the default on Android and iOS; desktop defaults to `shrinkWrap`), but a raw `GestureDetector` on a 24-pixel icon is only 24 pixels wide. Contrast for normal text should be at least 4.5 to 1 and for large text 3 to 1 (WCAG AA).

### Testing accessibility

- **Manually**: TalkBack on Android and VoiceOver on iOS, on real devices, through the key flows. Also test with the largest font size, bold text, and Switch Access or a keyboard.
- **In the app**: `MaterialApp(showSemanticsDebugger: true)` or the `SemanticsDebugger` widget replaces the UI with the semantics nodes and their labels, so you can see what a screen reader sees.
- **In widget tests**: `meetsGuideline` checks the current semantics tree against `androidTapTargetGuideline`, `iOSTapTargetGuideline`, `labeledTapTargetGuideline` and `textContrastGuideline`. `matchesSemantics` asserts the properties of one node. Use `find.bySemanticsLabel` in tests so tests break when labels disappear.
- **Platform scanners**: Android's Accessibility Scanner and Xcode's Accessibility Inspector work on Flutter apps because they read the same platform nodes.

### Localisation pipeline

Flutter's recommended setup is **gen-l10n**: translations live in **ARB** files (JSON with ICU message syntax), and `flutter gen-l10n` (run automatically by `flutter pub get` and builds when `generate: true` is set) produces a typed `AppLocalizations` class with one getter or method per message.

```mermaid
flowchart LR
  A["app_en.arb template"] --> C["flutter gen-l10n"]
  B["app_ar.arb, app_ur.arb, ..."] --> C
  C --> D["AppLocalizations class"]
  D --> E["AppLocalizations.of context .tripCount 3"]
```

The generated code is written into your source tree (the older synthetic `package:flutter_gen` import is gone), so you import it like any other file. Plurals, selects, dates and numbers are expressed in the ARB file using ICU syntax and typed placeholders, and the generated methods use `package:intl` to format them for the current locale.

`Localizations` is an inherited widget that holds the loaded resources for the current `Locale`. `MaterialApp` resolves the locale from `supportedLocales`, the device's preferred locales, and an optional `locale` override, loads all `localizationsDelegates` for it, and provides a `Directionality` based on the language. Since the Material libraries moved to `material_ui`, `GlobalMaterialLocalizations.delegates` from that package supplies the Material, Cupertino and widgets delegates in one list.

### RTL

`Directionality` tells layout widgets whether start is left or right. Arabic, Hebrew, Persian and Urdu locales produce `TextDirection.rtl`. Directional widgets flip automatically: `Row` order, `ListTile` leading and trailing, `EdgeInsetsDirectional`, `AlignmentDirectional`, `PositionedDirectional`, `BorderRadiusDirectional`. Non-directional ones (`EdgeInsets.only(left:)`, `Alignment.centerLeft`, `Positioned(left:)`) do not, which is the source of most RTL bugs. Icons with direction, like back arrows, flip if their `IconData` has `matchTextDirection` set; images flip with `Image(matchTextDirection: true)`.

## Code examples

### Labelling and merging a ride option row

```dart
class RideOptionTile extends StatelessWidget {
  const RideOptionTile({
    super.key,
    required this.name,
    required this.eta,
    required this.price,
    required this.selected,
    required this.onTap,
  });

  final String name;
  final String eta;
  final String price;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    // One node: "Economy, 4 min away, 12 dollars 50, selected, button".
    return MergeSemantics(
      child: Semantics(
        button: true,
        selected: selected,
        child: InkWell(
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 56), // >= 48 target
            child: Row(
              children: [
                // Decorative car illustration: nothing to announce.
                const ExcludeSemantics(child: CarImage()),
                const SizedBox(width: 12),
                Expanded(child: Text('$name\n$eta')),
                Text(price),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
```

### An icon-only button with a label and enough area

```dart
IconButton(
  // IconButton provides a 48x48 target and the button role.
  tooltip: 'Call driver', // screen readers announce the tooltip too
  onPressed: onCall,
  icon: const Icon(Icons.phone),
)

// A custom tappable icon must do the same work itself:
Semantics(
  button: true,
  label: 'Share trip',
  child: GestureDetector(
    behavior: HitTestBehavior.opaque, // whole padded area is tappable
    onTap: onShare,
    child: const Padding(
      padding: EdgeInsets.all(12), // 24 icon + 24 padding = 48
      child: Icon(Icons.ios_share, size: 24),
    ),
  ),
)
```

### Announcing live status

```dart
Semantics(
  liveRegion: true, // screen readers announce changes automatically
  child: Text('Driver arriving in $minutes min'),
)
```

### Accessibility guideline tests

```dart
testWidgets('ride option screen meets accessibility guidelines', (tester) async {
  final handle = tester.ensureSemantics(); // build the semantics tree
  await tester.pumpWidget(const TestApp(child: RideOptionsScreen()));

  await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
  await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));
  await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
  await expectLater(tester, meetsGuideline(textContrastGuideline));

  // Assert one node precisely.
  expect(
    tester.getSemantics(find.byType(RideOptionTile).first),
    matchesSemantics(
      label: 'Economy\n4 min away\n\$12.50',
      isButton: true,
      hasTapAction: true,
      isSelected: true,
      hasSelectedState: true,
      isFocusable: true, // InkWell adds focus support
      hasFocusAction: true,
    ),
  );

  handle.dispose();
});
```

The exact merged label depends on how the children's labels combine; write the assertion against what `SemanticsDebugger` shows. `matchesSemantics` fails on any flag or action you leave out; `isSemantics` checks only the ones you pass.

### gen-l10n setup

```yaml
# pubspec.yaml
dependencies:
  material_ui: any # use the version constraint your project pins
  intl: any

flutter:
  generate: true # run gen-l10n on pub get and build
```

```yaml
# l10n.yaml
arb-dir: lib/l10n
template-arb-file: app_en.arb
output-localization-file: app_localizations.dart
nullable-getter: false # AppLocalizations.of(context) returns non-null
```

```json
{
  "@@locale": "en",
  "rideRequested": "Looking for a driver",
  "@rideRequested": {
    "description": "Status shown after the rider taps Request"
  },
  "tripCount": "{count, plural, =0{No trips yet} =1{1 trip} other{{count} trips}}",
  "@tripCount": {
    "placeholders": {
      "count": { "type": "int" }
    }
  },
  "vehicleLabel": "{type, select, bike{Bike} car{Car} van{Van} other{Vehicle}}",
  "@vehicleLabel": {
    "placeholders": {
      "type": { "type": "String" }
    }
  },
  "pickupAt": "Pickup on {date}",
  "@pickupAt": {
    "placeholders": {
      "date": { "type": "DateTime", "format": "yMMMEd" }
    }
  },
  "fare": "Fare {amount}",
  "@fare": {
    "placeholders": {
      "amount": {
        "type": "String",
        "description": "Already formatted by formatFare with the trip's currency"
      }
    }
  }
}
```

### Wiring the app and switching locale at runtime

```dart
import 'package:material_ui/material_ui.dart';

import 'l10n/app_localizations.dart';

class RiderApp extends StatelessWidget {
  const RiderApp({super.key, required this.localeController});

  /// Holds the user's in-app language choice; null means "follow device".
  final ValueNotifier<Locale?> localeController;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<Locale?>(
      valueListenable: localeController,
      builder: (context, locale, _) {
        return MaterialApp(
          locale: locale, // overrides device locale when non-null
          supportedLocales: AppLocalizations.supportedLocales,
          localizationsDelegates: const [
            AppLocalizations.delegate,
            ...GlobalMaterialLocalizations.delegates,
          ],
          // Gets the device's preferred locales in order, or just `locale` if set.
          // Optional: the default also compares script and country (zh-Hant, pt-BR).
          localeListResolutionCallback: (preferred, supported) {
            for (final p in preferred ?? const <Locale>[]) {
              for (final s in supported) {
                if (s.languageCode == p.languageCode) return s;
              }
            }
            return const Locale('en');
          },
          home: const HomeScreen(),
        );
      },
    );
  }
}

class TripsHeader extends StatelessWidget {
  const TripsHeader({super.key, required this.count, required this.nextPickup});

  final int count;
  final DateTime nextPickup;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(l10n.tripCount(count)), // plural chosen per locale rules
        Text(l10n.pickupAt(nextPickup)), // date formatted for the locale
      ],
    );
  }
}
```

### RTL-safe layout

```dart
Padding(
  // start = left in LTR, right in RTL.
  padding: const EdgeInsetsDirectional.only(start: 16, end: 8),
  child: Row(
    children: [
      const Icon(Icons.arrow_back), // mirrored automatically in RTL
      const SizedBox(width: 8),
      Expanded(
        child: Text(
          address,
          textAlign: TextAlign.start, // not TextAlign.left
        ),
      ),
    ],
  ),
)
```

### Formatting outside widgets with intl

```dart
// import 'dart:math' for pow.
// minorUnits, currencyCode (ISO 4217) and fractionDigits all come from the backend:
// 2 for USD, 0 for JPY, 3 for KWD. Don't take the digits from intl to convert:
// it says 0 for PKR, whose minor unit has 2.
String formatFare(int minorUnits, String currencyCode, int fractionDigits, Locale locale) {
  // Symbol position, separators and digits follow the locale.
  return NumberFormat.simpleCurrency(
    locale: locale.toLanguageTag(),
    name: currencyCode,
    decimalDigits: fractionDigits,
  ).format(minorUnits / pow(10, fractionDigits)); // a double only for display
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I'll build plurals with `count == 1 ? 'trip' : 'trips'`." That only works for English. Arabic has six plural categories, Russian and Polish have several, and some languages have none. Use ICU plural messages so the CLDR rules for each locale choose the form.

> [!TRAP]
> String concatenation like `'Pickup at ' + time`. Word order differs between languages, and translators cannot reorder concatenated fragments. Put the whole sentence with a placeholder in the ARB file.

> [!WARNING]
> `EdgeInsets.only(left: 16)`, `Alignment.centerLeft` and `TextAlign.left` do not flip in RTL. Use the directional variants everywhere and add a lint or review rule for it.

> [!TRAP]
> An icon-only `GestureDetector` with no label. TalkBack announces nothing useful, and the 24-pixel hit area fails tap target guidelines. Use `IconButton` with a `tooltip`, or add `Semantics(button: true, label: ...)` and padding.

> [!WARNING]
> A row that reads as three separate nodes ("Economy", "4 min away", "12.50") forces screen reader users to swipe three times per item and loses context. Wrap logical units in `MergeSemantics`.

> [!TRAP]
> Assuming the device currency from the locale. A user in Germany with an English UI still pays in euros. Format with the currency code from the backend and the user's locale for separators.

## Interview questions

### Q1. How does a Flutter app expose its UI to TalkBack and VoiceOver?

Through the semantics tree. Render objects describe themselves with labels, values, flags and actions; the framework merges these into semantics nodes and sends updates to the engine, which creates platform accessibility nodes on Android and accessibility elements on iOS. When the screen reader triggers an action, such as a double tap, the engine sends it back to the matching node, which invokes the `onTap` handler. The tree is only built while an accessibility service or a test needs it.

### Q2. What do MergeSemantics and ExcludeSemantics do, and when do you use them?

`MergeSemantics` combines all semantics of its descendants into one node, so a row with an avatar, a name and a rating is announced as one item with one tap action. `ExcludeSemantics` removes a subtree from the semantics tree, for decorative images or duplicated text. Together they shape the tree into meaningful units: one stop per logical item, nothing decorative.

### Q3. What is the difference between label, value and hint?

The label says what the element is, the value says its current state, and the hint says what activating it does. A slider might have label "Tip amount", value "15 percent", and the increase and decrease actions. The role ("button", "slider") comes from flags, so labels should not include it. Hints should be rare because screen reader users already know how to activate a button.

### Q4. How do you make a custom widget accessible?

Wrap it in `Semantics` with the right flags and actions (`button`, `onTap`, `slider` with `onIncrease`/`onDecrease` and `increasedValue`/`decreasedValue`), a label and a value that updates. Ensure the hit area is at least 48 by 48. Exclude decorative children and merge logical groups. If it is a custom render object, implement `describeSemanticsConfiguration` and call `markNeedsSemanticsUpdate` when the value changes. Then verify with `SemanticsDebugger`, a widget test using `matchesSemantics`, and a real screen reader.

### Q5. How do you test accessibility automatically in Flutter?

In widget tests, call `tester.ensureSemantics()`, pump the screen, and `expectLater(tester, meetsGuideline(...))` with `androidTapTargetGuideline`, `iOSTapTargetGuideline`, `labeledTapTargetGuideline` and `textContrastGuideline`. Assert important nodes with `matchesSemantics`, and use `find.bySemanticsLabel` as a finder so tests depend on labels. Add golden tests at large text scales. Automated checks catch missing labels, small targets and contrast; they cannot judge reading order or whether labels make sense, so manual TalkBack and VoiceOver passes on key flows are still needed.

### Q6. What is SemanticsDebugger?

A widget, also enabled with `MaterialApp(showSemanticsDebugger: true)`, that paints the semantics tree over the app: each node's bounds and label. It shows what a screen reader will see without enabling one, which makes it quick to spot unlabelled buttons, fragmented rows and nodes that overlap or are hidden.

### Q7. How do you announce dynamic changes, like "Driver arrived"?

Mark the status text's semantics node as a live region with `Semantics(liveRegion: true)`. When its label changes, the platform announces it without moving focus. For changes that should move focus, such as an error after form submission, request focus on the field. Avoid announcing too often, for example every second of a countdown, because it overwhelms users.

### Q8. How does gen-l10n work, and what goes in an ARB file?

ARB files are JSON maps from message keys to ICU message strings, with `@key` metadata for descriptions and typed placeholders. The template file (usually English) defines the keys; other locales translate them. `flutter gen-l10n` generates an `AppLocalizations` class with typed getters and methods, a delegate, and `supportedLocales`. With `generate: true` it runs on `pub get` and builds. Widgets call `AppLocalizations.of(context).tripCount(n)`, so a message missing from the template and wrong argument types are compile errors. A message missing only from a translation falls back to the template text, so set `untranslated-messages-file` in `l10n.yaml` and check it in CI.

### Q9. How do plurals and selects work in ICU messages?

A plural message such as `{count, plural, =0{No trips} =1{1 trip} other{{count} trips}}` lists forms by exact value or by CLDR category (`zero`, `one`, `two`, `few`, `many`, `other`). The locale's plural rules decide which category a number falls into, so Arabic translators can supply all six categories while English uses two. A select message `{type, select, car{Car} other{Vehicle}}` picks a branch by a string value, useful for enum-like variation. `other` is mandatory in both. One trap: gen-l10n treats `=1` and `one` as the same case, and in Russian `one` also covers 21 and 31, so a translation must write `{count}` there, not a literal 1.

### Q10. How do you support right-to-left languages?

Add the RTL locales to `supportedLocales`; `MaterialApp` then sets `Directionality` to RTL for them. Use directional APIs everywhere: `EdgeInsetsDirectional`, `AlignmentDirectional`, `PositionedDirectional`, `BorderRadiusDirectional`, `TextAlign.start`. Mirror directional images with `matchTextDirection`. Test with golden tests in an RTL locale and by forcing `Directionality` in widget tests. Watch for numbers, phone numbers and mixed-direction text, which may need explicit `textDirection` or Unicode direction marks.

### Q11. How do you let users switch language inside the app?

Keep the chosen `Locale?` in app state, persisted in preferences, and pass it to `MaterialApp.locale`; `null` means follow the device. Changing it rebuilds `MaterialApp`, which reloads the delegates and updates `Directionality`. On iOS, list the supported languages in `CFBundleLocalizations` in `Info.plist` so the system knows the app's languages. On Android 13 and later, per-app language settings can be exposed by declaring a locale config, so the user can also pick the language in system settings. Server-side content (notifications, emails) must use the same preference, so send it to the backend.

### Q12. How do you format dates, numbers and currencies correctly?

Use `intl`: `DateFormat` with skeletons like `yMMMEd` (not hard-coded patterns), `NumberFormat.decimalPattern`, `NumberFormat.compact`, and currency formatters with an explicit ISO currency code from the backend. The locale decides separators, digit shapes and symbol position. Store and transmit amounts as integers in minor units or as decimal strings, with the currency code, never as doubles or formatted text. For time, store UTC and convert to the user's time zone for display.

> [!SENIOR]
> For a product shipping in dozens of markets, the senior concerns are process and scale: a translation management system that syncs ARB files through CI, string freeze before releases, pseudo-localisation builds (long and RTL pseudo-locales) to catch truncation and hard-coded strings early, ownership of accessibility in the definition of done, guideline tests in the PR pipeline, and an accessibility audit before major releases. Also decide where copy lives: in-app ARB files for UI, server-driven text for promotional and legal content that changes without a release.

### Q13. Your app has 40 percent of its users in Arabic-speaking markets and RTL bugs keep reaching production. How do you stop that?

Make RTL a first-class test target: golden tests for key screens in both directions, an RTL pseudo-locale in debug builds that QA uses daily, and a lint rule or custom analyzer check banning `EdgeInsets.only(left/right)`, `Alignment.centerLeft/Right`, `Positioned(left/right)` and `TextAlign.left/right` in feature code. Fix the design-system components first so feature teams inherit correct behaviour. Add RTL to the PR checklist and include an RTL reviewer for UI-heavy changes. Track RTL bugs as a category so the trend is visible.

## Recap

- Flutter exposes UI to assistive tech through the semantics tree, built from render objects only when needed.
- `Semantics`, `MergeSemantics`, `ExcludeSemantics` and `BlockSemantics` shape the tree into meaningful nodes.
- Labels say what, values say state, hints say what happens; roles come from flags.
- Minimum targets: 48 by 48 (Material) and 44 by 44 (Apple); contrast 4.5 to 1 for normal text.
- Test with `ensureSemantics` plus `meetsGuideline`, `matchesSemantics`, `SemanticsDebugger`, and real TalkBack and VoiceOver.
- gen-l10n turns ARB files with ICU messages into a typed `AppLocalizations` class in your source tree.
- Use ICU plurals and selects, never string concatenation or English-only plural logic.
- With `material_ui`, use `GlobalMaterialLocalizations.delegates` plus `AppLocalizations.delegate`.
- RTL: directional insets, alignment and positioning; `TextAlign.start`; `matchTextDirection` for images.
- Runtime locale: `MaterialApp.locale` from persisted state; declare languages for iOS and Android system settings.
