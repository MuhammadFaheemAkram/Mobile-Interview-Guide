---
title: Design an Image Loading Library
summary: The classic Android design round, solved from first principles, covering the public API, the request pipeline, memory and disk cache design, cache keys, decoding and downsampling, request coalescing, threading and backpressure, cancellation bound to Views, lifecycles and Compose, transformations, extensibility, failure modes, testing and how a library evolves without breaking its users.
level: senior
tags: [android, kotlin, system-design, image-loading, caching, bitmap, coroutines, compose, api-design, coil, glide]
checked: 2026-12-23
---

## Overview

> "Design an image loading library for Android, something like Glide or Coil. Apps call it with a URL and a target, from RecyclerView adapters and from Compose. Walk me through the API, the caches, decoding, threading and cancellation. What breaks at scale?"

This is the most common Android-specific design round, because it touches everything a senior Android engineer should understand in one small system: memory limits and bitmap cost, the main thread and frame budget, background threading and backpressure, lifecycles and cancellation, disk I/O, networking, and public API design for other developers. There is no backend to hide behind. Every decision is on the device.

The interviewer is checking four things:

1. **Memory discipline.** Do you know that a decoded bitmap costs `width x height x bytes per pixel` regardless of file size, that a memory-cache hit must depend on the target size, and how the cache is bounded and trimmed?
2. **Correct concurrency.** Decoding off the main thread with bounded parallelism, coalescing identical in-flight requests, and a memory-cache hit delivered synchronously so a recycled row never flashes a placeholder.
3. **Lifecycle and cancellation.** A recycled `ViewHolder` or a composable leaving composition cancels its request and never receives an old image.
4. **API design.** Immutable requests, a small surface that is hard to misuse, extension points instead of flags, and a plan for binary compatibility across releases.

The core idea to state early: **a request is an immutable description of what to load and at what size. The engine walks a chain of increasingly expensive steps (memory cache, in-flight join, disk cache, fetch, decode, transform) and stops at the first hit. Every step is keyed, bounded and cancellable, and only the final delivery touches the main thread.**

Usage of Coil and Glide from an app's side (configuration, list prefetch, formats, Media3) is covered in Networking & Data, "Images & Media Loading". This page is about designing the library itself.

## How it works under the hood

### Clarifying questions

| Question | Why it changes the design | Assumption for this answer |
| --- | --- | --- |
| Public open-source library or internal to one company? | Public means a strict API and binary compatibility policy; internal can move faster | Internal platform library used by 4 apps, designed as if public |
| Views, Compose, or both? | Two target integrations with different lifecycles | Both: `ImageView` extension and a Compose painter |
| Image sources? | Each source is a fetcher | HTTP(S), `content://`, `file://`, Android resources, in-memory bytes |
| Formats and animation? | Animated decoding is a separate path | JPEG, PNG, WebP, HEIF and AVIF through platform decoders; animated WebP and GIF on API 28+ |
| Transformations? | They change the cache key and pixel access | Circle crop, rounded corners, blur, all keyed |
| Kotlin Multiplatform? | A KMP core cannot use `Bitmap` in the API | Android only for v1, with the core written so it could move |
| minSdk? | `ImageDecoder` (28), hardware bitmaps (26), native pixel memory (26) | minSdk 24, so both decoder paths exist |
| Network stack? | Sharing the app's client shares the connection pool and interceptors | The app's `OkHttpClient` is injected |

### Functional requirements

1. Load an image from a source into a target with one call, with a placeholder, an error image and an optional crossfade.
2. Resize to the target's size automatically; allow explicit sizes and "original".
3. Memory and disk caching with per-request policies (read, write, both, none).
4. Transformations and custom decoders, fetchers and interceptors registered by the app.
5. Cancellation when the target is reused, detached, or leaves composition; optional pause and resume with a lifecycle.
6. Preloading into memory or disk for prefetch.
7. A suspend API returning a result for non-UI callers (notifications, widgets, sharing).
8. Events for observability: start, cache hits, fetch, decode, success, error, cancel, with timings.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Main thread work per request | Under 0.5 ms on a cache miss; zero decoding or disk I/O ever |
| Memory-cache hit | Delivered synchronously in the same frame as the bind, no placeholder flash |
| Memory | Bounded memory cache (default 20% of `memoryClass`, as Coil does), no unbounded queues of decoded bitmaps |
| Scroll performance | No dropped frames from the library at 120 Hz (8.3 ms budget) in a three-column grid |
| Disk | Bounded cache in `cacheDir`, survives process death, tolerates corruption |
| Footprint | Small method count and APK size; no annotation processor required |
| Thread safety | Building requests and `execute` work from any thread; loading into a view is main-thread only, like any other view call |
| Compatibility | Semantic versioning; no binary-incompatible change in a minor release |

### Scale estimates

Numbers that drive the design, for a three-column photo grid on a 1080 px wide phone:

- Each cell is 360 px square. One `ARGB_8888` bitmap is 360 x 360 x 4 = 518,400 bytes, about 0.5 MiB. The same image decoded from a 12 MP original without downsampling is 48,000,000 bytes, about 46 MiB.
- A screen shows about 18 cells; a fast fling moves through 30 to 60 cells per second, so 30 to 60 requests per second start and most are cancelled before they finish.
- With `memoryClass` at, say, 256 MB, a 20% cache is about 51 MB, which holds roughly 100 grid bitmaps: enough for several screens back and forth, not for a whole feed.
- Thumbnails from an image CDN are 20 to 60 KB as WebP or AVIF; a 250 MB disk cache holds thousands of them.
- Decoding a 360 px JPEG takes a few milliseconds of CPU; decoding a full-size camera photo takes tens to hundreds. Unbounded parallel decoding of large images is how libraries cause memory spikes and OOMs.

### Out of scope

Video and Media3, the image CDN and its resizing service, and image editing. I mention where the CDN contract matters (requesting the right size).

### High-level architecture

```mermaid
flowchart TD
  subgraph API["Public API"]
    REQ["ImageRequest: immutable"]
    LDR["ImageLoader: enqueue and execute"]
    VIEW["ImageView.load extension"]
    CMP["Compose: rememberImagePainter and AsyncImage"]
  end
  subgraph ENGINE["Engine"]
    TGT["Target and lifecycle binding"]
    SIZE["Size resolver"]
    IC["Interceptor chain"]
    MEM["Memory cache: LRU plus weak active refs"]
    INF["In-flight registry: coalescing"]
    DISK["Disk cache: journaled LRU"]
    FET["Fetchers: network, content, file, resource"]
    DEC["Decoders: ImageDecoder, BitmapFactory, animated"]
    TRN["Transformations"]
  end
  subgraph EXT["Shared infrastructure"]
    OK["OkHttpClient from the app"]
    DSP["Dispatchers: IO for fetch, bounded pool for decode"]
    EVT["EventListener for metrics"]
  end
  VIEW --> LDR
  CMP --> LDR
  REQ --> LDR
  LDR --> TGT
  TGT --> SIZE
  SIZE --> IC
  IC --> MEM
  MEM -->|"miss"| INF
  INF -->|"new job"| DISK
  DISK -->|"miss"| FET
  FET --> OK
  FET --> DISK
  DISK --> DEC
  DEC --> TRN
  TRN --> MEM
  ENGINE --> DSP
  ENGINE --> EVT
```

What to say while drawing:

- **The request is data, the loader is the engine.** An `ImageRequest` has no behaviour; it can be built on any thread, compared, logged and replayed in tests.
- **The chain stops at the first hit.** Memory hit: deliver now, on the calling thread if it is main. In-flight hit: join the existing job. Disk hit: decode. Miss: fetch, write to disk, decode.
- **Memory holds decoded bitmaps, disk holds encoded bytes.** A memory hit costs nothing; a disk hit still costs a decode.
- **Only delivery touches the main thread.** Size resolution reads the target's layout, then everything else is off the main thread until the result is set on the target.

### Public API design

The API is the part users keep for years, so start there in the interview.

| Principle | Concrete choice |
| --- | --- |
| Requests are immutable values | `ImageRequest` built with a Kotlin builder DSL; `newBuilder()` to derive variants |
| One loader per app, injectable | `ImageLoader` interface; a lazily created singleton for convenience, a constructor for DI and tests |
| Fire-and-forget for UI, suspend for everything else | `enqueue(request): Disposable` and `suspend execute(request): ImageResult` |
| Errors are values, not exceptions | `ImageResult` is a sealed type: `Success(image, dataSource)` or `Error(throwable)` |
| Defaults that are right for lists | Size from the target, `INEXACT` precision, hardware bitmaps when safe, crossfade skipped on memory hits |
| Extension instead of flags | A component registry for fetchers, decoders, keyers, mappers and interceptors |
| No leaks by construction | Targets held weakly where possible; requests cancelled on detach or disposal |

Binary compatibility rules for a library:

- **Avoid `data class` in public API.** Adding a property changes the constructor, `copy` and `componentN` signatures, which breaks already-compiled callers. Use regular classes with builders, or keep data classes internal.
- **Use `explicitApi()`** in the library module so every public declaration is deliberate, and run the Kotlin binary-compatibility-validator (an `.api` dump checked in CI) so accidental ABI changes fail the build.
- **Default arguments are part of the ABI** in Kotlin. Prefer builders for options that will grow; use `@JvmOverloads` only where Java callers matter.
- **Sealed result types can gain subtypes only in a major release**, because callers' exhaustive `when` stops compiling. Keep the result small (`Success`, `Error`) and put extra data in properties.

### The request pipeline

```mermaid
sequenceDiagram
  participant V as ViewHolder
  participant L as ImageLoader
  participant M as MemoryCache
  participant F as InFlightRegistry
  participant D as DiskCache
  participant N as NetworkFetcher
  participant X as Decoder
  V->>L: load url into ImageView
  L->>L: cancel previous request on this view
  L->>L: resolve size from layout, 360 by 360
  L->>M: get key url plus size plus transforms
  M-->>L: miss
  L->>V: show placeholder
  L->>F: join or start job for key
  F->>D: read snapshot for url
  D-->>F: miss
  F->>N: GET with OkHttp
  N-->>F: bytes streamed into disk editor
  F->>D: commit entry
  F->>X: decode with sample size for 360 by 360
  X-->>F: bitmap
  F->>M: put
  F-->>L: success
  L->>V: set drawable on main thread, crossfade
```

Steps, with the reason for each:

1. **Cancel the previous request on this target.** A recycled row may still have a request in flight for the item it showed before.
2. **Resolve the size.** If the view is not laid out yet, wait for the next pre-draw pass; in Compose, read the incoming constraints. Without a size, the library either decodes the original (memory disaster) or guesses.
3. **Build the memory cache key** and check the memory cache synchronously on the main thread. It is a hash map lookup, a few microseconds.
4. **Join an identical in-flight job** if one exists, otherwise start one.
5. **Disk, then fetch.** The network response is streamed into a disk cache editor rather than buffered in memory, then committed atomically.
6. **Decode** at the target size, **transform**, **cache** the result, **deliver** on the main thread, with a crossfade only if the image did not come from memory.

### Cache keys

Getting keys right is most of getting caching right.

| Key | Contains | Used for |
| --- | --- | --- |
| Data key | Normalised URL, file path plus last-modified time, `content://` URI, resource ID plus configuration | Identity of the source |
| Memory cache key | Data key + resolved size + transformation keys + parameters that change pixels (bitmap config, `allowHardware`) | Decoded bitmaps |
| Disk cache key (source) | SHA-256 of the data key | Encoded bytes from the network |
| Disk cache key (result) | Memory key hashed | Optional: transformed results for expensive transforms of local files |

Points worth saying:

- **Size in the key** means a 200 px and a 1080 px request for one URL are different entries. This is what Glide does. Coil puts the size in the key only when there are transformations; otherwise it keeps one entry per image and checks that the cached bitmap is large enough, so a larger bitmap can serve a smaller request (inexact precision). With size in the key, that reuse needs an extra index from data key to cached sizes. A smaller bitmap must never serve a larger request.
- **URL normalisation**: strip volatile query parameters such as signed CDN tokens or tracking parameters from the key (through a custom keyer), or every new token is a cache miss.
- **Local files** need the last-modified time or a content hash in the key, or an edited photo keeps showing the old version.
- **Resources** need the configuration (density, night mode) in the key, because the same ID resolves to different drawables.

### Memory cache design

Two layers, like Glide's active resources and Coil's strong plus weak cache:

1. **A strong LRU bounded by bytes**, not by entry count, using `Bitmap.allocationByteCount`. Implemented on `LinkedHashMap` in access order (`android.util.LruCache` does this) with `sizeOf` overridden.
2. **A weak layer for evicted bitmaps that are still displayed.** When the LRU evicts an entry, keep a `WeakReference` to it. If a view still shows that bitmap, the next request for it finds it in the weak layer instead of decoding a second copy. Weak references are cleared by the GC once nothing displays the bitmap.

Sizing and trimming:

- Default to a fraction of `ActivityManager.memoryClass` (or `largeMemoryClass` with `largeHeap`): Coil uses 20%, 15% on low-RAM devices. Since Android 8.0 pixels live in native memory, so this budget is really "how much of our process's memory footprint we spend on images", which matters for the low memory killer and, on Android 17, for the per-app memory limiter.
- `ComponentCallbacks2.onTrimMemory`: on `TRIM_MEMORY_UI_HIDDEN` shrink the cache (the user cannot see images), on `TRIM_MEMORY_BACKGROUND` clear it. Recent Android versions deliver mainly those two levels, so do not rely on the older fine-grained ones.
- `onLowMemory` clears everything.

> [!SENIOR]
> Explain why a bitmap pool is no longer the default. Before Android 8.0 bitmap pixels lived on the Java heap, so allocating them caused GC pauses and pooling with `BitmapFactory.Options.inBitmap` paid off; Glide's `LruBitmapPool` exists for that era. Since 8.0 pixels are native and freed when the `Bitmap` is collected, allocation is cheaper, and a pool holds memory that is not displaying anything. Coil dropped pooling for that reason. A pool still makes sense for a specific workload, such as decoding many same-size frames, but not as a global default.

### Disk cache design

A journaled LRU, the design of `DiskLruCache` (which OkHttp's cache and Coil's disk cache use variants of):

- **Files**: each entry is a file named by the hex SHA-256 of its key, plus an append-only **journal** with lines such as `DIRTY key`, `CLEAN key size`, `REMOVE key`, `READ key`. On open, the cache replays the journal to rebuild the in-memory LRU index and deletes entries left `DIRTY` by a crash.
- **Atomic writes**: an editor writes to a temporary file and commits with a rename, so a reader never sees a half-written image and a crash mid-download leaves only a temp file to clean up.
- **One editor per key** at a time; readers get a snapshot that stays valid even if the entry is replaced while they read.
- **Bounded by bytes**, evicting least recently used entries on a background thread; the journal is compacted when it grows past a threshold.
- **Location**: `cacheDir`, so the system may delete it under storage pressure and "Clear cache" works as users expect. Never `filesDir` for a cache.
- **HTTP semantics**: decide once. Either the image cache honours `Cache-Control` and revalidates with `ETag`, or it treats image URLs as immutable (the common choice with a CDN that versions URLs). Do not stack OkHttp's HTTP cache under the image disk cache for the same URLs, or every image is stored twice.

What to cache on disk:

| Strategy | Stores | Good for |
| --- | --- | --- |
| Source only | Original bytes from the network | Remote images displayed at many sizes (the default) |
| Result only | Transformed, resized output | Expensive transforms on local files, for example blurred backgrounds |
| Both | Source and result | Large images shown at one size with costly transforms |
| None | Nothing | Sensitive images (ID documents, card art with numbers) |

### Fetching

- **Network** through the app's injected `OkHttpClient`, so connection pooling, HTTP/2, interceptors (auth headers for private images), proxies and certificate pinning are shared. The fetcher streams the body into the disk editor instead of loading it into memory.
- **Cancellation reaches the socket**: the coroutine's cancellation calls `Call.cancel()`, so a cancelled request stops downloading.
- **Content URIs** through `ContentResolver.openInputStream` or `openAssetFileDescriptor`; photo picker URIs are temporary grants, so never cache the URI as a long-term key without the file's identity.
- **Resources, assets, files and bytes** each have a small fetcher; vector drawables are rendered at the target size, not decoded as bitmaps.
- **Retries** belong to the network layer for idempotent GETs with backoff, but never inside a list bind: a failed thumbnail shows the error image, and the next bind retries naturally.

### Decoding and downsampling

The decoder's job is to produce the fewest pixels that still look right at the target size.

1. **Read bounds first.** With `BitmapFactory`, decode with `inJustDecodeBounds = true` to read the dimensions without allocating pixels. With `ImageDecoder` (API 28+), the header callback (`OnHeaderDecodedListener`) provides the size before any pixel is decoded.
2. **Compute the scale.** For `BitmapFactory`, the largest power-of-two `inSampleSize` that keeps the result at least the target size, then an optional exact scale. For `ImageDecoder`, `setTargetSize` decodes straight to the requested size.
3. **Choose the config.** `HARDWARE` when the request allows it and the result will only be drawn (API 26+), software `ARGB_8888` when transformations or palette extraction need pixel access, `RGB_565` only for opaque images on low-RAM devices.
4. **Honour orientation.** `ImageDecoder` applies EXIF orientation; with `BitmapFactory`, read it with `ExifInterface` and rotate, and swap width and height when computing the sample size for rotated images.
5. **Cap the output** (Coil caps at 4096 x 4096 by default) so a 12,000 px panorama with an "original size" request cannot allocate hundreds of megabytes.
6. **Animated images** go through `ImageDecoder` to an `AnimatedImageDrawable` on API 28+, with a GIF decoder fallback below. Huge zoomable images use `BitmapRegionDecoder` tiles, which is a different component.

### Concurrency model and backpressure

| Stage | Dispatcher | Bound | Why |
| --- | --- | --- | --- |
| Memory cache lookup | Caller thread (main) | None | Synchronous hit avoids a placeholder flash |
| Size resolution | Main | None | Reads view layout or Compose constraints |
| Disk read and write | `Dispatchers.IO` | IO's pool | Blocking file I/O |
| Network | OkHttp dispatcher | `maxRequestsPerHost`, default 5 | Avoid saturating one host |
| Decode and transform | `Dispatchers.Default.limitedParallelism(n)` | n about the number of cores, smaller on low-RAM devices | Decoding is CPU and memory heavy; parallelism multiplies peak memory |
| Delivery | `Dispatchers.Main.immediate` | None | Set the image without an extra frame if already on main |

Each request is a coroutine in the loader's `SupervisorJob` scope, so one failing request never cancels the others.

**Backpressure in a fling**: most requests started during a fast scroll are cancelled within milliseconds. The design makes cancellation cheap at every stage: a request waiting for the decode pool never decodes, a download stops at the socket, and the decode itself checks for cancellation between bounds reading and pixel decoding. Optionally, process queued work last in, first out, because the most recently bound rows are the ones on screen.

**Coalescing**: when two targets request the same memory key at once (a feed shows the same avatar in ten rows), the engine starts one job and both wait for it. The shared job is reference-counted by waiters, so cancelling one waiter does not cancel the work; only when the last waiter leaves is the shared job cancelled. Glide's `Engine` does this with `EngineJob`s keyed by `EngineKey`; Coil does not do it by default (it is opt-in since 3.4).

### Targets, lifecycles and cancellation

```mermaid
stateDiagram-v2
  [*] --> Bound
  Bound --> Loading: size resolved and memory miss
  Bound --> Done: memory hit delivered synchronously
  Loading --> Done: success or error delivered
  Loading --> Cancelled: target rebound or detached or disposed
  Loading --> Paused: lifecycle stopped
  Paused --> Loading: lifecycle started
  Done --> Bound: target rebound with new request
  Cancelled --> [*]
  Done --> [*]
```

**Views**:

- The current request is stored on the view (a tag or a small holder object). Binding a new request cancels the old one; a result is delivered only if the view's current request is still the one that produced it. That request identity check is what prevents the wrong image appearing in a recycled row.
- `View.OnAttachStateChangeListener`: when the view detaches (a RecyclerView recycles it or the screen goes away), cancel or mark the request restartable; on re-attach, restart it.
- Optional lifecycle binding: pause requests when the `Lifecycle` is stopped and resume on start, as Glide's `RequestManager` does. With coroutines, the simpler rule is to cancel on detach and rely on the memory cache.

**Compose**:

- The painter is a `RememberObserver`: `onRemembered` starts the request, `onForgotten` and `onAbandoned` cancel it. A new request (different model or size) restarts the load, keyed on the request's equality.
- The size comes from layout constraints, so the painter resolves size inside measurement and starts loading once it knows the constraints. With no size modifier the image is loaded for the largest space the parent allows; when both dimensions are unbounded there is nothing to fit, so only the original size can be loaded: document that and warn in debug builds.
- State is exposed as `State<ImageState>` (`Empty`, `Loading`, `Success`, `Error`) so callers can render placeholders and errors without subcomposition. A subcomposing variant that swaps whole composables per state is offered separately, because subcomposition is slower in lazy lists.

### Transformations, placeholders and transitions

- A transformation is a function `(Bitmap, Size) -> Bitmap` with a **stable cache key**; the key is part of the memory key. Lambdas cannot be keys, so transformations are classes with an explicit `cacheKey`.
- Transformations need pixel access, so their input must be a software bitmap; the decoder picks the config with that in mind. A transformation draws into a new bitmap of the output size and does not modify its input.
- Placeholders and error images are drawables or painters resolved on the main thread; they are not cached as part of the result.
- Crossfade only when the source was not memory; a memory hit during fast scroll should appear instantly.
- A placeholder can be a lower-resolution cached version of the same image (a memory key for the thumbnail), which makes list-to-detail transitions smooth.

### Preloading

- `preload(request, into = MEMORY | DISK)` runs the same pipeline without a target. Into-disk prefetch is cheap on memory and is the right default for feeds; into-memory is for the next few items only.
- Prefetch requests run at lower priority and are cancelled when the user scrolls away from the area they serve.
- The list integration (a scroll listener or a `LazyListState` observer) is a separate, optional module, because prefetch distance depends on the screen.

### Extensibility

| Extension point | Input to output | Example |
| --- | --- | --- |
| Mapper | Custom model to supported data | `Photo` domain object to its sized CDN URL |
| Keyer | Data to cache key string | Strip a signed token query parameter |
| Fetcher | Data to source bytes or a ready image | Authenticated private storage, a custom URI scheme |
| Decoder | Source bytes to image | SVG, video frame, a proprietary format |
| Interceptor | Request chain to result | Custom cache, per-request timeout, debug overlay, metrics |
| Transformation | Bitmap to bitmap | Rounded corners, blur, watermark |

Components are registered on the loader's builder and matched in order, so an app can put its own fetcher before the default network fetcher. Interceptors wrap the whole engine, which is the same design as OkHttp and is why both libraries are easy to extend without forking.

### Failure modes and edge cases

| Scenario | Correct behaviour |
| --- | --- |
| Huge image requested at original size | Capped by `maxBitmapSize`; decoded with a sample size |
| `OutOfMemoryError` during decode | Catch around decode, clear the memory cache, retry once at lower config, then deliver an error |
| Corrupt or truncated image on disk | Decoder fails, entry removed from disk, refetch once |
| 404 or non-image content type | Error result immediately, no retry, error drawable shown |
| Process killed mid-download | Temp file and `DIRTY` journal line cleaned on next open |
| Disk full | Write fails, image still decoded from the network stream and shown, cache disabled until space returns |
| Same URL in ten rows | One coalesced job, ten deliveries |
| Recycled row receives old result | Request identity check drops the stale result |
| View never laid out (size 0) | Wait for pre-draw with a timeout; fall back to display size with a debug warning |
| Hardware bitmap passed to code that reads pixels | Request opts out with `allowHardware(false)`; debug builds catch the misuse early |
| Memory pressure in background | `onTrimMemory` shrinks or clears the cache |
| Signed URLs that change every hour | Custom keyer strips the signature so the cache still hits |

### Performance and measurement

- Measure scrolling with Macrobenchmark's `FrameTimingMetric` on a grid of real images, with and without memory cache hits, on a low-end device.
- Add `trace("img.decode")`, `trace("img.disk")` and similar sections so Perfetto shows where time goes per request; they cost almost nothing when tracing is off.
- Track allocations on the memory-hit path: it runs on the main thread during scroll and must not allocate beyond the key.
- Watch for "decoded much larger than displayed": the event listener compares bitmap size with target size and logs in debug builds.
- Baseline Profile rules shipped with the library (`baseline-prof.txt` in the AAR) so its hot path is precompiled in every app that uses it.

### Testing

- **Pure JVM tests** for keys, size calculations, sample size maths, LRU eviction, the in-flight registry and the journal parser, with injected dispatchers and a fake clock.
- **Fetcher tests** against MockWebServer: success, 404, slow body, cancellation mid-body (the socket must close).
- **Decoder tests** on a device (Robolectric's native graphics mode can cover the common formats), using a set of golden images (progressive JPEG, EXIF-rotated, animated WebP, 16-bit PNG, AVIF) and asserting output dimensions and config.
- **A fake engine for library users**: a test artifact that returns predefined images for requests, so apps can write screenshot and UI tests without network or decoding (Coil ships `FakeImageLoaderEngine` for this).
- **Benchmarks** in CI: Microbenchmark for key building and cache lookups, Macrobenchmark for a scrolling grid, with regression thresholds.
- **Binary compatibility check** in CI with the `.api` dump.

### Observability

An `EventListener` interface with callbacks per stage (`onStart`, `resolveSizeEnd`, `memoryCacheHit`, `fetchStart`, `fetchEnd`, `decodeStart`, `decodeEnd`, `onSuccess`, `onError`, `onCancel`) lets the app record:

- Memory, disk and network hit rates per screen.
- Decode time and bytes decoded per image, and the share of images decoded larger than displayed.
- Error rates by source host and HTTP status.
- Cancellation rate during scroll (a high rate is fine; a high rate of cancelled downloads that were 90% complete suggests prefetch distance is wrong).

### Rolling out changes to a library

- Semantic versioning; deprecations with `@Deprecated(level = WARNING)`, then `ERROR`, then removal in the next major, with `ReplaceWith` for automated migration.
- A changed default (for example enabling hardware bitmaps or changing cache size) ships behind a builder option first, becomes the default in a minor release with a release note, and is easy to revert per app.
- For an internal library used by several apps, publish to an internal Maven repository, run each app's screenshot tests against a release candidate, and roll out one app at a time.

### Trade-offs to state

| Decision | Chosen | Alternative and why not |
| --- | --- | --- |
| Concurrency | Coroutines with a bounded decode dispatcher | Executor pools per stage (Glide) work but make cancellation and suspend APIs harder |
| Memory reuse | No bitmap pool; strong LRU plus weak layer | A pool holds non-displayed memory and mattered mostly before Android 8.0 |
| Disk content | Source bytes by default | Result caching saves decodes but multiplies storage per size |
| Lifecycle | Cancel on detach or forget, memory cache for return | Pausing by lifecycle keeps more requests alive and more state to manage |
| Hardware bitmaps | On by default, opt out per request | Off by default wastes memory and texture uploads in the common case |
| HTTP caching | Treat versioned CDN URLs as immutable | Honouring headers costs revalidation round trips and depends on server discipline |
| Size | Resolve from target, inexact by default | Always original size is simple and wasteful |

### What a senior answer adds

- Starts from the API and the request model, and treats binary compatibility as a requirement, not an afterthought.
- Does the memory arithmetic out loud and puts the size in the cache key.
- Delivers memory hits synchronously and explains why that removes placeholder flicker in recycled rows.
- Bounds decode parallelism and explains that parallel decoding multiplies peak memory.
- Coalesces identical requests with reference-counted waiters, so cancelling one view does not cancel the shared work.
- Knows the Android-specific history (bitmap pools before 8.0, hardware bitmaps from 8.0, `ImageDecoder` from 9) and why defaults changed.
- Designs extension points and a test engine for the library's users, not just the library.

## Code examples

The examples sketch a library called `pixel`. They are trimmed to the essential mechanism but compile against current AndroidX and kotlinx.coroutines.

### The public request and result model

```kotlin
package pixel

import android.graphics.Bitmap
import android.graphics.drawable.Drawable

class PixelSize(val width: Int, val height: Int) {
    init { require(width > 0 && height > 0) }
    override fun toString() = "${width}x$height"
}

sealed interface SizeSpec {
    data object FromTarget : SizeSpec                    // default: measure the view or constraints
    data object Original : SizeSpec                      // still capped by maxBitmapSize
    class Exact(val size: PixelSize) : SizeSpec
}

enum class CachePolicy { ENABLED, READ_ONLY, WRITE_ONLY, DISABLED }
enum class DataSource { MEMORY, DISK, NETWORK, LOCAL }

interface Transformation {
    val cacheKey: String                                 // stable: part of the memory key
    suspend fun transform(input: Bitmap, size: PixelSize): Bitmap
}

sealed interface ImageResult {
    class Success(val bitmap: Bitmap, val dataSource: DataSource) : ImageResult
    class Error(val throwable: Throwable) : ImageResult
}

fun interface Disposable { fun dispose() }

/** Immutable. Not a data class, so adding an option later is not a binary break. */
class ImageRequest private constructor(builder: Builder) {
    val data: Any = builder.data
    val sizeSpec: SizeSpec = builder.sizeSpec
    val transformations: List<Transformation> = builder.transformations.toList()
    val memoryCachePolicy: CachePolicy = builder.memoryCachePolicy
    val diskCachePolicy: CachePolicy = builder.diskCachePolicy
    val allowHardware: Boolean = builder.allowHardware
    val placeholder: Drawable? = builder.placeholder
    val error: Drawable? = builder.error
    val crossfadeMillis: Int = builder.crossfadeMillis

    fun newBuilder(): Builder = Builder(data).also {
        it.sizeSpec = sizeSpec; it.transformations += transformations
        it.memoryCachePolicy = memoryCachePolicy; it.diskCachePolicy = diskCachePolicy
        it.allowHardware = allowHardware; it.placeholder = placeholder
        it.error = error; it.crossfadeMillis = crossfadeMillis
    }

    class Builder(internal val data: Any) {
        var sizeSpec: SizeSpec = SizeSpec.FromTarget
        internal val transformations = mutableListOf<Transformation>()
        var memoryCachePolicy = CachePolicy.ENABLED
        var diskCachePolicy = CachePolicy.ENABLED
        var allowHardware = true                          // opt out when pixels will be read
        var placeholder: Drawable? = null
        var error: Drawable? = null
        var crossfadeMillis = 150

        fun size(width: Int, height: Int) = apply { sizeSpec = SizeSpec.Exact(PixelSize(width, height)) }
        fun transformations(vararg t: Transformation) = apply {
            transformations += t
            allowHardware = false                         // transformations need a software bitmap
        }
        fun build() = ImageRequest(this)
    }
}

interface ImageLoader {
    /** Call on the main thread: a memory hit is delivered before this returns. The handle cancels. */
    fun enqueue(request: ImageRequest, target: ImageTarget): Disposable
    /** For non-UI callers: notifications, widgets, sharing. Size must be Exact or Original. */
    suspend fun execute(request: ImageRequest): ImageResult
}

interface ImageTarget {
    suspend fun resolveSize(): PixelSize
    fun onStart(placeholder: Drawable?)
    fun onSuccess(result: ImageResult.Success, crossfadeMillis: Int)
    fun onError(error: Drawable?)
}
```

### A byte-bounded memory cache with a weak layer

```kotlin
package pixel

import android.content.ComponentCallbacks2
import android.graphics.Bitmap
import android.util.LruCache
import java.lang.ref.WeakReference

class MemoryKey(val dataKey: String, val extras: Map<String, String>) {
    override fun equals(other: Any?) =
        other is MemoryKey && other.dataKey == dataKey && other.extras == extras
    override fun hashCode() = 31 * dataKey.hashCode() + extras.hashCode()
}

class MemoryCache(maxBytes: Int) {

    private val weak = HashMap<MemoryKey, WeakReference<Bitmap>>()

    private val strong = object : LruCache<MemoryKey, Bitmap>(maxBytes) {
        override fun sizeOf(key: MemoryKey, value: Bitmap) = value.allocationByteCount

        // Called outside LruCache's lock. Evicted bitmaps may still be on screen:
        // keep a weak reference so a second request does not decode a duplicate.
        override fun entryRemoved(evicted: Boolean, key: MemoryKey, oldValue: Bitmap, newValue: Bitmap?) {
            if (evicted) synchronized(weak) {
                weak[key] = WeakReference(oldValue)
                if (weak.size > 256) weak.entries.removeAll { it.value.get() == null }
            }
        }
    }

    operator fun get(key: MemoryKey): Bitmap? =
        strong.get(key)
            ?: synchronized(weak) { weak.remove(key)?.get() }?.also { strong.put(key, it) }

    operator fun set(key: MemoryKey, bitmap: Bitmap) { strong.put(key, bitmap) }

    fun trimMemory(level: Int) {
        when {
            level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND -> clear()
            level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> strong.trimToSize(strong.maxSize() / 2)
        }
    }

    fun clear() {
        strong.evictAll()
        synchronized(weak) { weak.clear() }
    }
}

/** Size, transformations and anything else that changes pixels belong in the key. */
internal fun memoryKeyFor(dataKey: String, size: PixelSize, request: ImageRequest) = MemoryKey(
    dataKey,
    buildMap {
        put("size", size.toString())
        if (request.transformations.isNotEmpty()) {
            put("transformations", request.transformations.joinToString("|") { it.cacheKey })
        }
        if (!request.allowHardware) put("hardware", "false")
    },
)
```

A typical default: `MemoryCache((activityManager.memoryClass * 1024L * 1024L * 0.20).toInt())`, registered for `onTrimMemory` through `Application.registerComponentCallbacks`.

### Coalescing identical in-flight requests

```kotlin
package pixel

import android.graphics.Bitmap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async

/**
 * One load per key, shared by every waiter. A waiter that is cancelled (its row was
 * recycled) leaves; the shared work is cancelled only when the last waiter leaves.
 */
internal class InFlightRegistry(private val scope: CoroutineScope) {

    private class Entry(val deferred: Deferred<Bitmap>) { var waiters = 0 }

    private val lock = Any()
    private val entries = HashMap<MemoryKey, Entry>()

    suspend fun getOrLoad(key: MemoryKey, load: suspend () -> Bitmap): Bitmap {
        val entry = synchronized(lock) {
            val e = entries.getOrPut(key) {
                // scope has a SupervisorJob: a failed load fails its waiters, not the loader.
                Entry(scope.async(start = CoroutineStart.LAZY) { load() })
            }
            e.waiters++
            e
        }
        try {
            return entry.deferred.await()                  // await starts a LAZY job
        } finally {
            synchronized(lock) {
                entry.waiters--
                if (entry.waiters == 0) {
                    if (entries[key] === entry) entries.remove(key)
                    if (!entry.deferred.isCompleted) entry.deferred.cancel()
                }
            }
        }
    }
}
```

If the shared job fails, every waiter gets the same exception, which is correct: they asked for the same thing. If one waiter is cancelled, `await` throws `CancellationException` in that waiter only, and its `finally` block keeps the count honest.

### Decoding at the target size

```kotlin
package pixel

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.exifinterface.media.ExifInterface
import java.io.File
import java.io.IOException
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal class BitmapDecoder(private val maxBitmapSize: Int = 4096) {

    suspend fun decode(file: File, target: PixelSize, allowHardware: Boolean): Bitmap {
        currentCoroutineContext().ensureActive()           // cheap exit if the row was recycled
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            decodeWithImageDecoder(file, target, allowHardware)
        } else {
            decodeWithBitmapFactory(file, target)
        }
    }

    @RequiresApi(Build.VERSION_CODES.P)
    private fun decodeWithImageDecoder(file: File, target: PixelSize, allowHardware: Boolean): Bitmap =
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
            // Header is known here, before any pixel is decoded. EXIF orientation is applied.
            val (w, h) = outputSize(info.size.width, info.size.height, target)
            decoder.setTargetSize(w, h)
            decoder.allocator =
                if (allowHardware) ImageDecoder.ALLOCATOR_DEFAULT else ImageDecoder.ALLOCATOR_SOFTWARE
        }

    private suspend fun decodeWithBitmapFactory(file: File, target: PixelSize): Bitmap {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)                   // reads the header only
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw IOException("Not an image")

        val rotation = ExifInterface(file).rotationDegrees
        val (srcW, srcH) = if (rotation % 180 == 0) bounds.outWidth to bounds.outHeight
                           else bounds.outHeight to bounds.outWidth
        val (dstW, dstH) = outputSize(srcW, srcH, target)

        val options = BitmapFactory.Options().apply {
            var sample = calculateInSampleSize(srcW, srcH, dstW, dstH)
            while (max(srcW, srcH) / sample > maxBitmapSize) sample *= 2   // the cap is a hard limit
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        currentCoroutineContext().ensureActive()
        val sampled = BitmapFactory.decodeFile(file.path, options) ?: throw IOException("Decode failed")
        if (rotation == 0) return sampled
        val matrix = Matrix().apply { postRotate(rotation.toFloat()) }
        return Bitmap.createBitmap(sampled, 0, 0, sampled.width, sampled.height, matrix, true)
    }

    /** Fill the target (centre-crop semantics), never upscale, never exceed the cap. */
    private fun outputSize(srcW: Int, srcH: Int, target: PixelSize): Pair<Int, Int> {
        var scale = min(1.0, max(target.width.toDouble() / srcW, target.height.toDouble() / srcH))
        scale = min(scale, maxBitmapSize.toDouble() / max(srcW, srcH))
        return max(1, (srcW * scale).roundToInt()) to max(1, (srcH * scale).roundToInt())
    }
}

/** Largest power of two that keeps both dimensions at least the requested size. */
internal fun calculateInSampleSize(srcW: Int, srcH: Int, reqW: Int, reqH: Int): Int {
    var sample = 1
    while (srcW / (sample * 2) >= reqW && srcH / (sample * 2) >= reqH) sample *= 2
    return sample
}
```

With `BitmapFactory`, the power-of-two sample gets close and a final scale (or letting the `ImageView` scale on draw) covers the rest. `ImageDecoder` reaches the exact size in one pass.

### Resolving a View's size without blocking

```kotlin
package pixel

import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

suspend fun View.awaitPixelSize(): PixelSize {
    measuredSizeOrNull()?.let { return it }
    return suspendCancellableCoroutine { cont ->
        val observer = viewTreeObserver
        val listener = object : ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                val size = measuredSizeOrNull()
                if (size != null && cont.isActive) {
                    if (observer.isAlive) observer.removeOnPreDrawListener(this)
                    else viewTreeObserver.removeOnPreDrawListener(this)
                    cont.resume(size)
                }
                return true                                   // never block the frame
            }
        }
        observer.addOnPreDrawListener(listener)
        cont.invokeOnCancellation {
            post { viewTreeObserver.removeOnPreDrawListener(listener) }   // back on the main thread
        }
    }
}

private fun View.measuredSizeOrNull(): PixelSize? {
    val lp = layoutParams
    // wrap_content has no size to fit: use the display size so the image is still bounded.
    val w = if (lp?.width == ViewGroup.LayoutParams.WRAP_CONTENT) resources.displayMetrics.widthPixels
            else width - paddingLeft - paddingRight
    val h = if (lp?.height == ViewGroup.LayoutParams.WRAP_CONTENT) resources.displayMetrics.heightPixels
            else height - paddingTop - paddingBottom
    return if (w > 0 && h > 0) PixelSize(w, h) else null
}
```

### The engine: memory hit synchronously, everything else off the main thread

```kotlin
package pixel

import android.view.View
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal interface SourceProvider {
    /** Returns a disk cache file for the data, fetching and committing it on a miss. */
    suspend fun fileFor(dataKey: String, request: ImageRequest): Pair<java.io.File, DataSource>
}

class RealImageLoader internal constructor(
    private val memoryCache: MemoryCache,
    private val sources: SourceProvider,
    private val decoder: BitmapDecoder,
    private val keyFor: (Any) -> String,
    decodeParallelism: Int = Runtime.getRuntime().availableProcessors().coerceAtMost(4),
) : ImageLoader {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val decodeDispatcher: CoroutineDispatcher = Dispatchers.Default.limitedParallelism(decodeParallelism)
    private val inFlight = InFlightRegistry(CoroutineScope(SupervisorJob() + decodeDispatcher))

    override fun enqueue(request: ImageRequest, target: ImageTarget): Disposable {
        // Dispatchers.Main.immediate: if we are on the main thread, this runs synchronously
        // up to the first real suspension, so a memory hit is set before the frame is drawn.
        val job: Job = scope.launch {
            val size = request.fixedSize() ?: target.resolveSize()
            val key = memoryKeyFor(keyFor(request.data), size, request)
            memoryCache.takeIf { request.memoryCachePolicy.canRead() }?.get(key)?.let {
                target.onSuccess(ImageResult.Success(it, DataSource.MEMORY), crossfadeMillis = 0)
                return@launch
            }
            target.onStart(request.placeholder)
            when (val result = load(request, size, key)) {
                is ImageResult.Success -> target.onSuccess(result, request.crossfadeMillis)
                is ImageResult.Error -> target.onError(request.error)
            }
        }
        (target as? ViewImageTarget)?.view?.let { bindToView(it, job) }
        return Disposable { job.cancel() }
    }

    override suspend fun execute(request: ImageRequest): ImageResult {
        val size = request.fixedSize() ?: PixelSize(4096, 4096)
        val key = memoryKeyFor(keyFor(request.data), size, request)
        memoryCache.takeIf { request.memoryCachePolicy.canRead() }?.get(key)
            ?.let { return ImageResult.Success(it, DataSource.MEMORY) }
        return load(request, size, key)
    }

    private suspend fun load(request: ImageRequest, size: PixelSize, key: MemoryKey): ImageResult =
        try {
            var source = DataSource.NETWORK
            val bitmap = inFlight.getOrLoad(key) {
                val (file, from) = withContext(Dispatchers.IO) { sources.fileFor(key.dataKey, request) }
                source = from
                var bmp = decoder.decode(file, size, request.allowHardware)   // on decodeDispatcher
                for (t in request.transformations) bmp = t.transform(bmp, size)
                if (request.memoryCachePolicy.canWrite()) memoryCache[key] = bmp
                bmp
            }
            ImageResult.Success(bitmap, source)
        } catch (e: kotlinx.coroutines.CancellationException) {
            currentCoroutineContext().ensureActive()           // we were cancelled: rethrow, never an error
            ImageResult.Error(e)                               // a fetcher's own withTimeout: a real failure
        } catch (e: Throwable) {
            ImageResult.Error(e)
        }

    /** One request per view: a new bind cancels the old one, detaching cancels too. */
    private fun bindToView(view: View, job: Job) {
        val holder = view.getTag(R.id.pixel_request) as? ViewRequestHolder
            ?: ViewRequestHolder().also {
                view.setTag(R.id.pixel_request, it)
                view.addOnAttachStateChangeListener(it)          // one listener per view, ever
            }
        holder.job?.takeIf { it !== job }?.cancel()
        holder.job = job
    }
}

private class ViewRequestHolder : View.OnAttachStateChangeListener {
    var job: Job? = null
    override fun onViewAttachedToWindow(v: View) = Unit       // production: restart if cancelled
    override fun onViewDetachedFromWindow(v: View) { job?.cancel() }
}

/** Explicit or original size; null means ask the target. */
private fun ImageRequest.fixedSize(): PixelSize? = when (val spec = sizeSpec) {
    is SizeSpec.Exact -> spec.size
    SizeSpec.Original -> PixelSize(4096, 4096)                // still capped
    SizeSpec.FromTarget -> null
}

private fun CachePolicy.canRead() = this == CachePolicy.ENABLED || this == CachePolicy.READ_ONLY
private fun CachePolicy.canWrite() = this == CachePolicy.ENABLED || this == CachePolicy.WRITE_ONLY
```

`R.id.pixel_request` is an `<item type="id">` declared in the library's resources, and `ViewImageTarget` is the `ImageTarget` implementation that wraps an `ImageView` and uses `awaitPixelSize()`. Because a cancelled job never reaches `onSuccess`, a recycled row cannot show a stale image: cancellation is the identity check. Note that RecyclerView binds a view before attaching it, so the engine must not cancel requests for views that are not attached yet, and views coming back from RecyclerView's cache are re-attached without a rebind, which is why a production holder restarts cancelled requests in `onViewAttachedToWindow`. The `source` variable records where the shared job got its bytes; a production engine returns it from the job instead.

### A Compose entry point

```kotlin
package pixel

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntSize

val LocalImageLoader = staticCompositionLocalOf<ImageLoader> { error("No ImageLoader provided") }

private sealed interface ImageState {
    data object Loading : ImageState
    class Success(val painter: Painter) : ImageState
    data object Error : ImageState
}

@Composable
fun PixelImage(
    data: Any,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    placeholderColor: Color = Color(0xFFE0E0E0),
) {
    val loader = LocalImageLoader.current
    var size by remember { mutableStateOf(IntSize.Zero) }
    var state by remember(data) { mutableStateOf<ImageState>(ImageState.Loading) }

    // Keyed on data and size: a new model or a new size cancels the old load.
    // Leaving composition cancels it too, because LaunchedEffect's scope is cancelled.
    LaunchedEffect(data, size) {
        if (size.width == 0 || size.height == 0) return@LaunchedEffect
        val request = ImageRequest.Builder(data).size(size.width, size.height).build()
        state = when (val result = loader.execute(request)) {
            is ImageResult.Success -> ImageState.Success(BitmapPainter(result.bitmap.asImageBitmap()))
            is ImageResult.Error -> ImageState.Error
        }
    }

    Box(modifier.onSizeChanged { size = it }) {
        when (val s = state) {
            is ImageState.Success ->
                Image(s.painter, contentDescription, Modifier.matchParentSize(), contentScale = contentScale)
            ImageState.Loading, ImageState.Error ->
                Box(Modifier.matchParentSize().background(placeholderColor))
        }
    }
}
```

This version costs one frame of placeholder even on a memory hit, because effects run after composition and the size arrives after layout. A production painter resolves the size during measurement and peeks the memory cache synchronously in composition, which is what Coil's `AsyncImagePainter` does. Saying that out loud is part of the answer.

## Pitfalls and interview traps

> [!TRAP]
> **"The memory cache is keyed by URL."** Then a 120 px avatar and a 1080 px hero of the same URL collide: either the hero is blurry or the avatar costs 8 MiB. The key is data plus resolved size plus transformations plus anything else that changes pixels (or, as in Coil, no size in the key but a check that the cached bitmap is large enough).

> [!TRAP]
> **Sizing caches by entry count.** One entry can be 0.5 MiB or 46 MiB. Bound the memory cache by `allocationByteCount` and the disk cache by bytes.

> [!TRAP]
> **Decoding on as many threads as possible.** Throughput barely improves (decoding is CPU-bound) while peak memory multiplies by the number of concurrent decodes. Bound the decode dispatcher, smaller on low-RAM devices.

> [!TRAP]
> **Cancelling the shared job when one view is recycled.** With coalescing, ten rows may wait for one download. Cancel the shared work only when its last waiter leaves.

> [!TRAP]
> **Turning cancellation into an error result.** Catching `Throwable` around the pipeline converts `CancellationException` into "error", which shows error drawables on recycled rows and breaks structured concurrency. Rethrow it when the request itself was cancelled (`ensureActive()` does that); a timeout inside a fetcher is still a failure.

> [!WARNING]
> **Posting memory hits to the next frame.** A recycled row then shows its placeholder for a frame before the cached image, which reads as flicker during every scroll. Check the memory cache synchronously when the request is made on the main thread.

> [!WARNING]
> **Hardware bitmaps handed to pixel-reading code.** Palette, CPU blur and software canvas drawing throw on `Bitmap.Config.HARDWARE`. Transformations must force a software config, and the API must make opting out per request easy.

## Interview questions

### Q1. Walk me through what happens when a ViewHolder calls `load(url)`.

The call builds an immutable request and enqueues it on the main thread. The engine cancels any previous request for that view, resolves the target size (immediately if laid out, otherwise at the next pre-draw), builds the memory key from the URL, size and transformations, and checks the memory cache synchronously; a hit is set on the view before the frame draws. On a miss it shows the placeholder and joins or starts a job for that key: disk cache lookup on IO, otherwise an OkHttp download streamed into a disk editor and committed atomically, then a decode at the target size on a bounded decode dispatcher, transformations, a memory cache write, and delivery on the main thread with a crossfade.

### Q2. How do you size the memory cache, and what goes in the key?

By bytes, as a fraction of the app's `memoryClass`: Coil uses 20%, and 15% on low-RAM devices. The LRU counts `allocationByteCount` per bitmap and is trimmed in `onTrimMemory` (halve on UI hidden, clear in background). The key is the data key plus the resolved size, the transformation keys and any option that changes pixels, such as the bitmap config. Without the size, a thumbnail and a full-screen image of one URL collide. Coil is the variation to know: it leaves the size out of the key unless there are transformations and checks that the cached bitmap is large enough, so a larger bitmap may serve a smaller request; never the reverse.

### Q3. Why does the memory cache hold decoded bitmaps and the disk cache encoded bytes?

Because each layer stores what is cheapest to reuse at its cost. Decoded bitmaps are large (a 360 px square is about 0.5 MiB) but free to display, so a small memory cache of them pays off. Encoded bytes are 10 to 50 times smaller and survive process death, so disk holds many of them, at the cost of a decode on hit. Caching transformed results on disk makes sense for expensive transforms of local images shown at one size; for remote images shown at several sizes, source bytes serve every size.

### Q4. How do you make sure a recycled row never shows the wrong image?

Every target holds its current request. Binding a new request cancels the previous one before starting, and only the current request may deliver. With coroutines, cancellation is the identity check: a cancelled job never reaches the delivery code. Two subtleties matter: RecyclerView binds before attaching, so do not cancel unattached views, and a memory hit must be delivered synchronously, otherwise the old image or the placeholder is visible for a frame. If a callback-based design cannot cancel, compare a request ID stored on the view before setting the result.

### Q5. Ten rows request the same avatar at once. What does your library do?

It coalesces them. An in-flight registry maps the memory key to a shared deferred job; the first request creates it, the others join and increment a waiter count. All ten receive the same bitmap, which is then in the memory cache for later binds. When a waiting row is recycled, only that waiter leaves; the shared job is cancelled only when the waiter count reaches zero. Without coalescing you download and decode the same image ten times during the first frame of a screen, which is a visible spike in network and memory.

> [!SENIOR]
> Mention that coalescing happens at the memory-key level, after size resolution. Two requests for the same URL at different sizes share the disk entry but not the decode, which is correct.

### Q6. How do you prevent `OutOfMemoryError` with large images?

Never decode more pixels than the target needs: read the header first, then `inSampleSize` with `BitmapFactory` or `setTargetSize` with `ImageDecoder`. Cap the output size even for "original" requests (Coil defaults to 4096 x 4096). Bound decode parallelism so ten large decodes cannot run together. Use hardware bitmaps for display to avoid a second copy. Respond to trim callbacks. And treat an OOM during decode as recoverable once: clear the memory cache, retry at a smaller config, then return an error. For gigapixel images use `BitmapRegionDecoder` tiles, which is a separate component.

### Q7. Describe your threading model and why decode is bounded.

Memory lookup and size resolution on the main thread, because they are cheap and enable synchronous hits. Disk I/O on `Dispatchers.IO`. Network on OkHttp's dispatcher with its per-host limit. Decoding and transformations on `Dispatchers.Default.limitedParallelism(n)`, n roughly the core count, less on low-RAM devices. Delivery on `Main.immediate`. Decode is bounded because it is CPU-bound and allocates the full bitmap: more parallelism does not make it faster on a fixed number of cores but multiplies peak memory, which is what triggers OOMs and the low memory killer.

### Q8. When would you use hardware bitmaps, and when not?

By default for display, from API 26: pixels live only in graphics memory, so there is no second CPU-side copy and no texture upload on first draw, which helps scrolling. Not when anything reads pixels: Palette, CPU blur, custom transformations, drawing into a software `Canvas`, or sharing the bitmap's bytes. The request exposes `allowHardware(false)` and transformations set it automatically. On Android 8.0 and 8.1 each hardware bitmap used a file descriptor, so libraries were cautious about large counts on those versions.

### Q9. Should your library have a bitmap pool?

Not by default. Pools with `inBitmap` were essential before Android 8.0 because pixels lived on the Java heap and every allocation risked GC pauses during scroll. Since 8.0 pixels are in native memory and freed with the `Bitmap`, allocation is cheaper and a pool mostly holds memory that is not displaying anything. Coil has no pool for that reason; Glide keeps `LruBitmapPool` from its pre-8.0 design. I would add a scoped pool only for a measured workload such as decoding many same-size frames, and it would need its own trim handling.

### Q10. How do the Views and Compose integrations differ?

Views: the size comes from layout, waited for with a pre-draw listener; the request is stored on the view; detach cancels and re-attach restarts; optionally a `Lifecycle` pauses requests when stopped. Compose: the painter is a `RememberObserver`, so leaving composition cancels; the size comes from constraints during measurement, so an image unbounded in both dimensions can only load the original size; state is exposed as snapshot state so the composable recomposes on success. A good Compose painter peeks the memory cache in composition to avoid a one-frame placeholder, and avoids subcomposition in lazy lists because it is slower.

### Q11. How do you design the disk cache to survive crashes?

A journaled LRU: entries named by a hash of the key, plus an append-only journal of `DIRTY`, `CLEAN`, `REMOVE` and `READ` lines. Writes go to a temp file through a single editor per key and commit with an atomic rename, then a `CLEAN` line. On open, replaying the journal rebuilds the index and deletes entries still `DIRTY`, which are exactly the downloads interrupted by a crash or process death. The cache lives in `cacheDir`, is bounded by bytes, evicts on a background thread and compacts the journal when it grows. A corrupt entry found at decode time is removed and refetched once.

### Q12. How do you design the public API so it can evolve?

Immutable requests built with a builder, a small `ImageLoader` interface with `enqueue` and suspend `execute`, results as a sealed type with only two cases, and extension through registered components rather than boolean flags. For binary compatibility: no public data classes, `explicitApi()` in the module, an `.api` dump checked by the binary-compatibility-validator in CI, builders instead of growing default arguments, and deprecation in steps (warning, error, removal in a major) with `ReplaceWith`. A changed default ships first as an option and only then becomes the default.

### Q13. A team needs images that require an auth header, and another needs SVG. How does the library support both?

Through extension points, not new flags. Auth: the library uses the app's injected `OkHttpClient`, so an interceptor adds the header, only for hosts we own so that no CDN or third party receives the token; if credentials differ per request, a custom fetcher reads them from request extras. The keyer must exclude the token from the cache key and the disk policy may be disabled for sensitive images. SVG: a decoder registered for the `image/svg+xml` MIME type or `.svg` extension that renders the vector at the target size into a bitmap. Both are registered on the loader's builder and matched before the defaults.

### Q14. Scrolling an image grid janks. How do you find out whether the library is the cause?

Reproduce with Macrobenchmark's `FrameTimingMetric` on a low-end device and capture a Perfetto trace. The library's trace sections show whether the main thread spends time in its code (it should only do key building and memory lookups), and the RenderThread shows texture uploads, which hardware bitmaps remove. Then the event listener's data: memory hit rate while scrolling back, decode time, and images decoded far larger than their view, the most common cause. Fixes are usually a missing size, an unbounded composable, crossfades on memory hits, or decoding parallelism too high for the device.

> [!SENIOR]
> Tie the diagnosis to numbers: at 120 Hz the frame budget is 8.3 ms, a full-size photo decoded on the main thread takes many times that, and a 46 MiB bitmap uploaded as a texture is visible jank. Senior answers measure first and name the metric that proves the fix.

## Problem solving

### Problem 1: A thread-safe LRU cache bounded by bytes

Implement `get` and `put` in O(1) for a cache whose capacity is a number of bytes, where each value reports its own size. Evict least recently used entries until the new entry fits; reject a value larger than the whole cache.

#### Solution

```kotlin
class ByteLruCache<K : Any, V : Any>(
    private val maxBytes: Long,
    private val sizeOf: (V) -> Long,
) {
    // accessOrder = true: get() moves an entry to the tail, so the head is least recently used.
    private val map = LinkedHashMap<K, V>(16, 0.75f, true)
    private var currentBytes = 0L

    @Synchronized
    fun get(key: K): V? = map[key]

    @Synchronized
    fun put(key: K, value: V): Boolean {
        val size = sizeOf(value)
        if (size > maxBytes) {                                  // would evict everything and still not fit
            map.remove(key)?.let { currentBytes -= sizeOf(it) } // the old value is stale now
            return false
        }
        map.put(key, value)?.let { currentBytes -= sizeOf(it) }
        currentBytes += size
        val iterator = map.entries.iterator()
        while (currentBytes > maxBytes && iterator.hasNext()) {
            val eldest = iterator.next()
            currentBytes -= sizeOf(eldest.value)
            iterator.remove()
        }
        return true
    }

    @Synchronized
    fun trimTo(bytes: Long) {
        val iterator = map.entries.iterator()
        while (currentBytes > bytes && iterator.hasNext()) {
            currentBytes -= sizeOf(iterator.next().value)
            iterator.remove()
        }
    }
}
```

`LinkedHashMap` in access order gives O(1) lookup and O(1) recency updates; iteration starts at the least recently used entry. `sizeOf` must be stable for a value's lifetime (a bitmap's `allocationByteCount` is, unless it is reconfigured). A single lock is fine here because every operation is O(1) apart from eviction, which is bounded by the number of entries evicted. `android.util.LruCache` is this design plus hit and miss counters and an `entryRemoved` hook.

### Problem 2: Decode budget for a rotated camera photo

A grid cell is 360 x 360 px with centre crop. The source is a 4000 x 3000 JPEG with EXIF orientation 90 degrees. Compute the sample size, the decoded size and the memory used, with and without downsampling.

#### Solution

After rotation the effective source is 3000 x 4000. Halving while both dimensions stay at least 360: 1500 x 2000 (sample 2), 750 x 1000 (sample 4), and 375 x 500 (sample 8) still has both dimensions at least 360; 187 x 250 (sample 16) does not. So `inSampleSize = 8` and the decoder produces about 375 x 500 pixels, rotated by the decoder or a matrix.

| Decode | Pixels | `ARGB_8888` bytes |
| --- | --- | --- |
| No downsampling | 12,000,000 | 48,000,000 (about 45.8 MiB) |
| `inSampleSize = 8` | 187,500 | 750,000 (about 0.7 MiB) |
| Exact with `ImageDecoder`, scale to fill 360 | 360 x 480 = 172,800 | 691,200 (about 0.66 MiB) |

Downsampling saves about 64 times the memory. The rotation must be applied to the dimensions before computing the sample size, otherwise the short side is compared with the wrong target dimension. The remaining crop to 360 x 360 is done at draw time by the view's scale type or by a transformation, which would then need a software bitmap.

## Recap

- A request is an immutable description of data and size; the engine walks memory, in-flight, disk, fetch, decode, transform and stops at the first hit.
- Memory holds decoded bitmaps bounded by bytes (about 20% of `memoryClass`), disk holds encoded bytes in a journaled LRU with atomic commits.
- The memory key includes the resolved size and transformations; strip volatile URL parameters with a keyer.
- Memory hits are delivered synchronously on the main thread; everything else runs off it.
- Decode at the target size (`inSampleSize` or `setTargetSize`), cap the output, honour EXIF, bound decode parallelism.
- Coalesce identical in-flight requests with reference-counted waiters.
- Cancel on rebind, detach or leaving composition, and never turn cancellation into an error.
- Hardware bitmaps for display, software for pixel access; no global bitmap pool after Android 8.0.
- Extension through mappers, keyers, fetchers, decoders and interceptors; a fake engine for users' tests.
- Treat the API as a contract: no public data classes, `explicitApi()`, ABI checks in CI, staged deprecations.
