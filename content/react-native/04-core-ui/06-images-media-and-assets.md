---
title: Images, Media and Assets
summary: How static and remote images load, density variants and the asset pipeline, decoding memory, caching in the core Image versus expo-image, placeholders and prefetching, image sizing for lists and CDNs, SVG, fonts as assets, video with expo-video and react-native-video, camera with VisionCamera and expo-camera, and picking and uploading photos.
level: advanced
tags: [react-native, images, expo-image, caching, assets, svg, fonts, video, camera, memory]
checked: 2026-12-23
---

## Overview

Images are the biggest source of memory pressure, jank and data usage in most mobile apps, and React Native is no exception. A feed of 4,000-pixel product photos decoded at full size will crash a mid-range Android phone long before the JavaScript heap becomes a problem. Interviewers know this, so image questions go quickly from "how do you show an image" to "why does this list use 1 GB of memory", "how does caching work and where does it live", "how do you avoid layout shift and flicker in a recycled list", and "how would you design the media pipeline for a social app".

React Native's core `Image` component covers the basics, with platform loaders underneath (React Native's own loader on iOS, Fresco on Android). Most production apps now use **expo-image**, which wraps the mature native libraries SDWebImage (iOS) and Glide (Android) and gives you control over caching, placeholders, transitions, formats and downscaling. Around images sit the other media concerns: the asset pipeline for bundled images and fonts, SVG, video, the camera, and picking and uploading photos.

This topic covers all of those. The core `Image` basics also appear in the Core Components topic, list performance in the Lists topic, and memory profiling in the Startup Time, Bundle Size and Memory topic.

> [!NOTE]
> **Coming from Flutter or iOS:** expo-image is to React Native what Kingfisher or SDWebImage is to UIKit, Coil is to Compose, or `cached_network_image` is to Flutter: a memory cache, a disk cache, request deduplication, downsampling and placeholders, wrapped behind one component. The core `Image` is closer to SwiftUI's `AsyncImage` or Flutter's `Image.network`: fine for a few images, limited for a feed.

## How it works under the hood

### Three kinds of image source

```tsx
// 1. Static asset, resolved by Metro at build time.
<Image source={require('./assets/logo.png')} />

// 2. Remote image: you must give it a size.
<Image source={{ uri: 'https://cdn.example.com/p/42.jpg' }} style={{ width: 120, height: 120 }} />

// 3. Local file or data URI (camera output, downloaded file).
<Image source={{ uri: 'file:///.../photo.jpg' }} style={{ width: 120, height: 120 }} />
```

**Static assets** go through Metro's asset system. `require('./logo.png')` must be a literal string because Metro resolves it at build time; `require('./icons/' + name + '.png')` fails. Metro registers the asset with its dimensions, so static images get their size automatically. If you provide `logo@2x.png` and `logo@3x.png` next to `logo.png`, Metro records all variants and the app picks the smallest one that is at least the device's pixel ratio, falling back to the largest available.

**Remote images** are fetched at runtime. Their size is unknown until the image downloads, so you must give them a width and height (or a width and an `aspectRatio`), otherwise they render at zero size. That is deliberate: sizing from the downloaded image would make the layout jump.

### The asset pipeline from require to the app binary

```mermaid
flowchart LR
  A["require of logo.png"] --> B["Metro asset registry: name, hash, sizes, scales"]
  B --> C{"Build type"}
  C -->|"Development"| D["Served by the Metro dev server over HTTP"]
  C -->|"iOS release"| E["Copied into the app bundle"]
  C -->|"Android release"| F["Copied into res drawable folders by density"]
  C -->|"OTA update"| G["Uploaded with the update and downloaded by the app"]
```

In release builds, iOS assets are copied into the app bundle, and Android assets go into `res/drawable-mdpi` (1x), `drawable-hdpi` (1.5x), `drawable-xhdpi` (2x), `drawable-xxhdpi` (3x) and `drawable-xxxhdpi` (4x), so Android's resource system picks the density. With over-the-air updates (EAS Update, covered in the OTA Updates and Release Strategy topic), new or changed assets are uploaded with the update and fetched by the app, which matters for update size: a new 2 MB background image in an OTA update is downloaded by every user.

Every bundled asset increases app size. Large illustrations and onboarding videos are often better served from a CDN and cached on first use.

### Decoding: the memory cost nobody sees

The downloaded file is compressed (JPEG, WebP, AVIF). To display it, the platform **decodes** it into a bitmap, typically 4 bytes per pixel:

| Image | Decoded size |
| --- | --- |
| 100 x 100 avatar | 40 KB |
| 1080 x 1080 feed photo | about 4.7 MB |
| 4032 x 3024 phone camera photo | about 48.8 MB |

The file might be 300 KB, but a 12-megapixel photo costs nearly 49 MB once decoded, no matter how small the view is, **unless it is downsampled** during decoding to roughly the displayed pixel size. Ten such photos on screen and the app is at half a gigabyte, triggering memory warnings on iOS and out-of-memory kills on Android. This is why image libraries downsample, and why serving the right size from the server matters more than any client trick.

Decoding also costs CPU. Libraries decode on background threads, so the main thread only uploads the bitmap to the GPU, but very large images still show up as dropped frames when they appear.

### Caching layers

```mermaid
flowchart TD
  A["Image requested"] --> B{"Memory cache hit?"}
  B -->|"Yes"| H["Display decoded bitmap immediately"]
  B -->|"No"| C{"Disk cache hit?"}
  C -->|"Yes"| E["Decode on a background thread"]
  C -->|"No"| D["Network request, deduplicated"]
  D --> F["Store encoded bytes in disk cache"]
  F --> E
  E --> G["Store decoded bitmap in memory cache"]
  G --> H
```

- **Memory cache**: decoded bitmaps, instant to display, evicted under memory pressure.
- **Disk cache**: encoded bytes, survives app restarts, needs decoding.
- **HTTP cache**: response caching by headers (`Cache-Control`, `ETag`), used by the core `Image` on iOS.

### The core Image component

The core `Image` uses React Native's own image loader on iOS (with HTTP caching through `NSURLCache` and an in-memory cache of decoded images) and **Fresco** on Android (with its own memory and disk caches). It supports `resizeMode` (`cover`, `contain`, `stretch`, `repeat`, `center`), `blurRadius`, `tintColor`, `defaultSource`, load events, web-aligned props (`src`, `srcSet`, `alt`, `crossOrigin`, `referrerPolicy`) and static helpers: `Image.prefetch(url)`, `Image.getSize(uri)` (a promise), `Image.queryCache(urls)`.

Its limitations are why teams move away from it for feeds:

- Caching is controlled by HTTP headers and platform defaults, with a coarse per-request `cache` option on the source (iOS, and Android in recent versions). You cannot set cache keys, sizes, or explicitly clear caches across platforms.
- No placeholders beyond a static `defaultSource` (ignored in Android debug builds), no blurhash, no crossfade on iOS.
- Format support differs: animated GIF and WebP on Android need extra Fresco modules in custom native builds; AVIF is not officially supported.
- Downsampling control is Android-only (`resizeMethod`, `resizeMultiplier`).
- `ImageBackground` is deprecated since 0.87; use a `View` with an absolutely positioned `Image` instead.

### expo-image

expo-image wraps **SDWebImage** on iOS and **Glide** on Android, the standard libraries native teams use. It works in any React Native app (Expo modules are installable in bare projects) and is versioned with the Expo SDK (about `~58.0.x` for SDK 58). Key features:

| Feature | API |
| --- | --- |
| Cache control | `cachePolicy`: `'disk'` (default), `'memory-disk'`, `'memory'`, `'none'`; `Image.clearMemoryCache()`, `Image.clearDiskCache()` |
| Placeholders | `placeholder` with a blurhash, a thumbhash, or another image; `placeholderContentFit` |
| Transitions | `transition={200}` or `{ duration, effect, timing }` crossfades when the image loads |
| Fit | `contentFit` (`cover` default, `contain`, `fill`, `none`, `scale-down`) and `contentPosition`, like CSS `object-fit` |
| Downsampling | `allowDownscaling` (default `true`) decodes to the view's size |
| Lists | `recyclingKey` resets a recycled view so it never flashes the previous row's image |
| Priority | `priority`: `'low'`, `'normal'`, `'high'` |
| Prefetch | `Image.prefetch(urls, cachePolicy)`, `Image.loadAsync(source, { maxWidth })` |
| Hooks | `useImage(source, { maxWidth, maxHeight })` returns an `ImageRef` you can pass to `<Image source={ref} />` |
| Formats | WebP, PNG and APNG, AVIF, JPEG, GIF, SVG, ICO, HEIC (not on web), animated images with `autoplay` |
| Sources | Arrays of sources chosen by view size and screen scale; SF Symbols with an `sf:` URI on iOS |

**Blurhash** and **thumbhash** are short strings (around 20 to 30 characters) computed on the server that decode to a blurry preview. The API returns them with the image URL, so the placeholder appears instantly with the right colours and shape, and the real image crossfades in. Thumbhash also encodes the aspect ratio and alpha.

`react-native-fast-image` was the popular alternative for years, but it has not been actively maintained; community forks exist, and for new code expo-image is the default recommendation.

### SVG

The core `Image` does not render SVG reliably. Options:

- **react-native-svg** implements SVG elements (`Svg`, `Path`, `Circle`, `G`, gradients) as native views. With **react-native-svg-transformer** in Metro's config you can `import Logo from './logo.svg'` and render `<Logo width={24} height={24} color={theme.text} />`. Best for icons and illustrations that need theming or animation.
- **expo-image** can display `.svg` files as images (no per-element control; some path commands have rendering limitations on iOS).
- **React Native Skia** for heavy vector drawing, charts and effects, covered in the Gesture Handler and Interactive UI topic.
- **Icon fonts or SF Symbols** (expo-symbols, or expo-image's `sf:` source on iOS) for icon sets.

Large SVGs with many paths are expensive as react-native-svg trees (each element is a view). For complex illustrations, rasterise to WebP at build time or use Skia.

### Fonts as assets

Fonts must be registered with the native platform before `fontFamily` works. Two approaches:

- **Embed at build time** (recommended): Expo's `expo-font` config plugin lists font files in app config and adds them to the native project during prebuild, so they are available at launch with no loading step. In bare apps, list the folder under `assets` in `react-native.config.js` and run `npx react-native-asset`, which copies fonts into the iOS bundle (with `UIAppFonts` in Info.plist) and Android's `assets/fonts`.
- **Load at runtime**: `useFonts` or `Font.loadAsync` from expo-font. Text renders with a fallback until loading finishes, so you keep the splash screen visible until fonts are ready. Useful for fonts delivered over the air or chosen dynamically.

Platform naming rules (PostScript names on iOS, file names on Android, weights on Android) are covered in the Platform-Specific Code and Responsive Design topic.

### Video

- **expo-video**: `useVideoPlayer(source, setup)` creates a player whose lifecycle is tied to the component, and `<VideoView player={player} />` renders it with native controls, `contentFit`, fullscreen and Picture in Picture (with the config plugin). It supports HLS, background playback via the config plugin, and an opt-in disk cache (`useCaching: true` on the source, not for HLS on iOS or DRM content). The older expo-av package has been superseded by expo-video and expo-audio.
- **react-native-video**: v6 is the long-standing stable release with DRM, ads and many options. v7, rebuilt on Nitro Modules with a similar `useVideoPlayer` and `VideoView` API, requires React Native 0.84+ and was still a pre-release in December 2026.

Both use AVPlayer on iOS and Media3 ExoPlayer on Android. In feeds, the key constraints are the number of players alive at once (each holds decoders and buffers), autoplay only for the most visible item, and releasing players for off-screen items. That design is in the Design a Video Streaming App case study.

### Camera

- **expo-camera**: a `CameraView` with photo and video capture and barcode scanning. Simple and well-integrated with Expo; the right choice for "take a profile photo" or "scan a QR code".
- **react-native-vision-camera**: the high-performance option. **VisionCamera v5** (April 2026) is a rewrite on Nitro Modules: a constraints API replaces the old formats API, outputs (`usePhotoOutput`, `useVideoOutput`, `useFrameOutput`) are created up front and attached to the camera, photos can be captured in memory, and frame processors run as worklets through `react-native-worklets`, so you can run ML models on every frame without touching the JS thread. Barcode scanning moved to a separate package.

### Picking and uploading photos

`expo-image-picker` opens the system picker. On iOS it uses the PHPicker interface, which needs no photo library permission because the user chooses the images. On Android 13+, recent versions use the system photo picker, which also needs no permission. This matters for store review: **Google Play's photo and video permissions policy** restricts `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO` to apps whose core purpose needs broad library access; everyone else must use the picker.

Before uploading, process the image on the device: resize to the maximum size the backend needs, re-encode (JPEG or WebP at 0.7 to 0.85 quality), normalise EXIF orientation, and strip location metadata unless the feature needs it. `expo-image-manipulator` does this with a chainable API (`ImageManipulator.manipulate(uri).resize(...)`, then `renderAsync()` and `saveAsync({ compress, format })`); the older `manipulateAsync` is deprecated. Uploading a 4 MB original over a mobile network when the server stores 1,600-pixel versions wastes time, battery and data.

> [!SENIOR]
> The best image optimisation happens on the server. A senior design has an image service or CDN that resizes, crops and re-encodes on request (`?w=360&fmt=avif`), returns a blurhash or thumbhash with each image record, and uses immutable, content-hashed URLs so caches never need invalidation. The client then asks for `layoutSize x pixelRatio` pixels, shows the hash instantly, and caches aggressively. Without that, no client library can save a feed of full-resolution uploads.

## Code examples

### A remote image component with sizing, placeholder and CDN resizing

```tsx
// RemoteImage.tsx: the only way feature code renders network images.
import { Image, type ImageContentFit } from 'expo-image';
import { PixelRatio, type StyleProp, type ImageStyle } from 'react-native';

type RemoteImageProps = {
  url: string;
  width: number;            // layout width in points
  aspectRatio: number;      // from the API, so layout never jumps
  blurhash?: string;        // from the API, shown instantly
  alt: string;
  contentFit?: ImageContentFit;
  priority?: 'low' | 'normal' | 'high';
  recyclingKey?: string;    // pass in recycled lists
  style?: StyleProp<ImageStyle>;
};

// Ask the image CDN for about the pixels this view needs. Exported so that
// prefetching asks for exactly the same URL.
export function sizedUrl(url: string, widthPoints: number) {
  const px = PixelRatio.getPixelSizeForLayoutSize(widthPoints);
  // Round up to a few buckets so different screens share cache entries.
  const bucket = [160, 320, 480, 720, 1080, 1440, 2160].find((b) => b >= px) ?? 2160;
  const u = new URL(url);
  u.searchParams.set('w', String(bucket));
  u.searchParams.set('fmt', 'avif');
  return u.toString();
}

export function RemoteImage({
  url,
  width,
  aspectRatio,
  blurhash,
  alt,
  contentFit = 'cover',
  priority = 'normal',
  recyclingKey,
  style,
}: RemoteImageProps) {
  return (
    <Image
      source={{ uri: sizedUrl(url, width) }}
      placeholder={blurhash ? { blurhash } : undefined}
      contentFit={contentFit}
      transition={{ duration: 180, effect: 'cross-dissolve' }}
      cachePolicy="memory-disk"
      priority={priority}
      recyclingKey={recyclingKey}
      accessibilityLabel={alt}
      style={[{ width, aspectRatio }, style]}
    />
  );
}
```

Bucketing the requested width trades a few extra pixels for many more cache hits across devices and layouts, and keeps the CDN's cache small.

### Images in a recycled list

```tsx
import { FlashList } from '@shopify/flash-list';
import { useEffect } from 'react';
import { Image } from 'expo-image';
import { useWindowDimensions } from 'react-native';
import { RemoteImage, sizedUrl } from './RemoteImage';

type Post = { id: string; imageUrl: string; ratio: number; blurhash: string; caption: string };

export function Feed({ posts, nextPage }: { posts: Post[]; nextPage: Post[] }) {
  const { width } = useWindowDimensions();

  // Warm the disk cache for the next page while the user reads this one.
  useEffect(() => {
    if (nextPage.length) {
      Image.prefetch(nextPage.map((p) => sizedUrl(p.imageUrl, width)), 'disk').catch(() => {});
    }
  }, [nextPage, width]);

  return (
    <FlashList
      data={posts}
      keyExtractor={(p) => p.id}
      renderItem={({ item }) => (
        <RemoteImage
          url={item.imageUrl}
          width={width}
          aspectRatio={item.ratio}
          blurhash={item.blurhash}
          alt={item.caption}
          // Recycled cells: reset immediately, never show the old image.
          recyclingKey={item.id}
        />
      )}
    />
  );
}
```

The prefetch URLs go through the same `sizedUrl` function as the rendered images; with the plain `imageUrl` the prefetch would warm a different cache entry. The Lists topic covers FlashList itself.

### Core Image: a remote image whose ratio is unknown

```tsx
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';

// Only when the API cannot provide dimensions: measure, then render.
export function UnknownRatioImage({ uri, width }: { uri: string; width: number }) {
  const [ratio, setRatio] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    Image.getSize(uri) // returns a promise in current React Native versions
      .then(({ width: w, height: h }) => {
        if (!cancelled) setRatio(w / h);
      })
      .catch(() => {
        if (!cancelled) setRatio(1); // fall back to a square
      });
    return () => {
      cancelled = true; // ignore late results after unmount or uri change
    };
  }, [uri]);

  if (ratio === null) {
    return (
      <View style={{ width, aspectRatio: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator />
      </View>
    );
  }

  return <Image source={{ uri }} style={{ width, aspectRatio: ratio }} resizeMode="cover" />;
}
```

`getSize` downloads the image (and caches it) before you know the size, so this costs a round trip and a layout change. It is a fallback; the better fix is adding `width` and `height` to the API response.

### SVG icons as themed components

```javascript
// metro.config.js: let Metro treat .svg files as React components.
const { getDefaultConfig } = require('expo/metro-config'); // or @react-native/metro-config

const config = getDefaultConfig(__dirname);
// In a bare app the path is 'react-native-svg-transformer/react-native'.
config.transformer.babelTransformerPath = require.resolve('react-native-svg-transformer/expo');
config.resolver.assetExts = config.resolver.assetExts.filter((ext) => ext !== 'svg');
config.resolver.sourceExts = [...config.resolver.sourceExts, 'svg'];

module.exports = config;
```

```tsx
// declarations.d.ts: give TypeScript a type for .svg imports.
declare module '*.svg' {
  import type { FC } from 'react';
  import type { SvgProps } from 'react-native-svg';
  const content: FC<SvgProps>;
  export default content;
}
```

```tsx
// Icon.tsx: SVGs drawn with currentColor take the theme's text colour.
import SearchIcon from './icons/search.svg';
import { useTheme } from './theme';

export function SearchButtonIcon() {
  const { colors } = useTheme();
  return <SearchIcon width={24} height={24} color={colors.text} />;
}
```

### Fonts embedded at build time with Expo

```json
{
  "expo": {
    "plugins": [
      [
        "expo-font",
        {
          "fonts": [
            "./assets/fonts/Inter-Regular.ttf",
            "./assets/fonts/Inter-SemiBold.ttf",
            "./assets/fonts/Inter-Bold.ttf"
          ]
        }
      ]
    ]
  }
}
```

```tsx
// typography.ts: weights are separate families, so Android picks the right file.
import type { TextStyle } from 'react-native';

export const typography = {
  body: { fontFamily: 'Inter-Regular', fontSize: 16, lineHeight: 22 },
  label: { fontFamily: 'Inter-SemiBold', fontSize: 14, lineHeight: 20 },
  title: { fontFamily: 'Inter-Bold', fontSize: 24, lineHeight: 30 },
} satisfies Record<string, TextStyle>;
```

### Video in a feed cell with expo-video

```tsx
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';

type Props = { uri: string; isActive: boolean; width: number };

export function FeedVideo({ uri, isActive, width }: Props) {
  // The player is created once per cell and released on unmount.
  const player = useVideoPlayer({ uri, useCaching: true }, (p) => {
    p.loop = true;
    p.muted = true;           // autoplaying feed videos start muted
  });

  // Only the most visible cell plays; the rest pause to save decoders and battery.
  useEffect(() => {
    if (isActive) player.play();
    else player.pause();
  }, [isActive, player]);

  return (
    <VideoView
      player={player}
      nativeControls={false}
      contentFit="cover"
      style={[styles.video, { width, height: (width * 16) / 9 }]}
    />
  );
}

const styles = StyleSheet.create({ video: { backgroundColor: 'black' } });
```

`isActive` comes from the list's viewability callbacks. A production feed also limits how many cells keep a player at all, because each player holds native decoder resources even while paused.

### Pick, resize and upload a photo

```tsx
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { File } from 'expo-file-system';

export async function pickAndPrepareAvatar(): Promise<{ uri: string; width: number; height: number } | null> {
  // System picker: no photo library permission needed on iOS or Android 13+.
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1], // Android only: on iOS a photo that isn't zoomed in keeps its shape
    quality: 1, // keep full quality here; we re-encode once below
    exif: false,
  });
  if (result.canceled) return null;

  const asset = result.assets[0];
  // Downsample while decoding, resize to what the server stores, re-encode.
  const context = ImageManipulator.manipulate(asset.uri, { maxWidth: 2048, maxHeight: 2048 });
  context.resize({ width: 512 });
  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({ compress: 0.8, format: SaveFormat.JPEG });
  // Re-encoding drops the original EXIF metadata, including GPS location.
  return { uri: saved.uri, width: saved.width, height: saved.height };
}

export async function uploadAvatar(fileUri: string, token: string, signal?: AbortSignal) {
  const form = new FormData();
  // Recent Expo SDKs replace the global fetch with expo/fetch, which takes a File here
  // and throws on React Native's { uri, name, type } descriptor. In a bare app without
  // Expo's fetch, append that descriptor instead; the native side streams it from disk.
  form.append('file', new File(fileUri));
  const res = await fetch('https://api.example.com/me/avatar', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    signal,
  });
  if (!res.ok) throw new Error(`Upload failed: ${res.status}`);
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Remote image with no size.** `<Image source={{ uri }} />` renders at zero by zero. React Native does not size network images from their content, to avoid layout jumps. Give a width and height, or a width and `aspectRatio` from the API.

> [!TRAP]
> **Dynamic `require`.** `require('./flags/' + code + '.png')` does not work: Metro resolves `require` at build time and needs a literal. Build a static map (`const flags = { fr: require('./flags/fr.png'), ... }`) or load the images remotely.

> [!WARNING]
> **Full-resolution images in a list.** A 12-megapixel photo decodes to about 49 MB regardless of the view size unless it is downsampled. A grid of camera-roll photos or unresized uploads will trigger memory warnings and out-of-memory kills on Android. Request sized images from the server and let expo-image downscale.

> [!TRAP]
> **Image flicker in recycled lists.** With FlashList, a cell is reused for a new item; the old image stays visible until the new one loads, so users briefly see the wrong photo. Set expo-image's `recyclingKey` to the item ID so the view resets immediately, and use a placeholder.

> [!TRAP]
> **"The core `Image` caches like a browser, so it is fine."** On iOS caching follows HTTP headers, and many image endpoints send `no-cache` or short lifetimes, so images re-download on every launch. On Android Fresco caches differently. There is no API to set keys or limits or to clear it. If caching behaviour matters, use expo-image with an explicit `cachePolicy`.

> [!WARNING]
> **Changing an image without changing its URL.** Disk caches key by URL. If the server overwrites `avatar.jpg`, clients keep showing the old one until eviction. Use immutable, content-hashed or versioned URLs (`avatar.jpg?v=17`) rather than trying to clear client caches.

> [!TRAP]
> **Requesting broad photo library permission to let users pick one image.** It is unnecessary (the system pickers need no permission), hurts conversion, and on Google Play can get the app rejected under the photo and video permissions policy. Request library access only when the core feature needs it, such as a gallery or backup app.

> [!WARNING]
> **Uploading originals.** Camera images are several megabytes, carry GPS coordinates in EXIF, and may have orientation only in metadata. Resize, re-encode and strip metadata on the device before upload.

## Interview questions

### Q1. Why must remote images have an explicit size, while static images do not?

Static images go through Metro's asset system at build time. Metro records each image's dimensions in the asset registry, so `require('./logo.png')` carries its width and height and the image can be laid out before it is decoded.

A remote image's size is unknown until it downloads. React Native could resize the view when it arrives, but that would make every layout jump as images load, which is a bad experience and expensive (a relayout per image). So remote images render at zero size unless you give them dimensions. The right fix is to get the dimensions or aspect ratio from the API alongside the URL and set `width` plus `aspectRatio`. `Image.getSize` is a fallback that costs a download before layout.

### Q2. How do `@2x` and `@3x` image variants work in React Native?

When you `require('./icon.png')` and `icon@2x.png` and `icon@3x.png` exist alongside it, Metro registers all scales for that asset. At runtime the smallest variant that covers the device's pixel ratio is chosen: `@3x` on a 3x iPhone, `@2x` on a 2x iPad, and `@3x` on an Android density like 2.625. In Android release builds, the variants are copied into the `drawable-*dpi` folders so Android's resource system can choose.

The layout size is always the 1x size, so the icon takes the same number of points everywhere and simply has more pixels on dense screens. Missing a variant means the platform upscales a smaller one (blurry) or downsamples a larger one (wasted memory). For icons, vector formats (SVG components or icon fonts) avoid the problem entirely.

### Q3. Explain the memory cost of displaying an image.

What matters is the **decoded** size, not the file size. To display an image, the platform decodes it into a bitmap at about 4 bytes per pixel. A 4032 by 3024 camera photo is about 48.8 MB decoded, even if the JPEG is 3 MB and the view is 100 points wide, unless the library downsamples it during decoding.

So the levers are: request images at the size you display (layout size times pixel ratio) from a resizing CDN; let the library downsample (expo-image's `allowDownscaling`, Android's `resizeMethod="resize"` on the core `Image`); limit how many large images are alive at once (virtualised lists, releasing off-screen images); and keep memory caches bounded. Symptoms of getting it wrong are memory warnings and silent terminations on iOS and out-of-memory crashes on Android, typically on scroll-heavy screens and mid-range devices.

### Q4. How does image caching work in the core `Image` versus expo-image?

The core `Image` uses React Native's loader on iOS, which caches responses through `NSURLCache` following HTTP headers, plus a memory cache of decoded images; a `cache` option on the source (`'default'`, `'reload'`, `'force-cache'`, `'only-if-cached'`) adjusts one request. On Android it uses Fresco's memory and disk caches, and recent versions honour the same `cache` option there. You get `Image.prefetch` and `Image.queryCache`, but no way to set cache keys or sizes, or to clear the caches.

expo-image uses SDWebImage on iOS and Glide on Android, which both have a memory cache of decoded bitmaps and a disk cache of encoded data that ignores restrictive HTTP headers. You choose per image with `cachePolicy` (`'disk'` by default, `'memory-disk'`, `'memory'`, `'none'`), and can prefetch and clear caches. That predictability is the main reason feeds move to it.

### Q5. Why would you choose expo-image over the core `Image`? Does it require Expo?

For anything beyond a few static images. expo-image gives predictable memory and disk caching, blurhash and thumbhash placeholders, crossfade transitions on both platforms, `contentFit` and `contentPosition`, automatic downscaling to the view size, `recyclingKey` for recycled lists, request priority, prefetching, and broad format support including AVIF, animated WebP and SVG. It is built on SDWebImage and Glide, which native teams have used for a decade.

It does not require an Expo-managed app: Expo modules install into any React Native app with the `expo` package providing the modules infrastructure. The costs are a native dependency and slightly larger binary size; in return you remove a whole class of flicker, cache and memory bugs.

### Q6. What is a blurhash, and how does it improve perceived performance?

A blurhash is a short string, around 20 to 30 characters, that encodes a very low-resolution representation of an image's colours. The server computes it when the image is uploaded and returns it with the image URL. The client decodes it instantly into a blurry preview, shows that as the placeholder, then crossfades to the real image when it loads. Thumbhash is a similar scheme that also encodes aspect ratio and transparency and tends to preserve more detail.

The effect is that a feed never shows grey boxes: shapes and colours appear immediately, and the transition to the real image feels like it is coming into focus. It costs a few bytes per image in the API response and a small server-side job, which is why it is a standard part of image pipeline design.

### Q7. Users see the wrong image for a moment while scrolling a list. Why, and how do you fix it?

Because the list recycles views. FlashList (and native recycling in general) reuses a cell component for a different item to avoid creating new views. The image view still holds the previous item's bitmap; when it receives the new URL, it starts loading, and until the load completes the old image remains visible.

With expo-image, pass `recyclingKey={item.id}`: when the key changes, the view clears immediately and shows the placeholder. Combine it with a blurhash so the cleared state still looks intentional, and with prefetching so the new image usually comes from cache. With the core `Image`, there is no equivalent, which is one reason it suits recycled lists poorly. Also make sure the `key` of the image component is not unique per item inside a recycled cell, because that remounts the native view and defeats recycling.

### Q8. What is wrong with this code?

```tsx
function Avatar({ user }: { user: User }) {
  return (
    <Image
      source={{ uri: user.avatarUrl }}
      style={{ width: 40, height: 40, borderRadius: 20 }}
    />
  );
}
// used in a FlatList of 2,000 users, avatarUrl points to the original upload
```

The avatar URL points to the original upload, perhaps 2,000 by 2,000 pixels or more. Each 40-point avatar needs 120 by 120 pixels on a 3x phone, about 58 KB decoded, but downloads and may decode a 16 MB bitmap if nothing downsamples. Scrolling 2,000 users downloads megabytes per row and burns memory and battery.

Other issues: no placeholder, so rows flash empty; the core `Image` with restrictive server headers may re-download on every launch; no accessibility label. Fix: request a sized URL from the image CDN (`?w=120`), use expo-image with `cachePolicy="memory-disk"`, a placeholder and `recyclingKey`, and give it `accessibilityLabel={user.name}` or hide it from screen readers if the name is already read.

### Q9. How do you render SVG in React Native?

The core `Image` does not support SVG reliably. For icons and illustrations that need theming or animation, use **react-native-svg**, which implements SVG elements (`Path`, `Circle`, `G`, gradients, masks) as native views, together with **react-native-svg-transformer** so that `import Logo from './logo.svg'` becomes a component you can size and colour (`color` with `currentColor` in the SVG).

For displaying SVG files as plain images, expo-image can render `.svg` sources. For complex vector graphics, charts and effects, **Skia** is much faster. Trade-offs: every element in a react-native-svg tree is a view, so a 2,000-path illustration is heavy; rasterise those at build time to WebP or render them with Skia. Icon sets are often best as an icon font or SF Symbols on iOS.

### Q10. How do you add custom fonts, and what is the difference between embedding and loading them?

Embedding means the font files are added to the native project at build time: Expo's `expo-font` config plugin with a `fonts` list in app config (applied during prebuild), or in bare apps `react-native.config.js` assets plus `npx react-native-asset`, which copies them into the iOS bundle with `UIAppFonts` and into Android's `assets/fonts`. Fonts are available from the first frame, with no JavaScript loading step.

Loading means calling `useFonts` or `Font.loadAsync` at runtime. Text first renders in a fallback font, so you keep the splash screen up until loading finishes. It is useful for fonts delivered over the air or chosen dynamically, but adds startup work. I embed the brand fonts and define typography tokens with per-weight family names, so the Android weight-mapping issue never reaches feature code.

### Q11. How would you implement video playback in a vertical video feed?

Use expo-video or react-native-video, which wrap AVPlayer and Media3 ExoPlayer. The architecture matters more than the library:

- **One active player.** Only the most visible item plays, driven by the list's viewability callbacks; the rest are paused. Autoplay starts muted.
- **Bounded players.** Keep players only for the current item and one or two neighbours; release the others. Each player holds decoders and network buffers, and Android devices have a limited number of hardware decoders.
- **Preloading.** Start buffering the next item so swiping feels instant; HLS with a low starting bitrate helps.
- **Caching.** Cache recently watched segments (expo-video's `useCaching` for progressive sources), within a size limit.
- **Lifecycle.** Pause on blur and when the app goes to the background unless background audio is a feature, which needs the background playback configuration.

Measure memory, dropped frames and time to first frame on mid-range Android devices; that is where feeds fail. The full design is in the Design a Video Streaming App case study.

### Q12. expo-camera or VisionCamera?

expo-camera for standard needs: taking a photo, recording a short video, scanning QR codes and barcodes. It is simple, maintained with the Expo SDK, and integrates with Expo's permissions and config plugins.

VisionCamera when you need control or performance: high frame rates, manual focus, exposure and white balance, HDR and RAW capture, multiple outputs, or **frame processors** that run code on every camera frame (ML inference, custom scanning, AR overlays). VisionCamera v5, released in 2026, is a rewrite on Nitro Modules: you declare constraints (for example `{ fps: 60 }`) instead of picking formats, attach output objects such as a photo output and a frame output, and frame processors are worklets running through `react-native-worklets`, off the JS thread. The cost is more setup and more native surface to maintain across upgrades.

### Q13. How do you let users pick and upload a profile photo, end to end?

1. **Pick** with the system picker (`expo-image-picker`), which needs no library permission on iOS (PHPicker) or on Android 13+ (the photo picker). Only request camera permission if the user chooses to take a new photo, and explain why first.
2. **Process** on device: crop to square if needed, downsample while decoding, resize to what the server stores (for example 512 by 512), re-encode as JPEG or WebP at about 0.8 quality. Re-encoding normalises orientation and drops EXIF, including GPS location. `expo-image-manipulator`'s `manipulate().resize()`, `renderAsync()` and `saveAsync()` do this.
3. **Upload** with multipart form data or a pre-signed URL directly to object storage, with a timeout, cancellation via `AbortController`, retry with backoff, and progress where the UI needs it. For large or unreliable uploads, a background upload (native or a library) survives the app being backgrounded.
4. **Optimistic UI**: show the local image immediately, replace it with the server URL on success, and revert on failure.
5. **Cache**: the server returns a new, versioned URL, so clients never see the stale avatar from their disk cache.

### Q14. What renders, and what is wrong?

```tsx
const icons = ['home', 'search', 'profile'];

function TabIcons() {
  return icons.map((name) => (
    <Image key={name} source={require(`./icons/${name}.png`)} />
  ));
}
```

It fails at build time, not at runtime: Metro cannot resolve a `require` with a template literal, because static assets are resolved when the bundle is built, and the bundler needs to know exactly which files to include. Metro reports an invalid call or unable to resolve module error.

Fix: a static map of literal requires, which also gives you type-safe names:

```tsx
const iconSources = {
  home: require('./icons/home.png'),
  search: require('./icons/search.png'),
  profile: require('./icons/profile.png'),
} as const;

type IconName = keyof typeof iconSources;

function TabIcon({ name }: { name: IconName }) {
  return <Image source={iconSources[name]} style={{ width: 24, height: 24 }} />;
}
```

### Q15. How do images affect app size and OTA updates?

Every bundled image is in the app binary, multiplied by the number of density variants you ship (on iOS, App Thinning delivers only the matching scale for asset catalogues, but React Native's bundled assets are plain files; on Android, App Bundles split resources by density for drawables). Large onboarding illustrations, backgrounds and Lottie files add megabytes to the download, which affects install conversion.

With OTA updates, changed assets are part of the update. EAS Update uploads them and clients download what they do not already have, so shipping a new 3 MB hero image to millions of users costs real bandwidth and slows update adoption on poor networks. Senior practice: compress and convert bundled images (WebP, or AVIF where supported), prefer vectors for icons, serve large or frequently changing media from a CDN with caching, and track app size and update size per release in CI.

### Q16. Your Android app crashes with out-of-memory errors on a photo gallery screen. How do you investigate and fix it?

Investigate first. Reproduce on a mid-range device with the gallery's realistic data, watch native memory in the Android Studio memory profiler (bitmap allocations dominate, not the JS heap), and check what URLs are loaded: are they originals? Check how many images are mounted at once: is it a `ScrollView`, or a list with a huge `windowSize`? Check whether images are animated GIFs, which hold every frame.

Typical fixes, in order of impact: serve thumbnails sized for the grid cell from the server or CDN; use a virtualised list (FlashList) with a reasonable draw distance; use expo-image with downscaling enabled and `cachePolicy` that keeps the memory cache bounded; avoid holding decoded images in JS (base64 strings in state are a classic culprit: a 5 MB image becomes about 6.7 MB of string plus the decoded bitmap); and clear the memory cache on a memory warning if needed. Then add a regression check: a scripted scroll test with memory sampling in CI or a performance lab.

### Q17. How do you prefetch images, and when does prefetching hurt?

expo-image's `Image.prefetch(urls, cachePolicy)` downloads into the disk cache (or memory and disk) ahead of time; the core `Image.prefetch(url)` downloads to disk. Good moments: the next page of a feed while the user reads the current one, the detail screen's hero image when a row is pressed (before the navigation animation finishes), or a small set of onboarding images during the splash screen.

It hurts when it competes with what is on screen (prefetch at low priority, after visible images), when it downloads things the user never sees (prefetching 200 images on a metered connection wastes data and battery), when the prefetched URL differs from the rendered one (different size parameters, so it misses the cache), and when it fills the memory cache and evicts visible images. I prefetch to disk, not memory, keep batches small, and skip it when the connection is cellular and data saver is on.

### Q18. Design the image pipeline for a social app with 10 million users.

Server side: uploads go to object storage via pre-signed URLs; a processing job validates and strips metadata, extracts dimensions and a blurhash or thumbhash, and stores the original privately. An image CDN with on-the-fly resizing serves `?w=` and `fmt=` variants (AVIF and WebP with JPEG fallback), with immutable content-hashed URLs and long cache lifetimes. The API returns, per image, the URL, width, height and hash.

Client side: one `RemoteImage` component on expo-image that requests width buckets based on `layout width x pixel ratio`, sets `aspectRatio` from the API, shows the hash placeholder, uses `memory-disk` caching and `recyclingKey` in lists, and lowers priority for off-screen prefetches. Uploads are resized and re-encoded on device, uploaded in the background with retry, and shown optimistically.

Operations: monitor image load time, error rate and bytes per session from the client; watch CDN hit ratio; set disk cache limits; and test on low-end Android devices. Privacy and safety: strip EXIF location, scan uploads for abuse, and use signed URLs for private media. The trade-offs to discuss are CDN cost versus client bytes, AVIF encode cost versus savings, and how many width buckets to allow.

### Q19. How do you handle animated images and Lottie?

Animated GIFs are expensive: they are large files and each frame is decoded, so a few on screen cost a lot of memory and CPU. Prefer animated WebP or a short muted video (MP4 or HLS) for content, which compresses far better. expo-image plays GIF and animated WebP with `autoplay` control and can pause off-screen ones; the core `Image` on Android needs extra Fresco modules for them in custom native builds.

For UI animations designed in After Effects, Lottie (lottie-react-native) renders vector animations from JSON. It is fine for occasional illustrations, but complex Lottie files on low-end Android can drop frames, so test them, keep them small, and do not autoplay many at once. For interactive or highly custom effects, Reanimated with Skia gives more control and better performance.

### Q20. As a lead, what standards would you set for images and media across teams?

- **One component**: `RemoteImage` (and `Avatar`, `Thumbnail`) wrap expo-image with the CDN sizing function, placeholders, caching policy and accessibility props. Direct imports of the core `Image` for network URLs are linted.
- **API contract**: every image field includes URL, width, height and blurhash or thumbhash. Missing dimensions are a backend bug, not a client workaround.
- **Asset rules**: icons as SVG components or an icon font; bundled raster assets compressed to WebP with only needed densities; a size budget for the binary and OTA updates checked in CI.
- **Media rules**: one video player abstraction with lifecycle rules (single active player, release off-screen), camera through one library chosen per need, and the system pickers instead of broad library permissions.
- **Uploads**: on-device resize and re-encode, metadata stripping, background upload with retry.
- **Measurement**: image load time, failure rate, memory on scroll benchmarks, and crash-free sessions on low-end Android devices as release gates.

The aim is that teams cannot accidentally ship a full-resolution avatar list, because the paved road makes the right thing the easy thing.

## Problem solving

### Problem 1: Fix the photo grid

This gallery grid scrolls badly, uses too much memory and flashes old images. Identify the problems and rewrite it.

```tsx
export function Gallery({ photos }: { photos: { id: string; url: string; base64Thumb: string }[] }) {
  return (
    <ScrollView contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap' }}>
      {photos.map((p) => (
        <Image
          key={Math.random()}
          source={{ uri: p.url }}
          defaultSource={{ uri: `data:image/jpeg;base64,${p.base64Thumb}` }}
          style={{ width: Dimensions.get('window').width / 3, height: 120 }}
        />
      ))}
    </ScrollView>
  );
}
```

#### Solution

Problems:

1. `ScrollView` mounts every photo: no virtualisation.
2. `key={Math.random()}` remounts every image on every render, re-requesting and re-decoding them.
3. Original-size URLs decoded for 130-point cells.
4. Base64 thumbnails held in JS and passed as data URIs: kilobytes of strings per photo in the JS heap. `defaultSource` is meant for bundled images and is ignored in Android debug builds, so the placeholder is unreliable anyway.
5. Width from `Dimensions.get` per render, not reactive, and `height: 120` with a width that varies distorts the grid; no rounding to pixels.
6. No `recyclingKey` or placeholder strategy.

```tsx
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import { PixelRatio, StyleSheet, View, useWindowDimensions } from 'react-native';

type Photo = { id: string; url: string; blurhash: string };
const COLUMNS = 3;
const GAP = 2;

export function Gallery({ photos }: { photos: Photo[] }) {
  const { width } = useWindowDimensions();
  // Each column slot is width / COLUMNS; half a gap of padding on every side
  // of each cell, plus half a gap around the list, gives equal gaps everywhere.
  const cell = (width - GAP) / COLUMNS - GAP;
  const requestPx = PixelRatio.getPixelSizeForLayoutSize(cell);

  return (
    <FlashList
      data={photos}
      numColumns={COLUMNS}
      keyExtractor={(p) => p.id}
      contentContainerStyle={styles.content}
      renderItem={({ item }) => (
        <View style={styles.cell}>
          <Image
            source={{ uri: `${item.url}?w=${requestPx}&h=${requestPx}&fit=crop` }}
            placeholder={{ blurhash: item.blurhash }}
            recyclingKey={item.id}
            cachePolicy="memory-disk"
            contentFit="cover"
            transition={120}
            style={styles.image}
          />
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  content: { padding: GAP / 2 },
  cell: { flex: 1, padding: GAP / 2 },
  image: { width: '100%', aspectRatio: 1 }, // square, sized by the column slot
});
```

The list virtualises and recycles, stable keys keep views alive, the column slots size the cells (so nothing depends on a one-off `Dimensions` read), each cell requests exactly the pixels it shows, blurhash strings (tens of bytes) replace base64 thumbnails (kilobytes), and `recyclingKey` stops the wrong-image flash.

### Problem 2: An avatar component with fallback initials

Build an `Avatar` that shows the user's photo if available, coloured initials otherwise, falls back to initials when the image fails to load, and is accessible. It is used in lists of thousands.

#### Solution

```tsx
import { memo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';

type AvatarProps = { id: string; name: string; photoUrl?: string; size?: number };

const palette = ['#5b8def', '#e0607e', '#43a678', '#d9a13b', '#8e6bd8', '#3fa7b5'];

function colourFor(id: string) {
  // Stable colour per user: the same person is always the same colour.
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

export const Avatar = memo(function Avatar({ id, name, photoUrl, size = 40 }: AvatarProps) {
  // Track failures per URL, so a recycled cell with a new URL tries again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = !!photoUrl && failedUrl !== photoUrl;
  const radius = size / 2;

  return (
    <View
      style={[styles.base, { width: size, height: size, borderRadius: radius, backgroundColor: colourFor(id) }]}
      accessible
      role="img"
      aria-label={name}
    >
      <Text style={[styles.initials, { fontSize: size * 0.4 }]} maxFontSizeMultiplier={1}>
        {initials(name)}
      </Text>
      {showImage ? (
        <Image
          source={{ uri: `${photoUrl}?w=${Math.ceil(size * 3)}` }}
          recyclingKey={id}
          cachePolicy="memory-disk"
          transition={100}
          onError={() => setFailedUrl(photoUrl)}
          style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  initials: { color: 'white', fontWeight: '700' },
});
```

Design notes: initials render underneath, so they act as the placeholder while the image loads and remain if it fails; failure state is keyed by URL so recycling a cell to another user retries; the colour is deterministic per user; font scaling is disabled only for the initials, whose size is tied to the circle; and the container is one accessible element, so the name is announced once and the children are not focused separately. Requesting `size x 3` pixels covers the densest phones; a production version would use `PixelRatio` and the CDN bucket function.

### Problem 3: Offline-ready assets for a field app

A field-service app must show equipment diagrams (about 300 images, 200 KB each as WebP) offline after the technician logs in, and update them when they change on the server. Design and sketch the client implementation.

#### Solution

Design:

- **Do not bundle** 60 MB of diagrams in the binary or OTA updates: they change independently of releases and only some technicians need some sets.
- **Manifest-driven sync**: the server exposes a manifest of `{ id, url, sha256, bytes }` for the technician's assigned equipment. URLs are content-hashed, so a change means a new URL.
- **Download to app storage**, not the image cache: caches can be evicted under storage pressure, which breaks the offline guarantee. Store files in the app's document directory and keep a local index.
- **Diff and resume**: download only missing or changed entries, with limited concurrency, retries and integrity checks. Delete old files only after the downloads, and keep the old version of a diagram whose new one failed, so the technician is never left with nothing.
- **Render local files** with expo-image from `file://` URIs; fall back to the network URL if a file is missing.

```typescript
import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';

type ManifestEntry = { id: string; url: string; sha256: string; bytes: number };

const dir = new Directory(Paths.document, 'diagrams');

// Files are named "<id>-<sha256>.webp"; a SHA-256 is always 64 hex characters.
const fileName = (m: ManifestEntry) => `${m.id}-${m.sha256}.webp`;
const idOf = (name: string) => name.slice(0, -'-.webp'.length - 64);

async function sha256Of(file: File) {
  const hash = await digest(CryptoDigestAlgorithm.SHA256, await file.bytes());
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function syncDiagrams(manifest: ManifestEntry[], concurrency = 4) {
  if (!dir.exists) dir.create();

  const wanted = new Map(manifest.map((m) => [fileName(m), m]));
  const missing = [...wanted.entries()].filter(([name]) => !new File(dir, name).exists);

  // Simple concurrency pool: a fixed number of workers pull from a queue.
  let next = 0;
  const failures = new Set<string>();
  async function worker() {
    while (next < missing.length) {
      const [name, entry] = missing[next++];
      try {
        // Download to a temporary name, then rename: never leave half files.
        const tmp = new File(dir, `${name}.part`);
        if (tmp.exists) tmp.delete();
        await File.downloadFileAsync(entry.url, tmp);
        // Verify before accepting: a truncated file must not count as downloaded.
        if ((await sha256Of(tmp)) !== entry.sha256) throw new Error('checksum mismatch');
        await tmp.move(new File(dir, name));       // move() is asynchronous
      } catch {
        failures.add(entry.id);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));

  // Clean up last: drop unassigned diagrams, leftovers and replaced versions,
  // but keep the old version of a diagram whose new one did not arrive.
  for (const file of dir.list()) {
    if (!(file instanceof File) || wanted.has(file.name)) continue;
    const keepOld = file.name.endsWith('.webp') && failures.has(idOf(file.name));
    if (!keepOld) file.delete();
  }
  return { downloaded: missing.length - failures.size, failures: [...failures] };
}

export function diagramUri(entry: ManifestEntry): string {
  const local = new File(dir, fileName(entry));
  if (local.exists) return local.uri;
  // The new version is not here yet: an older one beats a broken image offline.
  const older = dir.exists
    ? dir.list().find((f) => f instanceof File && f.name.endsWith('.webp') && idOf(f.name) === entry.id)
    : undefined;
  return older?.uri ?? entry.url;
}
```

Points to discuss: run only one sync at a time (two would delete each other's `.part` files); run it after login and on reconnect, ideally in a background task (covered in the Offloading Work, Worklets and Background Tasks topic); show progress and storage used; respect low storage; and keep the SHA-256 check, because a truncated download on a flaky network would otherwise show a broken diagram in the field. The broader offline-sync design is in the Databases and Offline-First Sync topic.

## Recap

- Static images use `require` with a literal path; Metro records sizes and `@2x`/`@3x` variants and copies them into the iOS bundle or Android `drawable-*dpi` folders. OTA updates ship changed assets too.
- Remote images need an explicit size: width plus `aspectRatio` from the API avoids layout shift.
- Memory is about decoded pixels (about 4 bytes per pixel): a 12 MP photo is about 49 MB unless downsampled. Request layout size times pixel ratio from a CDN.
- Core `Image`: iOS loader with HTTP caching, Fresco on Android, little cross-platform cache control; `ImageBackground` deprecated since 0.87.
- expo-image (SDWebImage and Glide): `cachePolicy` (default `'disk'`), blurhash and thumbhash placeholders, `transition`, `contentFit`, `allowDownscaling`, `recyclingKey` for recycled lists, `priority`, `prefetch`, AVIF and SVG support.
- Use content-hashed URLs instead of clearing caches; prefetch to disk, at low priority, with the same URLs you render.
- SVG via react-native-svg and the SVG transformer for themed icons; Skia for heavy vector work; embed fonts at build time with expo-font's config plugin.
- Video: expo-video (`useVideoPlayer`, `VideoView`, opt-in caching) or react-native-video (v6 stable, v7 on Nitro still pre-release); one active player in feeds.
- Camera: expo-camera for simple capture and scanning; VisionCamera v5 (Nitro, constraints, outputs, worklet frame processors) for advanced needs.
- Pick with system pickers (no permission needed), resize and re-encode with expo-image-manipulator, strip EXIF, upload with retry and optimistic UI.
