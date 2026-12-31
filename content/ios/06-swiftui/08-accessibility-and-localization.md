---
title: Accessibility & Localisation
summary: VoiceOver labels, values, hints, traits, grouping, custom actions and rotors in UIKit and SwiftUI, Dynamic Type and adaptive layouts, contrast and motion settings, accessibility audits in UI tests, String Catalogs, plurals, right-to-left layout, FormatStyle and pseudolanguage testing.
level: advanced
tags: [ios, swiftui, uikit, accessibility, voiceover, dynamic-type, localization, string-catalogs, rtl, formatstyle]
checked: 2026-12-23
---

## Overview

Accessibility and localisation decide whether your app works for everyone who downloads it: people using VoiceOver, Switch Control or Voice Control, people reading at the largest text sizes, people sensitive to motion, and people reading in Arabic, Polish or Japanese. In many markets accessibility is also a legal requirement, and App Store product pages now let users see which accessibility features an app supports.

Interviewers use this topic to check whether you understand the **accessibility tree** (what assistive technologies actually see), can make a custom control usable with VoiceOver in both UIKit and SwiftUI, design layouts that survive the accessibility text sizes, and know the modern localisation stack: String Catalogs, plural variations, `String(localized:)`, `FormatStyle` and right-to-left layout. Seniors are expected to describe how they make this a team habit, with audits in CI and pseudolanguage testing, rather than a pre-launch scramble.

## How it works under the hood

### The accessibility tree

VoiceOver runs outside your process. It asks your app for an **accessibility hierarchy**: a tree of elements, each with a frame, a label, a value, traits and actions. It never reads your pixels. In UIKit the tree comes from the `UIAccessibility` informal protocol on views (and `UIAccessibilityElement` objects you create); in SwiftUI it is generated from the view graph and the accessibility modifiers you add.

```mermaid
flowchart LR
  A["Your views: UIKit or SwiftUI"] --> B["Accessibility tree: elements with label, value, traits, actions, frame"]
  B --> C["VoiceOver: speech and braille"]
  B --> D["Voice Control: input labels"]
  B --> E["Switch Control and Full Keyboard Access"]
  B --> F["XCUITest queries and accessibility audits"]
```

The same tree drives UI tests: `XCUIApplication` queries are accessibility queries. An app that is hard to test with XCUITest is usually hard to use with VoiceOver.

### The element properties

| Property | Purpose | Example |
| --- | --- | --- |
| Label | What the element is; short, localised, no type word | "Add to cart", not "Add to cart button" |
| Value | Current state or content that changes | "3 of 5 stars", "On", "42%" |
| Hint | What happens on activation, only when not obvious | "Opens the trip details" |
| Traits | Role and state: button, header, link, selected, adjustable, not enabled, image, updates frequently | `.isButton`, `.isHeader`, `.isSelected` |
| Frame and activation point | Where the element is and where a double tap lands | Custom for small hit targets |
| Custom actions | Extra actions in the actions rotor (swipe up or down) | "Archive", "Reply", "Delete" |
| Custom rotors | Named lists to jump through with the rotor | "Unread messages", "Headings" |
| Input labels | Alternative names for Voice Control | ["Cart", "Basket"] |

VoiceOver reads them in the order label, value, traits, then the hint after a pause. So the label "Volume", value "60%", trait "adjustable" is spoken as "Volume, 60%, adjustable".

### Grouping

A product cell with an image, a title, a price, a rating and a button would otherwise be five swipes. Grouping makes it one element with a meaningful summary and moves secondary actions into custom actions.

| UIKit | SwiftUI | Effect |
| --- | --- | --- |
| `isAccessibilityElement = true` on the container, compose `accessibilityLabel` | `.accessibilityElement(children: .combine)` | One element whose label joins the children's labels |
| Same, but write the label yourself | `.accessibilityElement(children: .ignore)` plus `.accessibilityLabel(...)` | One element with your own label |
| `shouldGroupAccessibilityChildren = true` | `.accessibilityElement(children: .contain)` | Children stay separate but are navigated together |
| `accessibilityElements = [a, b, c]` | `.accessibilitySortPriority(_:)` | Custom reading order |
| `accessibilityElementsHidden = true` | `.accessibilityHidden(true)` | Decorative content removed from the tree |

### Notifications and focus

When content changes outside the user's focus, tell assistive technologies. In UIKit, `UIAccessibility.post(notification: .announcement, argument: "Payment complete")` speaks a message, `.layoutChanged` signals a partial change and can move focus to an element, and `.screenChanged` signals a new screen. In SwiftUI, `AccessibilityNotification.Announcement("Payment complete").post()` (iOS 17+) announces, and `@AccessibilityFocusState` with `.accessibilityFocused(_:)` moves VoiceOver focus, for example to an error message after a failed form submission.

### Dynamic Type

Users choose a content size category: seven standard sizes from extra small to XXXL, plus five **accessibility sizes** (AX1 to AX5) enabled in Settings. At AX5, `.body` text is roughly three times its default size.

- **UIKit**: `UIFont.preferredFont(forTextStyle: .body)` with `adjustsFontForContentSizeCategory = true` on the label; for a custom font, `UIFontMetrics(forTextStyle: .body).scaledFont(for: customFont)`; for non-text values such as icon sizes and spacing, `UIFontMetrics.default.scaledValue(for: 24)`. React to `traitCollection.preferredContentSizeCategory` and `.isAccessibilityCategory` to change layouts.
- **SwiftUI**: text styles (`.font(.body)`) scale automatically; `.font(.custom("Brand", size: 17, relativeTo: .body))` scales a custom font; `@ScaledMetric(relativeTo: .body) var iconSize = 24.0` scales numbers; `@Environment(\.dynamicTypeSize)` and `.isAccessibilitySize` drive layout switches; `.dynamicTypeSize(...DynamicTypeSize.accessibility3)` caps the range for a specific view when there is truly no room, which should be rare.

Layouts must adapt, not just scale: horizontal rows become vertical stacks at accessibility sizes, labels wrap instead of truncating (`numberOfLines = 0`), and fixed heights are removed. SwiftUI's `ViewThatFits` and `AnyLayout` make this switch without duplicating content. For controls that cannot grow, such as tab bar items, the **Large Content Viewer** shows an enlarged version on long press (`.accessibilityShowsLargeContentViewer()` or `UILargeContentViewerInteraction`).

### Contrast, motion and transparency

| Setting | Read it in SwiftUI | Read it in UIKit | What to do |
| --- | --- | --- | --- |
| Increase Contrast | `\.colorSchemeContrast == .increased` | `UIAccessibility.isDarkerSystemColorsEnabled`, trait `accessibilityContrast` | Use high-contrast colour variants in the asset catalog |
| Differentiate Without Colour | `\.accessibilityDifferentiateWithoutColor` | `UIAccessibility.shouldDifferentiateWithoutColor` | Add icons or patterns to colour-coded states |
| Reduce Motion | `\.accessibilityReduceMotion` | `UIAccessibility.isReduceMotionEnabled` | Replace zooms, parallax and large slides with fades |
| Reduce Transparency | `\.accessibilityReduceTransparency` | `UIAccessibility.isReduceTransparencyEnabled` | Use opaque backgrounds instead of blur or custom translucency |
| Bold Text | `\.legibilityWeight == .bold` | `UIAccessibility.isBoldTextEnabled` | Automatic for system fonts; handle custom fonts |
| Smart Invert | `.accessibilityIgnoresInvertColors()` | `accessibilityIgnoresInvertColors` | Keep photos and video from being inverted |

The WCAG contrast guideline used by most teams is at least **4.5:1** for normal text and **3:1** for large text and essential UI components. System materials and the Liquid Glass effects introduced in iOS 26 adapt to Reduce Transparency and Increase Contrast automatically; custom translucent views you draw yourself do not.

### Identifiers vs labels

`accessibilityIdentifier` is for **tests**: stable, not localised, never spoken. `accessibilityLabel` is for **people**: localised, natural language, may change when copy changes. UI tests should query by identifier so they survive copy changes and run in every language; VoiceOver users should hear labels.

### Accessibility audits

- **Accessibility Inspector** (Xcode, Open Developer Tool) inspects any element's label, value, traits and frame on a simulator or device, and runs an **audit** that flags missing descriptions, small hit regions, contrast issues and clipped text.
- **`performAccessibilityAudit`** (Xcode 15, iOS 17+) runs similar audits inside XCUITest. Audit types include `.contrast`, `.elementDetection`, `.hitRegion`, `.sufficientElementDescription`, `.dynamicType`, `.textClipped` and `.trait`. An issue handler can ignore known, accepted issues. Running audits on key screens in CI turns accessibility regressions into failing tests.
- Automated audits catch only part of the real problems. Reading order, meaningful labels and whether a flow makes sense still need a human with VoiceOver on.

### Localisation with String Catalogs

A **String Catalog** (`.xcstrings`, Xcode 15+) is a single JSON file per table holding every language's translations, with state per entry (new, needs review, translated, stale). At build time Xcode **extracts** localisable strings from code (SwiftUI `Text` literals, `String(localized:)`, `LocalizedStringResource`, Interface Builder files) into the catalog, and compiles the catalog into the `.strings` and `.stringsdict` resources the runtime reads. You export and import translations as XLIFF inside `.xcloc` bundles for translators.

| Old | New |
| --- | --- |
| `NSLocalizedString("key", comment:)` | `String(localized: "Ride booked", comment: "Toast after booking")` |
| `.strings` per language | One `.xcstrings` with all languages |
| `.stringsdict` for plurals | Plural variations in the same catalog entry |
| Manual key management | Automatic extraction; stale keys are flagged |

**Interpolation becomes format specifiers**: `String(localized: "\(count) rides")` creates the key `"%lld rides"`, and a `String` argument becomes `%@`. Translators see and reorder the placeholders (`%1$@`, `%2$lld`) as their grammar needs.

### Plurals

Languages have different plural categories, defined by Unicode CLDR: English has `one` and `other`; Polish and Russian use `one`, `few`, `many` and `other`; Arabic uses all six (`zero`, `one`, `two`, `few`, `many`, `other`); Japanese has only `other`. In a String Catalog you right-click an entry and choose **Vary by Plural**, and each language gets the categories it needs. Never build plurals with `count == 1 ? "ride" : "rides"`; it is wrong for most languages.

Foundation also supports **automatic grammar agreement** for some languages (iOS 15+): `AttributedString(localized: "^[\(count) ride](inflect: true)")` lets the system inflect the noun, and it can agree with gender in languages such as Spanish and French.

### SwiftUI and LocalizedStringKey

`Text("Book a ride")` uses the `LocalizedStringKey` initialiser because the argument is a string **literal**, so it is localised and extracted. `Text(someStringVariable)` uses the `StringProtocol` initialiser and displays the string **verbatim**. Views such as `Button`, `Label`, `Toggle` and `navigationTitle` follow the same rule. To pass localisable text through your own components, take a `LocalizedStringKey` or `LocalizedStringResource` parameter, not `String`.

### Right-to-left layout

In Arabic, Hebrew, Persian and Urdu the whole interface mirrors: navigation goes right to left, back chevrons point right, and leading alignment is on the right.

- Use **leading and trailing**, never left and right: Auto Layout anchors, `NSDirectionalEdgeInsets`, SwiftUI's `.leading` alignment and padding edges.
- SwiftUI mirrors layouts automatically and provides `\.layoutDirection`; use `.flipsForRightToLeftLayoutDirection(true)` on custom directional images. Many SF Symbols (arrows, chevrons) mirror automatically.
- UIKit reads `effectiveUserInterfaceLayoutDirection`; `semanticContentAttribute` controls mirroring per view (`.forceLeftToRight` for media playback controls and phone number fields); `UIImage.imageFlippedForRightToLeftLayoutDirection()` for directional assets.
- Text uses natural alignment. Do not mirror things that are not directional: clocks, media timelines, logos, and charts whose axis meaning is universal.

### Formatting with FormatStyle

Hand-written formats (`"\(price) USD"`, `"MM/dd/yyyy"`) are wrong in most locales. `FormatStyle` (iOS 15+) formats values for the user's locale and is the modern replacement for `DateFormatter` and `NumberFormatter` in most code:

| Value | Code | en_US | de_DE |
| --- | --- | --- | --- |
| Date | `date.formatted(date: .abbreviated, time: .shortened)` | Dec 19, 2026 at 2:30 PM | 19. Dez. 2026, 14:30 |
| Number | `1234.5.formatted()` | 1,234.5 | 1.234,5 |
| Currency | `price.formatted(.currency(code: "EUR"))` | €1,234.50 | 1.234,50 € |
| Percent | `0.42.formatted(.percent)` | 42% | 42 % |
| Measurement | `distance.formatted(.measurement(width: .abbreviated, usage: .road))` | 3.1 mi | 5 km |
| List | `["Ana", "Bo", "Cy"].formatted(.list(type: .and))` | Ana, Bo, and Cy | Ana, Bo und Cy |
| Duration | `Duration.seconds(5400).formatted(.units(allowed: [.hours, .minutes]))` | 1 hr, 30 min | 1 Std., 30 Min. |

The currency **code** comes from your data (the price's currency), not from the user's locale; the locale only decides how it is displayed. Measurements convert to the locale's preferred unit system by default when you use `.measurement(width:usage:)`.

### Testing with pseudolanguages

In the scheme's Run options you can set the **App Language** to pseudolanguages: **Double-Length** (finds truncation and fixed widths), **Accented** (finds missing font glyphs and clipped ascenders), **Bounded String** (shows where strings start and end, revealing concatenation), **Right-to-Left** (mirrors the layout without translations) and **Right-to-Left with right-to-left strings**. The **Show non-localized strings** option uppercases strings that are not localised. Test plans can define configurations per language and region so UI and snapshot tests run in several locales automatically.

## Code examples

### UIKit: a grouped cell with custom actions

```swift
import UIKit

final class TripCell: UITableViewCell {
    private let titleLabel = UILabel()
    private let priceLabel = UILabel()
    private let ratingView = RatingView()
    var onShare: (() -> Void)?
    var onReport: (() -> Void)?

    func configure(title: String, price: String, rating: Int) {
        titleLabel.text = title
        priceLabel.text = price
        ratingView.rating = rating

        // One element instead of four swipes.
        isAccessibilityElement = true
        accessibilityLabel = title
        accessibilityValue = String(localized: "\(price), rated \(rating) out of 5")
        accessibilityTraits = .button
        accessibilityHint = String(localized: "Opens trip details")

        // Secondary buttons become rotor actions instead of separate elements.
        accessibilityCustomActions = [
            UIAccessibilityCustomAction(name: String(localized: "Share")) { [weak self] _ in
                self?.onShare?()
                return true
            },
            UIAccessibilityCustomAction(name: String(localized: "Report a problem")) { [weak self] _ in
                self?.onReport?()
                return true
            },
        ]
    }
}

final class RatingView: UIView {
    var rating = 0
}
```

### UIKit: an adjustable control and Dynamic Type

```swift
import UIKit

final class StarRatingControl: UIControl {
    private(set) var rating = 3 { didSet { sendActions(for: .valueChanged); updateAccessibility() } }
    private let valueLabel = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        // Custom brand font that still follows Dynamic Type.
        let base = UIFont(name: "Brand-Medium", size: 17) ?? .systemFont(ofSize: 17, weight: .medium)
        valueLabel.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: base)
        valueLabel.adjustsFontForContentSizeCategory = true
        valueLabel.numberOfLines = 0
        addSubview(valueLabel)

        isAccessibilityElement = true
        accessibilityLabel = String(localized: "Rating")
        accessibilityTraits = .adjustable // swipe up or down to change
        updateAccessibility()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func accessibilityIncrement() { rating = min(rating + 1, 5) }
    override func accessibilityDecrement() { rating = max(rating - 1, 1) }

    private func updateAccessibility() {
        accessibilityValue = String(localized: "\(rating) of 5 stars")
    }

    // Icon size that scales with text size.
    var starSize: CGFloat { UIFontMetrics(forTextStyle: .body).scaledValue(for: 24) }
}
```

### SwiftUI: grouping, actions, adjustable values and announcements

```swift
import SwiftUI

struct TripRow: View {
    let trip: Trip
    let onShare: () -> Void
    let onReport: () -> Void

    var body: some View {
        HStack {
            Image(decorative: "car-thumbnail")            // not in the accessibility tree
            VStack(alignment: .leading) {
                Text(trip.destination).font(.headline)
                Text(trip.price, format: .currency(code: trip.currencyCode))
            }
            Spacer()
            Button("Share", systemImage: "square.and.arrow.up", action: onShare)
                .labelStyle(.iconOnly)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(trip.destination)
        .accessibilityValue(Text(trip.price, format: .currency(code: trip.currencyCode)))
        .accessibilityAddTraits(.isButton)               // the parent makes the row tappable
        .accessibilityAction(named: "Share", onShare)
        .accessibilityAction(named: "Report a problem", onReport)
    }
}

struct Trip: Identifiable {
    let id: UUID
    let destination: String
    let price: Decimal
    let currencyCode: String
}

struct TipStepper: View {
    @State private var percent = 15

    var body: some View {
        HStack {
            Text("Tip")
            Spacer()
            Text(Double(percent) / 100, format: .percent)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Tip")
        .accessibilityValue(Text(Double(percent) / 100, format: .percent))
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: percent = min(percent + 5, 30)
            case .decrement: percent = max(percent - 5, 0)
            @unknown default: break
            }
        }
    }
}

struct PaymentView: View {
    @AccessibilityFocusState private var errorFocused: Bool
    @State private var error: String?

    var body: some View {
        VStack {
            if let error {
                Text(error)
                    .foregroundStyle(.red)
                    .accessibilityFocused($errorFocused) // VoiceOver jumps here
            }
            Button("Pay") { Task { await pay() } }
        }
    }

    private func pay() async {
        let succeeded = Bool.random() // stand-in for a real payment call
        if succeeded {
            AccessibilityNotification.Announcement("Payment complete").post()
        } else {
            error = String(localized: "Your card was declined.")
            errorFocused = true
        }
    }
}
```

### SwiftUI: a custom rotor

```swift
import SwiftUI

struct InboxView: View {
    let messages: [Message]

    var body: some View {
        List(messages) { message in
            MessageRow(message: message)
        }
        // Rotor "Unread" lets VoiceOver users jump between unread messages only.
        .accessibilityRotor("Unread") {
            ForEach(messages.filter(\.isUnread)) { message in
                AccessibilityRotorEntry(message.subject, id: message.id)
            }
        }
    }
}

struct Message: Identifiable {
    let id: UUID
    let subject: String
    let isUnread: Bool
}

struct MessageRow: View {
    let message: Message
    var body: some View {
        Text(message.subject)
            .fontWeight(message.isUnread ? .bold : .regular)
            .accessibilityValue(message.isUnread ? Text("Unread") : Text(""))
    }
}
```

### Adaptive layout for accessibility text sizes

```swift
import SwiftUI

struct DriverCard: View {
    let name: String
    let vehicle: String
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var avatarSize = 48.0
    @State private var expanded = false

    var body: some View {
        // Side by side normally, stacked at accessibility sizes.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 12))

        layout {
            Image(systemName: "person.crop.circle.fill")
                .resizable()
                .frame(width: avatarSize, height: avatarSize)
                .accessibilityHidden(true)
            VStack(alignment: .leading) {
                Text(name).font(.headline)
                Text(vehicle).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .onTapGesture {
            // Respect Reduce Motion: no spring, just a quick crossfade.
            withAnimation(reduceMotion ? .easeInOut(duration: 0.15) : .spring) { expanded.toggle() }
        }
    }
}
```

`AnyLayout` keeps view identity when switching layouts, so the transition does not rebuild the subviews.

### An accessibility audit in a UI test

```swift
import XCTest

@MainActor
final class AccessibilityAuditTests: XCTestCase {
    func testCheckoutScreenPassesAudit() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-UITestStubs", "checkout-filled"]
        app.launch()
        app.buttons["checkout.open"].tap() // identifier, not label: works in every language

        try app.performAccessibilityAudit(for: [.dynamicType, .contrast, .sufficientElementDescription, .hitRegion, .textClipped]) { issue in
            // Accepted, documented exception: the brand logo uses fixed brand colours.
            if issue.auditType == .contrast, issue.element?.identifier == "brand.logo" {
                return true // ignore
            }
            return false     // everything else fails the test
        }
    }
}
```

### String Catalog with plural variations

```json
{
  "sourceLanguage" : "en",
  "strings" : {
    "%lld rides completed" : {
      "comment" : "Profile screen. Number of rides the user has completed.",
      "localizations" : {
        "en" : {
          "variations" : {
            "plural" : {
              "one" : { "stringUnit" : { "state" : "translated", "value" : "%lld ride completed" } },
              "other" : { "stringUnit" : { "state" : "translated", "value" : "%lld rides completed" } }
            }
          }
        },
        "pl" : {
          "variations" : {
            "plural" : {
              "one" : { "stringUnit" : { "state" : "translated", "value" : "%lld ukończony przejazd" } },
              "few" : { "stringUnit" : { "state" : "translated", "value" : "%lld ukończone przejazdy" } },
              "many" : { "stringUnit" : { "state" : "translated", "value" : "%lld ukończonych przejazdów" } },
              "other" : { "stringUnit" : { "state" : "translated", "value" : "%lld ukończonego przejazdu" } }
            }
          }
        }
      }
    }
  },
  "version" : "1.0"
}
```

```swift
import SwiftUI

struct ProfileStats: View {
    let completedRides: Int

    var body: some View {
        // Literal with interpolation: extracted as "%lld rides completed", plural chosen at runtime.
        Text("\(completedRides) rides completed")
    }
}

// Outside SwiftUI:
func ridesSummary(_ count: Int) -> String {
    String(localized: "\(count) rides completed", comment: "Profile screen. Number of rides the user has completed.")
}
```

### Passing localisable text through components

```swift
import SwiftUI

// ❌ Takes String: Text(title) shows it verbatim, and nothing is extracted to the catalog.
struct BadSectionHeader: View {
    let title: String
    var body: some View { Text(title).font(.title2) }
}

// ✅ Takes a LocalizedStringResource: call sites with literals are extracted and localised.
struct SectionHeader: View {
    let title: LocalizedStringResource
    var body: some View {
        Text(title)
            .font(.title2)
            .accessibilityAddTraits(.isHeader) // VoiceOver headings rotor
    }
}

struct SettingsScreen: View {
    var body: some View {
        VStack {
            SectionHeader(title: "Payment methods")
            BadSectionHeader(title: "Payment methods") // stays English in every language
        }
    }
}
```

### Formatting values for the user's locale

```swift
import Foundation

let fare = Decimal(string: "1234.5")!
let pickup = Date(timeIntervalSince1970: 1_798_000_000)
let distance = Measurement(value: 5, unit: UnitLength.kilometers)
let german = Locale(identifier: "de_DE")

print(fare.formatted(.currency(code: "EUR").locale(german)))                 // 1.234,50 €
print(fare.formatted(.currency(code: "EUR").locale(Locale(identifier: "en_US")))) // €1,234.50
print(0.5.formatted(.percent))                                                // 50% (en_US)
print(5.formatted(.percent))                                                  // 5%: integers are already percents
print(pickup.formatted(.dateTime.day().month(.wide).hour().minute().locale(german)))
print(distance.formatted(.measurement(width: .abbreviated, usage: .road).locale(Locale(identifier: "en_US")))) // about 3.1 mi
print(["Ana", "Bo", "Cy"].formatted(.list(type: .and).locale(german)))       // Ana, Bo und Cy
```

In app code you usually omit `.locale(...)`, so the user's current locale is used. Explicit locales are for tests and for server-defined formats.

### Right-to-left safe layout in UIKit

```swift
import UIKit

final class RouteHeaderView: UIView {
    private let backButton = UIButton(type: .system)
    private let titleLabel = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        let chevron = UIImage(systemName: "chevron.backward") // backward, not left: mirrors in RTL
        backButton.setImage(chevron, for: .normal)
        backButton.accessibilityLabel = String(localized: "Back")
        titleLabel.textAlignment = .natural

        [backButton, titleLabel].forEach {
            $0.translatesAutoresizingMaskIntoConstraints = false
            addSubview($0)
        }
        NSLayoutConstraint.activate([
            backButton.leadingAnchor.constraint(equalTo: layoutMarginsGuide.leadingAnchor),
            backButton.centerYAnchor.constraint(equalTo: centerYAnchor),
            titleLabel.leadingAnchor.constraint(equalTo: backButton.trailingAnchor, constant: 8),
            titleLabel.trailingAnchor.constraint(equalTo: layoutMarginsGuide.trailingAnchor),
            titleLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I set `accessibilityLabel = "Play button"`." VoiceOver already speaks the trait, so users hear "Play button, button". Labels name the thing; traits describe its role. The same goes for state: use the `.isSelected` trait or a value, not "selected" in the label.

> [!TRAP]
> "`Text(viewModel.title)` will be translated because the catalog has that key." `Text` with a `String` variable displays it verbatim and is never extracted. Localise in the model with `String(localized:)`, or pass a `LocalizedStringKey` or `LocalizedStringResource`. Use `Text(verbatim:)` only for user content that must never be looked up.

> [!WARNING]
> UI tests that find elements by label (`app.buttons["Book ride"]`) break when copy changes and fail in every other language. Give important elements an `accessibilityIdentifier` and query by it.

> [!TRAP]
> "Plurals: `count == 1 ? "1 ride" : "\(count) rides"`." This is correct only for languages with English-like plural rules. Polish needs `few` and `many`, Arabic needs six forms, Japanese needs one. Use plural variations in the String Catalog.

> [!WARNING]
> Building sentences by concatenation (`"Pickup at " + time + " from " + place`) prevents translators from reordering words, and German or Japanese word order differs. Localise the whole sentence with placeholders, and let translators move them.

> [!TRAP]
> "We support Dynamic Type because we use system fonts." Fonts scale, but fixed-height containers, `numberOfLines = 1`, horizontal rows and fixed-size icons still clip or overlap at AX3 and above. Dynamic Type support means layouts adapt, verified with snapshot tests at accessibility sizes.

> [!WARNING]
> Formatting prices with the user's locale currency (`.currency(code: Locale.current.currency?.identifier ?? "USD")`) shows a euro symbol on a dollar price when a European user views a US listing. The currency code comes from the price data; the locale only controls presentation.

## Interview questions

### Q1. How does VoiceOver know what is on screen?

It does not look at pixels. VoiceOver runs in a separate process and queries your app's **accessibility tree**: a hierarchy of elements, each with a label, value, hint, traits, frame and actions. UIKit builds the tree from views that adopt the `UIAccessibility` informal protocol (standard controls do so automatically) plus any `UIAccessibilityElement` objects you provide through `accessibilityElements`. SwiftUI generates it from the view graph, using text content, control types and the accessibility modifiers you add. Your job is to make that tree accurate: meaningful labels, correct traits, sensible grouping, a logical reading order and decorative content hidden. The same tree powers Voice Control, Switch Control and XCUITest queries.

### Q2. Explain label, value, hint and traits with an example.

For a volume slider: the **label** names it ("Volume"), the **value** is its current state ("60%"), the **traits** describe role and behaviour (`.adjustable`, so swiping up or down changes it), and the **hint** explains a non-obvious result of activation, which this control does not need. VoiceOver speaks "Volume, 60%, adjustable", then optionally the hint after a pause. Rules of thumb: labels are short, localised and do not repeat the role; values change as state changes so VoiceOver can re-read them; hints are optional and users can turn them off; traits carry state such as `.isSelected` or `.notEnabled`, which is better than putting those words in the label.

### Q3. How do you make a complex table cell accessible?

Group it into one element so users do not swipe through an image, three labels and two buttons. In UIKit set `isAccessibilityElement = true` on the cell, compose a label and value from the important content, set the `.button` trait if tapping opens details, and move secondary buttons into `accessibilityCustomActions`, which users reach by swiping up or down. In SwiftUI use `.accessibilityElement(children: .combine)` when the children's labels read well in order, or `.ignore` with your own label, and `.accessibilityAction(named:)` for secondary actions. Hide decorative images. Then check it with VoiceOver: the cell should read as one natural sentence and every action should be reachable.

### Q4. What are custom rotors and when would you add one?

The rotor is VoiceOver's two-finger twist gesture that chooses how swipe up and down navigate: by headings, links, form controls, words or characters. A **custom rotor** adds a named list of your own, such as "Unread messages", "Errors" in a long form, or "Stops" on a route list, so users can jump straight to the items that matter instead of swiping through everything. In SwiftUI it is `.accessibilityRotor("Unread") { ForEach(...) { AccessibilityRotorEntry(...) } }`; in UIKit it is `UIAccessibilityCustomRotor` with a search block that returns the next or previous element. I also make sure section titles have the header trait, because the built-in headings rotor is the most used navigation tool.

### Q5. How do you support Dynamic Type properly?

Use text styles everywhere: `preferredFont(forTextStyle:)` with `adjustsFontForContentSizeCategory` in UIKit, `.font(.body)` or `.custom(_:size:relativeTo:)` in SwiftUI, and `UIFontMetrics` or `@ScaledMetric` for custom fonts, icons and spacing. Then make layouts adapt: let labels wrap, remove fixed heights, switch horizontal rows to vertical stacks at accessibility sizes (`isAccessibilitySize`, `ViewThatFits` or `AnyLayout`), make scroll views the default for content, and use the Large Content Viewer for bars that cannot grow. Verify with snapshot tests at extra small, large and AX5, and the Dynamic Type audit in UI tests. Capping sizes with `dynamicTypeSize(...)` is a last resort for specific chrome, not a fix.

### Q6. What do Reduce Motion and Reduce Transparency mean for your implementation?

**Reduce Motion** is for users who experience discomfort from movement: replace large slides, zooms, parallax and spring bounces with fades or instant changes, and avoid auto-playing animation. Read `\.accessibilityReduceMotion` in SwiftUI or `UIAccessibility.isReduceMotionEnabled` in UIKit, and observe changes. **Reduce Transparency** asks for opaque backgrounds: custom blurs and translucent overlays should switch to solid colours so text stays readable. System bars, materials and the Liquid Glass effects in iOS 26 adapt automatically; custom effects need your code. **Increase Contrast** should switch to the high-contrast colour variants defined in the asset catalog.

### Q7. What is the difference between accessibilityIdentifier and accessibilityLabel?

The **identifier** is a stable, non-localised string for automation; VoiceOver never speaks it. The **label** is localised human text that assistive technologies speak. UI tests should find elements by identifier (`app.buttons["checkout.pay"]`), so tests survive copy changes and run in every language and with pseudolanguages. Using labels in tests couples tests to copy; using identifiers as labels produces VoiceOver output like "checkout dot pay". Setting identifiers on key elements is also a team convention worth enforcing in review, because it makes both testing and debugging accessibility easier.

### Q8. How do you test accessibility, manually and automatically?

Manually: use the app with VoiceOver for key flows (sign-in, the main task, payment), check reading order, labels, actions and focus after changes; run through the largest accessibility text size; turn on Reduce Motion, Increase Contrast and Bold Text; try Voice Control and Full Keyboard Access for important flows. Use Accessibility Inspector to inspect elements and run its audit.

Automatically: `performAccessibilityAudit` in XCUITest on key screens (contrast, element descriptions, hit regions, Dynamic Type, clipped text), with documented exceptions in the issue handler; snapshot tests at several content size categories and in a right-to-left locale; lint rules for images without labels. Automation catches regressions, but only people find "technically labelled, practically confusing".

### Q9. How do String Catalogs work, and why migrate to them?

A String Catalog (`.xcstrings`) is one JSON file per table containing all languages, with a state per translation. At build time Xcode scans source for localisable strings, such as `Text` literals, `String(localized:)` and `LocalizedStringResource`, adds new keys, marks removed ones as stale, and compiles the catalog into the runtime `.strings` and `.stringsdict` formats. Plurals and device-specific variations live in the same entry instead of a separate `.stringsdict`. Benefits: no manual key management, one place to see missing translations, comments for translators next to each string, and XLIFF export and import for translation vendors. Migration is a right-click on existing `.strings` and `.stringsdict` files, and runtime behaviour does not change.

### Q10. What does this show in a French build, assuming the catalog has a French translation for "Confirm"?

```swift
let title = "Confirm"
VStack {
    Text("Confirm")
    Text(title)
    Button(title) {}
    Text(LocalizedStringKey(title))
}
```

The first `Text` shows the French translation, because a string literal uses the `LocalizedStringKey` initialiser. The second shows "Confirm" in English: a `String` variable uses the `StringProtocol` initialiser, which displays verbatim. The `Button` also shows "Confirm" for the same reason, since `Button(_ title: some StringProtocol)` is chosen for a `String`. The last `Text` shows the French translation, because it is explicitly a `LocalizedStringKey` and the runtime looks it up. However, the string extraction step only finds the literal "Confirm" in the first line, so the key exists in the catalog only because of that literal. The fix is to localise where the value is created, with `String(localized:)`, or to type parameters as `LocalizedStringResource`.

### Q11. How do you handle plurals correctly?

Write the sentence once with an interpolated number, for example `Text("\(count) rides completed")` or `String(localized: "\(count) rides completed")`, which becomes the key `%lld rides completed`. In the String Catalog choose **Vary by Plural** for that key; each language then gets exactly the CLDR categories it needs: English `one` and `other`, Polish `one`, `few`, `many` and `other`, Arabic six forms, Japanese one. At runtime Foundation picks the category from the number and the locale. Never branch in code on `count == 1`. For sentences that need noun inflection or gender agreement, automatic grammar agreement with `^[...](inflect: true)` helps in supported languages.

### Q12. How do you support right-to-left languages?

Design with **leading and trailing** semantics everywhere: Auto Layout anchors, directional insets, SwiftUI alignment and padding. Then most mirroring is automatic. Use directional SF Symbols such as `chevron.backward`, and mark custom directional images to flip (`imageFlippedForRightToLeftLayoutDirection()` or `.flipsForRightToLeftLayoutDirection(true)`). Text uses natural alignment. Some content must not mirror: media playback controls, clocks, phone numbers, logos and many charts, which use `semanticContentAttribute = .forceLeftToRight` in UIKit or an explicit `layoutDirection` environment in SwiftUI. Test with the right-to-left pseudolanguage and a real Arabic or Hebrew locale, including snapshot tests, and check gestures such as swipe directions.

### Q13. Why use FormatStyle instead of string interpolation for numbers, dates and money?

Because format depends on the locale: decimal and grouping separators, currency symbol placement, date order, 12 or 24 hour clocks, digits in Arabic locales, and measurement units. `FormatStyle` handles all of that from the user's locale: `price.formatted(.currency(code: "EUR"))`, `date.formatted(date: .abbreviated, time: .shortened)`, `distance.formatted(.measurement(width: .abbreviated, usage: .road))`, `names.formatted(.list(type: .and))`. It is value-typed, cached internally, composable, and also parses input. In SwiftUI, `Text(value, format:)` keeps formatting declarative and updates when the locale changes. The key domain rule is that the currency code comes from the data, not from the user's locale.

### Q14. What does this print with an en_US locale?

```swift
print(0.25.formatted(.percent))
print(25.formatted(.percent))
print(Decimal(1234.56).formatted(.currency(code: "JPY")))
print(["Ana", "Bo"].formatted(.list(type: .or)))
```

It prints `25%`, then `25%`, then `¥1,235`, then `Ana or Bo`. A `Double` percent style multiplies by 100, while the integer percent style treats the value as already being a percentage, so both give 25%. The yen has no minor units, so the currency style rounds to whole yen for display. The list style produces a locale-correct disjunction ("or" in English, "oder" in German). The lessons: be precise about the numeric type you format, and do money rounding explicitly in your domain model rather than relying on the display formatter, because a formatter's rounding mode is a presentation detail and halves may not round the way finance expects.

### Q15. How do you test localisation before translations exist?

With **pseudolanguages** in the scheme's App Language option: Double-Length to find truncation and fixed widths, Accented to find glyph and clipping problems, Bounded String to reveal concatenation, and Right-to-Left to check mirroring. The **Show non-localized strings** option highlights hard-coded text. Test plans can run the UI and snapshot suites in several configurations (pseudolanguages, a right-to-left locale, a long-text language such as German), so layout regressions fail CI. Once translations arrive, the String Catalog shows missing and stale entries per language, and a CI check can fail the build if a shipping language has untranslated strings.

### Q16. As a lead, how would you make accessibility and localisation part of the definition of done?

Write it into the process instead of relying on goodwill. Design hands over specs with labels, reading order, Dynamic Type behaviour, contrast checks and right-to-left notes. Engineering follows shared components that are accessible and localised by default (buttons, cells, headers taking `LocalizedStringResource`, layouts that adapt to accessibility sizes), so the easy path is the right one. Pull requests touching UI include identifiers, snapshot tests at an accessibility size and in a right-to-left pseudolanguage, and pass accessibility audits in CI. QA runs a VoiceOver pass on key flows each release. We track issues as bugs with severity, not as "nice to have", and include people who use assistive technology in research and beta testing where possible.

> [!SENIOR]
> The senior point is economics. Retrofitting accessibility and localisation into a large app costs months, while building them into the design system and component library costs days. A lead invests in accessible, localised building blocks and automated checks, so a team of thirty gets it right by default and reviewers only need to catch the exceptions.

## Problem solving

### Problem 1: Make a booking card accessible and adaptive

This SwiftUI card is five VoiceOver elements, clips at large text sizes and hard-codes English. Fix it.

```swift
struct BookingCard: View {
    let driver: String
    let eta: Int        // minutes
    let fare: Decimal
    let onCancel: () -> Void

    var body: some View {
        HStack {
            Image("driver-photo")
            Text(driver).font(.system(size: 17))
            Text("ETA " + String(eta) + " min")
            Text("$" + "\(fare)")
            Button(action: onCancel) { Image(systemName: "xmark") }
        }
        .frame(height: 60)
    }
}
```

#### Solution

```swift
import SwiftUI

struct BookingCard: View {
    let driver: String
    let eta: Int
    let fare: Decimal
    let currencyCode: String          // from the fare data, not from the locale
    let onCancel: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var photoSize = 44.0

    private var etaText: Text { Text("Arrives in \(eta) min") }       // plural-capable key
    private var fareText: Text { Text(fare, format: .currency(code: currencyCode)) }

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 12))

        layout {
            Image(decorative: "driver-photo")
                .resizable()
                .frame(width: photoSize, height: photoSize)
                .clipShape(.circle)
            VStack(alignment: .leading) {
                Text(driver).font(.headline)
                etaText.font(.subheadline)
            }
            Spacer(minLength: 0)
            fareText.font(.body.monospacedDigit())
            Button("Cancel ride", systemImage: "xmark", action: onCancel)
                .labelStyle(.iconOnly)
        }
        .padding(.vertical, 8)              // no fixed height
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(driver)
        .accessibilityValue(Text("Arrives in \(eta) min, fare \(fare.formatted(.currency(code: currencyCode)))"))
        .accessibilityAction(named: "Cancel ride", onCancel)
        .accessibilityIdentifier("booking.card")
    }
}
```

Changes: the photo is decorative; text uses text styles and the photo a scaled size; the layout stacks at accessibility sizes and has no fixed height; strings are localisable literals with interpolation (so "Arrives in %lld min" can vary by plural); the fare uses `FormatStyle` with the fare's own currency; VoiceOver hears one element, "Ali, Arrives in 4 min, fare $12.50", with Cancel as a custom action; and the card has an identifier for UI tests. The Cancel button gets none, because `.ignore` removes the children from the accessibility tree, so a UI test could not find it by identifier.

### Problem 2: Fix the localisation bugs

Find and fix every localisation problem.

```swift
func summary(stops: Int, total: Double, date: Date, from: String, to: String) -> String {
    let formatter = DateFormatter()
    formatter.dateFormat = "MM/dd/yyyy hh:mm a"                      // ❌
    let stopsText = stops == 1 ? "1 stop" : "\(stops) stops"         // ❌
    return "Trip from " + from + " to " + to + " on " +              // ❌
        formatter.string(from: date) + ", " + stopsText +
        ", total $" + String(format: "%.2f", total)                  // ❌
}
```

#### Solution

Problems: a fixed US date pattern ignores locale order and the 24-hour clock; the plural is English-only; concatenation prevents translators from reordering words; the currency is hard-coded and `Double` is used for money; and `String(format:)` ignores locale separators.

```swift
import Foundation

func summary(stops: Int, total: Decimal, currencyCode: String,
             date: Date, from: String, to: String) -> String {
    let when = date.formatted(date: .abbreviated, time: .shortened)
    let amount = total.formatted(.currency(code: currencyCode))
    // One sentence with placeholders; "%lld stops" varies by plural in the String Catalog.
    return String(
        localized: "Trip from \(from) to \(to) on \(when), \(stops) stops, total \(amount)",
        comment: "Trip summary. Placeholders: origin, destination, date and time, number of stops, formatted total."
    )
}
```

The catalog key becomes `Trip from %@ to %@ on %@, %lld stops, total %@`. Translators can reorder placeholders with positional specifiers (`%2$@`), and choosing **Vary by Plural** on the key gives each language the right stop forms. For a long sentence some teams split the stops phrase into its own pluralised string and pass it in, which keeps each catalog entry simpler.

## Recap

- VoiceOver reads the accessibility tree, not pixels; the same tree drives Voice Control, Switch Control and XCUITest.
- Labels name, values give state, traits give role and state, hints are optional; never put "button" in a label.
- Group complex cells into one element and move secondary buttons to custom actions; add rotors and header traits for navigation.
- Announce changes and move focus with `UIAccessibility.post` or `AccessibilityNotification` and `@AccessibilityFocusState`.
- Dynamic Type means text styles, scaled metrics and layouts that switch at accessibility sizes; verify with snapshots and audits.
- Respect Increase Contrast, Reduce Motion, Reduce Transparency and Differentiate Without Colour; aim for 4.5:1 text contrast.
- Identifiers for tests, labels for people; `performAccessibilityAudit` in UI tests on key screens.
- String Catalogs extract strings at build time; `Text(literal)` localises, `Text(stringVariable)` does not; use plural variations, never `count == 1`.
- Use leading and trailing for right-to-left layouts; do not mirror media controls, clocks or logos.
- Format with `FormatStyle`; the currency code comes from the data; test with pseudolanguages before translations exist.
