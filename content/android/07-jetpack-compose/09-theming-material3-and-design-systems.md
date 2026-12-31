---
title: Theming, Material 3 & Design Systems
summary: How MaterialTheme and CompositionLocals carry colour, type, shape and motion through the tree, how dynamic colour and dark theme work, and how to build, scale and govern a custom design system with tokens and multipreview.
level: advanced
tags: [android, kotlin, compose, material3, theming, design-system, compositionlocal, dynamic-color, previews]
checked: 2026-12-23
---

## Overview

A theme in Compose is not a resource file. It is a set of values (colours, typography, shapes, motion) placed into the composition tree with `CompositionLocal`s, read by components through accessors such as `MaterialTheme.colorScheme`. There is no inheritance by attribute lookup as in XML themes: a component reads exactly the values it needs, and a subtree can override any of them by providing a new value.

That simple mechanism carries a lot of weight in a real app. It decides how dark theme and dynamic colour switch, how much of the UI recomposes when a value changes, how a brand overrides Material, and how a 40-screen product stays visually consistent across ten teams. That is why interviewers at senior level ask about it: they want to hear about the mechanism (static versus dynamic locals, what recomposes), the Material 3 model (colour roles, tonal surfaces, type scale, the Expressive additions), and the design-system decisions (extend Material or build on Foundation, where tokens come from, how previews and screenshot tests protect them).

As of December 2026, Material 3 for Compose is at 1.5 (stable since November 2026), which graduated the Material 3 Expressive components, theming and motion to stable. Material 2 for Compose is deprecated and no longer actively maintained. The Compose Styles API, a new way to style components for custom design systems, is still experimental with breaking changes expected.

## How it works under the hood

### CompositionLocal: implicit parameters with scoping rules

A `CompositionLocal<T>` is a key. `CompositionLocalProvider(LocalFoo provides value) { content() }` stores the value in the composition at that point, and any composable below reads it with `LocalFoo.current`. Under the hood the provided values live in a persistent map stored in the slot table; each provider creates a new map that shares structure with its parent, so lookups are cheap and providing a value does not copy the world.

There are two kinds, and the difference is about **what recomposes when the provided value changes**:

| Kind | Created with | Reads are tracked | On change | Use for |
| --- | --- | --- | --- | --- |
| Dynamic | `compositionLocalOf { default }` | Yes, each reader is recorded | Only scopes that read `.current` recompose | Values that change and are read in a few places |
| Static | `staticCompositionLocalOf { default }` | No | The whole content of the provider recomposes | Values that almost never change and are read everywhere |
| Computed default | `compositionLocalWithComputedDefaultOf { }` | Yes | Readers recompose | A default derived from other locals |

The rule of thumb: static locals are cheaper to read (no tracking bookkeeping) and right for things like `LocalContext`, `LocalDensity` providers or a design-system token object that only changes when the whole theme changes. Dynamic locals are right when the value changes and only a few readers care, such as `LocalContentColor`, which changes inside every `Surface`.

```mermaid
flowchart TD
  T["AppTheme: provides colours, typography, shapes"] --> S1["Screen"]
  S1 --> SF["Surface: provides LocalContentColor = onSurface"]
  SF --> TX["Text reads LocalContentColor and LocalTextStyle"]
  S1 --> CARD["Card in primaryContainer: provides LocalContentColor = onPrimaryContainer"]
  CARD --> IC["Icon reads LocalContentColor"]
  S1 --> OV["Nested theme override: CompositionLocalProvider"]
  OV --> BTN["Button reads overridden colorScheme"]
```

Two consequences people miss:

- A `CompositionLocal` change is a recomposition trigger, alongside state writes and new parameters. With a static local, changing the value recomposes everything inside the provider, whether it reads the value or not.
- The value is resolved **at composition time** where it is read. A lambda that runs later (an `onClick`, a `LaunchedEffect`) does not read `.current`; capture the value during composition.

### How MaterialTheme is built

`MaterialTheme(colorScheme, shapes, typography, motionScheme) { content }` is a composable that provides these objects through composition locals and also sets defaults that components depend on, such as the text selection colours, the ripple (`LocalIndication`) and a `bodyLarge` default text style. `MaterialTheme.colorScheme`, `.typography`, `.shapes` and `.motionScheme` are `@Composable` getters that read those locals.

Material 3 1.5 consolidated the theme values into a single composition local internally and deprecated `LocalMotionScheme` in favour of `MaterialTheme.motionScheme`. The practical rule has not changed: read theme values through `MaterialTheme.*`, never through the internal locals.

What happens when the theme changes (dark mode toggled, dynamic colour updated):

1. The activity usually recreates for a `uiMode` change, unless you declared `android:configChanges="uiMode"`, in which case the configuration change reaches Compose and `isSystemInDarkTheme()` returns a new value.
2. `AppTheme` passes a different `ColorScheme` to `MaterialTheme`.
3. Every component that read a colour role recomposes. Because the theme is provided near the root, this is effectively a whole-tree recomposition. That is acceptable for a rare event; it is not acceptable for a value that changes per frame.

> [!NOTE]
> Android 17's change to stop restarting activities by default for some configuration changes (for apps targeting API 37) covers keyboard, navigation, touchscreen and colour mode (the wide colour gamut and HDR setting). Dark theme is a `uiMode` change, which is not in that list, so it still recreates the activity unless you handle `uiMode` yourself.

### Material 3 colour: roles, not colours

Material 3 replaces "primary colour, accent colour" with **colour roles** derived from a few source colours. A `ColorScheme` contains nearly 50 roles (the main ones are below; the rest are mostly `Fixed` accent variants), generated so that each pair meets contrast requirements:

| Role group | Roles | Typical use |
| --- | --- | --- |
| Accent | `primary`, `onPrimary`, `primaryContainer`, `onPrimaryContainer`, and the same for `secondary`, `tertiary` | Buttons, FABs, selected states, chips |
| Error | `error`, `onError`, `errorContainer`, `onErrorContainer` | Validation, destructive actions |
| Surface | `surface`, `onSurface`, `onSurfaceVariant`, `surfaceDim`, `surfaceBright` | Backgrounds, text |
| Surface containers | `surfaceContainerLowest`, `Low`, `surfaceContainer`, `High`, `Highest` | Cards, sheets, navigation bars, dialogs |
| Utility | `outline`, `outlineVariant`, `inverseSurface`, `inverseOnSurface`, `inversePrimary`, `scrim` | Dividers, snackbars, overlays |

The pairing rule is the core of the system: content on `X` uses `onX`. A design system that keeps that rule never has unreadable text in dark mode, because the generator guarantees contrast for each pair in both schemes.

Elevation changed meaning too. Material 2 expressed elevation with shadows and, in dark theme, lighter overlays. Material 3 expresses it mostly with **tone**: surfaces at different levels use different surface container roles, and `Surface(tonalElevation = ...)` can still blend `surfaceTint` into the colour. Shadows remain (`shadowElevation`) but are reserved for things that float.

### Dynamic colour

On Android 12 (API 31) and above, the system extracts a palette from the wallpaper (or the user's chosen colours) and exposes system tonal palettes. `dynamicLightColorScheme(context)` and `dynamicDarkColorScheme(context)` turn those palettes into a full `ColorScheme`, so every role still has a valid `onX` pair.

```mermaid
flowchart LR
  W["Wallpaper or user colour choice"] --> P["System tonal palettes: accent 1 to 3, neutral 1 and 2"]
  P --> D["dynamicLightColorScheme or dynamicDarkColorScheme"]
  B["Brand seed colours"] --> G["Generated static schemes: light, dark, contrast variants"]
  D --> M["MaterialTheme colorScheme"]
  G --> M
  M --> C["Components read roles"]
```

Decisions a senior engineer owns here:

- **Below API 31** there is no dynamic colour, so you always need a static fallback scheme generated from brand colours (Material Theme Builder exports these as Kotlin).
- **Brand-critical screens** (checkout, logo areas) may opt out of dynamic colour, or use dynamic colour for neutrals while keeping a branded primary. That is a product decision, not a technical one; make it explicit.
- **Contrast.** Android 14 (API 34) added a user contrast setting, readable through `UiModeManager.getContrast()`. Material Theme Builder can export medium and high contrast variants of a static scheme; pick the variant based on that value. Dynamic schemes from the system already follow the user's contrast preference on recent versions.

### Typography and shapes

The Material 3 type scale has 15 styles: `display`, `headline`, `title`, `body` and `label`, each in `Large`, `Medium` and `Small`. Components use specific styles (a `Button` uses `labelLarge`, a `TopAppBar` title uses `titleLarge`), so changing `Typography` changes them all consistently. Material 3 Expressive adds emphasized variants of the styles for stronger hierarchy.

Font sizes are in `sp`, so they follow the user's font scale. Since Android 14, font scaling is non-linear: large text grows less than small text at high scales, up to 200%. Layouts must survive that, which is a preview and screenshot-test concern (see below). Line height is also in `sp` and scales with the text.

`Shapes` defines corner families from `extraSmall` to `extraLarge`, and components map to them (a `Card` uses `medium`, a dialog uses `extraLarge`). Expressive adds more shape steps and shape morphing for components such as toggle buttons that change shape when pressed.

### Content colour and text style propagation

Two dynamic locals make Material components "just work" inside each other:

- `LocalContentColor`: `Surface(color = X)` provides `contentColorFor(X)`, which is `onX` for theme roles. `Text` and `Icon` default to it. That is why text inside a `primaryContainer` card is automatically `onPrimaryContainer`.
- `LocalTextStyle`: components provide the style for their slot (`ProvideTextStyle(MaterialTheme.typography.labelLarge)` inside `Button`), and `Text` merges it with its own parameters.

The lesson for custom design systems: these locals are how a component sets defaults for its **slot content** without the caller passing colours everywhere. A custom `Chip` should provide its content colour and text style the same way.

### Motion in the theme

`MaterialTheme.motionScheme` returns spring specs grouped by purpose: spatial specs (position, size, may overshoot) and effects specs (alpha, colour, must not overshoot), each in fast, default and slow. `MotionScheme.standard()` and `MotionScheme.expressive()` provide two personalities. Components such as sheets use the scheme for their own motion, so switching it changes the feel of the whole app. The animation page covers how specs behave; the theming point is that motion is a token like colour.

### Three ways to build a design system on Compose

```mermaid
flowchart TD
  Q["Does the brand follow Material structure?"] -->|"Yes, with brand colours and fonts"| A["Customise MaterialTheme: schemes, typography, shapes"]
  Q -->|"Mostly, with extra tokens"| B["Extend MaterialTheme with your own CompositionLocals"]
  Q -->|"No, own component language"| C["Fully custom theme on Foundation"]
  A --> R["Use Material components directly"]
  B --> R2["Wrap Material components in DS components"]
  C --> R3["Build components from foundation, ripple and semantics"]
```

| Approach | You get | You pay | Good fit |
| --- | --- | --- | --- |
| Customise Material | All Material components, accessibility, motion | Constrained to Material roles and anatomy | Most apps, internal tools |
| Extend Material | Material components plus brand tokens (success, warning, spacing, elevation levels) | Two sources of tokens to keep consistent | Brand apps that are "Material shaped" |
| Custom on Foundation | Full control of anatomy and tokens | You build and maintain every component, including semantics, states, ripples, focus | Strong brands, multi-platform design languages, large companies with a design-system team |

In all three, feature code should call **design-system components** (`AcmeButton`) rather than raw Material components. That single indirection is what lets you change the implementation later (Material to custom, or adopt the Styles API when it stabilises) without touching 300 call sites.

### Design tokens

Tokens are the named decisions under a design system. Material uses three tiers, and the model works for any design system:

| Tier | Example | Lives in |
| --- | --- | --- |
| Reference | `palette.blue40 = #1A5FD0` | Generated constants, not used by features |
| System | `colorScheme.primary = palette.blue40` | The theme objects (`ColorScheme`, your `AcmeColors`) |
| Component | `button.containerColor = colorScheme.primary` | Component defaults (`ButtonDefaults`, your `AcmeButtonDefaults`) |

The production setup: designers own tokens in the design tool (Figma variables or a tokens JSON file), a build step (Style Dictionary or a small Gradle task) generates Kotlin from the JSON, and the generated code is reviewed like any other change. That keeps Android, iOS and web in sync, and makes "change the brand blue" a one-line diff with screenshot test fallout you can review.

### Previews and multipreview

`@Preview` renders a composable in Android Studio using layoutlib. Parameters cover the important theme axes: `uiMode` for dark theme, `fontScale`, `locale`, `device`, `wallpaper` for dynamic colour. Multipreview annotations bundle several previews:

- Built in: `@PreviewLightDark`, `@PreviewFontScale`, `@PreviewScreenSizes`, `@PreviewDynamicColors`.
- Custom: an annotation class annotated with several `@Preview`s, applied to any composable.

Inside a preview, `LocalInspectionMode.current` is true, which components use to skip things that cannot run in the IDE (network images, ViewModels). Previews double as screenshot tests with Compose Preview Screenshot Testing, Paparazzi or Roborazzi; the testing section owns the tooling.

## Code examples

### An app theme with dynamic colour, contrast and a static fallback

```kotlin
// Generated by Material Theme Builder from brand seed colours, then reviewed.
private val LightColors = lightColorScheme(
    primary = Color(0xFF1A5FD0),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFD9E2FF),
    onPrimaryContainer = Color(0xFF001945),
    // ... remaining roles
)
private val DarkColors = darkColorScheme(
    primary = Color(0xFFB0C6FF),
    onPrimary = Color(0xFF002C6F),
    primaryContainer = Color(0xFF00429C),
    onPrimaryContainer = Color(0xFFD9E2FF),
    // ... remaining roles
)
private val LightHighContrastColors = lightColorScheme(/* exported high contrast variant */)
private val DarkHighContrastColors = darkColorScheme(/* exported high contrast variant */)

enum class ThemeMode { System, Light, Dark }

@Composable
fun AppTheme(
    themeMode: ThemeMode = ThemeMode.System,
    useDynamicColor: Boolean = true,
    content: @Composable () -> Unit,
) {
    val darkTheme = when (themeMode) {
        ThemeMode.System -> isSystemInDarkTheme()
        ThemeMode.Light -> false
        ThemeMode.Dark -> true
    }
    val context = LocalContext.current

    val colorScheme = when {
        useDynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ->
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        highContrastRequested(context) ->
            if (darkTheme) DarkHighContrastColors else LightHighContrastColors
        else -> if (darkTheme) DarkColors else LightColors
    }

    MaterialTheme(
        colorScheme = colorScheme,
        typography = AppTypography,
        shapes = AppShapes,
        content = content,
    )
}

private fun highContrastRequested(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return false
    val uiModeManager = context.getSystemService(UiModeManager::class.java)
    // getContrast() returns a value from -1 (low) to 1 (high); 0 is standard.
    return uiModeManager.contrast >= 0.5f
}
```

The contrast check reads a system value during composition without observing it. If you need live updates while the app is open, register `UiModeManager.addContrastChangeListener` (API 34) in a `DisposableEffect` and hold the value in state.

### Typography with a brand font

```kotlin
private val BrandSans = FontFamily(
    Font(R.font.brand_sans_regular, FontWeight.Normal),
    Font(R.font.brand_sans_medium, FontWeight.Medium),
    Font(R.font.brand_sans_bold, FontWeight.Bold),
)

private val Base = Typography() // Material defaults for sizes, line heights, tracking

val AppTypography = Typography(
    displayLarge = Base.displayLarge.copy(fontFamily = BrandSans),
    headlineMedium = Base.headlineMedium.copy(fontFamily = BrandSans, fontWeight = FontWeight.Bold),
    titleLarge = Base.titleLarge.copy(fontFamily = BrandSans, fontWeight = FontWeight.Medium),
    bodyLarge = Base.bodyLarge.copy(fontFamily = BrandSans),
    bodyMedium = Base.bodyMedium.copy(fontFamily = BrandSans),
    labelLarge = Base.labelLarge.copy(fontFamily = BrandSans, fontWeight = FontWeight.Medium),
    // ... the rest copy the family as well
)

val AppShapes = Shapes(
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(20.dp),
)
```

Copying from the default `Typography()` keeps Material's sizes, line heights and letter spacing, so components stay balanced. Replacing every value from scratch is how teams end up with buttons whose label crowds the container.

### Extending MaterialTheme with brand tokens

```kotlin
@Immutable
data class ExtendedColors(
    val success: Color,
    val onSuccess: Color,
    val warning: Color,
    val onWarning: Color,
)

@Immutable
data class Spacing(
    val xs: Dp = 4.dp,
    val s: Dp = 8.dp,
    val m: Dp = 16.dp,
    val l: Dp = 24.dp,
    val xl: Dp = 32.dp,
)

// Static: these only change with the whole theme, and are read in hundreds of places.
val LocalExtendedColors = staticCompositionLocalOf<ExtendedColors> {
    error("ExtendedColors not provided: wrap content in AppTheme")
}
val LocalSpacing = staticCompositionLocalOf { Spacing() }

private val LightExtended = ExtendedColors(
    success = Color(0xFF1B6D2F), onSuccess = Color.White,
    warning = Color(0xFF7A5900), onWarning = Color.White,
)
private val DarkExtended = ExtendedColors(
    success = Color(0xFF8BD99A), onSuccess = Color(0xFF00391A),
    warning = Color(0xFFF5BF48), onWarning = Color(0xFF402D00),
)

@Composable
fun BrandTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    CompositionLocalProvider(
        LocalExtendedColors provides if (darkTheme) DarkExtended else LightExtended,
        LocalSpacing provides Spacing(),
    ) {
        AppTheme(themeMode = if (darkTheme) ThemeMode.Dark else ThemeMode.Light, content = content)
    }
}

// Accessors that read like MaterialTheme, so feature code has one style.
object BrandTheme {
    val extendedColors: ExtendedColors
        @Composable @ReadOnlyComposable get() = LocalExtendedColors.current
    val spacing: Spacing
        @Composable @ReadOnlyComposable get() = LocalSpacing.current
}

@Composable
fun SuccessBanner(message: String) {
    Surface(
        color = BrandTheme.extendedColors.success,
        contentColor = BrandTheme.extendedColors.onSuccess, // keeps the on-X rule for slot content
        shape = MaterialTheme.shapes.medium,
    ) {
        Text(message, Modifier.padding(BrandTheme.spacing.m))
    }
}
```

The default that throws is deliberate. A silent default for a colour hides a missing provider until someone notices a wrong colour in production; a crash in the first preview or test catches it immediately.

### A fully custom theme and a component on Foundation

```kotlin
@Immutable
data class AcmeColors(
    val accent: Color,
    val onAccent: Color,
    val background: Color,
    val onBackground: Color,
    val subtle: Color,
    val disabled: Color,
)

@Immutable
data class AcmeTypography(
    val heading: TextStyle,
    val body: TextStyle,
    val button: TextStyle,
)

val LocalAcmeColors = staticCompositionLocalOf<AcmeColors> { error("No AcmeTheme") }
val LocalAcmeTypography = staticCompositionLocalOf<AcmeTypography> { error("No AcmeTheme") }

@Composable
fun AcmeTheme(colors: AcmeColors, typography: AcmeTypography, content: @Composable () -> Unit) {
    CompositionLocalProvider(
        LocalAcmeColors provides colors,
        LocalAcmeTypography provides typography,
        // Foundation components read these, so provide sensible defaults for them too.
        LocalIndication provides ripple(),
        LocalTextSelectionColors provides TextSelectionColors(
            handleColor = colors.accent,
            backgroundColor = colors.accent.copy(alpha = 0.3f),
        ),
        content = content,
    )
}

object AcmeTheme {
    val colors: AcmeColors @Composable @ReadOnlyComposable get() = LocalAcmeColors.current
    val typography: AcmeTypography @Composable @ReadOnlyComposable get() = LocalAcmeTypography.current
}

@Composable
fun AcmeButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val colors = AcmeTheme.colors
    val container = if (enabled) colors.accent else colors.disabled
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .defaultMinSize(minHeight = 48.dp) // accessible touch target
            .clip(RoundedCornerShape(50))
            .background(container)
            .clickable(
                enabled = enabled,
                role = Role.Button,     // semantics: TalkBack says "button"
                onClick = onClick,
            )
            .padding(horizontal = 24.dp, vertical = 12.dp),
    ) {
        BasicText(
            text = text,
            style = AcmeTheme.typography.button.copy(color = colors.onAccent),
        )
    }
}
```

`ripple()` here is Material 3's ripple; a system that avoids Material entirely can provide its own `IndicationNodeFactory` (the `material-ripple` artifact exposes `createRippleModifierNode` for that). The component handles the things Material would otherwise give you for free: minimum touch target, role semantics, disabled state, ripple. A custom design system must budget for all of them in every component.

### Choosing static versus dynamic locals, shown

```kotlin
// Changes often, read in few places: dynamic.
val LocalSelectionMode = compositionLocalOf { false }

// Changes almost never, read everywhere: static.
val LocalAnalytics = staticCompositionLocalOf<Analytics> { NoOpAnalytics }

@Composable
fun Inbox(messages: List<Message>, selectionMode: Boolean) {
    CompositionLocalProvider(LocalSelectionMode provides selectionMode) {
        LazyColumn {
            items(messages, key = { it.id }) { message ->
                // Only rows that read LocalSelectionMode recompose when it flips.
                MessageRow(message)
            }
        }
    }
}

@Composable
fun MessageRow(message: Message) {
    val selecting = LocalSelectionMode.current // tracked read
    Row(Modifier.padding(16.dp)) {
        if (selecting) Checkbox(checked = message.selected, onCheckedChange = null)
        Text(message.subject)
    }
}
```

If `LocalSelectionMode` were static, flipping it would recompose the entire `LazyColumn` content lambda and every visible row, not just the rows that read it. In this example the difference is small because every row reads it; it matters when a value is provided high and read deep in a few leaves.

### A nested theme override for one section

```kotlin
@Composable
fun PromoSection(content: @Composable () -> Unit) {
    val base = MaterialTheme.colorScheme
    // Re-theme a subtree: everything inside uses the tertiary palette as primary.
    MaterialTheme(
        colorScheme = base.copy(
            primary = base.tertiary,
            onPrimary = base.onTertiary,
            primaryContainer = base.tertiaryContainer,
            onPrimaryContainer = base.onTertiaryContainer,
        ),
        typography = MaterialTheme.typography,
        shapes = MaterialTheme.shapes,
    ) {
        Surface(color = MaterialTheme.colorScheme.primaryContainer) { content() }
    }
}
```

Overriding the theme for a subtree is cheap and keeps components unaware of the promo context. It beats passing colour parameters into every button inside the section.

### Multipreview for theme axes

```kotlin
@Preview(name = "Light", showBackground = true)
@Preview(name = "Dark", uiMode = Configuration.UI_MODE_NIGHT_YES or Configuration.UI_MODE_TYPE_NORMAL, showBackground = true)
@Preview(name = "Font 200%", fontScale = 2f, showBackground = true)
@Preview(name = "RTL Arabic", locale = "ar", showBackground = true)
annotation class ThemePreviews

@ThemePreviews
@PreviewDynamicColors // renders with sample wallpapers on API 31+ preview devices
@Composable
private fun SuccessBannerPreview() {
    BrandTheme {
        SuccessBanner(message = "Payment sent")
    }
}
```

One annotation gives every design-system component the same four axes. Feed the same previews to a screenshot testing tool on CI and a colour or font change produces a reviewable diff instead of a bug report.

### Generating tokens from a JSON source

```json
{
  "color": {
    "light": { "accent": "#1A5FD0", "onAccent": "#FFFFFF", "background": "#FBF8FF" },
    "dark":  { "accent": "#B0C6FF", "onAccent": "#002C6F", "background": "#121318" }
  },
  "spacing": { "xs": 4, "s": 8, "m": 16, "l": 24, "xl": 32 }
}
```

```kotlin
// build-logic: a small task that turns tokens.json into Kotlin source.
abstract class GenerateTokensTask : DefaultTask() {
    @get:InputFile abstract val tokens: RegularFileProperty
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun generate() {
        val root = JsonSlurper().parse(tokens.get().asFile) as Map<*, *>
        val spacing = root["spacing"] as Map<*, *>
        val code = buildString {
            appendLine("package com.example.designsystem.tokens")
            appendLine("import androidx.compose.ui.unit.dp")
            appendLine("object SpacingTokens {")
            spacing.forEach { (name, value) -> appendLine("    val $name = ${value}.dp") }
            appendLine("}")
        }
        outputDir.get().file("com/example/designsystem/tokens/SpacingTokens.kt").asFile.apply {
            parentFile.mkdirs()
            writeText(code)
        }
    }
}
```

The task declares inputs and outputs, so Gradle skips it as up to date until the JSON changes (add `@CacheableTask` and a `@PathSensitive` input to share results through the build cache). Register its output as a generated Kotlin source directory of the design-system module. Many teams use Style Dictionary instead; the shape is the same.

### User-selected theme persisted and applied before the first frame

```kotlin
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val settings = (application as App).settingsRepository

        setContent {
            // Initial value from a cached snapshot avoids a light flash before DataStore emits.
            val mode by settings.themeMode.collectAsStateWithLifecycle(initialValue = settings.cachedThemeMode)
            val dark = when (mode) {
                ThemeMode.System -> isSystemInDarkTheme()
                ThemeMode.Light -> false
                ThemeMode.Dark -> true
            }

            // Keep system bar icons readable for the chosen theme, not only the system one.
            DisposableEffect(dark) {
                enableEdgeToEdge(
                    statusBarStyle = SystemBarStyle.auto(
                        lightScrim = android.graphics.Color.TRANSPARENT,
                        darkScrim = android.graphics.Color.TRANSPARENT,
                    ) { dark },
                    navigationBarStyle = SystemBarStyle.auto(
                        lightScrim = android.graphics.Color.argb(0xE6, 0xFF, 0xFF, 0xFF),
                        darkScrim = android.graphics.Color.argb(0x80, 0x1B, 0x1B, 0x1B),
                    ) { dark },
                )
                onDispose {}
            }

            AppTheme(themeMode = mode) { AppNavHost() }
        }
    }
}
```

The XML theme (`Theme.Material3.DayNight.NoActionBar` or a splash theme) still decides the window background before Compose draws, so keep it aligned with the Compose theme or users see a flash of the wrong colour at start. An in-app "Dark" choice that differs from the system setting also needs `AppCompatDelegate.setDefaultNightMode` (or an equivalent) if any View or XML resource screens remain.

### Using the motion scheme in a component

```kotlin
@Composable
fun ExpandingPanel(expanded: Boolean, content: @Composable () -> Unit) {
    val motion = MaterialTheme.motionScheme
    AnimatedVisibility(
        visible = expanded,
        enter = expandVertically(animationSpec = motion.defaultSpatialSpec()) +
            fadeIn(animationSpec = motion.defaultEffectsSpec()),
        exit = shrinkVertically(animationSpec = motion.fastSpatialSpec()) +
            fadeOut(animationSpec = motion.fastEffectsSpec()),
    ) {
        content()
    }
}
```

Spatial specs for size, effects specs for alpha. Switching the theme's motion scheme from standard to expressive changes this component's feel with no code change.

## Pitfalls and interview traps

> [!TRAP]
> **"`staticCompositionLocalOf` is just a faster `compositionLocalOf`."** It is faster to read because reads are not tracked, but changing its value recomposes the entire content of the provider, readers or not. Use it for values that change only when the whole theme changes. Putting a frequently changing value (scroll position, selection) in a static local is a performance bug.

> [!TRAP]
> **"I can read `MaterialTheme.colorScheme` inside `onClick`."** `MaterialTheme.colorScheme` is a `@Composable` getter that reads a composition local, so it is only available during composition. Read it in the composable body and capture the value. The same applies to `LocalContext.current` and every other local.

> [!TRAP]
> **"Dark theme means inverting the colours."** Dark schemes are separate tonal choices: primary becomes a lighter tone, surfaces use dark neutrals, containers get deeper tones, and every `onX` is recalculated for contrast. Inverting produces low-contrast, saturated UI. Generate the dark scheme from the same seeds.

> [!TRAP]
> **"Dynamic colour works everywhere."** Only on API 31+. Below that you must ship a static scheme, and you must test both. Also, dynamic colour changes at runtime when the user changes the wallpaper, which recreates or reconfigures the activity; screenshots taken with dynamic colour on are not deterministic, so screenshot tests should pin a static scheme.

> [!WARNING]
> Hard-coded colours in feature code (`Color(0xFF...)`, `Color.White` for text) are the main source of dark mode and high-contrast bugs in production. A white label on `surface` looks fine in light mode and disappears in dark. Enforce role-based colours with lint (custom or detekt rules) and screenshot tests in both themes.

> [!TRAP]
> **"A `CompositionLocal` is a good way to pass the ViewModel or repository down."** It hides dependencies, makes previews and tests depend on providers, and turns compile errors into runtime crashes. Locals are for values that are genuinely ambient to a subtree (theme, content colour, density, layout direction). Pass screen data and callbacks as parameters; inject dependencies with DI.

> [!TRAP]
> **"Material components follow my custom theme automatically."** Material components read Material's theme only. If you build `AcmeTheme` without providing a `MaterialTheme`, a `Button` or `TextField` dropped into a screen shows Material baseline purple. Either wrap Material components in DS components that pass your colours, or also provide a `MaterialTheme` mapped from your tokens.

> [!WARNING]
> The XML window theme and the Compose theme are separate. If the activity theme is light and the Compose theme is dark, users see a white flash at start, and View-based screens (or dialogs from libraries) use the wrong colours. Keep a DayNight XML theme whose window background and system bar colours match the Compose surface colours.

> [!TRAP]
> **"Previews prove the design system works."** Previews render in layoutlib with no real data, no real fonts on some setups, and a fake environment (`LocalInspectionMode` is true). They are a feedback tool. Proof comes from screenshot tests on CI over the same previews, plus running on devices at 200% font scale and with TalkBack.

## Interview questions

### Q1. How does theming work in Compose compared with XML themes?

In XML, a theme is a map of attributes attached to a `Context`. Views resolve attributes at inflation through the context's theme chain, and overrides use `ContextThemeWrapper` or style inheritance. Changing the theme generally means recreating the views.

In Compose, a theme is a set of plain Kotlin objects (`ColorScheme`, `Typography`, `Shapes`, `MotionScheme`) provided to the composition with `CompositionLocal`s by `MaterialTheme`. Components read them through `MaterialTheme.colorScheme` and friends during composition. Any subtree can provide different values with a nested `MaterialTheme` or `CompositionLocalProvider`. A change is just a new value, so composition updates the readers; nothing is inflated again.

The practical differences: theme values are type-checked, overridable per subtree without context wrapping, and observable by recomposition. The cost is that the XML theme still exists for the window, splash and any remaining Views, so most apps maintain both and keep them aligned.

### Q2. What is a CompositionLocal and when should you create one?

A `CompositionLocal` is a key for a value that is implicitly available to a subtree. A provider stores the value in the composition; any descendant reads it with `.current`. It exists so you do not have to pass ambient values (theme, content colour, density, layout direction) through every function.

Create one when a value is truly ambient to a subtree, has a sensible default or a clear "must be provided" contract, and would otherwise be threaded through many layers that do not use it. Do not create one for screen data, callbacks or dependencies: those should be explicit parameters or injected, because a local hides the dependency and fails at runtime when missing.

> [!SENIOR]
> Mention the review heuristic: "would a reader of this composable be surprised that its output depends on this value?" If yes, it should be a parameter. Theme colour inside a `Text` is not surprising; the current user's ID inside a `Button` is.

### Q3. What is the difference between `compositionLocalOf` and `staticCompositionLocalOf`?

Both create a local; they differ in change propagation. `compositionLocalOf` records every scope that reads `.current`; when the provided value changes, only those scopes are invalidated. `staticCompositionLocalOf` records nothing; when the value changes, the entire content of the `CompositionLocalProvider` recomposes.

So static locals have cheaper reads and more expensive changes. Use static for values that change only with the whole theme or configuration and are read in many places (design tokens, `LocalContext`). Use dynamic for values that change and are read in few places (`LocalContentColor` changes inside every `Surface`). `compositionLocalWithComputedDefaultOf` adds a third option: a default computed from other locals, such as a component's colour defaulting to the current content colour.

### Q4. Walk me through the Material 3 colour system.

Material 3 generates a scheme from a few source colours (primary, secondary, tertiary, neutrals, error) through tonal palettes: each source becomes a range of tones from 0 to 100. Roles pick tones from those palettes: in light theme `primary` might be tone 40 and `onPrimary` tone 100; in dark theme `primary` becomes tone 80 and `onPrimary` tone 20. Because roles are defined as tone pairs, contrast is guaranteed by construction in both themes.

Roles come in groups: accent roles with `onX` and container variants, error roles, surface roles with a range of surface containers, and utility roles (outline, inverse, scrim). The rule for engineers is "content on X uses onX", and the surface container roles replace ad-hoc greys for cards, sheets and bars.

The value of the system is that features never pick hex values. They pick roles, and light, dark, dynamic and high contrast all fall out of the scheme.

### Q5. How does dynamic colour work, and how would you roll it out in a branded app?

On API 31+, the system derives tonal palettes from the wallpaper or the user's chosen colours. `dynamicLightColorScheme(context)` and `dynamicDarkColorScheme(context)` map those palettes into a complete `ColorScheme` with valid role pairs. Below API 31, you fall back to a static scheme generated from brand colours.

For a branded app I would decide explicitly which roles may follow the user. Common answers: dynamic colour everywhere except brand-critical surfaces; dynamic neutrals with a fixed brand primary; or a user setting, default off. Technically, `ColorScheme` is an immutable class with a `copy` function, so you can start from the dynamic scheme and override the roles you want to keep fixed, but then you own the contrast of the mixed pairs. I would ship it behind a remote flag, watch support tickets and screenshot tests across both paths, and make sure analytics captures whether dynamic colour is on when users report readability issues.

### Q6. How does `LocalContentColor` make components readable automatically?

`Surface(color = X)` provides `LocalContentColor` as `contentColorFor(X)`, which maps theme roles to their pairs (`primary` to `onPrimary`, `surfaceContainerHigh` to `onSurface`, and so on). `Text`, `Icon` and many components default their colour to `LocalContentColor.current`. So text inside a `primaryContainer` card is `onPrimaryContainer` without anyone passing a colour.

The same mechanism lets a component set defaults for its slots: a `Button` provides its content colour and `labelLarge` text style, so a `Text` passed in the content slot looks right. A custom design-system component should do the same rather than forcing callers to pass colours. The trap is passing a non-theme colour to `Surface`: `contentColorFor` cannot find a pair for it and falls back to the current `LocalContentColor`, which may not contrast with the new background, so set `contentColor` explicitly in that case.

### Q7. What does Material 3 Expressive add, and what is its status?

Expressive is an evolution of Material 3 focused on stronger hierarchy and more personality: new components (button groups, split buttons, floating toolbars, wavy and loading progress indicators), shape-changing toggle buttons and chips, more shape steps and shape morphing, emphasized typography, and a motion system based on springs exposed as `MotionScheme` with standard and expressive variants.

In Compose Material 3 1.5 (stable November 2026), the Expressive components, colour, shape and motion APIs graduated to stable, with a few items still experimental (for example the loading indicators and `MaterialShapes`). Google also stated that Material 2 for Compose is no longer maintained. For an app on Material 3, adopting Expressive is incremental: switch motion to the expressive scheme, adopt the new components where they fit, and review the visual impact with design.

### Q8. Customise Material, extend it, or build a design system on Foundation?

It depends on how far the brand is from Material's anatomy, and how many people maintain it.

- **Customise Material** (colour schemes, fonts, shapes) when the product is happy with Material components. Cheapest, accessible by default.
- **Extend Material** with extra locals (success and warning colours, spacing, custom elevation) when the brand needs tokens Material does not have but the components still fit.
- **Custom on Foundation** when the brand's components differ in anatomy and behaviour, or when the design language is shared with iOS and web and must be identical. You build every component on `foundation` primitives (`clickable`, `BasicText`, `BasicTextField`, indication, semantics).

In every case, feature code should depend on the design-system module's components, not on Material directly. That boundary is what makes a later migration cheap.

> [!SENIOR]
> Put a cost on the custom option: each component needs states (enabled, pressed, focused, hovered, disabled), semantics and roles, touch targets, RTL, font scaling, dark mode, previews and screenshot tests. Multiply by 40 components. That is a team, not a side project. A senior answer recommends it only when the brand or multi-platform consistency justifies that team.

### Q9. How do you structure a design-system module in a multi-module app?

A `:core:designsystem` module (or `:designsystem`) owns the theme, tokens, components and previews. It depends on Compose UI, Foundation and, if used, Material 3. Feature modules depend on it, never the other way around, and feature modules should not need a direct Material dependency for anything the design system wraps.

Inside: `theme/` (colour schemes, typography, shapes, motion, the `AppTheme` composable and accessor object), `tokens/` (generated from the design source), `components/` (each component with its `Defaults` object for colours and sizes), `preview/` (multipreview annotations and sample data), and test fixtures for screenshot tests. A lint check forbids `androidx.compose.material3` imports in features if you want strict wrapping, with an allowlist while you migrate.

Ownership matters as much as layout: a small group of engineers and designers approve changes, there is a changelog, and screenshot test diffs are part of every design-system PR.

### Q10. How should dark theme be handled end to end?

Generate light and dark schemes from the same seeds and select with `isSystemInDarkTheme()` or an in-app setting. Then cover the parts outside Compose:

- The XML theme should be `DayNight` with window background and system bar settings matching the Compose surfaces, or the app flashes at start.
- System bar icon colours follow the chosen theme (`enableEdgeToEdge` with `SystemBarStyle.auto` and the app's dark flag).
- An in-app override that differs from the system also needs `AppCompatDelegate.setDefaultNightMode` if any Views, dialogs from libraries or `-night` resources remain.
- WebViews need their own handling (algorithmic darkening settings) if they show app content.
- Images and illustrations may need dark variants; check charts and maps.

A `uiMode` change recreates the activity by default; ViewModels and saved state carry the screen across, which is fine. Handling `uiMode` yourself avoids the recreation but you must make sure every resource-based value is re-read.

### Q11. What are multipreview annotations and how do you use previews in a team?

A multipreview annotation is an annotation class annotated with several `@Preview` annotations. Applying it to a composable renders all of those previews. Compose tooling ships some (`@PreviewLightDark`, `@PreviewFontScale`, `@PreviewScreenSizes`, `@PreviewDynamicColors`), and teams define their own, for example light, dark, 200% font and RTL.

In a team, previews have three jobs. Fast feedback while building a component. Living documentation of the design system, with every state of each component (enabled, disabled, error, loading). And input to screenshot tests on CI, so the same previews become regression tests. Rules that help: previews live next to the component, use fake data from a shared preview module, never touch a real ViewModel or network (`LocalInspectionMode` and stateless composables make that easy), and are private so they do not leak into the API.

### Q12. How do you make the theme accessible?

Contrast, scaling and semantics.

- **Contrast:** role pairs from a generated scheme meet contrast requirements by construction; custom colours must be checked (4.5:1 for normal text is the common WCAG target). Support the Android 14 contrast setting with medium and high contrast schemes.
- **Scaling:** type in `sp`, layouts that wrap and scroll instead of clipping, and previews and screenshot tests at 200% font scale given non-linear scaling since Android 14.
- **Touch targets and semantics:** design-system components guarantee 48 dp targets and correct roles, so features inherit them.
- **Motion:** honour reduced motion; theme-provided motion specs make that a single switch.

The point of putting this in the design system is that 300 screens get it right because 40 components do.

### Q13. How do design tokens flow from design to code in your ideal setup?

Designers own tokens in their tool (variables in Figma or a JSON tokens file in a repo). A pipeline exports them to a platform-neutral format. A build step generates Kotlin (and Swift, and CSS) from that source: reference palette, system roles per theme, spacing, radii, type ramp, motion parameters. The generated code lands in the design-system module through a normal PR with screenshot diffs, and a human reviews it.

Three-tier naming keeps it maintainable: reference tokens (`blue40`) never appear in features, system tokens (`colorScheme.primary`, `spacing.m`) are what features use, and component tokens (`AcmeButtonDefaults.containerColor`) are what components use internally. Rebranding then means changing reference-to-system mappings, not editing components.

> [!SENIOR]
> Add governance: version the token package, publish a changelog for each release, and treat a token rename as a breaking change with a deprecation window. Without that, a tokens pipeline becomes a source of surprise regressions.

### Q14. A theme change makes the whole app recompose. Is that a problem?

Usually not. A theme change (dark mode, dynamic colour update, contrast change) is rare and user-initiated, and recomposing the tree once is the correct behaviour because every colour changes. Often the activity recreates anyway.

It becomes a problem when something that changes often is put into the theme or into a static local near the root: a selected tab, a scroll-linked colour, a "brand colour of the current item" that animates. Then every change recomposes everything under the provider. The fix is to provide such values with a dynamic local close to where they are read, or pass them as parameters, and to animate colours with phase-deferred draws (`drawBehind`) instead of a theme swap.

### Q15. How would you migrate a large app from Material 2 to Material 3 in Compose?

Incrementally, behind the design-system boundary.

1. **Introduce the M3 theme alongside M2**: map M2 colours to M3 roles as an initial bridge, so both themes render coherently during the migration.
2. **Wrap first**: if features call Material 2 components directly, introduce design-system wrappers that call M2 internally. This is the biggest step and pays off forever.
3. **Switch wrappers one by one to M3**, with screenshot tests showing each visual change for design review.
4. **Migrate tokens**: replace M2 `primaryVariant` style usage with M3 roles, replace elevation overlays with surface container roles.
5. **Remove M2** when no wrapper references it.

M2 and M3 can coexist in one app (different packages), so screens can move independently. Since Material 2 for Compose is no longer maintained, this migration is worth planning now rather than when something breaks.

### Q16. Where does the Compose Styles API fit, and would you adopt it today?

The Styles API is a new Compose effort to provide a unified, performant way to style components and to support building custom design systems. In Compose 1.13 (November 2026) it is still experimental: the first `Style`-based version is being replaced by a `CommonStyle` and `StyleResolver` design, and Google took the documentation down while that settles.

I would not build a production design system on it yet. I would keep components behind design-system wrappers with `Defaults` objects so that adopting Styles later is a change inside the design-system module, prototype one or two components with it in a branch to understand the model, and revisit when it is stable. That is the same boundary argument as for Material: wrappers make library bets reversible.

### Q17. How do you test a design system?

At three levels:

- **Screenshot tests** of every component state across light, dark, font scale and RTL, generated from the multipreview annotations. They catch colour, spacing and typography regressions, and the diff images make design review possible in the PR.
- **Compose UI tests** for behaviour: disabled buttons do not click, semantics roles and content descriptions are present, touch targets meet the minimum, focus order is right. Accessibility checks can be enabled in tests.
- **Static checks**: lint or detekt rules banning hard-coded colours and raw Material imports in features, and a check that every public component has a preview.

Pin a static colour scheme in screenshot tests; dynamic colour depends on the device wallpaper and makes results non-deterministic.

### Q18. You inherit an app where every screen uses hard-coded colours and dark mode is "coming soon". How do you fix it in a quarter?

Measure, build the foundation, migrate by traffic, prevent regression.

1. **Inventory**: grep or a lint report for colour literals and `colorResource` usage per module, so the size of the job is known.
2. **Foundation** (first weeks): generate light and dark schemes from brand colours, map the existing palette to roles, introduce `AppTheme` and design-system wrappers for the ten most used components. DayNight XML theme aligned with it.
3. **Migrate by traffic**: top screens first, each PR replacing literals with roles and adding dark screenshots. Most hard-coded values map cleanly to `surface`, `onSurface`, `onSurfaceVariant`, `primary` and `outlineVariant`.
4. **Prevent regression**: a lint rule failing new colour literals in feature modules, baseline file for existing ones that shrinks each sprint.
5. **Ship dark mode** behind a flag once the top screens are done, with an in-app toggle and a feedback path, then default to following the system.

> [!SENIOR]
> The senior part is the sequencing and the guardrail. Without the lint baseline, the team adds new literals faster than you remove old ones. With it, the problem only shrinks, and progress is visible in a dashboard.

## Problem solving

### Problem 1: A brand colour that must stay readable on any surface

Product wants a "highlight" brand colour used for badges on many surfaces (light, dark, cards, dynamic colour schemes). Design a token and component so that the badge text is always readable, without designers picking a colour per screen.

#### Solution

Model the highlight as a role pair per scheme, not a single colour, and provide it with the theme.

```kotlin
@Immutable
data class HighlightColors(val container: Color, val onContainer: Color)

val LocalHighlight = staticCompositionLocalOf<HighlightColors> { error("No highlight provided") }

fun highlightFor(dark: Boolean): HighlightColors =
    if (dark) HighlightColors(container = Color(0xFF7A2E8E), onContainer = Color(0xFFFFD6FF))
    else HighlightColors(container = Color(0xFFFFD6FF), onContainer = Color(0xFF35003F))

@Composable
fun HighlightBadge(text: String, modifier: Modifier = Modifier) {
    val colors = LocalHighlight.current
    Surface(
        color = colors.container,
        contentColor = colors.onContainer, // the pair travels together
        shape = CircleShape,
        modifier = modifier,
    ) {
        Text(text, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp))
    }
}
```

Generate the two tones from the brand hue the same way Material does (a container tone and an on-container tone with guaranteed contrast), once for light and once for dark, and provide them in `AppTheme` next to the colour scheme. When dynamic colour is on, keep the highlight fixed (it is a brand element) and note that text contrast does not depend on the surrounding surface, because the badge draws its own container. Only the container's edge against the surface needs a visual check. A unit test can compute the contrast ratio of each pair and fail below 4.5:1. Feature code only ever writes `HighlightBadge("New")`.

### Problem 2: The setting that recomposes everything

An app provides `LocalUserPreferences` with `staticCompositionLocalOf` at the root. It contains theme mode, a compact-mode flag, a "show prices with tax" flag and the currently selected currency. Users report the app stutters when they change currency from a dropdown on the product list. Explain and fix.

#### Solution

The provider is static and near the root, so changing any field creates a new preferences object and recomposes the entire tree under the provider: every screen currently composed, every visible list item, every component, whether it reads the preferences or not. Changing currency is frequent and interactive, so the whole-tree recomposition shows up as a hitch.

Fixes, in order of impact:

1. **Split by change frequency.** Theme mode stays in the theme (rare). Currency and the tax flag are screen data: expose them from the ViewModel or a repository as `StateFlow` and pass the formatted prices as parameters to the list. The list items then recompose only when the price text changes.
2. **If a local is still wanted** (for a formatter used deep in many leaves), make it dynamic (`compositionLocalOf`) and provide an immutable `PriceFormatter` object, so only scopes that read it recompose.
3. **Make the leaves skippable**: items take a stable `ProductUi` with the formatted price string, keyed in the `LazyColumn`.

Verify with Layout Inspector recomposition counts before and after: the expected result is that changing currency recomposes the visible price texts and nothing else.

### Problem 3: One codebase, two brands

The same app ships as two brands from one codebase (product flavours `blue` and `green`), with different colours, fonts and corner radii, and some components with different anatomy (brand green uses outlined buttons as primary). Design the theming so features have no brand conditionals.

#### Solution

Put brand differences behind the design-system interface and select the implementation per flavour.

- The design-system module defines the token types (`AppColors` schemes, typography, shapes, a `ButtonStyle` enum or component token set) and the components (`AppPrimaryButton`) that read them.
- Each flavour provides a `BrandTokens` object (`src/blue/kotlin/.../BrandTokens.kt` and `src/green/...`) with the same API: light and dark schemes, typography, shapes, and component-level tokens such as `primaryButtonStyle = Outlined`.
- `AppTheme` reads `BrandTokens` and provides everything through locals. `AppPrimaryButton` switches on the component token internally, so feature code never checks a flavour.

```kotlin
@Composable
fun AppPrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    when (LocalComponentTokens.current.primaryButtonStyle) {
        ButtonStyle.Filled -> Button(onClick = onClick, modifier = modifier) { Text(text) }
        ButtonStyle.Outlined -> OutlinedButton(onClick = onClick, modifier = modifier) { Text(text) }
    }
}
```

Screenshot tests run per flavour (each flavour's previews render with its tokens), so a change to a shared component shows both brands' diffs. Trade-off: flavours mean two builds on CI and two sets of screenshots; if the number of brands grows beyond a few, move tokens to runtime-loaded configuration (still validated and pinned in tests) instead of flavours.

## Recap

- A Compose theme is plain objects provided through `CompositionLocal`s; components read them with `MaterialTheme.colorScheme`, `.typography`, `.shapes` and `.motionScheme` during composition.
- `compositionLocalOf` tracks readers and recomposes only them; `staticCompositionLocalOf` recomposes the whole provider content on change; use static only for values that change with the whole theme.
- Material 3 colour is role based with guaranteed `onX` pairs; surface container roles replace ad-hoc greys and most elevation overlays.
- Dynamic colour needs API 31+ and a static fallback; decide explicitly which brand roles stay fixed, support the API 34 contrast setting, and pin static schemes in screenshot tests.
- `LocalContentColor` and `LocalTextStyle` let containers set defaults for slot content; custom components should do the same.
- Material 3 1.5 (November 2026) made Expressive components, theming and `MotionScheme` stable; Material 2 for Compose is no longer maintained; the Styles API is still experimental.
- Design systems either customise Material, extend it with extra locals, or build on Foundation; in all cases features call design-system components, not Material directly.
- Tokens flow from a design source through generated code in three tiers (reference, system, component), versioned and reviewed with screenshot diffs.
- Keep the XML DayNight theme aligned with the Compose theme to avoid start-up flashes and mismatched Views.
- Multipreview annotations (light, dark, 200% font, RTL) are both documentation and the input to screenshot tests; lint guards against hard-coded colours.
