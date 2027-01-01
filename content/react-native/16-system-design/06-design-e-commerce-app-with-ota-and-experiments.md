---
title: "Design an E-Commerce App with OTA Updates and Experiments in React Native"
summary: A retailer's shopping app in React Native that changes daily without store releases, covering the spectrum from remote config to flags, experiments, server-driven UI, OTA bundles and binaries, plus experiment assignment without flicker, OTA runtime versions, rollouts and rollback, a fast catalogue with images and lists, a server-owned cart with optimistic updates, idempotent checkout, and how to survive peak sales events.
level: senior
tags: [system-design, e-commerce, ota, eas-update, experiments, feature-flags, server-driven-ui, remote-config, checkout, performance, react-native]
checked: 2026-12-23
---

## Overview

> "Design the mobile shopping app for a large retailer in React Native. Customers browse, search, view products, manage a cart, check out and track orders. Merchandising wants to change the home page every day. Product wants to run dozens of A/B tests at once. Engineering wants to ship fixes without waiting for app review. Black Friday brings twenty times normal traffic. How do you build it so it can change quickly without breaking?"

Most of this app is a well-understood shape: catalogue, search, product detail, cart, checkout, orders. What makes it a senior React Native question is **the change pipeline**. React Native gives you a capability native apps do not have out of the box: the JavaScript bundle can be replaced over the air. Combined with remote config, feature flags, experiments and server-driven UI, a team can change almost anything daily. The interviewer wants to see that you can **choose the right lever for each kind of change**, know what each lever cannot do, and build the guard rails (runtime versioning, staged rollouts, exposure logging, kill switches, rollback) that keep a fast-moving app from breaking checkout on the busiest day of the year.

The organising idea:

- **Data and layout change through the server** (remote config, CMS-driven sections, experiment assignments). No code ships.
- **Behaviour that already exists in the bundle changes through flags and experiments.** Code for every variant ships in the bundle; the server picks which runs.
- **New JavaScript ships over the air** for fixes and small features, gated by a runtime version that guarantees native compatibility, rolled out in stages, measured by update ID.
- **Native changes ship as binaries** through the stores on a regular release train.
- **Checkout is protected**: server-authoritative prices and cart, idempotent order placement, and the strictest rollout rules in the app.

> [!NOTE]
> **Coming from Flutter or iOS:** a native iOS or Flutter app gets remote config, flags and server-driven UI the same way, but replacing compiled code needs a third-party code push product (Shorebird is the best known one for Flutter). In React Native, OTA is a mainstream, first-class part of the platform, so the interview expects you to have a policy for it, not just know it exists.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| Does a web store exist? Share code with it? | Monorepo, shared packages, Expo Router for web | Separate mature web store; share domain, API client and design tokens |
| Existing backend shape? | BFF, GraphQL or REST | A mobile BFF in front of catalogue, search, cart, checkout and CMS services |
| Who runs experiments, and how many at once? | Experiment platform, layering, analysis | 20 to 40 concurrent experiments, product and marketing teams |
| How often must merchandising change? | CMS and server-driven UI scope | Daily home page and campaign pages, hourly during sales |
| OTA allowed by security and compliance? | Update hosting, signing, audit | Yes, with code signing and a documented process |
| Expo or bare? | Update tooling, CNG, config plugins | Expo with development builds, EAS Build and EAS Update |
| Payment methods? | SDKs, 3-D Secure, wallets | Cards, Apple Pay, Google Pay, buy now pay later through the provider |
| Markets and languages? | Localisation, currency, legal pages | 10 markets, 8 languages, RTL for one |

### Functional requirements

1. Home page with campaigns, collections and personalised recommendations, changeable daily.
2. Browse categories with filters and sorting; search with typeahead.
3. Product detail with images, variants (size, colour), price, availability, reviews.
4. Cart: add, update, remove, save for later; guest cart merged on sign-in.
5. Checkout: address, delivery option, payment (cards and wallets), promo codes, order confirmation.
6. Orders: history, tracking, returns.
7. Wishlists, price-drop and back-in-stock notifications (with consent).
8. Deep links from web, email, ads and push straight into products, categories and campaigns.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Startup | Home visible from cache in under 2 s on a mid-range Android device |
| Scrolling | Product grids at the display refresh rate; no blank cells during normal scrolling |
| Checkout correctness | Never charge twice, never place an order at a price the customer did not see |
| Change velocity | Merchandising changes live in minutes; JavaScript fixes live in hours; binaries every 2 weeks |
| Safety | Any OTA update can be halted and rolled back within minutes |
| Experiment integrity | Stable assignment per user, exposure logged when the variant is actually seen, no visible flicker |
| Peak | Survive 20 times normal traffic with graceful degradation instead of errors |
| Stability | Crash-free sessions 99.9 percent; checkout funnel errors monitored per release and per update |

### Back-of-envelope numbers

- **Catalogue**: 500,000 products; the app never holds it. A category page loads 40 products per page at about 1 KB each of JSON: 40 KB per page.
- **Images**: product images dominate bandwidth. A grid tile at 2x density needs about 400 px wide; served as WebP or AVIF at that width it is 20 to 40 KB. Serving the 2,000 px original would be 10 to 20 times larger. A CDN with on-the-fly resizing by width is mandatory.
- **Home page**: 15 to 30 sections, 5 to 20 items each; the layout JSON is 20 to 60 KB, cached and revalidated.
- **OTA update size**: a Hermes bytecode bundle for a large app is commonly several MB per platform; updates also ship changed assets. Bundle diffing (small patches instead of the whole bundle) helps where the setup supports it, but without a usable patch, a few million active devices make **each update terabytes of CDN egress**, which is a real reason to batch fixes rather than publish many tiny updates.
- **Experiments**: 30 concurrent experiments, assignments for one user are a few KB; fetched at startup and cached.
- **Peak**: 20 times traffic on catalogue and home endpoints is mostly CDN-cacheable; cart and checkout are not, so they are protected by queueing and degradation.

### Out of scope

Search ranking, recommendation models, warehouse and fulfilment, fraud scoring, the CMS editor itself. They appear as backend services.

## High-level architecture

```mermaid
flowchart TD
  subgraph APP["React Native app"]
    ROUTER["Router and screens"] --> QC["Server state cache"]
    ROUTER --> SDUI["Section renderer and registry"]
    ROUTER --> CART["Cart and checkout flows"]
    BOOT["Startup bootstrap"] --> CFG["Config, flags, assignments cache"]
    SDUI --> CFG
    UPD["Update policy"] --> EXPU["expo-updates runtime"]
    AN["Analytics and exposure queue"]
  end
  subgraph EDGE["Edge"]
    CDN["CDN: images, catalogue, layouts"]
    UCDN["Update CDN: manifests and bundles"]
  end
  subgraph BACKEND["Backend"]
    BFF["Mobile BFF"] --> CAT["Catalogue and search"]
    BFF --> CMS["CMS: layouts and campaigns"]
    BFF --> CARTS["Cart service"]
    BFF --> CHK["Checkout and payments"]
    BFF --> EXP["Experiment and flag service"]
    EVT["Event ingestion"]
  end
  QC --> BFF
  QC --> CDN
  CART --> BFF
  BOOT --> BFF
  EXPU --> UCDN
  AN --> EVT
```

What to say while drawing:

- **A mobile BFF** shapes responses for screens (one call for a product page), hides service churn, and is where client capability headers are interpreted.
- **The CDN** serves images with width and format transforms, cacheable catalogue responses and home layouts.
- **The experiment and flag service** returns assignments and config for a user and device in one bootstrap call.
- **The update CDN** serves OTA manifests and bundles; the app only ever downloads bundles built for its runtime version.
- **Events** carry the app version, OTA update ID and active experiment variants, so every metric can be cut by all three.

### Module breakdown

| Package | Owns | Notes |
| --- | --- | --- |
| `@shop/api` | Typed BFF client, built from the OpenAPI or GraphQL schema by codegen | Shared with the web store |
| `@shop/domain` | Money, prices, cart rules, formatting | Pure TypeScript |
| `@shop/config` | Bootstrap, remote config, flags, experiments, exposure logging | One way to ask "which variant?" |
| `@shop/sdui` | Section schema, registry, renderer, fallbacks | Versioned contract with the CMS |
| `@shop/catalogue` | Category, search, product screens | Feature package |
| `@shop/cart`, `@shop/checkout` | Cart state, checkout flow, payments SDK wrapper | Highest test and review bar |
| `@shop/updates` | OTA policy, critical update handling | Small, carefully reviewed |
| `@shop/analytics` | Event schema, batching, offline queue, consent | |
| `@shop/ui` | Design system and tokens | Tokens shared with web |

## How it works under the hood

### The change spectrum: choosing the right lever

This is the core of the answer. Draw it as a table.

| Lever | What it can change | Time to live | Risk | Needs |
| --- | --- | --- | --- | --- |
| Remote config values | Copy, thresholds, URLs, timeouts, limits | Minutes | Low, if values are validated | Typed schema and defaults in the bundle |
| Feature flags | Turn existing code paths on or off, per segment | Minutes | Low to medium | Code already shipped; kill switches |
| Experiments | Assign users to variants of existing code paths, measure | Minutes to start, weeks to conclude | Medium: statistical and UX | Assignment, exposure logging, analysis |
| Server-driven UI | Which registered sections appear, in what order, with what data | Minutes | Medium: layout and performance | Component registry, schema versioning, fallbacks |
| OTA JavaScript update | Any JavaScript and bundled assets, including new screens built from existing native modules | Hours (rollout) | Medium to high: it is code | Runtime version, staged rollout, rollback, monitoring by update ID |
| Binary release | Native modules, SDKs, permissions, entitlements, app icon, minimum OS | Days (review plus phased release) | Highest, slowest to undo | Store review, phased release |

The decision rule: **use the lowest lever that can make the change.** A new campaign banner is a CMS change. Hiding a broken payment method is a flag. Testing a new product card layout is an experiment between two components that both ship in the bundle. Fixing a crash in the cart reducer is an OTA update. Adding a new wallet SDK is a binary.

> [!SENIOR]
> The senior point is that each lever has a **compatibility contract** with the layers below it. A flag can only turn on code that exists in the running bundle. A server-driven section can only render if the bundle's registry knows its type. An OTA update can only use native code that exists in the binary. So every request to the server carries the client's capabilities (binary version, runtime version, OTA update ID, supported section types), and every targeting rule and layout can depend on them.

### OTA updates: how they actually work

With `expo-updates` (EAS Update or any server that speaks the same protocol):

- **The binary embeds a bundle.** On first launch, the app runs the embedded JavaScript and assets.
- **An update is a new JavaScript bundle plus assets**, published to a **branch**. Builds are linked to a **channel** (for example `production`), and a channel points at a branch. With Hermes, the published bundle is Hermes bytecode for each platform.
- **The runtime version** is the compatibility key: a device only receives updates built for its runtime version. With the `fingerprint` policy, the runtime version is a hash of the project's native inputs (native dependencies, config plugins, native files), so any native change produces a new runtime version and old binaries never receive JavaScript that expects native code they lack.
- **On launch**, depending on `checkAutomatically` (`ON_LOAD` by default, or `ON_ERROR_RECOVERY`, `WIFI_ONLY`, `NEVER`), the library checks for a newer update. `fallbackToCacheTimeout` (default `0`) controls how long launch waits for a download before running the cached bundle. With `0`, the app starts immediately on what it has, downloads in the background, and the new update runs on the **next** launch.
- **The JavaScript API** lets you control this: `checkForUpdateAsync()`, `fetchUpdateAsync()`, `reloadAsync()`, and a `useUpdates()` hook exposing `isUpdateAvailable`, `isUpdatePending`, download progress and errors. Constants like `updateId`, `channel`, `runtimeVersion` and `isEmbeddedLaunch` identify what is running.
- **Safety nets**: an update that crashes before its first render is marked as failed, the app falls back to an earlier working update or the embedded bundle, and that device does not launch the failed update again. `isEmergencyLaunch` with `emergencyLaunchReason` reports something else: `expo-updates` itself could not start normally and ran the embedded bundle. Report it, and spot skipped updates by comparing the running `updateId` with the published one.

```mermaid
sequenceDiagram
  participant App as App on launch
  participant Lib as expo-updates
  participant CDN as Update server
  App->>Lib: start
  Lib->>Lib: load newest compatible cached bundle
  Lib->>CDN: request manifest for channel and runtime version
  CDN-->>Lib: manifest of update in rollout or none
  Lib->>CDN: download changed assets and bundle
  Lib-->>App: update pending, runs on next launch
  App->>Lib: reloadAsync at a safe point, optional
```

**Rollouts and rollback** with EAS Update:

- Per-update rollouts: `eas update --branch production --environment production --rollout-percentage=10`, widened with `eas update:edit`, reverted with `eas update:revert-update-rollout`. Only one rollout can be active per branch, platform and runtime version.
- Branch-based rollouts: `eas channel:rollout` points a percentage of a channel's devices at a new branch, useful for a larger batch of changes.
- Rollback: `eas update:rollback` either republishes a previous update or tells clients to roll back to the embedded bundle.
- **Promotion instead of rebuilding**: publish to a staging branch, test that exact update on staging builds, then republish the same update to production (`eas update:republish`), so what reaches customers is byte-for-byte what QA tested. Because the bytes are the same, `EXPO_PUBLIC_` values baked into the staging update go to production too, so build the candidate with the production environment.

**Self-hosting and alternatives.** `expo-updates` speaks an open protocol, so a company can run its own update server. Microsoft retired App Center and its hosted CodePush on 31 March 2025; former CodePush users moved to EAS Update, self-hosted Microsoft's open-source `code-push-server`, or adopted options such as Hot Updater or Revopush. The vendor matters less than the properties: code signing of updates, runtime compatibility, staged rollout, rollback and per-update observability.

> [!WARNING]
> **Updates are code delivery.** Sign them (`expo-updates` supports code signing with a certificate embedded in the binary), restrict who can publish to production (CI only, with approval), keep an audit trail, and never let a compromised developer laptop push to millions of devices.

### Store policies for OTA

- **Apple**: App Review Guideline 2.5.2 says apps may not download or execute code that introduces or changes features or functionality. The Apple Developer Program License Agreement permits interpreted code downloaded later as long as it does not change the app's primary purpose, create a store or storefront for other code, or bypass security features. JavaScript run by React Native falls under that allowance, which is why OTA for fixes and evolving existing features is widely used. A wholesale change of what the app is, or features that would not pass review, must go through review.
- **Google Play** has a similar position: apps must not update themselves outside Play, with a carve-out for code run by an interpreter or virtual machine with indirect access to Android APIs.
- Practical policy: **OTA for fixes, content and incremental features that would pass review; binaries for anything substantial, anything native, and anything review would want to see.**

### When updates apply: the update policy

The default (`ON_LOAD`, timeout `0`) means an update downloads during one session and runs on the next cold start. For a shopping app that is mostly right, with three refinements:

1. **Critical updates.** For a bug that breaks checkout, waiting for the next cold start can mean days for users who keep the app in memory. The bootstrap config returns `minRequiredUpdate` per runtime version (a server-controlled marker holding a publish time). If the running update is older, the app downloads the new update and reloads at a **safe point**: on return to foreground, or on a screen with no in-progress checkout, with a brief "Updating" overlay.
2. **Never reload mid-checkout.** The payment sheet, a 3-D Secure challenge or an order submission must never be interrupted. The update module checks a "checkout in progress" flag before any reload.
3. **Measure adoption.** Report `updateId` on every event; the dashboard shows the share of sessions on each update, so you know when a fix has actually reached people.

### Feature flags and remote config

- **One bootstrap call** at startup returns remote config values, flag states and experiment assignments for this user and device, plus the server's view of the client's capabilities. The response is cached in MMKV and is what the app uses on the next cold start, before the network answers.
- **Typed, validated config.** Every key has a TypeScript type and a default compiled into the bundle, and incoming values are validated (for example with zod). An invalid or missing value falls back to the default rather than crashing.
- **Session stability.** Flag values used for UI are **snapshotted at session start** and do not change mid-session unless the flag is a kill switch. A product card that changes shape while the customer scrolls looks broken.
- **Kill switches** are the exception: they are evaluated live (refreshed on foreground and on an interval) because their whole purpose is to stop something now: disable a payment method, hide recommendations during peak, turn off a buggy section type.
- **Flag hygiene**: every flag has an owner and an expiry; removing dead flags is part of the release checklist. Hundreds of stale flags make every code path untestable.

### Experiments without flicker or bias

How assignment works:

- **Assignment** is deterministic: hash of `(experimentId, unitId)` into buckets, done on the server (or by an SDK with the same algorithm). The unit is the user ID when signed in, otherwise a stable install ID stored in secure storage. Sign-in maps the install ID to the user ID so a customer does not switch variants when logging in mid-funnel, which the experiment platform must support explicitly.
- **Layers**: experiments that touch the same surface are mutually exclusive within a layer; independent surfaces run in parallel layers.
- **Targeting includes capability**: an experiment whose variant needs code from OTA update 42 targets only clients reporting that update or later. Otherwise some users are "assigned" to a variant they cannot render, which silently corrupts results.

How the client uses it:

- **No flicker**: assignments come from the cached bootstrap at startup, so the first render already uses the right variant. For a brand-new install with no cache, screens that depend on an experiment show a skeleton until bootstrap returns (with a short timeout and a fallback to control), rather than rendering control and then switching.
- **Exposure is logged when the variant is seen**, not when it is assigned. Assigning everyone at startup but logging exposure only when the product card actually renders means the analysis compares people who saw control with people who saw treatment, instead of diluting it with people who never visited the page.
- **Exposure logging is de-duplicated per session** and goes through the analytics queue, which batches, persists offline and attaches the app version and update ID.
- **Guard rails**: every experiment is monitored for crash rate, latency and checkout conversion, not just its target metric. A **sample ratio mismatch** check (expected 50/50, observed 47/53) catches broken assignment or exposure logging early.

> [!TRAP]
> **Logging exposure at assignment time.** If you log every user assigned at startup, most of them never reach the page being tested, the effect is diluted towards zero, and the experiment "shows no difference". Log exposure in the component that renders the variant, once per session.

> [!TRAP]
> **Running an experiment through OTA channels.** Publishing variant A and variant B as two different updates to two branches looks tempting, but assignment is then by device update state, not by user, exposure is not logged, and any rollback mixes the groups. Ship both variants in one bundle and let the experiment service assign.

### Server-driven UI for merchandising

The home page and campaign pages are **layouts returned by the CMS through the BFF**: an ordered list of sections, each with a type, a version, data and optional experiment metadata.

```json
{
  "layoutId": "home-2026-12-19-b",
  "ttlSeconds": 300,
  "sections": [
    { "id": "s1", "type": "hero_carousel", "v": 2, "data": { "slides": [{ "imageUrl": "https://img.example.com/h1.jpg", "deeplink": "shop://campaign/winter" }] } },
    { "id": "s2", "type": "product_rail", "v": 1, "data": { "title": "Trending now", "source": "trending", "limit": 12 } },
    { "id": "s3", "type": "countdown_banner", "v": 1, "data": { "endsAt": "2026-12-20T23:59:00Z", "text": "Ends tonight" } }
  ]
}
```

Rules that make it safe:

- **A registry** in the bundle maps `type` and `v` to a component. The client sends the list of section types and versions it supports; the BFF only returns sections the client can render, or a fallback for older clients.
- **Unknown sections are skipped**, never a crash, and reported to monitoring with the layout ID.
- **Each section validates its own data** at the boundary (zod or a validator built from the schema). A bad CMS entry hides one section, not the whole page.
- **Error boundaries per section**: a render error in one section shows nothing for that section and logs it, the rest of the page works.
- **Sections are not a programming language.** Keep logic (conditional visibility rules, expressions) on the server; the client renders typed sections. Shipping a mini-interpreter in the client is how SDUI systems become unmaintainable.
- **Performance**: the page is one virtualised list (FlashList v2), each section is an item with an item type for recycling, rails inside are horizontal lists. Layout responses are cached and revalidated in the background, so the home page renders from cache instantly.
- **Experiments on layouts** are assigned server-side (layout variant B), with the exposure logged by the client when the section renders.

> [!NOTE]
> **Coming from Flutter or iOS:** this is the same pattern as a Flutter app mapping a JSON layout to a widget registry, or an iOS app mapping it to a `UICollectionViewCompositionalLayout` with registered cell types. The React Native difference is that the registry itself can grow through an OTA update, so the gap between "CMS wants a new section type" and "customers can see it" is hours, provided the section only uses native modules already in the binary.

### Client architecture and state

| Kind of state | Example | Tool |
| --- | --- | --- |
| Server cache | Products, categories, search results, layouts, orders | TanStack Query with persistence for layouts and recent products |
| Server-owned with optimistic UI | Cart | TanStack Query mutations with optimistic updates and rollback |
| Bootstrap snapshot | Config, flags, assignments | Small store, hydrated from MMKV before first render |
| Session UI | Filters, sort, selected variant | Navigation params or local state, so deep links and back work |
| Forms | Address, payment details | react-hook-form; card data only inside the payment SDK |
| Persisted local | Recent searches, viewed products, consent | MMKV or SQLite |

Navigation: **Expo Router** or React Navigation 7 with native stacks. File-based routes map naturally to web-style URLs (`/product/[id]`, `/category/[...slug]`), which keeps universal links and app links, push deep links and marketing links consistent with the web store. Filters live in route params so a shared link reproduces the same listing.

### Catalogue performance

- **Images**: `expo-image` (or an equivalent with disk caching) with CDN URLs that include the requested width, computed from layout width times `PixelRatio`, and a modern format. A blurhash or thumbhash placeholder from the API makes grids feel instant. Prefetch the first images of the next page and the hero image of a product when its tile is pressed in.
- **Lists**: FlashList v2 for grids and the SDUI page; stable `keyExtractor`; `getItemType` for heterogeneous sections; memoised cells (or the React Compiler); no inline heavy computations in `renderItem`.
- **Product page**: navigate immediately with the data already known from the tile (name, price, image) as placeholder data, then load details. A press-in prefetch starts the request about 100 ms before the navigation.
- **Search**: debounce typeahead about 200 to 300 ms, abort stale requests, cache recent results, show recent searches from local storage instantly.
- **Startup**: hydrate bootstrap and home layout from cache synchronously, render, then revalidate. Inline requires for heavy features (checkout SDK setup, reviews, AR viewer). Hermes bytecode by default. A bundle size budget enforced in CI, because every OTA update ships that bundle to every device.

### Cart: server-owned with optimistic updates

- **The server owns the cart**: prices, promotions, stock and tax are computed there. The client never computes a price it will charge.
- **Optimistic updates** make it feel instant: on "add to cart", update the cached cart immediately (quantity plus one, a provisional line), send the mutation, then replace the cache with the server's cart in the response, or undo that change on error. TanStack Query's `onMutate` and `onError` pattern does this; React 19's `useOptimistic` is a good fit for a single component's pending state.
- **Ordering and idempotency**: rapid taps on plus and minus are sent as absolute quantities ("set quantity to 3"), which are naturally idempotent, rather than relative increments. They are also serialised, because two parallel requests can arrive in the wrong order and leave the older quantity on the server.
- **Guest cart merge**: a guest cart ID lives on the device; on sign-in, the server merges it into the account cart with clear rules (sum quantities, cap by stock) and returns the result.
- **Price and stock changes** are surfaced explicitly at cart and checkout ("The price of this item changed from 39 to 42"), never silently.

### Checkout: idempotent and unbreakable

```mermaid
stateDiagram-v2
  [*] --> reviewing
  reviewing --> paying: place order
  paying --> challenge: 3DS required
  challenge --> paying: challenge done
  paying --> placed: server confirms
  paying --> unknown: timeout after send
  unknown --> placed: order found
  unknown --> reviewing: no order, retry with same key
  paying --> failed: declined
  failed --> reviewing: change payment
  placed --> [*]
```

- **Checkout session**: the server creates a checkout with a fixed snapshot of lines, prices, delivery and taxes, and a version. Placing the order references that version, so the customer pays exactly what they saw; if anything changed, the server rejects with the new totals.
- **Payments** go through the provider's React Native SDK (for example `@stripe/stripe-react-native`): native payment sheets, Apple Pay and Google Pay, 3-D Secure challenges handled by the SDK, card data never touching JavaScript or your servers. Physical goods do not use In-App Purchase.
- **Idempotent order placement**: a client-created key, persisted before the request, sent as `Idempotency-Key`; retries reuse it. A timeout is an **unknown** outcome resolved by asking the server for an order with that key, never by placing another.
- **Survives interruptions**: the checkout ID and idempotency key are persisted, so an app kill during a bank app redirect resumes into "Confirming your order" rather than an empty cart and a charged card.
- **Highest change bar**: checkout code changes require extra review, run behind flags, roll out OTA at smaller percentages, and are never part of an experiment without the payments team's sign-off.

### Analytics and consent

- A typed event schema shared with web, events batched and persisted offline, sent with app version, update ID, experiment variants and consent state.
- Consent is enforced in the analytics package, not at call sites. On iOS, cross-app tracking requires the App Tracking Transparency prompt; first-party analytics for product decisions does not, but privacy labels must describe it.
- Exposure events go through the same pipeline so experiment analysis and product analytics agree.

### Peak events: surviving Black Friday

- **Cache what can be cached** at the CDN: home layouts, category pages, product details (with short TTLs and stale-while-revalidate), images. Most read traffic never reaches origin.
- **Degrade gracefully through remote config**: turn off personalised recommendations (serve popular instead), reduce image quality, disable reviews loading, lengthen polling intervals, simplify the home layout. All of these are pre-built switches tested before the event, not code written on the night.
- **Protect cart and checkout**: rate limits per user, a virtual waiting room for checkout if inventory systems saturate, idempotency everywhere so retries do not multiply load.
- **Client behaviour under load**: exponential backoff with jitter on retries, respect `Retry-After`, no automatic retry storms from many clients at once, TanStack Query retries capped and disabled for non-idempotent calls.
- **Change freeze**: no OTA updates and no new experiments in the days around the event except emergency fixes; binaries submitted well before. The fastest lever is also the most dangerous one on the busiest day.
- **Push notifications**: campaign pushes are staggered by segment so they do not create a self-inflicted traffic spike.

### Failure modes and edge cases

| Scenario | Behaviour |
| --- | --- |
| Bad OTA update increases crashes | Halt the rollout; `eas update:rollback`; devices where it crashed at startup fall back and do not retry it; dashboards by update ID confirm recovery |
| OTA update incompatible with native code | Prevented by fingerprint runtime versions; such an update never reaches older binaries |
| Update downloaded but user never cold-starts | Critical update marker triggers a reload at a safe point |
| Bootstrap call fails on first launch | Bundle defaults for config, control variants for experiments, cached layout or a bundled fallback home |
| CMS publishes a section type the client lacks | BFF filters by capability; client skips unknown types and reports them |
| Section data invalid | That section is hidden and logged; page renders |
| Experiment targets code missing in some bundles | Capability targeting excludes them; sample ratio mismatch alert if it slips through |
| Customer signs in mid-funnel | Install ID mapped to user ID; variants stay stable |
| Price changes during checkout | Server rejects placement with new totals; customer confirms |
| Order request times out | Unknown state; query by idempotency key; never place twice |
| App killed during 3-D Secure | Persisted checkout ID and key; resume into confirmation |
| Peak traffic overwhelms recommendations | Kill switch to popular items; page still renders |

### Security

- No secrets in the bundle: Hermes bytecode is readable with tools, and OTA bundles are downloadable. API keys that matter stay on the BFF.
- Signed OTA updates, publication only from CI with approvals.
- Prices, promotions and coupon validity enforced on the server; the client only displays.
- Payment data only inside the provider SDK; PCI scope stays with the provider.
- Bot and abuse protection on high-value endpoints (limited drops, coupons) with App Attest and Play Integrity signals plus server-side rate limits.
- Deep links validated: only known routes and parameters, no open redirects into web views.
- Tokens in Keychain and Keystore; session refresh centralised in the API client.

### Testing

| Level | What | How |
| --- | --- | --- |
| Domain | Money, cart rules, formatting, config validation | Jest |
| Components | Each SDUI section with valid, invalid and missing data; both variants of each experiment | React Native Testing Library with a test harness that forces variants |
| Contracts | SDUI schema and BFF responses | Schema tests in CI shared with the CMS and BFF teams |
| Flows | Search to product to cart to checkout with test payments | Maestro or Detox against a staging BFF with test cards |
| OTA | The exact update artefact before promotion | Install a staging build, apply the staging update, run smoke flows, then republish the same update to production |
| Performance | Startup, scroll, product page | Automated traces on a low-end Android device in CI with budgets |
| Peak readiness | Degradation switches | Game days that flip every kill switch in staging |

> [!TIP]
> Keep a **variant override screen** in internal builds that lists every flag and experiment with the current value and lets QA force any variant. Without it, testing 30 concurrent experiments is guesswork.

### Observability

| Metric | Cut by |
| --- | --- |
| Crash-free sessions, JS errors, ANRs | Binary version, **OTA update ID**, experiment variant |
| Startup time to home visible, product page load, scroll jank | Device tier, update ID |
| Checkout funnel and payment errors | Payment method, update ID, market |
| Update adoption: share of sessions per update, emergency launches | Runtime version, channel |
| Experiment health: exposure counts, sample ratio mismatch, guard-rail metrics | Experiment, variant |
| SDUI health: unknown section types, invalid data, section render errors | Layout ID, section type |
| Bootstrap latency and failures | Market, network type |

Source maps are uploaded for every OTA update and every binary, keyed by update ID, so a stack trace from update 3f9c is symbolicated against that exact bundle.

### Release process

- **Binary release train** every two weeks: native changes, SDK upgrades, React Native upgrades, store phased release.
- **OTA updates** on demand for fixes and planned weekly for small features: published to a staging branch, verified, then republished to production with a percentage rollout (1, 10, 50, 100), with automatic halt criteria on crash-free sessions and checkout errors per update ID.
- **Flags and experiments** managed in the experiment platform with change logs and approvals for anything touching checkout.
- **Freeze windows** around peak events.
- **Ownership**: a release captain rotates weekly and owns go and no-go for binaries and OTA updates.

### Trade-offs

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Change pipeline | Lowest lever first: config, flags, experiments, SDUI, OTA, binary | OTA for everything | OTA is code with real risk; most changes do not need it |
| Experiment variants | All variants in one bundle, server assignment | Different bundles per variant | Proper randomisation and exposure logging |
| Exposure | Logged on render, once per session | Logged on assignment | Undiluted results |
| SDUI scope | Typed sections from a registry | Generic layout language | Maintainable, testable, performant |
| Update apply | Next cold start, critical marker for urgent fixes | Reload immediately on download | Never interrupt browsing or checkout |
| Runtime version | Fingerprint policy | Manual app version strings | No human error about native compatibility |
| Cart | Server-owned with optimistic UI | Client-side cart synced later | Prices, promotions and stock are server truths |
| Checkout | Idempotent with unknown state | Simple retry | Never charge twice |

### What a senior answer adds

- Frames the design as a **change pipeline** and chooses the lowest lever for each kind of change.
- States the compatibility contract between layers: flags need code in the bundle, sections need the registry, OTA needs native code in the binary, all carried as client capabilities.
- Knows OTA mechanics in detail: runtime versions by fingerprint, when updates apply, rollouts, rollback, emergency launches, signing, store rules.
- Gets experiment integrity right: stable units across sign-in, exposure on render, capability targeting, sample ratio mismatch, guard rails.
- Treats checkout as the protected core: server prices, idempotent placement, unknown outcomes, no reloads mid-payment, stricter rollout.
- Plans peak events with pre-built degradation switches and a change freeze.

## Code examples

### App config: runtime version by fingerprint and update behaviour

```json
{
  "expo": {
    "name": "Shop",
    "runtimeVersion": { "policy": "fingerprint" },
    "updates": {
      "url": "https://u.expo.dev/your-project-id",
      "checkAutomatically": "ON_LOAD",
      "fallbackToCacheTimeout": 0
    }
  }
}
```

With `fallbackToCacheTimeout` at `0`, launch never waits on the network: the app runs the newest compatible bundle it already has and downloads the next one in the background. Each build profile in `eas.json` sets its `channel` (`production`, `staging`), which decides which branch a build listens to.

### Bootstrap snapshot: config, flags and assignments with no flicker

```typescript
// @shop/config/bootstrap.ts
import { z } from 'zod';
import * as Updates from 'expo-updates';

// Every key has a type and a compiled-in default. Invalid remote values fall back.
const ConfigSchema = z.object({
  homeLayoutTtlSeconds: z.number().int().min(30).max(3600).catch(300),
  showRecommendations: z.boolean().catch(true), // kill switch, evaluated live
  checkoutWalletsEnabled: z.array(z.string()).catch(['apple_pay', 'google_pay']),
  // Critical update marker for this runtime: publish time of the oldest update still allowed.
  minRequiredUpdate: z.iso.datetime().nullable().catch(null),
});

const AssignmentSchema = z.record(
  z.string(),
  z.object({ variant: z.string(), layer: z.string() }),
);

const BootstrapSchema = z.object({
  config: ConfigSchema,
  assignments: AssignmentSchema.catch({}),
  fetchedAt: z.number(),
});

export type Bootstrap = z.infer<typeof BootstrapSchema>;

export interface SyncStore {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
}

const CACHE_KEY = 'bootstrap.v1';
const FALLBACK: Bootstrap = {
  config: ConfigSchema.parse({}),
  assignments: {},
  fetchedAt: 0,
};

/** Synchronous: used before the first render so variants are right from frame one. */
export function readCachedBootstrap(store: SyncStore): Bootstrap {
  const raw = store.getString(CACHE_KEY);
  if (!raw) return FALLBACK;
  try {
    return BootstrapSchema.parse(JSON.parse(raw));
  } catch {
    return FALLBACK; // corrupt or outdated cache: never crash the first render over it
  }
}

/** Fetches fresh values; the result is cached for the NEXT session's snapshot. */
export async function refreshBootstrap(store: SyncStore, unitId: string): Promise<Bootstrap> {
  const res = await fetch('https://bff.example.com/v1/bootstrap', {
    headers: {
      'X-Unit-Id': unitId,
      // Capabilities let the server target only clients that can render a variant.
      'X-Runtime-Version': Updates.runtimeVersion ?? 'dev',
      // The embedded bundle has an updateId too, so ask isEmbeddedLaunch.
      'X-Update-Id': Updates.isEmbeddedLaunch ? 'embedded' : (Updates.updateId ?? 'dev'),
      'X-Sections': 'hero_carousel@2,product_rail@1,countdown_banner@1',
    },
  });
  if (!res.ok) throw new Error(`bootstrap ${res.status}`);
  const parsed = BootstrapSchema.parse({ ...(await res.json()), fetchedAt: Date.now() });
  store.set(CACHE_KEY, JSON.stringify(parsed));
  return parsed;
}
```

```tsx
// @shop/config/experiments.tsx
import { createContext, use, useEffect, type ReactNode } from 'react';
import type { Bootstrap } from './bootstrap';
import { analytics } from '@shop/analytics';

// The session snapshot never changes while the app runs, so variants never flip mid-session.
const SessionConfig = createContext<Bootstrap | null>(null);

export function SessionConfigProvider(props: { snapshot: Bootstrap; children: ReactNode }) {
  return <SessionConfig value={props.snapshot}>{props.children}</SessionConfig>;
}

const exposedThisSession = new Set<string>();

/**
 * Returns the assigned variant and logs exposure ONCE per session, when the
 * component that renders the variant actually mounts (not at assignment time).
 * A user the server did not assign sees control but is not part of the experiment.
 */
export function useExperiment<V extends string>(experimentId: string, control: V): V {
  const snapshot = use(SessionConfig);
  if (!snapshot) throw new Error('useExperiment must be used inside SessionConfigProvider');

  const assigned = snapshot.assignments[experimentId]?.variant as V | undefined;

  useEffect(() => {
    if (!assigned || exposedThisSession.has(experimentId)) return;
    exposedThisSession.add(experimentId);
    analytics.track('experiment_exposure', { experimentId, variant: assigned });
  }, [experimentId, assigned]);

  return assigned ?? control;
}
```

```tsx
// @shop/catalogue/ProductTile.tsx
import { useExperiment } from '@shop/config';
import { ProductTileClassic } from './ProductTileClassic';
import { ProductTileCompact } from './ProductTileCompact';
import type { ProductSummary } from '@shop/api';

export function ProductTile({ product }: { product: ProductSummary }) {
  // Both variants ship in the bundle; the server decides which one this user sees.
  const variant = useExperiment<'classic' | 'compact'>('pdp_tile_layout_q4', 'classic');
  return variant === 'compact' ? (
    <ProductTileCompact product={product} />
  ) : (
    <ProductTileClassic product={product} />
  );
}
```

The kill switch `showRecommendations` would be read from a separate live store refreshed on foreground, not from the session snapshot, because its job is to change behaviour immediately.

### Server-driven sections with a registry and safe fallbacks

```tsx
// @shop/sdui/registry.tsx
import { Component, useEffect, useMemo, type ComponentType, type ReactNode } from 'react';
import { z } from 'zod';
import { HeroCarousel } from './sections/HeroCarousel';
import { ProductRail } from './sections/ProductRail';
import { CountdownBanner } from './sections/CountdownBanner';
import { reportSduiIssue } from './monitoring';

type SectionEntry<T> = { schema: z.ZodType<T>; Component: ComponentType<{ data: T }> };

// Keyed by "type@version". Only these are advertised to the server.
const registry = {
  'hero_carousel@2': {
    schema: z.object({
      slides: z.array(z.object({ imageUrl: z.url(), deeplink: z.string() })).min(1),
    }),
    Component: HeroCarousel,
  },
  'product_rail@1': {
    schema: z.object({ title: z.string(), source: z.string(), limit: z.number().int().max(24) }),
    Component: ProductRail,
  },
  'countdown_banner@1': {
    schema: z.object({ endsAt: z.iso.datetime(), text: z.string() }),
    Component: CountdownBanner,
  },
} satisfies Record<string, SectionEntry<any>>;

export const SUPPORTED_SECTIONS = Object.keys(registry);

export type SectionModel = { id: string; type: string; v: number; data: unknown };

/** Renders one section, or nothing, but never breaks the page. */
export function SectionView({ section, layoutId }: { section: SectionModel; layoutId: string }) {
  const key = `${section.type}@${section.v}` as keyof typeof registry;
  const entry = registry[key] as SectionEntry<unknown> | undefined;

  const parsed = useMemo(() => entry?.schema.safeParse(section.data), [entry, section.data]);
  const issue = !entry ? 'unknown_section' : parsed?.success ? null : 'invalid_section_data';

  // Reported from an effect: render must stay free of side effects.
  useEffect(() => {
    if (issue) reportSduiIssue(issue, { layoutId, key });
  }, [issue, layoutId, key]);

  if (!entry || !parsed?.success) return null;
  return (
    // The list recycles this view for other sections: the key gives each one a fresh boundary,
    // otherwise one failed section would hide the next one shown in the same cell.
    <SectionBoundary key={`${layoutId}:${section.id}`} layoutId={layoutId} sectionKey={key}>
      <entry.Component data={parsed.data} />
    </SectionBoundary>
  );
}

// Error boundaries are still class components in React 19.
class SectionBoundary extends Component<
  { layoutId: string; sectionKey: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    reportSduiIssue('section_render_error', {
      layoutId: this.props.layoutId,
      key: this.props.sectionKey,
      message: error.message,
    });
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
```

```tsx
// @shop/sdui/LayoutScreen.tsx
import { FlashList } from '@shopify/flash-list';
import { SectionView, type SectionModel } from './registry';

export function LayoutScreen(props: { layoutId: string; sections: SectionModel[] }) {
  return (
    <FlashList
      data={props.sections}
      keyExtractor={(s) => s.id}
      // Same-type sections recycle each other's views.
      getItemType={(s) => `${s.type}@${s.v}`}
      renderItem={({ item }) => <SectionView section={item} layoutId={props.layoutId} />}
    />
  );
}
```

The zod calls here (`z.url()`, `z.iso.datetime()`) are the Zod 4 forms; in Zod 3 they are `z.string().url()` and `z.string().datetime()`.

### Optimistic add to cart with rollback

```typescript
// @shop/cart/useSetLineQuantity.ts
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type Cart } from '@shop/api';

const cartKey = ['cart'] as const;

/**
 * Absolute quantities ("set to 3") are idempotent, unlike "+1",
 * so retries and fast repeated taps cannot overshoot.
 */
export function useSetLineQuantity() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ['cart', 'setQuantity'],
    scope: { id: 'cart' }, // one request at a time, in tap order; onMutate still runs at once
    mutationFn: (input: { sku: string; quantity: number }) => api.cart.setQuantity(input),

    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: cartKey }); // avoid an older fetch overwriting us
      const previous = queryClient.getQueryData<Cart>(cartKey);
      if (previous) {
        queryClient.setQueryData<Cart>(cartKey, {
          ...previous,
          pending: true, // UI shows totals as "updating" until the server answers
          lines: upsertLine(previous.lines, input.sku, input.quantity),
        });
      }
      return { previousQuantity: previous?.lines.find((l) => l.sku === input.sku)?.quantity ?? 0 };
    },

    onError: (_error, input, context) => {
      // Undo only this change: later taps and other lines keep their optimistic values.
      queryClient.setQueryData<Cart>(cartKey, (cart) => {
        const line = cart?.lines.find((l) => l.sku === input.sku);
        if (!cart || !context || (line?.quantity ?? 0) !== input.quantity) return cart;
        return { ...cart, lines: upsertLine(cart.lines, input.sku, context.previousQuantity) };
      });
    },

    onSettled: (serverCart) => {
      // While newer changes wait, an older answer must not overwrite them on screen.
      if (queryClient.isMutating({ mutationKey: ['cart'] }) > 1) return;
      if (serverCart) queryClient.setQueryData(cartKey, serverCart); // server prices and stock win
      else return queryClient.invalidateQueries({ queryKey: cartKey }); // failed: ask for the truth
    },
  });
}

function upsertLine(lines: Cart['lines'], sku: string, quantity: number): Cart['lines'] {
  const exists = lines.some((l) => l.sku === sku);
  if (quantity === 0) return lines.filter((l) => l.sku !== sku);
  return exists
    ? lines.map((l) => (l.sku === sku ? { ...l, quantity } : l))
    : [...lines, { sku, quantity, provisional: true }];
}
```

Totals are never computed on the client for display as final: the optimistic cart marks itself pending, and the server's cart replaces it.

### Update policy with a critical marker and safe points

```typescript
// @shop/updates/useUpdatePolicy.ts
import { useEffect } from 'react';
import { AppState } from 'react-native';
import * as Updates from 'expo-updates';
import { checkoutState } from '@shop/checkout';
import { liveConfig } from '@shop/config';

/** Applies a downloaded update early only when the server marks it as critical. */
export function useUpdatePolicy() {
  const { isUpdatePending } = Updates.useUpdates();

  useEffect(() => {
    const sub = AppState.addEventListener('change', async (state) => {
      if (state !== 'active' || !Updates.isEnabled) return;

      const required = liveConfig.get().minRequiredUpdate; // server marker for this runtime
      const running = Updates.createdAt;
      // Compare publish times, not IDs: a device already on a NEWER update must not reload.
      if (!required || (running && running >= new Date(required))) return;

      try {
        if (!isUpdatePending) {
          const check = await Updates.checkForUpdateAsync();
          if (!check.isAvailable) return;
          await Updates.fetchUpdateAsync();
        }
        // Never interrupt payment sheets, 3-D Secure or order submission.
        if (!checkoutState.isInProgress()) {
          await Updates.reloadAsync();
        }
      } catch {
        // Try again on the next foreground; never block shopping on updates.
      }
    });
    return () => sub.remove();
  }, [isUpdatePending]);
}
```

The marker is a publish time because update IDs have no order: with ID equality, a device already running a newer update would count as outdated. For the embedded bundle, `Updates.createdAt` is the time the binary's bundle was built, so the same comparison works.

### Publishing and promoting an update from CI

```bash
# Publish the candidate to the staging branch, used by internal staging builds.
# Production environment variables, because these exact bytes are promoted later.
eas update --branch staging --environment production --message "Fix cart badge count after merge"

# After QA signs off on that exact update, republish it to production
# (interactive or with flags in CI) and start a small rollout.
eas update:republish
eas update:edit   # widen the rollout percentage step by step

# If guard-rail metrics regress for this update ID:
eas update:rollback   # republish the previous update or roll back to embedded
```

For a single fix published straight to production, `eas update --branch production --environment production --rollout-percentage=10` starts at 10 percent; `eas update:revert-update-rollout` reverts it.

## Pitfalls and interview traps

> [!TRAP]
> **"We'll just push an OTA update."** OTA cannot change native code, permissions or SDKs, it is still code with real risk, and every update has to be downloaded by every compatible device. Choose the lowest lever, and when OTA is right, use runtime versions, staged rollouts and rollback.

> [!TRAP]
> **Manual runtime versions.** Setting the runtime version to the app version string by hand eventually ships JavaScript that calls a native module an older binary does not have, and those users crash on launch. Use the fingerprint policy or an equally automatic check.

> [!TRAP]
> **Flicker from late assignments.** Rendering control and then switching to treatment when the bootstrap returns both annoys customers and biases results. Use the cached snapshot from the previous session, or a skeleton with a timeout for brand-new installs.

> [!TRAP]
> **Targeting experiments without capability.** If some clients cannot render a variant because their bundle predates it, they silently show control while counted as treatment. Target by update and section capability, and watch sample ratio mismatch.

> [!WARNING]
> **Reloading during checkout.** A critical update that calls `reloadAsync()` while a payment sheet or 3-D Secure challenge is open can leave the customer charged with no confirmation screen. Gate every reload on checkout state.

> [!WARNING]
> **SDUI as a programming language.** Conditions, expressions and actions in JSON grow into an untyped interpreter nobody can test. Keep sections typed and logic on the server.

Other misses:

- Computing prices or promotions on the client.
- Relative cart increments that double-count on retry.
- Logging experiment exposure at assignment.
- Stale flags never removed.
- Secrets in the JavaScript bundle, which is downloadable through the update CDN.
- Publishing OTA updates and starting experiments during a peak event.

## Interview questions

### Q1. Marketing wants to change the home page daily and product wants to test new layouts. Engineering wants to hot-fix bugs. How do you decide which mechanism each change uses?

I lay out the levers from lowest to highest risk: remote config values, feature flags, experiments, server-driven UI, OTA JavaScript updates and binary releases, and I use the lowest lever that can make the change. Daily home page changes are CMS layouts rendered by typed sections the bundle already knows, so no code ships. Layout tests are experiments between components that both exist in the bundle, assigned by the server. Bug fixes in JavaScript are OTA updates, gated by runtime version and rolled out in stages. New native capabilities, SDK upgrades and permission changes are binaries. Each lever depends on the one below it, so the client reports its capabilities, binary, runtime, update ID and supported sections, and the server never asks it to do something it cannot.

### Q2. How do OTA updates work in React Native?

The binary embeds a JavaScript bundle and assets. An update is a new bundle and assets, published to a branch on an update server; builds listen on a channel that points to a branch. The runtime version is the compatibility key: a device only gets updates built for its runtime version, and with the fingerprint policy that version is a hash of the native inputs, so any native change creates a new runtime version automatically. On launch, `expo-updates` loads the newest compatible bundle it has, checks the server according to `checkAutomatically`, and with a fallback timeout of zero downloads in the background so the new update runs on the next launch. The JavaScript API lets you check, fetch and reload yourself, and constants like `updateId` tell you what is running. With Hermes the published bundle is bytecode per platform.

### Q3. What cannot be changed over the air?

Anything native: native modules and their versions, third-party SDKs with native code, the React Native version itself, permissions and entitlements, Info.plist and manifest entries, app icons and splash screens, minimum OS versions, and extensions like widgets. Also anything that would change what the app is in a way store review would want to see. OTA can add new screens and features as long as they only use native code already in the binary, and they would pass review. That is why the runtime version must be derived from native inputs: it encodes exactly what native code the JavaScript can rely on.

### Q4. How do you roll out and roll back an OTA update safely?

Publish to a staging branch first and test that exact update on staging builds. Then republish the same update to production, rather than rebuilding, so customers get byte-for-byte what QA tested, and start with a small rollout percentage. Dashboards break down crash-free sessions, JS errors and checkout errors by update ID, with automatic halt criteria. Widen step by step with `eas update:edit`. If something regresses, `eas update:rollback` republishes the previous update or tells clients to return to the embedded bundle, and a device where the bad update crashed during startup has already fallen back and will not launch it again. Updates are signed, only CI can publish to production, and there is an audit trail of who approved what.

### Q5. A checkout bug is fixed in an OTA update, but users keep the app in memory for days. How do you get the fix to them?

By default an update downloaded in one session runs on the next cold start, which can take days. So the bootstrap config carries a critical update marker per runtime version. When the app returns to the foreground and sees that its running update is older than the marker, it fetches the update if needed and reloads at a safe point: never while a payment sheet, a 3-D Secure challenge or an order submission is in progress. I would also consider a flag to disable the broken path immediately while the update propagates, because a flag works in minutes for everyone.

### Q6. Is OTA allowed by Apple and Google?

Within limits. Apple's App Review Guideline 2.5.2 forbids downloading code that introduces or changes features, but the Developer Program License Agreement allows interpreted code downloaded later as long as it does not change the app's primary purpose, create a storefront for other code or bypass security. React Native JavaScript falls under that allowance. Google Play forbids self-updating outside Play with a carve-out for code run by an interpreter or virtual machine. The practical policy: OTA for fixes, content and incremental changes that would pass review anyway; binaries for anything substantial or native.

### Q7. How do you run experiments without flicker?

Assignments come in the bootstrap response and are cached on device. At startup, before the first render, the app reads the cached snapshot synchronously and uses it for the whole session, so the first frame already shows the right variant and nothing switches mid-session. Fresh assignments fetched during the session are saved for the next session. For a brand-new install with no cache, screens that depend on an experiment show a skeleton for a short timeout, then fall back to control. Kill switches are the exception and are evaluated live, because their purpose is to change behaviour immediately.

### Q8. Where and when do you log experiment exposure, and why does it matter?

In the component that renders the variant, when it mounts, once per session, through the analytics queue with the variant, app version and update ID. If you log exposure at assignment, everyone assigned at startup counts, including the majority who never reach the tested page, so the measured effect is diluted towards zero and good changes look neutral. Logging on render compares people who actually saw control with people who actually saw treatment. I also run a sample ratio mismatch check: if a 50/50 experiment shows 47/53 exposures, something in assignment, targeting or logging is broken and the results cannot be trusted.

### Q9. How do OTA updates and experiments interact?

They are separate tools that must respect each other. Variant code must be in the bundle, so an experiment whose treatment ships in update 42 targets only clients that report update 42 or later; otherwise some treatment users cannot render it and silently see control. I never use OTA branches as experiment arms: assignment would follow device update state instead of a random user hash, exposure would not be logged, and rollbacks would mix the groups. Ship both variants in one bundle, let the experiment service assign, and use update rollouts only to manage the risk of new code.

### Q10. How would you design server-driven UI for the home page?

The CMS returns an ordered list of typed sections with a type, a version and data. The app has a registry mapping type and version to a component with a schema validator. The client sends the section types it supports, and the BFF only returns sections it can render, with fallbacks for older clients. Unknown sections are skipped and reported, invalid data hides one section, and each section has its own error boundary, so one bad CMS entry never breaks the page. The page is one FlashList with item types per section for recycling, and the layout is cached and revalidated so it renders instantly. I keep logic like conditions and personalisation on the server; the client renders typed sections and does not become an interpreter.

### Q11. How do you keep product grids fast?

Images are the main cost, so I request them from a CDN at the rendered width times the pixel ratio in a modern format, cache them on disk with `expo-image`, show blurhash or thumbhash placeholders, and prefetch the next page's first images. The grid is FlashList v2 with stable keys, item types where cells differ, memoised cells or the React Compiler, and no heavy work in `renderItem`. Product pages open instantly using data from the tile as a placeholder, with a prefetch on press-in. I measure scroll jank and startup on a low-end Android device in CI with budgets, because that is where problems show first.

### Q12. How does the cart stay correct while feeling instant?

The server owns the cart: prices, promotions, stock and tax are computed there. The client applies optimistic updates through TanStack Query: cancel in-flight cart fetches, write the expected cart to the cache marked as pending, send the mutation, then replace the cache with the server's cart, or undo that one change and refetch on error. Quantity changes are sent as absolute values, one request at a time, so retries are idempotent and fast taps cannot arrive out of order. Guest carts merge into the account cart on sign-in by server rules. Price and stock changes are shown explicitly, never silently applied.

### Q13. How do you make sure a customer is never charged twice?

Checkout is a server session with a fixed snapshot of lines and totals and a version, and placing the order references that version so the customer pays what they saw. The client creates an idempotency key, persists it with the checkout ID before sending, and reuses it on every retry. If the request times out, the outcome is unknown, so the app asks the server for an order with that key rather than placing another. Payments go through the provider's native SDK, which handles wallets and 3-D Secure. If the app is killed during a bank redirect, the persisted checkout resumes into a confirming state. And no OTA reload is ever allowed while checkout is in progress.

### Q14. How do you prepare the app for a Black Friday peak?

Most read traffic is cacheable, so home layouts, category and product responses and images are served from the CDN with short TTLs and stale-while-revalidate. Degradation switches are built and tested in advance through remote config: popular items instead of personalised recommendations, lower image quality, reviews loaded on demand, a simpler home layout. Cart and checkout are protected with rate limits, idempotency and, if needed, a virtual waiting room. Clients back off with jitter and respect `Retry-After` so they do not create retry storms. We freeze OTA updates and new experiments around the event except for emergencies, submit binaries well before, stagger campaign pushes, and run game days that flip every switch in staging.

### Q15. What would you put on the release dashboard?

Crash-free sessions, JS errors and ANRs cut by binary version, OTA update ID and experiment variant. Update adoption, meaning the share of sessions on each update, plus emergency launches. Startup time, product page load and scroll jank by device tier. The checkout funnel and payment errors by method and update. Experiment health: exposures, sample ratio mismatch and guard-rail metrics. SDUI health: unknown section types, invalid data and section render errors by layout. With source maps uploaded per update, a regression shows up as a spike on one update ID and the stack traces point at the exact bundle, so halting or rolling back is a quick decision.

### Q16. How do you keep dozens of flags and experiments from making the codebase untestable?

Every flag has an owner, an expiry and a ticket to remove it; expired flags fail a lint or CI check, and removing concluded experiments is part of the release checklist. Flags are read through one typed API with defaults, never by string lookups scattered through components. Experiments are grouped into layers so conflicting ones are mutually exclusive. Internal builds have an override screen that lists every flag and experiment and lets QA force variants, and component tests render each variant explicitly. The goal is that at any time the number of live combinations someone must reason about stays small.

### Q17. Would you use a hosted update service or self-host?

It depends on scale, compliance and team. A hosted service like EAS Update gives rollouts, rollback, fingerprints, branches and channels and integrates with the build service, which is a lot of value for little effort. Self-hosting an `expo-updates`-compatible server, or Microsoft's open-source `code-push-server` for apps that used CodePush before App Center was retired in March 2025, gives control over data residency, cost at very large scale and custom rollout logic, at the price of running critical infrastructure. Whatever we choose, I require signed updates, runtime compatibility checks, staged rollout, fast rollback and per-update observability; without those, OTA is a liability.

### Q18. A product manager asks to ship a new loyalty feature to everyone next week through OTA. How do you respond?

I would first check what it needs. If it only uses native modules already in the binary and would pass review as an incremental feature, OTA is reasonable, behind a flag so it can be turned off instantly, with an update rollout to catch crashes and an experiment or holdout to measure its value. If it needs a new native SDK, push permissions it does not have, or changes the app substantially, it must be a binary and go through review. Either way, "to everyone next week" becomes "to 1 percent next week, then wider as metrics hold", and I would make sure the backend accepts the new flows only from clients that report the capability.

## Recap

- Frame the design as a change pipeline: remote config, flags, experiments, server-driven UI, OTA, binary; use the lowest lever that works.
- Every lever has a compatibility contract with the layer below; clients report binary, runtime version, update ID and supported sections.
- OTA: embedded bundle, branches and channels, fingerprint runtime versions, updates run on the next launch by default, critical markers for urgent fixes, staged rollouts, rollback, signing, store rules.
- Never reload during checkout; never run experiments through OTA branches.
- Experiments: deterministic assignment with stable units across sign-in, cached snapshot for no flicker, exposure on render, capability targeting, sample ratio mismatch and guard rails.
- Server-driven UI: typed sections from a registry, validation and error boundaries per section, FlashList with item types, no interpreter in the client.
- Performance: CDN-sized images with placeholders, FlashList v2, instant product pages, cached bootstrap and layouts, bundle budget.
- Cart is server-owned with optimistic, idempotent updates; checkout uses a versioned session, persisted idempotency key and an unknown state.
- Peaks: CDN caching, pre-built degradation switches, protected checkout, client backoff, change freeze.
