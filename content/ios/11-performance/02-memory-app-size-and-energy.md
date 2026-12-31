---
title: Memory, App Size & Energy
summary: Memory footprint and jetsam, image memory and downsampling, caches, app thinning and size reports, and the habits that keep battery use low.
level: advanced
tags: [ios, memory, jetsam, images, app-size, energy, metrickit]
checked: 2026-12-23
---

## Overview

Three resources are invisible in day-to-day development and very visible to users: **memory**, **download size** and **battery**. Run out of the first and iOS terminates your app with no crash dialog and often no crash report. Waste the second and fewer people install. Waste the third and the Battery screen in Settings names your app.

Interviewers use this topic to test whether you understand how iOS manages memory without swap, why a 2 MB JPEG costs 48 MB on screen, what App Thinning actually removes, and why many small network requests drain the battery faster than one big one.

## How it works under the hood

### Clean, dirty and compressed memory

iOS has virtual memory but **no swap file** for apps (M-series iPads have been the exception since iPadOS 16). Every page your process uses is in one of three states:

| Kind | What it is | Examples | Can the system reclaim it? |
| --- | --- | --- | --- |
| **Clean** | Pages that can be re-read from disk, so the kernel can drop them at any time | Your executable's code (`__TEXT`), memory-mapped read-only files, framework code | Yes, for free |
| **Dirty** | Pages your process has written to | Heap allocations, decoded images, `__DATA` of frameworks you touched, globals and singletons | No, only by terminating you |
| **Compressed** | Dirty pages the **memory compressor** has squeezed because they were not used recently | Old heap objects, cached data not touched for a while | No, it still counts towards your footprint |

Your **memory footprint** is dirty plus compressed memory. This is the number the Xcode memory gauge shows (`phys_footprint`) and the number the system compares with your limit. Clean memory does not count.

Two consequences:

- Memory-mapping a large read-only file (`Data(contentsOf:options: .mappedIfSafe)`) keeps it clean, while reading it into a `Data` buffer makes it dirty.
- Freeing memory in response to a warning can **temporarily increase** usage: touching compressed pages to release them forces the compressor to decompress them first. Release caches by dropping references, not by iterating over them.

### Jetsam: how apps die from memory

When the device runs low on memory, the kernel's **jetsam** mechanism terminates processes by priority: background and suspended apps first, then the foreground app as a last resort. Separately, every process, extensions included, has its own **per-process limit** and is killed for exceeding it. Limits depend on the device's RAM and are not documented as fixed numbers; a foreground app on a modern iPhone can usually use a good fraction of RAM, but older devices are much tighter.

```mermaid
flowchart TD
  P["System memory pressure rises"] --> W["Apps receive memory warnings"]
  W --> S["Suspended and background apps terminated first"]
  S --> E["Extensions terminated"]
  E --> F{"Foreground app over its limit?"}
  F -- "Yes" --> K["Foreground app terminated: no crash dialog"]
  F -- "No" --> C["App usually keeps running"]
```

What you get when jetsam kills you:

- No `NSException`, no signal handler call, so most crash SDKs see nothing, or record an "out of memory" heuristically on the next launch.
- A **JetsamEvent** report in the device's Analytics data (Settings > Privacy & Security > Analytics & Improvements > Analytics Data).
- In MetricKit, `MXAppExitMetric` counts foreground exits with `cumulativeMemoryResourceLimitExitCount` and background exits from memory pressure with `cumulativeMemoryPressureExitCount`. In the iOS 27 API these are `memoryLimitTerminationCount` and `systemPressureTerminationCount`, on `ForegroundTerminationMetric` and `BackgroundTerminationMetric`, and a new `MemoryExceptionDiagnostic` carries the call stack of a memory-limit kill. The Xcode Organizer's **Terminations** report shows the same trend.

Useful APIs:

- `os_proc_available_memory()` (iOS 13+) returns how much more your process can allocate before hitting its limit. Use it to size caches, not to decide whether to crash.
- `UIApplication.didReceiveMemoryWarningNotification` and `applicationDidReceiveMemoryWarning(_:)`: release caches and anything you can rebuild.
- The **increased memory limit** entitlement (`com.apple.developer.kernel.increased-memory-limit`, iOS 15+) lets apps such as games and editors request a higher limit on supported devices. It is not a fix for leaks.

### Image memory

The size of an image file says nothing about its memory cost once displayed. To draw an image, the system decodes it into a bitmap:

```swift
// bytes = width × height × bytesPerPixel
// 8 bits per channel:    4 bytes per pixel (RGBA; sRGB or Display P3)
// 16 bits per channel:   8 bytes per pixel (HDR, extended range)
let photo = 4032 * 3024 * 4      // 48,771,072 bytes ≈ 46.5 MiB for one 12 MP photo
```

A 2 MB JPEG from the camera therefore becomes about **48 MB** of dirty memory when decoded, even if it is shown in a 100 x 100 point thumbnail. Ten of those in a grid is enough to get an older device's app killed.

The fix is **downsampling**: decode directly to the size you display. ImageIO can create a thumbnail from the compressed data without ever decoding the full image:

- Create the source with `kCGImageSourceShouldCache: false`, so ImageIO does not decode and cache the full image.
- Call `CGImageSourceCreateThumbnailAtIndex` with `kCGImageSourceThumbnailMaxPixelSize` set to the display size **in pixels** (points times screen scale), `kCGImageSourceCreateThumbnailFromImageAlways: true`, `kCGImageSourceCreateThumbnailWithTransform: true` (respect EXIF orientation) and `kCGImageSourceShouldCacheImmediately: true` (decode now, on this background thread, instead of lazily on the main thread at first draw).

Resizing with `UIGraphicsImageRenderer` is not a substitute: it must decode the full image first to draw it smaller, so the peak memory is the same. iOS 15 added `UIImage.preparingThumbnail(of:)` and `byPreparingThumbnail(ofSize:)` (async), and `preparingForDisplay()` / `byPreparingForDisplay()` to force decoding off the main thread.

### Caches and purgeable memory

- **`NSCache`** is thread-safe, evicts automatically under memory pressure, supports `countLimit` and `totalCostLimit` (give each decoded image a cost of its byte size), and does not copy keys. Its eviction policy is not strict LRU and not documented, so treat it as "may drop anything at any time".
- **Purgeable memory** (`NSPurgeableData`, or `NSDiscardableContent` objects in an `NSCache`) lets the kernel discard the contents under pressure without terminating you. You must check whether the content is still there before using it.
- **`URLCache`** holds HTTP responses in memory and on disk according to cache headers; set capacities explicitly rather than relying on defaults.
- A cache should store what is expensive to recreate and cheap to keep: **decoded, downsampled** images keyed by URL and target size, not encoded data that must be decoded again on every display.

### App size

Two sizes matter: **download size** (compressed, what the App Store sends) and **install size** (uncompressed on device). App Store Connect shows both per device model after processing.

**App Thinning** makes each device download only what it needs:

- **Slicing**: the App Store builds a variant per device type, with only the matching image scales and asset catalog variants (`@2x` or `@3x`, GPU-specific Metal assets, memory-class variants). Assets must be in **asset catalogs** for this to work; loose PNGs in the bundle ship to every device.
- **Bitcode** is gone (deprecated in Xcode 14), so there is no server-side recompilation anymore.
- **On-demand resources** let you host tagged assets on the App Store and download them later. ODR is deprecated in the iOS 27 SDK; the replacement is **Apple-hosted Background Assets** (iOS 26+), which downloads asset packs managed by the App Store.

Measure before optimising. Export an archive for Ad Hoc or Development distribution with **App Thinning: All compatible device variants**; Xcode writes an **App Thinning Size Report.txt** with compressed and uncompressed size per variant. For the binary itself, set `LD_GENERATE_MAP_FILE = YES` and read the linker map to see which modules and symbols take space.

Where size usually comes from: third-party SDKs, unused or duplicated assets, large bundled data files, fonts, many localisations of large resources, and Swift generic specialisation in big codebases.

### Energy

Energy cost is dominated by a few subsystems: **CPU**, **networking radios**, **location**, **GPU and display**. The principle for all of them: do work in fewer, larger batches, then let the hardware return to idle.

- **CPU wake-ups**: every timer or polling loop wakes the CPU and keeps it from deep idle. Use push or system events instead of polling, add `tolerance` to timers so the system can coalesce them, and stop timers when not visible.
- **Radio tail**: after a transfer, the cellular radio stays in a high-power state for several seconds before stepping down. Ten small requests spread over a minute keep it awake far longer than one batched request. Batch analytics, prefetch together, and use background sessions with `isDiscretionary = true` for non-urgent transfers so the system can schedule them on Wi-Fi and power.
- **Low Data Mode and expensive networks**: respect `allowsConstrainedNetworkAccess` and `allowsExpensiveNetworkAccess`.
- **Location**: GPS is expensive. Ask for the accuracy you need (`kCLLocationAccuracyHundredMeters` instead of best), use `distanceFilter`, significant-change monitoring, or `CLMonitor` conditions (iOS 17+), and stop updates when done. `CLLocationUpdate.liveUpdates()` (iOS 17+) pauses automatically when the user is stationary.
- **Background work**: use `BGAppRefreshTask` for short refreshes and `BGProcessingTask` (with `requiresExternalPower` and `requiresNetworkConnectivity`) for heavy maintenance; the system runs them when it is cheap. `BGContinuedProcessingTask` (iOS 26+) covers user-started work that continues in the background with visible progress.
- **GPU and display**: do not animate offscreen or hidden views, limit frame rate for simple animations with `preferredFrameRateRange`, and avoid continuous redraws.
- **Adapt**: check `ProcessInfo.processInfo.isLowPowerModeEnabled` and `thermalState`, and reduce work (lower frame rates, fewer prefetches) when either says the device is constrained.

Tools: the **Energy Impact** gauge in Xcode's debug navigator, the **Power Profiler** instrument (Xcode 26+) which breaks impact into CPU, GPU, display and networking, the Organizer's **Battery Usage** and **Energy** reports, and MetricKit's CPU, network transfer, location activity and display metrics plus `MXCPUExceptionDiagnostic` when your app uses too much CPU over a window.

### App extensions

Extensions run in their own processes with **much lower memory limits** than apps. Apple does not document exact values, and they change between releases, but widgets and notification service extensions have been observed at a few tens of megabytes, far below an app. A notification service extension that downloads and decodes a full-size image attachment, or a widget timeline that loads your whole database, will be terminated. Design extensions to:

- Downsample images to the exact displayed size and never hold the originals.
- Link only the modules they need, not the whole app.
- Read prepared, small data from a shared App Group container rather than computing it.

## Code examples

### Downsampling with ImageIO off the main thread

```swift
import ImageIO
import UIKit

enum ImageDownsampler {
    /// Decodes `data` directly to at most `pointSize` × `scale` pixels.
    /// Peak memory stays far below a full decode of a large photo.
    @concurrent
    nonisolated static func downsample(data: Data, to pointSize: CGSize, scale: CGFloat) async -> UIImage? {
        let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions) else {
            return nil
        }
        let maxPixels = max(pointSize.width, pointSize.height) * scale
        let thumbnailOptions = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,      // decode here, not on main
            kCGImageSourceCreateThumbnailWithTransform: true, // honour EXIF orientation
            kCGImageSourceThumbnailMaxPixelSize: maxPixels
        ] as CFDictionary
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions) else {
            return nil
        }
        return UIImage(cgImage: cgImage, scale: scale, orientation: .up)
    }
}
```

For local files, use `CGImageSourceCreateWithURL` instead, so you do not read the whole compressed file into dirty memory first.

### A decoded image cache with a byte budget

```swift
import UIKit

final class DecodedImageCache: @unchecked Sendable {   // NSCache is thread-safe
    private let cache = NSCache<NSString, UIImage>()

    init(budgetBytes: Int = 50 * 1024 * 1024) {
        cache.totalCostLimit = budgetBytes
        // The cache lives as long as the app, so this observer is never removed.
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil, queue: nil
        ) { [weak self] _ in self?.cache.removeAllObjects() }
    }

    func image(for url: URL, size: CGSize) -> UIImage? {
        cache.object(forKey: key(url, size))
    }

    func insert(_ image: UIImage, for url: URL, size: CGSize) {
        cache.setObject(image, forKey: key(url, size), cost: image.decodedByteCount)
    }

    private func key(_ url: URL, _ size: CGSize) -> NSString {
        "\(url.absoluteString)|\(Int(size.width))x\(Int(size.height))" as NSString
    }
}

extension UIImage {
    /// Approximate memory of the decoded bitmap.
    var decodedByteCount: Int {
        guard let cg = cgImage else { return 0 }
        return cg.bytesPerRow * cg.height
    }
}
```

### Logging memory headroom and terminations

```swift
import os
import MetricKit

func logMemoryHeadroom(_ logger: Logger) {
    let available = os_proc_available_memory()   // bytes left before the limit
    logger.info("Memory headroom: \(available / 1_048_576) MB")
}

func summarise(exits payload: MXMetricPayload) -> String? {
    guard let exits = payload.applicationExitMetrics else { return nil }
    let fg = exits.foregroundExitData
    let bg = exits.backgroundExitData
    return """
    Foreground memory-limit exits: \(fg.cumulativeMemoryResourceLimitExitCount)
    Background memory-pressure exits: \(bg.cumulativeMemoryPressureExitCount)
    Background memory-limit exits: \(bg.cumulativeMemoryResourceLimitExitCount)
    """
}
```

`MXMetricPayload` is the older API. On iOS 27, iterate `MetricManager().metricReports` and switch over the entry's values: `.foregroundTermination(metric)` gives `metric.memoryLimitTerminationCount`, and `.backgroundTermination(metric)` gives that plus `metric.systemPressureTerminationCount`.

### Energy-friendly networking and timers

```swift
import Foundation

// Non-urgent uploads: let the system pick Wi-Fi and power when it can.
let discretionary: URLSessionConfiguration = {
    let config = URLSessionConfiguration.background(withIdentifier: "com.example.uploads")
    config.isDiscretionary = true
    config.sessionSendsLaunchEvents = true
    config.allowsConstrainedNetworkAccess = false   // respect Low Data Mode
    return config
}()

// A refresh timer the system can coalesce with other wake-ups.
@MainActor
func makeRefreshTimer(_ action: @escaping @MainActor () -> Void) -> Timer {
    let timer = Timer(timeInterval: 60, repeats: true) { _ in
        MainActor.assumeIsolated { action() }
    }
    timer.tolerance = 10   // up to 10 s late is fine, saves CPU wake-ups
    RunLoop.main.add(timer, forMode: .common)
    return timer
}
```

### Measuring and trimming size in build settings

```bash
# Export with an app thinning size report for every device variant.
xcodebuild -exportArchive \
  -archivePath build/App.xcarchive \
  -exportPath build/export \
  -exportOptionsPlist ExportOptions.plist   # contains thinning = <thin-for-all-variants>

# Then read build/export/App Thinning Size Report.txt
# Useful Release settings:
#   SWIFT_OPTIMIZATION_LEVEL = -Osize     (smaller code, small speed cost)
#   DEAD_CODE_STRIPPING = YES
#   STRIP_INSTALLED_PRODUCT = YES, STRIP_STYLE = all (app target)
#   LD_GENERATE_MAP_FILE = YES             (to attribute binary size)
```

## Pitfalls and interview traps

> [!TRAP]
> "The image is only 300 KB, so it uses 300 KB." The file is compressed. Memory is width times height times bytes per pixel of the **decoded** bitmap. A 4000 x 3000 photo is about 48 MB regardless of its file size.

> [!TRAP]
> "Resize it with `UIGraphicsImageRenderer` to save memory." Drawing the original requires decoding it fully first, so peak memory is the same. Downsample with ImageIO from the compressed data.

> [!TRAP]
> "No crash reports, so we have no memory problem." Jetsam terminations do not produce normal crash reports. Check `MXAppExitMetric`, the Organizer's Terminations report and JetsamEvent logs.

> [!WARNING]
> A memory warning handler that loops through a big cache and calls a cleanup method on each entry touches compressed pages, which must be decompressed, and uses more memory at the worst moment. Drop references in one step (`removeAllObjects()`).

> [!TRAP]
> "App Thinning will shrink my PNGs." Slicing only works on assets in asset catalogs. Images loaded with `Bundle.main.path(forResource:)` from loose files ship to every device in every scale you included.

> [!WARNING]
> A widget or notification service extension that links your whole app framework and decodes full-size images works in the Simulator and gets killed on devices. Test extensions on real hardware and watch their footprint.

## Interview questions

### Q1. What are clean, dirty and compressed memory, and which count against your limit?

**Clean** memory is made of pages the kernel can throw away and reload from disk: your executable's code, memory-mapped read-only files, framework code. **Dirty** memory is pages your process wrote to: heap objects, decoded images, globals, the writable data of frameworks. **Compressed** memory is dirty pages the memory compressor has squeezed because you have not touched them recently; iOS uses compression instead of a swap file.

Your **footprint** is dirty plus compressed. That is what the Xcode memory gauge shows and what jetsam compares against your per-process limit. Clean memory does not count, because the system can always reclaim it.

Practical consequences: memory-map large read-only files (`.mappedIfSafe`) so they stay clean; remember that decoded images are dirty and big; and know that compressed memory still counts. Releasing compressed memory can briefly increase memory use, because the pages must be decompressed when touched.

### Q2. What is jetsam, and how do you know your app was killed by it?

Jetsam is the kernel mechanism that terminates processes when memory runs low, because iOS has no swap for apps. It kills in priority order: suspended and background apps first, then extensions, and the foreground app when it exceeds its own per-process limit.

A jetsam termination is a `SIGKILL` from the kernel, so there is no exception, no signal you can catch and no normal crash report. Users see the app vanish, or restart from scratch next time.

To detect it:

- **MetricKit** `MXAppExitMetric`: `cumulativeMemoryResourceLimitExitCount` for foreground exits over the limit, and `cumulativeMemoryPressureExitCount` for background exits under system pressure (`memoryLimitTerminationCount` and `systemPressureTerminationCount` in the iOS 27 API).
- The Organizer's **Terminations** report per version.
- **JetsamEvent** logs in the device's Analytics data during testing.
- Many crash SDKs infer "out of memory" when the previous session ended without a crash, a clean exit, an upgrade or a background termination.

Then reproduce with the Allocations and VM Tracker instruments on the oldest supported device.

### Q3. What should you do in response to a memory warning?

Release everything you can rebuild: image caches, precomputed layouts, offscreen view controllers' heavy resources, prefetched data. `NSCache` does some of this automatically, but your own dictionaries do not.

Rules:

- Drop references in one operation (`removeAllObjects()`, assign an empty dictionary). Do not iterate over large structures, because touching compressed pages decompresses them and can raise memory use at the worst time.
- Do not write to disk heavily or start new allocations in the handler.
- Do not rely on warnings arriving at all. A fast allocation spike, such as decoding several large images at once, can hit the limit before any warning is delivered.

The real defence is a **budget**: size caches with `totalCostLimit` based on bytes, and use `os_proc_available_memory()` to scale them down on small devices.

### Q4. What is the memory cost of this image?

```swift
// A 1.8 MB JPEG from the camera, 4032 × 3024 pixels, shown in a 120 × 120 pt cell on a 3x device.
let image = UIImage(contentsOfFile: path)
imageView.image = image
```

When it is drawn, the JPEG is decoded into a 4032 x 3024 bitmap at 4 bytes per pixel: 4032 x 3024 x 4 = 48,771,072 bytes, about **46.5 MiB**. The 1.8 MB file size is irrelevant. If the system decodes it to 16 bits per channel, as for HDR, double it.

The cell only needs 120 x 3 = 360 pixels square: 360 x 360 x 4 = 518,400 bytes, about **0.5 MB**. Downsampling with ImageIO to `kCGImageSourceThumbnailMaxPixelSize = 360` reduces memory by about 99% (that value caps the **longest** side, so for an aspect-fill cell ask for 480 to keep the short side at 360), and decoding it off the main thread removes the commit hitch that lazy decoding at first draw would cause.

### Q5. How does ImageIO downsampling work and why is it better than resizing?

`CGImageSourceCreateThumbnailAtIndex` reads the **compressed** data and produces a bitmap at the requested maximum pixel size. For JPEG it can decode at a reduced scale directly (the format supports decoding at 1/2, 1/4, 1/8 resolution) and use embedded thumbnails, so it never allocates the full-size bitmap.

Resizing by drawing into a smaller `UIGraphicsImageRenderer` context first decodes the full image, then draws it smaller. Peak memory includes the full bitmap, which is exactly what you were trying to avoid.

The important options: `kCGImageSourceShouldCache: false` on the source, `kCGImageSourceThumbnailMaxPixelSize` in pixels, `kCGImageSourceCreateThumbnailFromImageAlways`, `kCGImageSourceCreateThumbnailWithTransform` for EXIF orientation, and `kCGImageSourceShouldCacheImmediately: true` so decoding happens on your background thread rather than lazily on main. Since iOS 15, `UIImage.byPreparingThumbnail(ofSize:)` is a convenient async alternative.

### Q6. `NSCache` or a `Dictionary` for an image cache?

`NSCache` in almost every case:

- **Thread-safe**: you can read and write from several threads without your own lock.
- **Evicts under memory pressure** automatically, and respects `countLimit` and `totalCostLimit` when you pass a cost per object (use the decoded byte count).
- Does **not copy keys**, unlike `NSDictionary`.
- Works with `NSDiscardableContent`, so purgeable objects can be discarded and are evicted when discarded.

Trade-offs: eviction order is not documented and not strict LRU, limits are guidance rather than hard caps, and it only accepts class types as keys and values (`NSString`, `NSURL`, a wrapper class). It also has no disk tier.

A `Dictionary` never evicts on its own, so it grows until jetsam kills you, and it needs synchronisation. If you need precise LRU behaviour, write a small LRU cache with a byte budget behind an actor or a `Mutex`, and clear it on memory warnings.

### Q7. What is the difference between a leak and abandoned memory, and how do you find each?

A **leak** is memory no longer referenced by anything reachable: in Swift usually a retain cycle (two objects pointing at each other with no outside owner), in C a `malloc` without `free`. The **Leaks** instrument and the **Memory Graph Debugger** find these.

**Abandoned memory** is still referenced but will never be used again: a cache with no limit, an array of observers that is only appended to, a view controller kept alive by a singleton's closure. Leaks tools cannot see it, because it is reachable.

To find abandoned memory, use **Allocations with Mark Generation**: perform an action that should return to the same state (open and close a screen) several times, marking a generation after each. Allocations that persist in every generation are growth.

For deeper analysis, export a `.memgraph` from the Memory Graph Debugger and use the command-line tools: `vmmap --summary` for footprint by region, `leaks` for cycles, `heap` for counts by class, and `malloc_history` with malloc stack logging enabled to see who allocated something.

### Q8. Why do app extensions need special care with memory?

Each extension runs in its own process with a **much lower memory limit** than the app. Apple does not publish fixed numbers, and they vary by extension type and OS version, but widgets and notification service extensions have small limits measured in tens of megabytes. Exceeding them terminates the extension: a rich notification falls back to plain text, a widget shows a placeholder.

Design rules:

- Link only what the extension needs. Pulling in the whole app framework (with its SDKs and static initialisers) costs memory and launch time.
- Downsample images to the displayed size; never decode an original photo in an extension.
- Precompute data in the app and share it through an App Group container (a small JSON or SQLite file) instead of loading the whole database.
- Test on a real device; the Simulator does not enforce the same limits.

For a notification service extension that attaches an image, download to a file, downsample with ImageIO from the file URL, write the small version, and attach that.

### Q9. What does App Thinning do, and what is the status of on-demand resources?

App Thinning means each device downloads only what it needs. Today it is mainly **slicing**: the App Store creates a variant per device type containing only matching resources, such as `@3x` images for a 3x device, Metal shaders for its GPU family, and asset catalog variants for its memory class. Resources are only sliced if they are in **asset catalogs**. Bitcode, the old third part, was deprecated in Xcode 14 and is no longer used.

**On-demand resources** let you tag assets that the App Store hosts and your app downloads when needed. ODR is deprecated in the iOS 27 SDK, and the replacement is **Apple-hosted Background Assets** (iOS 26+), where asset packs are hosted by the App Store and the system can download them before first launch or in the background. For a new app, I would use Background Assets for large optional content, or my own CDN when I need full control.

### Q10. How do you measure and reduce app size?

**Measure** first, per device variant:

- Export with App Thinning set to all compatible device variants to get the **App Thinning Size Report**, with compressed (download) and uncompressed (install) size for each.
- Check App Store Connect's size per device after processing.
- For the binary, generate a **linker map** and attribute size to modules; for resources, inspect the `.app` bundle and `Assets.car` (`assetutil --info`).

**Reduce** by biggest win:

1. Remove or replace heavy third-party SDKs; check what each adds.
2. Move all images into asset catalogs, remove unused ones, prefer vectors (SF Symbols, PDF or SVG) and HEIF compression for photos.
3. Move large optional content (videos, ML models, level data) to a later download.
4. Build settings: `-Osize`, dead code stripping, strip symbols in the installed product.
5. Look for duplication across the app and extensions. A module linked statically into each of them is stored once per binary; a shared dynamic framework stores it once, at some launch cost.

Then guard it: a CI step that produces the size report on each merge and fails or warns on a budget increase.

### Q11. Why does app size matter to the business?

- **Install conversion**: larger downloads lose users on the product page, especially on slow or metered connections.
- **Cellular downloads**: above a size threshold the App Store asks the user to confirm downloading over cellular (by default), which adds friction.
- **Updates**: every update re-downloads changed parts. A large update pushes users to delay it, which slows adoption of fixes.
- **Storage**: users deleting apps to free space start with the largest ones in Settings.
- **Launch and memory**: a large binary with many frameworks also costs launch time, so size and performance often improve together.

> [!SENIOR]
> Size grows a few hundred kilobytes at a time, through pull requests nobody would reject alone. The only thing that works at team scale is an automated size report per merge with a visible trend and a budget owner who signs off on large additions, such as a new SDK.

### Q12. What drains battery in an iOS app, and how do you reduce it?

The biggest consumers are **CPU**, **networking radios**, **location**, and **GPU and display**. The principle is to do work in **fewer, larger batches** so hardware can return to low-power states.

- **CPU**: avoid polling and frequent timers; add `tolerance` so the system coalesces wake-ups; stop work when off screen; move heavy work to background tasks the system schedules.
- **Network**: batch requests. After each transfer the cellular radio stays powered for several seconds (the "tail"), so twenty small analytics calls cost far more than one batch. Use discretionary background sessions for non-urgent transfers, and respect Low Data Mode.
- **Location**: request the lowest accuracy that works, use `distanceFilter`, significant-change or `CLMonitor`, and stop updates when finished.
- **GPU**: no animations on hidden views, reasonable frame rates for simple effects.

Adapt to `isLowPowerModeEnabled` and `thermalState`. Measure with the Energy Impact gauge, the Power Profiler instrument in Xcode 26+, the Organizer's Battery Usage and Energy reports, and MetricKit.

### Q13. How do you use location without draining the battery?

Choose the cheapest API that meets the product need:

| Need | API | Cost |
| --- | --- | --- |
| Rough city-level location once | `requestLocation()` with `kCLLocationAccuracyKilometer` | Low |
| Notify when the user arrives somewhere | `CLMonitor` conditions (iOS 17+) or region monitoring | Very low, system-managed |
| Track big moves in the background | Significant-change location service | Low, cell-tower based |
| Turn-by-turn or ride tracking | Continuous updates with `CLLocationUpdate.liveUpdates()` (iOS 17+) or `startUpdatingLocation()` | High, GPS |

For continuous tracking: tell the system the activity (`liveUpdates(.automotiveNavigation)`, or `activityType` on `CLLocationManager`) so it can optimise, use a `distanceFilter` with `CLLocationManager`, allow automatic pausing (`liveUpdates` pauses when the user is stationary), drop accuracy when high precision is not needed (for example between trips), and stop updates the moment the session ends. In the background, use `CLBackgroundActivitySession` (iOS 17+) for the live session so the user sees the location indicator and the system knows why you are running.

### Q14. How do you schedule background work in an energy-friendly way?

Let the system decide **when**, and tell it **what** the work needs:

- `BGAppRefreshTask`: short (seconds) refreshes, scheduled based on how often the user opens the app.
- `BGProcessingTask`: longer maintenance such as database cleanup or ML model updates; set `requiresExternalPower` and `requiresNetworkConnectivity` so it runs while charging on a network.
- **Background `URLSession`**: large uploads and downloads continue while the app is suspended, and the system relaunches the app when they finish.
- `BGContinuedProcessingTask` (iOS 26+): for work the user started explicitly, such as exporting a video, that continues after they leave the app with system-visible progress.
- **Silent pushes** are throttled and not guaranteed; do not use them as a timer.

Each task must call `setTaskCompleted(success:)` and handle `expirationHandler` by cancelling work quickly, otherwise the system reduces future opportunities. Never keep the app alive with fake audio or location sessions; App Review rejects it and it costs battery.

### Q15. Design an image pipeline for an infinite feed with a fixed memory budget.

I would aim for a decoded-image budget (for example 50 MB, scaled down using `os_proc_available_memory()` on small devices) and build the pipeline in stages:

1. **Request**: the cell asks for `(url, targetPixelSize)`. Requests are deduplicated by key, so two cells asking for the same image share one task.
2. **Memory cache**: `NSCache` of decoded, downsampled `UIImage`s with cost equal to `bytesPerRow * height`. A hit is returned synchronously to avoid flicker.
3. **Disk cache**: encoded bytes in Caches, evicted by size and age. Disk hits go to the decoder.
4. **Network**: `URLSession` with HTTP caching, limited concurrency, cancellation when the cell is reused or the item is no longer prefetched.
5. **Decode**: ImageIO thumbnail at the target pixel size, off the main actor, with limited parallelism so several large decodes do not spike memory at once.
6. **Delivery**: set the image on the main actor only if the cell still shows that item.

Memory warnings clear the memory tier only. I would measure with Allocations during a long scroll (memory should plateau), watch the hitch ratio, and track memory-limit exits in MetricKit after release.

## Problem solving

### Problem 1: An LRU cache with a byte budget

`NSCache` eviction is not predictable enough for your product team. Implement a thread-safe LRU cache with a total byte budget, O(1) get and set, that can be cleared on memory warnings.

#### Solution

```swift
import Synchronization   // iOS 18+; use OSAllocatedUnfairLock on older targets

final class LRUByteCache<Key: Hashable & Sendable, Value: Sendable>: Sendable {
    private final class Node {
        let key: Key
        var value: Value
        var cost: Int
        weak var prev: Node?   // weak links: the map owns the nodes,
        weak var next: Node?   // so removeAll() leaves no retain cycles
        init(key: Key, value: Value, cost: Int) {
            self.key = key; self.value = value; self.cost = cost
        }
    }

    private struct Storage {
        var map: [Key: Node] = [:]
        var head: Node?   // most recently used
        var tail: Node?   // least recently used
        var totalCost = 0
    }

    private let budget: Int
    private let storage = Mutex(Storage())

    init(budgetBytes: Int) { self.budget = budgetBytes }

    func value(for key: Key) -> Value? {
        storage.withLock { s in
            guard let node = s.map[key] else { return nil }
            Self.moveToFront(node, in: &s)
            return node.value
        }
    }

    func set(_ value: Value, for key: Key, cost: Int) {
        storage.withLock { s in
            if cost > budget {   // would evict everything else and still not fit
                if let old = s.map.removeValue(forKey: key) {
                    Self.unlink(old, in: &s)
                    s.totalCost -= old.cost
                }
                return
            }
            if let node = s.map[key] {
                s.totalCost += cost - node.cost
                node.value = value; node.cost = cost
                Self.moveToFront(node, in: &s)
            } else {
                let node = Node(key: key, value: value, cost: cost)
                s.map[key] = node
                Self.insertAtFront(node, in: &s)
                s.totalCost += cost
            }
            while s.totalCost > budget, let lru = s.tail {
                Self.unlink(lru, in: &s)
                s.map[lru.key] = nil
                s.totalCost -= lru.cost
            }
        }
    }

    func removeAll() {
        storage.withLock { $0 = Storage() }   // drop references in one step
    }

    private static func unlink(_ n: Node, in s: inout Storage) {
        n.prev?.next = n.next
        n.next?.prev = n.prev
        if s.head === n { s.head = n.next }
        if s.tail === n { s.tail = n.prev }
        n.prev = nil; n.next = nil
    }

    private static func insertAtFront(_ n: Node, in s: inout Storage) {
        n.next = s.head
        s.head?.prev = n
        s.head = n
        if s.tail == nil { s.tail = n }
    }

    private static func moveToFront(_ n: Node, in s: inout Storage) {
        guard s.head !== n else { return }
        unlink(n, in: &s)
        insertAtFront(n, in: &s)
    }
}
```

A dictionary gives O(1) lookup and a doubly linked list gives O(1) reordering and eviction from the tail. The links are `weak` because strong links in both directions would be retain cycles and leak every node. The `Mutex` protects all state, so the class is `Sendable` without `@unchecked`; the non-Sendable `Node` class never escapes the lock. Hook `removeAll()` to the memory warning notification, and pass the decoded byte count as `cost`.

### Problem 2: Batch analytics to save energy

Your analytics SDK sends one HTTP request per event, which keeps the radio awake. Design an actor that buffers events and flushes them in batches: when the buffer reaches 50 events, every 60 seconds if anything is buffered, and when the app goes to the background.

#### Solution

```swift
import Foundation

struct AnalyticsEvent: Codable, Sendable {
    let name: String
    let timestamp: Date
}

actor AnalyticsBatcher {
    private var buffer: [AnalyticsEvent] = []
    private var flushTask: Task<Void, Never>?
    private var lastSendFailed = false
    private let maxBatch: Int
    private let interval: Duration
    private let send: @Sendable ([AnalyticsEvent]) async throws -> Void

    init(maxBatch: Int = 50,
         interval: Duration = .seconds(60),
         send: @escaping @Sendable ([AnalyticsEvent]) async throws -> Void) {
        self.maxBatch = maxBatch
        self.interval = interval
        self.send = send
    }

    func track(_ event: AnalyticsEvent) async {
        buffer.append(event)
        // After a failure wait for the timer, or every new event would trigger a retry.
        if buffer.count >= maxBatch && !lastSendFailed {
            await flush()
        } else {
            startTimerIfNeeded()
        }
    }

    private func startTimerIfNeeded() {
        guard flushTask == nil else { return }
        // One timer per batch, not per event: a single wake-up later.
        flushTask = Task { [interval] in
            do {
                try await Task.sleep(for: interval, tolerance: .seconds(10))
            } catch {
                return   // cancelled because a size-triggered flush already ran
            }
            await self.timerFired()
        }
    }

    /// Also call from the scene's background transition, inside a
    /// `beginBackgroundTask` assertion so the request has time to finish.
    func flush() async {
        flushTask?.cancel()
        flushTask = nil
        await sendBuffer()
    }

    private func timerFired() async {
        flushTask = nil   // do not cancel: we are running inside that task
        await sendBuffer()
    }

    private func sendBuffer() async {
        guard !buffer.isEmpty else { return }
        let batch = buffer
        buffer.removeAll()
        do {
            try await send(batch)
            lastSendFailed = false
        } catch {
            // Put events back at the front, capped so a dead network cannot grow memory forever.
            buffer = Array((batch + buffer).suffix(1_000))
            lastSendFailed = true
            startTimerIfNeeded()   // retry even if no new event arrives
        }
    }
}
```

Batching means one radio wake-up per batch instead of one per event. The sleep has a tolerance so the system can coalesce it with other work. The timer path does not cancel its own task, otherwise the network call inside it would see cancellation and fail. Note the actor re-entrancy: `sendBuffer()` copies and clears the buffer **before** the `await`, so events tracked during the send go into a fresh buffer and are not lost. A send that fails after the server received it will be repeated, so give events an ID the server can deduplicate on. For uploads that can wait longer, write batches to disk and send them with a discretionary background `URLSession`.

## Recap

- Footprint is dirty plus compressed memory; clean memory (code, mapped files) does not count. iOS has no swap for apps.
- Jetsam kills without a crash report. Track `MXAppExitMetric` memory exits and the Organizer's Terminations; use `os_proc_available_memory()` for headroom.
- Decoded image memory is width x height x 4 bytes (8 at 16 bits per channel, as for HDR). Downsample from compressed data with ImageIO and decode off the main thread.
- Cache decoded, downsampled images in an `NSCache` or a byte-budgeted LRU, and clear it in one step on memory warnings.
- Leaks finds unreachable memory; Allocations with generations finds abandoned memory; memgraph tools go deeper.
- Extensions have much smaller memory limits: small images, minimal linking, precomputed shared data.
- App Thinning slices asset catalog resources per device; ODR is deprecated, Background Assets is the replacement. Measure with the App Thinning Size Report and a linker map, and guard size in CI.
- Energy: batch work, avoid polling, use timer tolerance, cheapest location API, system-scheduled background tasks, and adapt to Low Power Mode and thermal state.
