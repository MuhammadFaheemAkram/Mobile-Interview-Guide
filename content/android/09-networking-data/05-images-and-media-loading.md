---
title: Images & Media Loading
summary: How image libraries fetch, decode, size and cache bitmaps (Coil 3 and Glide), the Bitmap memory maths, hardware bitmaps, image formats, list performance and prefetching, plus Media3 ExoPlayer and MediaSession basics.
level: advanced
tags: [android, kotlin, images, coil, glide, bitmap, compose, media3, exoplayer, mediasession, caching]
checked: 2026-12-23
---

## Overview

Images are usually the largest consumer of memory and bandwidth in a consumer app, and video is the largest consumer of battery and decoder resources. Interviewers ask about them because the topic exposes whether you understand the whole pipeline: network, disk, decode, memory, GPU, recycling in lists, and lifecycle.

On Android in 2026 almost every app uses a library for images: **Coil 3** (Kotlin-first, coroutines, Compose-first, Kotlin Multiplatform) or **Glide** (the long-standing View-era default, now on the 5.x line). For media, **Jetpack Media3** (ExoPlayer, MediaSession, the Compose UI modules and the preload manager) replaced the standalone ExoPlayer library and the old `MediaSessionCompat` stack.

What a senior answer covers:

- The request pipeline and where each cache sits, and why the target size decides whether the memory cache hits.
- The Bitmap memory formula and how to decode at display size instead of source size.
- Hardware bitmaps, what they save and what they break.
- Why a list of images janks or runs out of memory, and how prefetching and cancellation fix it.
- How a player is created, shared, released and exposed to the system through a `MediaSession`, including the Android 17 background audio rules.

Designing an image loader from scratch is a system design round of its own (see System Design, "Design an Image Loading Library"). The garbage collector and the general Bitmap heap story live in Runtime, ART & Memory. This page is the practical, library-level view.

## How it works under the hood

### The image request pipeline

Every modern loader follows the same shape. A request describes *what* (a URL, a file, a resource), *how big* (the target size), and *how* (transformations, cache policies, placeholders). The loader then walks a chain of increasingly expensive steps and stops at the first hit.

```mermaid
flowchart LR
  R["ImageRequest"] --> K["Memory cache lookup: data, transformations and size"]
  K --> M{"Memory cache hit?"}
  M -->|"yes"| T["Deliver to target on main thread"]
  M -->|"no"| D{"Disk cache hit?"}
  D -->|"yes"| DEC["Decode and downsample on background thread"]
  D -->|"no"| N["Fetch from network with OkHttp or Ktor"]
  N --> W["Write raw bytes to disk cache"]
  W --> DEC
  DEC --> X["Apply transformations"]
  X --> P["Put bitmap in memory cache"]
  P --> T
```

Three points interviewers want to hear:

1. **The memory cache holds decoded bitmaps, the disk cache holds encoded bytes** (by default). A memory hit costs nothing; a disk hit still costs a decode, which for a large JPEG is several milliseconds of CPU.
2. **A memory hit depends on the size.** Glide puts the exact width and height in the key, so a 200 px thumbnail and a 1080 px hero image of the same URL are two entries. Coil adds the size to the key only when the request has transformations; otherwise it keeps one entry per image and checks that the cached bitmap is large enough. Getting the size wrong is the most common reason "the cache does not work".
3. **Work is cancellable and bound to a lifecycle.** When a list cell is recycled or a composable leaves composition, the in-flight request is cancelled so it neither wastes bandwidth nor writes an old image into a reused view.

### Coil 3 internals

Coil is built on coroutines. `ImageLoader.execute` is a suspend function; `enqueue` launches into the loader's scope and returns a `Disposable`. A request goes through an **interceptor chain** (similar to OkHttp's) that ends in the engine: memory cache lookup, then a **Fetcher** (network, file, content URI, resource, asset) that produces a source, then a **Decoder** (`BitmapFactory`, `ImageDecoder` on API 29+, GIF, SVG, video frame) that produces an `Image`.

Key Coil 3 facts, all verifiable in its upgrade guide:

| Change in Coil 3 | Consequence |
| --- | --- |
| Package `coil3`, artifacts `io.coil-kt.coil3` | Coil 2 and 3 can coexist during a migration |
| Network loading moved to `coil-network-okhttp` or `coil-network-ktor3` | Without one of them, HTTP URLs simply fail to load |
| `Coil` renamed to `SingletonImageLoader`, factory is `SingletonImageLoader.Factory` | Implement it on `Application` to configure the shared loader |
| `Drawable` replaced by a multiplatform `Image` | Use `asDrawable(resources)` / `asImage()` at the Android boundary |
| Cache-Control headers not respected by default | Add `coil-network-cache-control` if the server's headers must drive the disk cache |
| Output dimensions capped at 4096 x 4096 by default (`maxBitmapSize`) | Protects against a 12,000 x 12,000 px image decoding into 576 MB |
| `rememberAsyncImagePainter` defaults to `Size.ORIGINAL` | Using the painter directly can load full-size images (see traps) |

**Size resolution.** `AsyncImage` resolves the target size from its layout constraints, which is why giving it a bounded size matters. With `Precision.INEXACT` (the default when the size comes from constraints) Coil may serve a request from a cached bitmap that is at least as large as needed, instead of decoding again.

**Default caches.** The memory cache defaults to 20% of the app's available memory (15% on low-RAM devices), based on `ActivityManager.memoryClass`. The disk cache is sized as a percentage of free disk space with a cap. One `ImageLoader` per app is strongly recommended because each loader owns its own memory cache (and usually its own HTTP client), and two disk caches must not point at the same directory.

### Glide internals

Glide predates coroutines and uses its own engine with executors (a source executor for network and disk, a separate disk cache executor, and an animation executor). Its caching has more layers:

| Layer | What it holds | Notes |
| --- | --- | --- |
| Active resources | Bitmaps currently displayed | Weak references with reference counting, so an image on screen is never evicted |
| Memory cache (`LruResourceCache`) | Recently used decoded resources | Sized from the screen dimensions by `MemorySizeCalculator` |
| Bitmap pool (`LruBitmapPool`) | Freed bitmaps for reuse via `inBitmap` | Vital before Android 8, much less important after pixels moved to native memory |
| Disk cache | Original data and/or transformed resources | Controlled by `DiskCacheStrategy`; `AUTOMATIC` stores original data for remote images and the transformed result for local ones |

Glide binds requests to lifecycles: `Glide.with(fragment)` creates a `RequestManager` that pauses requests in `onStop`, resumes them in `onStart` and clears them in `onDestroy`. Passing the application context instead silently opts out of that.

The 5.x line raised the minimum SDK to 23 and improved `ImageDecoder` support on Android 10 and above. Glide's Compose integration (`GlideImage`) has stayed in beta for years, which is one reason Compose-first codebases pick Coil.

### Coil 3 versus Glide

| Aspect | Coil 3 | Glide 5.x |
| --- | --- | --- |
| Concurrency model | Coroutines, suspend `execute` | Own executors, callbacks and targets |
| Compose | First-class `AsyncImage`, `SubcomposeAsyncImage`, painter | `GlideImage`, still beta |
| Multiplatform | Android, JVM, iOS, macOS, JS, Wasm | Android only |
| Lifecycle binding | Composition lifetime, `View` attach state, optional `lifecycle` | `RequestManager` tied to Activity or Fragment |
| Bitmap pooling | None (relies on Android 8+ native pixels) | `LruBitmapPool` |
| List preloading | No built-in preloader, use `enqueue` | `RecyclerViewPreloader` and `ListPreloader` |
| Extensibility | Interceptors, Fetchers, Decoders, Keyers, Mappers | `AppGlideModule`, `ModelLoader`, `ResourceDecoder` |
| Size on the APK | Small, pure Kotlin | Larger, annotation processor for the generated API |

Both are excellent. The deciding factors are the UI toolkit, KMP plans and how much existing Glide customisation a codebase already has.

### Bitmap memory maths

A decoded bitmap costs `width x height x bytesPerPixel`, whatever the size of the compressed file.

| Config | Bytes per pixel | Use |
| --- | --- | --- |
| `ARGB_8888` | 4 | Default; full colour with alpha |
| `RGB_565` | 2 | Opaque images where banding is acceptable |
| `ALPHA_8` | 1 | Masks |
| `RGBA_F16` | 8 | Wide colour gamut and HDR content |
| `RGBA_1010102` (API 33) | 4 | 10-bit colour, HDR without the cost of F16 |
| `HARDWARE` (API 26) | Same pixel cost, held in graphics memory | Display-only images |

Worked examples worth knowing by heart:

| Image | Pixels | `ARGB_8888` size |
| --- | --- | --- |
| 1080 x 1920 full-screen | 2,073,600 | 8,294,400 bytes, about 7.9 MiB |
| 12 MP camera photo, 4000 x 3000 | 12,000,000 | 48,000,000 bytes, about 45.8 MiB |
| 200 x 200 dp thumbnail at 3x density (600 x 600 px) | 360,000 | 1,440,000 bytes, about 1.4 MiB |
| Same photo decoded for that thumbnail without downsampling | 12,000,000 | about 45.8 MiB, 33 times more than needed |

A 300 KB JPEG and a 3 MB JPEG of the same dimensions cost the same in memory once decoded. Compression ratio is a network and disk concern; dimensions are a memory concern.

Since Android 8.0 bitmap pixels live in native memory and are freed when the Java `Bitmap` is collected, so `OutOfMemoryError` from images is rarer. The cost moves to the process's native heap and PSS, which makes the app a candidate for the low memory killer and, on Android 17, for the per-app memory limiter. Runtime, ART & Memory covers that side.

### Downsampling and decoding

Downsampling means decoding fewer pixels than the source has. There are three mechanisms:

- **`BitmapFactory.Options.inSampleSize`**: decode every Nth pixel in each dimension. JPEG decoders effectively honour powers of two, so you compute the largest power of two that keeps the result at least as large as the target, then optionally scale the rest.
- **`ImageDecoder.setTargetSize` (API 28)**: decodes directly to an arbitrary size, picks a sample size internally, and handles animated images, HEIF and (API 31) AVIF. It also chooses the allocator (`ALLOCATOR_HARDWARE` or `ALLOCATOR_SOFTWARE`) and a memory policy (`MEMORY_POLICY_LOW_RAM` allows `RGB_565` for opaque images).
- **`BitmapRegionDecoder`**: decode only a rectangle of a huge image. Use it for zoomable maps, documents and gigapixel photos, where you tile and decode only what is visible at the current zoom level.

Libraries call the first two for you once they know the target size. That is the real job of the size you pass.

### Hardware bitmaps

A `Bitmap.Config.HARDWARE` bitmap stores its pixels only in graphics memory. The normal path for a software bitmap is: pixels in native memory, then uploaded to a GPU texture the first time it is drawn, so the image exists twice. A hardware bitmap skips the CPU copy and the upload step.

| Benefit | Cost |
| --- | --- |
| Roughly halves memory for displayed images | Immutable; you cannot call `getPixel`, `copyPixelsToBuffer` or draw it into a software `Canvas` |
| No texture upload on first draw, so less RenderThread work while scrolling | Breaks code that reads pixels: Palette, blur on the CPU, some custom transformations, screenshots of software layers |
| Allocation shows up in graphics memory, not native | On Android 8.0 and 8.1 each hardware bitmap uses a file descriptor, so very large counts were risky |

Coil uses hardware bitmaps when it judges it safe and exposes `allowHardware(false)` per request; Glide does the same with `disallowHardwareConfig()`. The rule: allow them for display, disable them for any request whose pixels you will read.

### Image formats

| Format | Platform decode support | Strengths | Watch out for |
| --- | --- | --- | --- |
| JPEG | All | Photos, universal | No alpha |
| PNG | All | Lossless, alpha | Large for photos |
| WebP lossy and lossless | Lossy from API 14, lossless and alpha from API 18 | Typically smaller than JPEG and PNG at similar quality | Encoder settings matter |
| Animated WebP and GIF | `AnimatedImageDrawable` from API 28 | Animation | GIF is very large; prefer animated WebP or short video |
| HEIF / HEIC | `ImageDecoder` from API 28 | Camera output on many devices | Encode support varies |
| AVIF | From Android 12 (API 31) | Strong compression, HDR, alpha | Slower to decode than JPEG on older CPUs; needs a fallback before API 31 |
| Ultra HDR JPEG | Android 14 (API 34) | HDR with an SDR-compatible base image | Rendering needs a wide-gamut, HDR-capable window |
| Vector drawable | All | Icons, crisp at any density | Expensive for complex paths; not for photos |

The senior point is that format choice is a **server-side and CDN** decision as much as a client one. A good image CDN negotiates the format from the `Accept` header, resizes on the fly from width parameters in the URL, and serves the right bytes for each device. The client's job is to request the size it will display.

### Placeholders and perceived performance

- **Colour placeholders** (a dominant colour from the API) cost nothing and avoid layout jumps.
- **BlurHash or ThumbHash** strings (20 to 30 characters) decode into a tiny blurred preview before the real image arrives.
- **Low-quality image first**: load a small thumbnail, then the full image, keeping the thumbnail as the placeholder. Coil supports this with `placeholderMemoryCacheKey`.
- **Crossfade** looks good but costs a frame or two of blending; it is skipped automatically for memory cache hits in Coil, which keeps fast scrolling crisp.
- **Reserve the space**: a fixed aspect ratio from the API avoids reflow when the image arrives, which matters for both perceived quality and scroll position stability.

### Images in lists

The list problems are the same in `RecyclerView` and `LazyColumn`:

1. **Wrong size**: decoding full images for small cells. Fix: a bounded size on the image.
2. **Stale images**: a recycled view showing the previous row's image. Fix: the library cancels the old request when you load into the same target (Glide `into`, Coil `ImageView.load`), and you clear the target in `onViewRecycled` if the row may have no image.
3. **Jank on fling**: decode and upload work on screen entry. Fix: correct sizes, hardware bitmaps, memory cache hits, and prefetching a few rows ahead.
4. **Network storms**: 50 requests on a fast fling. Fix: cancellation on recycle and a bounded number of concurrent fetches (OkHttp's dispatcher limits to 5 requests per host by default).

### Media3 and ExoPlayer basics

Media3 is the Jetpack home of ExoPlayer, MediaSession, the UI components and Transformer. The architecture:

```mermaid
flowchart TD
  UI["Activity or composable with MediaController"] -->|"commands over Binder"| S["MediaSession"]
  SYS["System UI, Bluetooth, Wear, Auto, Assistant"] -->|"commands"| S
  S --> P["ExoPlayer"]
  P --> MS["MediaSource: progressive, HLS, DASH"]
  P --> TS["TrackSelector: picks bitrate and tracks"]
  P --> LC["LoadControl: buffering policy"]
  P --> R["Renderers: MediaCodec video and audio"]
  SVC["MediaSessionService"] --- S
  SVC --> N["Media notification and foreground service"]
```

The concepts interviewers expect:

- **`Player` and `ExoPlayer`**: `ExoPlayer` implements the `Player` interface. You give it `MediaItem`s, call `prepare()`, and control it with `playWhenReady`, `seekTo`, `pause`. State is a small machine: `STATE_IDLE`, `STATE_BUFFERING`, `STATE_READY`, `STATE_ENDED`.
- **Threading**: the player is accessed from one application thread (the looper it was created on, normally main) and does its heavy work on an internal playback thread. Calling it from another thread throws or logs warnings.
- **MediaSource**: chosen from the URI or MIME type. Adaptive streaming (HLS, DASH) lets the `TrackSelector` switch bitrates as bandwidth changes; progressive files cannot adapt.
- **Decoders are scarce**: hardware video decoders are a limited per-device resource. Creating a player per list item is the classic feed bug. Feeds use one or a small pool of players and move them between items.
- **Lifecycle**: an in-screen player is created when the screen starts and released when it stops (on API 24+ `onStart` and `onStop`, because multi-window keeps a paused activity visible). `release()` frees codecs, threads and buffers; forgetting it leaks decoders.
- **MediaSession**: publishes the player to the system so that notification controls, Bluetooth buttons, Android Auto, Wear and the Assistant can control it. `MediaController` is the client side; your own UI can use a controller too, so the same code path works whether the player lives in the activity or in a service.
- **MediaSessionService**: hosts the session for background playback. It starts the `mediaPlayback` foreground service and posts the media notification for you.

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Buffering: prepare
  Buffering --> Ready: enough data
  Ready --> Buffering: rebuffer
  Ready --> Ended: last item done
  Ended --> Buffering: seek or new item
  Ready --> Idle: stop or error
  Idle --> [*]: release
```

**Android 17 background audio hardening.** On Android 17, playback, audio focus requests and volume changes from the background are allowed only when the app has a visible activity or a foreground service that is not of type `shortService`. Apps that target API 37 additionally need a foreground service with while-in-use capability, which in practice means a `mediaPlayback` service started while the app was in the foreground. Violations fail **silently**: audio is muted, `requestAudioFocus` returns `AUDIOFOCUS_REQUEST_FAILED`, and volume calls are ignored. Media3's `MediaSessionService` handles this lifecycle for you, which is the main reason to use it rather than a hand-rolled service. Services & Foreground Services owns the details.

### Preloading media

Two built-in tools:

- **`PreloadConfiguration`** on `ExoPlayer`: for a playlist, preload the next item while the current one plays.
- **`DefaultPreloadManager`**: for short-form feeds. You add every `MediaItem` with a ranking key (its index), tell the manager the current index, and a `TargetPreloadStatusControl` decides how much to load for each item (for example 5 seconds for the next item, tracks selected for the one after, source prepared for items within four, nothing beyond). The manager and the players must be built from the same `DefaultPreloadManager.Builder` so they share internal components. When an item becomes current you take its preloaded `MediaSource` from the manager and play it with no start-up delay.

For downloads and offline playback, ExoPlayer uses a `SimpleCache` with a `CacheDataSource`, and the `DownloadManager` and `DownloadService` handle background downloads (System Design, "Design a Video Streaming App").

## Code examples

### One shared Coil 3 ImageLoader

```kotlin
import android.app.Application
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import okhttp3.OkHttpClient
import okio.Path.Companion.toOkioPath
import javax.inject.Inject
import dagger.hilt.android.HiltAndroidApp

@HiltAndroidApp
class App : Application(), SingletonImageLoader.Factory {

    // The app's main client, injected so images reuse its connection pool, interceptors and
    // certificate pinning. An auth interceptor must check the host, or image CDNs get the token.
    @Inject lateinit var okHttpClient: OkHttpClient

    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context)
            .components {
                add(
                    OkHttpNetworkFetcherFactory(
                        // newBuilder() shares the pool and dispatcher with the main client;
                        // no HTTP cache, because Coil has its own disk cache
                        callFactory = { okHttpClient.newBuilder().cache(null).build() },
                    ),
                )
            }
            .memoryCache {
                MemoryCache.Builder()
                    .maxSizePercent(context, 0.20) // the default, written out for clarity
                    .build()
            }
            .diskCache {
                DiskCache.Builder()
                    .directory(context.cacheDir.resolve("image_cache").toOkioPath())
                    .maxSizeBytes(256L * 1024 * 1024) // a product decision, not a magic number
                    .build()
            }
            .crossfade(true)
            .build()
}
```

The factory is called lazily, the first time anything asks for the singleton loader, so it does not add to `Application.onCreate` time.

### A Compose list that loads at the right size

```kotlin
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.ColorPainter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.compose.LocalPlatformContext
import coil3.request.ImageRequest
import coil3.request.crossfade

data class Product(val id: String, val name: String, val thumbUrl: String, val argb: Int)

@Composable
fun ProductList(products: List<Product>, modifier: Modifier = Modifier) {
    LazyColumn(modifier) {
        items(products, key = { it.id }, contentType = { "product" }) { product ->
            ProductRow(product)
        }
    }
}

@Composable
private fun ProductRow(product: Product) {
    val context = LocalPlatformContext.current
    Row {
        AsyncImage(
            model = ImageRequest.Builder(context)
                .data(product.thumbUrl)
                .crossfade(true)
                .build(),
            // Dominant colour from the API: no layout jump, no extra request
            placeholder = ColorPainter(Color(product.argb)),
            contentDescription = null, // decorative; the name is announced by the Text
            contentScale = ContentScale.Crop,
            // A bounded size lets Coil resolve 72.dp x density and decode only that
            modifier = Modifier
                .size(72.dp)
                .clip(RoundedCornerShape(8.dp)),
        )
        Text(product.name)
    }
}
```

Note what is absent: no `remember` around the request. Building an `ImageRequest` is cheap, and with strong skipping the row only recomposes when `product` changes. If the model were rebuilt on every frame of an animation, you would `remember(product.thumbUrl)` it.

### Prefetching the next rows in a LazyColumn

```kotlin
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import coil3.SingletonImageLoader
import coil3.compose.LocalPlatformContext
import coil3.request.ImageRequest
import coil3.size.Precision
import coil3.size.Scale
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * Warms the caches for the rows just below the viewport.
 * sizePx must match what AsyncImage resolves for the row. If it is smaller, the cached
 * bitmap is rejected and only the disk cache benefits.
 */
@Composable
fun PrefetchBelowViewport(
    state: LazyListState,
    urls: List<String>,
    sizePx: Int,
    ahead: Int = 6,
) {
    val context = LocalPlatformContext.current
    val loader = SingletonImageLoader.get(context)
    val currentUrls by rememberUpdatedState(urls)

    LaunchedEffect(state, sizePx, ahead) {
        var next = 0   // first index not requested yet
        snapshotFlow { state.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1 }
            .distinctUntilChanged()
            .collect { lastVisible ->
                val list = currentUrls
                val from = maxOf(lastVisible + 1, next)
                val to = minOf(lastVisible + ahead, list.lastIndex)
                for (i in from..to) {
                    // Fire and forget, once per index: by default Coil does not merge
                    // two in-flight requests for the same URL
                    loader.enqueue(
                        ImageRequest.Builder(context)
                            .data(list[i])
                            .size(sizePx)
                            .scale(Scale.FILL)              // what ContentScale.Crop resolves to
                            .precision(Precision.INEXACT)   // AsyncImage's default
                            .build(),
                    )
                }
                next = maxOf(next, to + 1)
            }
    }
}
```

Prefetch a handful of rows, not a page. On a slow network, prefetching 50 images competes with the images the user is actually looking at.

### Glide in a RecyclerView adapter

```kotlin
import android.view.LayoutInflater
import android.view.ViewGroup
import android.widget.ImageView
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import com.bumptech.glide.Glide
import com.bumptech.glide.RequestManager
import com.bumptech.glide.load.engine.DiskCacheStrategy

class PhotoAdapter(
    // Pass Glide.with(fragment) so requests follow the fragment's lifecycle
    private val glide: RequestManager,
    private val thumbSizePx: Int,
) : ListAdapter<Photo, PhotoAdapter.Holder>(Diff) {

    class Holder(val image: ImageView) : RecyclerView.ViewHolder(image)

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
        val view = LayoutInflater.from(parent.context)
            .inflate(R.layout.item_photo, parent, false) as ImageView
        return Holder(view)
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        val photo = getItem(position)
        glide.load(photo.url)
            .override(thumbSizePx)                       // explicit size: same key as the preloader
            .centerCrop()
            .diskCacheStrategy(DiskCacheStrategy.AUTOMATIC)
            .placeholder(R.drawable.photo_placeholder)
            .into(holder.image)                          // cancels the previous request on this view
    }

    override fun onViewRecycled(holder: Holder) {
        // Frees the bitmap reference for the pool and stops any in-flight load
        glide.clear(holder.image)
    }

    private object Diff : DiffUtil.ItemCallback<Photo>() {
        override fun areItemsTheSame(old: Photo, new: Photo) = old.id == new.id
        override fun areContentsTheSame(old: Photo, new: Photo) = old == new
    }
}

data class Photo(val id: Long, val url: String)
```

### Decoding a user photo at display size

```kotlin
import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import androidx.annotation.RequiresApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

/**
 * Decodes a content URI (for example from the photo picker) no larger than the
 * target box, preserving aspect ratio, without ever allocating the full image.
 */
@RequiresApi(28)
suspend fun ContentResolver.decodeForDisplay(
    uri: Uri,
    maxWidth: Int,
    maxHeight: Int,
    displayOnly: Boolean,
): Bitmap = withContext(Dispatchers.IO) {
    val source = ImageDecoder.createSource(this@decodeForDisplay, uri)
    ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
        val w = info.size.width
        val h = info.size.height
        val scale = minOf(maxWidth.toFloat() / w, maxHeight.toFloat() / h, 1f)
        decoder.setTargetSize(
            (w * scale).roundToInt().coerceAtLeast(1),
            (h * scale).roundToInt().coerceAtLeast(1),
        )
        // Hardware for pure display; software if we will read pixels (crop, upload, Palette)
        decoder.allocator =
            if (displayOnly) ImageDecoder.ALLOCATOR_HARDWARE else ImageDecoder.ALLOCATOR_SOFTWARE
        // May use RGB_565 for opaque images: half the memory, but not for pixels we crop or upload
        if (displayOnly) decoder.memorySizePolicy = ImageDecoder.MEMORY_POLICY_LOW_RAM
    }
}
```

`ImageDecoder` also applies EXIF orientation, which `BitmapFactory` does not. That is a frequent "my photos are sideways" bug when a team hand-rolls decoding.

### Background playback with Media3

```kotlin
import android.content.Intent
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

class PlaybackService : MediaSessionService() {

    private var mediaSession: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val player = ExoPlayer.Builder(this)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                /* handleAudioFocus = */ true,  // pause on calls, duck for navigation prompts
            )
            .setHandleAudioBecomingNoisy(true)  // pause when headphones are unplugged
            .build()
        mediaSession = MediaSession.Builder(this, player).build()
    }

    // System UI, Bluetooth, Auto and our own MediaController all connect here
    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? =
        mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = mediaSession?.player ?: return
        // Keep playing if the user swiped the app away mid-song; otherwise stop the service
        if (!player.playWhenReady || player.mediaItemCount == 0 ||
            player.playbackState == Player.STATE_ENDED
        ) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        mediaSession?.run {
            player.release()   // frees codecs, threads and buffers
            release()
        }
        mediaSession = null
        super.onDestroy()
    }
}
```

```xml
<!-- AndroidManifest.xml -->
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />

<service
    android:name=".PlaybackService"
    android:exported="true"
    android:foregroundServiceType="mediaPlayback">
    <intent-filter>
        <action android:name="androidx.media3.session.MediaSessionService" />
    </intent-filter>
</service>
```

The UI talks to the service through a controller, which is itself a `Player`:

```kotlin
import android.content.ComponentName
import android.content.Context
import androidx.media3.common.MediaItem
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import kotlinx.coroutines.guava.await

class PlayerConnection(private val context: Context) {
    private var controller: MediaController? = null

    suspend fun connect(): MediaController {
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        // Binding starts the service; the controller is ready once the future completes
        return MediaController.Builder(context, token).buildAsync().await()
            .also { controller = it }
    }

    fun play(uri: String) {
        controller?.run {
            setMediaItem(MediaItem.fromUri(uri))
            prepare()
            play()   // started from a user tap in the foreground: the FGS gets while-in-use
        }
    }

    fun disconnect() {
        controller?.release()  // releases the binding, not the session's player
        controller = null
    }
}
```

### An inline video in Compose with `PlayerSurface`

```kotlin
import androidx.annotation.OptIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.compose.PlayerSurface
import androidx.media3.ui.compose.SURFACE_TYPE_TEXTURE_VIEW

@OptIn(UnstableApi::class)   // PlayerSurface is not a stable API; lint fails without the opt-in
@Composable
fun InlineVideo(uri: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val player = remember {
        ExoPlayer.Builder(context).build().apply {
            repeatMode = Player.REPEAT_MODE_ONE
            volume = 0f // muted autoplay, like most feeds
        }
    }
    // Release when the composable leaves composition: codecs are scarce
    DisposableEffect(player) { onDispose { player.release() } }

    LaunchedEffect(uri) {
        player.setMediaItem(MediaItem.fromUri(uri))
        player.prepare()
    }

    // Pause when the screen stops, resume when it starts again
    LifecycleStartEffect(player) {
        player.play()
        onStopOrDispose { player.pause() }
    }

    // TextureView composes correctly inside scrolling and animated content;
    // SurfaceView is more power efficient for full-screen playback
    PlayerSurface(player = player, modifier = modifier, surfaceType = SURFACE_TYPE_TEXTURE_VIEW)
}
```

This is fine for one video on a screen. A vertical feed should not use it per item; it should share a player (or a pool of two or three) and a `DefaultPreloadManager`, as in Problem 3.

## Pitfalls and interview traps

> [!TRAP]
> **"The image is only 200 KB, so memory is fine."** File size is irrelevant once decoded. Memory is `width x height x bytesPerPixel`. A 200 KB 4000 x 3000 JPEG still costs about 46 MB as `ARGB_8888` if you decode it at full size.

> [!TRAP]
> **Unbounded constraints in Compose.** `AsyncImage` resolves its size from constraints. With no size modifier it decodes for the largest space its parent allows. Where a dimension is unbounded (the scroll direction of a list or `horizontalScroll`), Coil cannot use it, and with both unbounded it loads the original size. Always give images a bounded size or aspect ratio. The same applies to `rememberAsyncImagePainter`, which defaults to `Size.ORIGINAL` in Coil 3.

> [!TRAP]
> **Creating an `ImageLoader` per screen or per composable.** Each loader has its own memory cache and, unless you share one, its own HTTP client. Several loaders mean duplicated bitmaps and no connection reuse, and two disk caches on one directory corrupt each other. One loader per app, configured once, injected or obtained through `SingletonImageLoader`.

> [!TRAP]
> **`Glide.with(applicationContext)` in an adapter.** Requests are then tied to the application lifecycle, so they keep running after the screen is gone and are not paused in the background. Use `Glide.with(fragment)` or `Glide.with(view)`.

> [!TRAP]
> **"Hardware bitmaps are always better."** They save memory and upload time, but they are immutable and their pixels are not readable from the CPU. Palette extraction, CPU blur, custom transformations that read pixels and drawing into a software `Canvas` all fail. Disable them per request for those cases.

> [!WARNING]
> **Coil 3 without a network artifact.** Migrating from Coil 2 and forgetting `coil-network-okhttp` (or `coil-network-ktor3`) compiles fine and then every HTTP image silently fails to load. Add a screenshot or integration test that loads a remote image through the real loader.

> [!TRAP]
> **Prefetching at a different size than the cell.** If the prefetch uses 216 px and the cell resolves 400 px, only the disk cache is warmed and the cell still decodes on screen entry. In Coil a larger prefetched bitmap is reused but wastes memory; in Glide any size difference is a miss, because the exact size is in the key. Prefetch with the exact size the UI will request.

> [!WARNING]
> **A player per feed item.** Hardware decoders are limited per device. Creating an `ExoPlayer` in every list item works on a flagship in testing and fails with decoder initialisation errors, black frames or audio from offscreen items on mid-range devices. Use a single player or a small pool and move it between items.

> [!TRAP]
> **Releasing the player in `onPause`.** On API 24 and later, multi-window and picture-in-picture keep a paused activity visible. Release (or pause) in `onStop` and create in `onStart`. Releasing in `onPause` makes video stop while the user is still watching it in split screen.

> [!WARNING]
> **Background audio that "works on my phone".** On Android 17, background playback without a qualifying foreground service is silenced with no exception. If an app targets API 37, the `mediaPlayback` service must be started while the app is in the foreground. A playback started from a `BOOT_COMPLETED` receiver or a push message will be muted. Test with `adb shell cmd audio set-enable-hardening throw` to turn silent failures into crashes during development.

> [!TRAP]
> **`painterResource` for large bitmaps.** `painterResource` decodes the whole drawable at its density-scaled size and caches it. It is ideal for vectors and small icons, wasteful for a 2000 px onboarding photo in `drawable-nodpi`. Load large local images through Coil with a target size.

> [!TRAP]
> **Assuming `BitmapFactory` respects EXIF orientation.** It does not. Camera photos come out rotated unless you read the EXIF tag (with `androidx.exifinterface`) or decode with `ImageDecoder` or an image library.

## Interview questions

### Q1. Walk me through what happens when you call `AsyncImage` with a URL.

The composable builds an `ImageRequest` with the URL as data and waits for layout to resolve a target size from its constraints. With the size known, Coil looks in the memory cache by data and transformations, and accepts an entry that is large enough for the target. On a hit, the bitmap is delivered synchronously and no crossfade runs.

On a miss, a coroutine on a background dispatcher checks the disk cache, which holds the original encoded bytes. If they are not there, the network fetcher downloads them through OkHttp (or Ktor) and writes them to disk. A decoder then decodes at the target size (sampling down, using `ImageDecoder` on API 29+), applies transformations, stores the result in the memory cache and hands it back to the composable on the main thread, usually as a hardware bitmap.

If the composable leaves composition first, the coroutine is cancelled and the network call is aborted.

### Q2. How much memory does a decoded image use?

`width x height x bytesPerPixel`. For `ARGB_8888` that is 4 bytes per pixel, so a 1080 x 1920 bitmap is 8,294,400 bytes, about 7.9 MiB, and a 12 MP photo is about 46 MiB. `RGB_565` halves that for opaque images; `RGBA_F16` doubles it for HDR. The compressed file size does not matter.

> [!SENIOR]
> Add where the memory lives: since Android 8.0 pixels are in native memory, so the symptom of oversized images is native heap and PSS growth, background kills and, on Android 17, the per-app memory limiter, rather than an `OutOfMemoryError`. That is why you watch PSS in the profiler, not just the Java heap.

### Q3. How do you downsample, and why does `inSampleSize` use powers of two?

You decode with `inJustDecodeBounds = true` to read dimensions without allocating, compute the largest `inSampleSize` that keeps the image at least as large as the target, then decode for real. A sample size of 4 decodes one in four pixels in each dimension, so 16 times less memory.

Powers of two match how the JPEG decoder can skip work efficiently (it can scale during decoding by 1/2, 1/4 and 1/8), so other values are rounded down. On API 28+ `ImageDecoder.setTargetSize` decodes directly to an arbitrary size and picks the sample size internally, and libraries use it when available. For huge images you do not downsample at all; you tile with `BitmapRegionDecoder` and decode only what is visible.

### Q4. Compare Coil 3 and Glide. Which would you pick for a new app?

Coil is coroutine-based, written in Kotlin, has first-class Compose support (`AsyncImage`, `SubcomposeAsyncImage`) and supports Kotlin Multiplatform, so the same loader works in Compose Multiplatform on iOS. Glide is the long-standing View-era library with very mature caching (active resources, LRU cache, bitmap pool), a built-in RecyclerView preloader and lifecycle binding through `RequestManager`, but its Compose integration has stayed in beta.

For a new Compose-first app in 2026 I pick Coil. For a large View-based app with custom Glide `ModelLoader`s and decoders, I keep Glide and wrap it behind our own `ImageLoader` interface so features do not depend on it directly. Migrating a large app for its own sake rarely pays off; migrating screen by screen as they move to Compose does.

### Q5. What is in the memory cache key, and why does it matter?

The data (URL or file) and the transformations, plus any request extras that affect output, and the size. In Glide the exact size is always part of the key, so two sizes of one URL are two entries. In Coil 3 the size is in the key only when there are transformations; otherwise there is one entry per image, and a hit requires the cached bitmap to be large enough.

It matters because a cache that "does not work" is almost always a key or size mismatch: a prefetch at one size and a display at another, a transformation instance that does not implement equality, or a URL with a changing signed query parameter. For signed CDN URLs you set a stable key without the volatile part, so the same image is not stored many times: in Coil `memoryCacheKey` and `diskCacheKey` on the request (a `Keyer` covers only the memory cache), in Glide a `GlideUrl` subclass that overrides `getCacheKey()`.

> [!SENIOR]
> Mention that Coil can reuse a larger cached bitmap for a smaller request when precision is inexact, so navigating from a detail screen back to a list hits the cache. Glide does not: a different size misses the memory cache and is decoded again from the original on disk.

### Q6. Memory cache versus disk cache: what goes where?

The memory cache holds decoded, ready-to-draw bitmaps sized for a specific target. It is fast and small, sized as a fraction of the app's memory class, and trimmed on `onTrimMemory`. The disk cache holds encoded bytes, usually the original download, so it can serve any target size after a decode. It is larger, persistent across launches, and lives in `cacheDir` so the system may clear it under storage pressure.

Glide can also store transformed results on disk (`DiskCacheStrategy.RESOURCE` or `ALL`), which trades disk space for skipping a decode and transform. That helps when the transform is expensive (blur) and the same output is needed repeatedly.

### Q7. What are hardware bitmaps and when would you disable them?

A `HARDWARE` bitmap (API 26) keeps its pixels only in graphics memory. A normal bitmap has its pixels in native memory and gets uploaded to a GPU texture on first draw, so it exists twice; a hardware bitmap avoids the second copy and the upload, which saves memory and RenderThread time during scrolling.

They are immutable and CPU-unreadable. I disable them for any request whose pixels I read: Palette colour extraction, CPU blur, transformations that read pixels, or drawing into a software `Canvas`. In Coil that is `allowHardware(false)` on the request, in Glide `disallowHardwareConfig()`.

### Q8. Which image formats would you serve, and who decides?

Photos as WebP or AVIF, with JPEG as the fallback; graphics with transparency as WebP; icons as vector drawables; animations as animated WebP or short video rather than GIF. AVIF decodes on the platform from Android 12 (API 31), so older devices need WebP or JPEG.

The decision belongs mostly to the image CDN: it reads the `Accept` header and the requested width and returns the best format and size for that device. The client's responsibilities are to request the size it displays (width in the URL), to cache sensibly, and not to bundle large raster assets in the APK when they could be fetched or replaced by vectors.

### Q9. A list of images janks while scrolling. How do you diagnose and fix it?

Measure first: a Perfetto or system trace while flinging shows whether frames miss because of decode on the main thread, bitmap uploads on the RenderThread, layout passes, or GC. The Layout Inspector shows recomposition counts for Compose.

Typical fixes in order of impact: give images a bounded size so decodes are small; make sure the loader is shared and the memory cache hits on scroll back; use hardware bitmaps; avoid crossfade on fast scroll (Coil skips it on memory hits); prefetch a few rows ahead at the exact cell size; give rows stable keys and a `contentType` so Compose reuses compositions; and in `RecyclerView`, clear requests in `onViewRecycled` and check that the image views are not being re-inflated.

### Q10. How does an image library avoid showing the wrong image in a recycled row?

Each target holds its current request. Loading into the same `ImageView` (Glide `into`, Coil `load`) cancels the previous request for that view before starting the new one, and the library checks on completion that the result still belongs to the current request. In Compose, the request is tied to the composable's position and key; when the key changes or the item leaves composition, the old request is cancelled.

The remaining bug is a row that legitimately has no image: if you skip the load call, the old bitmap stays. You must clear the target (or set a placeholder) for that branch.

### Q11. How would you implement image prefetching for a feed?

Track the last visible index (`snapshotFlow` on `LazyListState.layoutInfo` in Compose, a scroll listener in `RecyclerView`) and enqueue requests for the next few items at exactly the size the cells will request. Requests are fire and forget, sent once per item: Glide joins identical in-flight loads, while Coil does so only if you opt in to `DeDupeConcurrentRequestStrategy` (3.4+, experimental). The results land in the memory and disk caches. Glide has `RecyclerViewPreloader` which does this given a size provider.

Trade-offs: prefetching too far ahead wastes bandwidth and evicts images the user will scroll back to; on metered or slow connections it competes with visible images. I tie the distance to the fling velocity or keep it small (a screen's worth), and skip it on a metered connection with Data Saver on.

### Q12. How do placeholders and progressive loading improve perceived performance?

Reserve the final size so nothing jumps, then show something cheap immediately: a dominant colour from the API, a BlurHash or ThumbHash preview decoded on the client, or a low-resolution thumbnail that is probably already in the memory cache from the list screen. When the full image arrives, crossfade it in.

On the list-to-detail path, using the list thumbnail as the detail placeholder (Coil's `placeholderMemoryCacheKey`) makes the transition look instant, and pairs well with a shared element transition.

### Q13. Where does an ExoPlayer live, and when do you create and release it?

For in-screen video, the player belongs to the screen's lifecycle: create in `onStart`, release in `onStop` on API 24+, because the activity can be visible but paused in multi-window. In Compose, create it in `remember` and release it in a `DisposableEffect`, and pause it with `LifecycleStartEffect`. Keeping it in a ViewModel to survive rotation is tempting but holds codecs and a surface reference across the change; I usually release and restore position instead, unless seamless rotation is a product requirement.

For audio or anything that continues in the background, the player lives in a `MediaSessionService`, and the UI connects with a `MediaController`. The service owns the session and releases both in `onDestroy`.

> [!SENIOR]
> Explain why the controller pattern scales: the UI code talks to a `Player` interface whether it is the real `ExoPlayer` or a `MediaController`, so moving playback from the screen into a service (for background audio or casting) does not rewrite the UI. It also makes the UI testable with a fake `Player`.

### Q14. What is a MediaSession and why do you need one?

A `MediaSession` publishes your player to the rest of the system. Through it, the media notification, lock screen, Bluetooth headset buttons, Android Auto, Wear OS and the Assistant can read metadata and send play, pause and skip commands. Without it, those integrations do not work and the app looks broken outside its own UI.

In Media3 a session wraps a `Player` directly; there is no separate state to keep in sync as there was with `MediaSessionCompat`. `MediaSessionService` hosts the session, runs the `mediaPlayback` foreground service and posts the notification. Controllers connect with a `SessionToken`, and the session can accept or reject them in its callback, which is where you check the caller's package if needed.

### Q15. What changed for background audio on Android 17?

On Android 17, background playback, audio focus requests and volume changes are only honoured when the app has a visible activity or a foreground service that is not `shortService`. Apps targeting API 37 additionally need a foreground service with while-in-use capability, which in practice means starting the `mediaPlayback` service while the app is in the foreground, typically from the user's play tap.

The failures are silent: audio is muted, `requestAudioFocus` returns `AUDIOFOCUS_REQUEST_FAILED`, volume calls are ignored. Apps that use Media3's `MediaSessionService` are mostly unaffected because it manages the service lifecycle. The guidance is to keep the service running through short interruptions (buffering, transient focus loss, under 10 minutes) and stop it, ending the session, when playback finishes or focus is lost permanently. You can test with `adb shell cmd audio set-enable-hardening throw`.

### Q16. How do you make a short-video feed start playing instantly?

Three things. First, do not create a player per item: keep one player (or a pool of two or three for overlap during swipe animations) and attach it to whichever item is centred. Second, preload with `DefaultPreloadManager`: add every item with its index, update the current index as the user scrolls, and return a preload status per distance (a few seconds of media for the next item, tracks selected for the one after, the source prepared for items further away, nothing beyond). When an item becomes current, take its preloaded `MediaSource` and play. Third, serve short adaptive streams with a low starting bitrate, and cache segments with `SimpleCache` so scrolling back is free.

Also prefetch the poster frames with the image loader so the user never sees a black rectangle before the first video frame renders.

### Q17. How would you design the image layer of a large app for testability and future change?

Define a small interface in a core module, for example `ImageLoader.load(model, target, options)` for Views and a `RemoteImage` composable for Compose, and implement it with Coil or Glide in one module. Features depend only on the interface. The implementation is provided by dependency injection, so tests can swap in a fake that renders a fixed colour synchronously, which makes screenshot tests deterministic.

Centralise policy there: the shared OkHttp client, CDN URL building with width parameters, cache sizes, `onTrimMemory` handling, logging of slow or failed loads, and the rule for when hardware bitmaps are disabled.

> [!SENIOR]
> The payoff is organisational: when the CDN changes its URL scheme, or the team migrates from Glide to Coil as screens move to Compose, the change happens in one module and is invisible to forty feature teams. Measure it too: log decode time and byte size per request in debug builds so oversized images are caught in review, not in production.

### Q18. Your app's crash and ANR rates are fine, but Play vitals and user reports show it being killed in the background often. Images are a suspect. What do you do?

Pull `ApplicationExitInfo` reasons for recent exits to confirm low-memory or memory-limiter kills rather than crashes. Then take a heap dump on the heaviest screens and look at bitmap retained sizes, and check the native heap in the profiler: bitmaps over a few megabytes in list screens mean missing size constraints.

Fixes: bound image sizes, enable hardware bitmaps, lower the memory cache percentage if it is oversized for the device class, trim caches in `onTrimMemory(TRIM_MEMORY_UI_HIDDEN)` and above, and make sure there is one `ImageLoader`. Track PSS for key screens in a macrobenchmark so the regression cannot come back unnoticed.

## Problem solving

### Problem 1: Compute the sample size and memory saving

A gallery cell is 120 x 120 dp on a device with density 2.75 (`xxhdpi` is 3.0, this is a 440 dpi device). The source photo is 4032 x 3024. Write a function that returns the `inSampleSize` to use with `BitmapFactory`, and compute the memory of the decoded bitmap before and after, in `ARGB_8888`.

#### Solution

The target in pixels is `120 x 2.75 = 330` px on each side. We want the largest power of two that keeps both dimensions at least 330 px, so a centre crop still has enough pixels.

```kotlin
fun calculateInSampleSize(srcWidth: Int, srcHeight: Int, reqWidth: Int, reqHeight: Int): Int {
    var sample = 1
    // Keep halving while the next halving still covers the requested size
    while (srcWidth / (sample * 2) >= reqWidth && srcHeight / (sample * 2) >= reqHeight) {
        sample *= 2
    }
    return sample
}

fun main() {
    val reqPx = (120 * 2.75f).toInt()                          // 330
    val sample = calculateInSampleSize(4032, 3024, reqPx, reqPx)
    val before = 4032L * 3024 * 4
    val decodedW = 4032 / sample
    val decodedH = 3024 / sample
    val after = decodedW.toLong() * decodedH * 4
    println("sample=$sample decoded=${decodedW}x$decodedH before=$before after=$after")
}
```

Walking it through: 4032/2 = 2016 and 3024/2 = 1512 (both at least 330), /4 gives 1008 x 756, /8 gives 504 x 378, /16 would give 252 x 189 which is too small. So `inSampleSize = 8` and the decoded bitmap is 504 x 378.

- Before: 4032 x 3024 x 4 = 48,771,072 bytes, about 46.5 MiB.
- After: 504 x 378 x 4 = 762,048 bytes, about 0.73 MiB.

That is 64 times less memory (8 squared). A final scale to exactly 330 x 330 after a centre crop would cut it to 435,600 bytes, which is what `ImageDecoder.setTargetSize` or a library achieves directly. The loop is O(log n) in the ratio between source and target. A grid of 30 such cells costs about 22 MB with sampling and well over 1 GB without, which the device cannot provide.

### Problem 2: A minimal in-memory bitmap cache keyed by size

Implement a thread-safe memory cache for decoded bitmaps where the key includes the URL and the target size, the budget is in bytes, and the cache trims itself on memory pressure. Explain why it does not use `SoftReference`.

#### Solution

```kotlin
import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.graphics.Bitmap
import android.util.LruCache

data class BitmapKey(val url: String, val widthPx: Int, val heightPx: Int)

class SizedBitmapCache(maxBytes: Int) : ComponentCallbacks2 {

    // LruCache is internally synchronised; sizeOf makes the budget byte-based
    private val lru = object : LruCache<BitmapKey, Bitmap>(maxBytes) {
        override fun sizeOf(key: BitmapKey, value: Bitmap): Int = value.allocationByteCount
    }

    fun get(key: BitmapKey): Bitmap? = lru.get(key)

    fun put(key: BitmapKey, bitmap: Bitmap) {
        // Never cache something larger than a quarter of the budget: it would evict everything
        if (bitmap.allocationByteCount <= lru.maxSize() / 4) lru.put(key, bitmap)
    }

    /** Best effort reuse: any cached entry for the URL at least as large as requested. */
    fun getAtLeast(url: String, widthPx: Int, heightPx: Int): Bitmap? =
        lru.snapshot().entries
            .filter { (k, _) -> k.url == url && k.widthPx >= widthPx && k.heightPx >= heightPx }
            .minByOrNull { (k, _) -> k.widthPx.toLong() * k.heightPx }
            ?.value

    override fun onTrimMemory(level: Int) {
        when {
            level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND -> lru.evictAll()
            level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> lru.trimToSize(lru.maxSize() / 2)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) = Unit
    @Deprecated("Deprecated in Java")
    override fun onLowMemory() = lru.evictAll()
}

// Wiring: size from the memory class, register for trim callbacks
// val memoryClassMb = activityManager.memoryClass
// val cache = SizedBitmapCache(maxBytes = memoryClassMb * 1024 * 1024 / 5)
// context.registerComponentCallbacks(cache)
```

`get` and `put` are O(1). `getAtLeast` is O(n) over the snapshot, acceptable for a fallback lookup on a few hundred entries; a production cache would keep a secondary index from URL to keys.

Why not `SoftReference`: ART clears soft references aggressively, so a soft-reference cache behaves like an almost empty cache, and since bitmaps keep pixels in native memory the Java heap barely notices their size. An explicit LRU with a byte budget and trim callbacks gives predictable behaviour. One more detail: `Bitmap.recycle()` on eviction is unnecessary on API 26+ and dangerous if a view still draws the bitmap, which is why Glide uses reference counting for active resources.

### Problem 3: Single-player short-video feed

Design the playback layer of a vertical short-video feed (one video per page in a `VerticalPager`). Requirements: the centred video plays within a few hundred milliseconds, offscreen videos never make sound, memory stays bounded however far the user scrolls, and playback pauses when the app goes to the background.

#### Solution

Design:

- One `DefaultPreloadManager` and one `ExoPlayer`, both built from the same `DefaultPreloadManager.Builder`, owned by a screen-scoped holder created in `remember` and released in `onDispose` (manager first, then player).
- Every page's `MediaItem` is added to the manager with its index as the ranking key. A `TargetPreloadStatusControl` loads a few seconds for the next page, less for the previous, prepares sources within a small window and ignores the rest, so memory is bounded by the window, not by the feed length.
- When the settled page changes, the holder updates the current index, invalidates the manager, takes the preloaded source for the new item and plays it on the single player. Only the current page renders a `PlayerSurface`; others show their poster image, which the image loader prefetched.

```kotlin
import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.preload.DefaultPreloadManager
import androidx.media3.exoplayer.source.preload.DefaultPreloadManager.PreloadStatus
import androidx.media3.exoplayer.source.preload.TargetPreloadStatusControl
import kotlin.math.abs

// The preload API is marked @UnstableApi, so lint requires the opt-in
@OptIn(UnstableApi::class)
class FeedPreloadControl : TargetPreloadStatusControl<Int, PreloadStatus> {
    @Volatile var currentIndex: Int = C.INDEX_UNSET

    override fun getTargetPreloadStatus(rankingData: Int): PreloadStatus {
        val distance = rankingData - currentIndex
        return when {
            distance == 1 -> PreloadStatus.specifiedRangeLoaded(5_000L)  // next page: 5 s of media
            distance == -1 -> PreloadStatus.specifiedRangeLoaded(2_000L) // previous page
            distance == 2 -> PreloadStatus.PRELOAD_STATUS_TRACKS_SELECTED
            abs(distance) <= 4 -> PreloadStatus.PRELOAD_STATUS_SOURCE_PREPARED
            else -> PreloadStatus.PRELOAD_STATUS_NOT_PRELOADED            // outside the window
        }
    }
}

@OptIn(UnstableApi::class)
class FeedPlayback(context: Context) {
    private val control = FeedPreloadControl()
    private val builder = DefaultPreloadManager.Builder(context, control)
    private val preloadManager = builder.build()
    val player: ExoPlayer = builder.buildExoPlayer().apply {
        repeatMode = Player.REPEAT_MODE_ONE
        volume = 0f                     // muted until the user turns sound on
    }
    private var items: List<MediaItem> = emptyList()

    fun setItems(newItems: List<MediaItem>) {
        // Simplified: the feed only appends; indices of existing items never change
        for (index in items.size until newItems.size) preloadManager.add(newItems[index], index)
        items = newItems
        preloadManager.invalidate()
    }

    fun onPageSettled(index: Int) {
        val item = items.getOrNull(index) ?: return
        control.currentIndex = index
        preloadManager.setCurrentPlayingIndex(index)
        preloadManager.invalidate()                   // re-rank around the new position

        val source = preloadManager.getMediaSource(item)
        if (source != null) player.setMediaSource(source) else player.setMediaItem(item)
        player.prepare()
        player.play()
    }

    fun onStop() = player.pause()           // app to background or screen hidden
    fun onStart() = player.play()

    fun release() {
        preloadManager.release()            // release the manager before the player
        player.release()
    }
}
```

In the composable: `val playback = remember { FeedPlayback(context) }`, `DisposableEffect(Unit) { onDispose { playback.release() } }`, a `LaunchedEffect(pagerState)` collecting `snapshotFlow { pagerState.settledPage }` into `onPageSettled`, and `LifecycleStartEffect` calling `onStart` and `onStop`. The current page renders `PlayerSurface(playback.player)`.

Trade-offs: a single player means a brief black frame while the surface moves to the new page; showing the poster until the first frame renders (listen for `onRenderedFirstFrame`) hides it. Some apps use two players alternately so the next video is fully prepared on its own decoder, at the cost of two decoders. Preload depth is a bandwidth versus start time trade-off that should be tuned from metrics (time to first frame, rebuffer rate, data used per session), and reduced on metered networks. Because the feed is in-screen and muted by default, it needs no `MediaSessionService`; if the product adds background audio, the player moves into one.

## Recap

- Pipeline: memory cache (decoded, looked up by data, transformations and size), then disk cache (encoded bytes), then network, then decode at target size, then transform. Requests are cancellable and lifecycle-bound.
- Bitmap memory is `width x height x bytesPerPixel`: about 7.9 MiB for 1080 x 1920 and about 46 MiB for a 12 MP photo in `ARGB_8888`. File size is irrelevant.
- Decode at display size: `inSampleSize` (powers of two), `ImageDecoder.setTargetSize` on API 28+, `BitmapRegionDecoder` for huge images. Give Compose images bounded constraints.
- Coil 3: coroutines, Compose-first, KMP, one shared `ImageLoader`, network via `coil-network-okhttp` or `coil-network-ktor3`, memory cache 20% of available memory by default. Glide: mature caches, bitmap pool, `RequestManager` lifecycle binding, RecyclerView preloader.
- Hardware bitmaps save memory and upload time but are immutable and CPU-unreadable; disable them per request when you read pixels.
- Formats: WebP and AVIF (API 31+) for photos, vectors for icons, animated WebP or video instead of GIF; the CDN negotiates format and size.
- Lists: stable keys, exact sizes, clear recycled targets, prefetch a few rows at the exact cell size.
- Media3: `ExoPlayer` on one application thread, released on `onStop`; `MediaSession` exposes it to the system; `MediaSessionService` and `MediaController` for background playback.
- Android 17 silences background audio without a qualifying foreground service (with while-in-use capability for apps targeting API 37); `MediaSessionService` handles it.
- Feeds: one player or a small pool plus `DefaultPreloadManager` built from the same builder, never a player per item.
