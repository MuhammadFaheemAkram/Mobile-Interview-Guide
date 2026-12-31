---
title: Keep long lists smooth
question: A feed with thousands of rows stutters while scrolling. How do you fix it?
summary: "Measure first, then check four things: rows created lazily, stable identity, images decoded at display size, and pages loaded early."
from:
  ios:
    - uikit/table-and-collection-views: "Give your checklist for a smooth-scrolling feed."
    - swiftui/lists-animations-and-performance: "A feed stutters when scrolling on older iPhones. How do you investigate and fix it?"
  android:
    - jetpack-compose/lazy-lists-and-scrolling-performance: "How does `LazyColumn` work under the hood?"
    - jetpack-compose/lazy-lists-and-scrolling-performance: "How do you measure scroll performance, and what numbers do you look at?"
  flutter:
    - performance/performance-optimization: "A screen is janky. Walk me through how you diagnose it."
    - performance/performance-optimization: "How do images cause jank and memory pressure, and how do you fix it?"
  react-native:
    - core-ui/lists-flatlist-sectionlist-and-flashlist: "What causes blank areas during fast scrolling, and how do you reduce them?"
    - core-ui/lists-flatlist-sectionlist-and-flashlist: "Explain FlashList's recycling. How is it different from FlatList?"
checked: 2026-12-24
---

I measure before I change anything: an optimized build, a slow real device, and a recording of the scroll. It shows which thread is late and what it was doing. Then I check the usual four causes: too many rows alive, rows without a stable identity, images decoded larger than they are shown, and pages that load too late. I fix one, and measure again.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| Lazy container | `List`, or `LazyVStack` for moderate lengths | `LazyColumn`, or `RecyclerView` in views | `ListView.builder` or a lazy sliver | `FlashList`, or `FlatList` for simpler lists |
| A row that leaves the screen | `List` reuses its cell, `LazyVStack` doesn't | Its composition is reused by content type | Its element and state are disposed | FlashList reuses the cell, FlatList unmounts it |
| Stable identity | The `Identifiable` id | `key`, plus `contentType` for reuse | `ValueKey` plus `findChildIndexCallback` | `keyExtractor`, plus `getItemType` for reuse |
| Images | Downsample with ImageIO, away from the main thread | Coil decodes at the size of the composable | `cacheWidth` or `cacheHeight`, in physical pixels | expo-image downscales to the view |
| Measure with | Hitches and SwiftUI instruments | Macrobenchmark and a Perfetto trace | Profile mode, UI and raster times in DevTools | JS and UI frame times, looked at separately |
| When you get it wrong | Hitches, then a kill for using too much memory | Dropped frames, and rows that lose state | Jank, and rows that lose state after an insert | Blank rows while the scroll stays smooth |

## iOS

For thousands of rows I use `List`, because it reuses cells and memory stays flat. The usual cause of a hitch is an image: `UIImage(data:)` decodes at first display, on the main thread and at full size. So a `@concurrent` function in my image loader calls `thumbnail`, and I cache the result.

```swift
List(model.posts) { post in           // identity is post.id
    PostRow(post: post)               // loads its thumbnail in .task(id:)
        .onAppear { model.loadMoreIfNeeded(after: post) }
}

nonisolated func thumbnail(from data: Data, maxPixels: Int) -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil)
    else { return nil }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: maxPixels,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,   // decode now, off the main thread
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
}
```

In UIKit I also cancel the load when a cell is reused, and check the id before I set the image. The trap is `AsyncImage` in a long feed. It loads in the background, but it doesn't downsample, so a camera photo in a small row still costs its full bitmap.

## Android

`LazyColumn` prepares the next rows in idle time. In a fast scroll, a row that isn't ready is composed inside the frame that first shows it, so the cost of one row decides how smooth it is. I give every item a key and a content type, keep the row model small and already formatted, and let Paging load ahead.

```kotlin
@Composable
fun Feed(posts: LazyPagingItems<Post>) {
    LazyColumn {
        items(
            count = posts.itemCount,
            key = posts.itemKey { it.id },
            contentType = posts.itemContentType { "post" },
        ) { index ->
            val post = posts[index] ?: return@items   // this read also triggers paging
            Row {
                AsyncImage(post.photoUrl, post.photoLabel, Modifier.size(80.dp))
                Text(post.title)
            }
        }
    }
}
```

The fixed size does two jobs: Coil decodes at that size, and the row doesn't jump when the image arrives. This code has placeholders turned off. With placeholders on, a null needs a row of realistic height. The trap is to judge scrolling in a debug build. Compose is much slower there, so I test a release build with R8 and a Baseline Profile.

## Flutter

`ListView.builder` builds only the rows near the viewport and disposes them when they leave. There is no recycling. In profile mode I look at which bar is tall. A tall UI bar means build, layout or Dart work. A tall raster bar often means large images or expensive layers.

```dart
NotificationListener<ScrollNotification>(
  onNotification: (n) {
    if (n.metrics.extentAfter < 800) feed.loadMore();   // ignores repeated calls
    return false;
  },
  child: ListView.builder(
    itemCount: posts.length,
    findChildIndexCallback: (key) => feed.indexOf((key as ValueKey<String>).value),
    itemBuilder: (_, i) => PostRow(key: ValueKey(posts[i].id), post: posts[i]),
  ),
)

// In PostRow
Image.network(post.photoUrl, width: 80, height: 80, fit: BoxFit.cover,
    cacheWidth: (80 * MediaQuery.devicePixelRatioOf(context)).round())
```

If all rows have the same height, I also set `itemExtent`, so the list doesn't have to measure them. The trap is `shrinkWrap: true` to put the list inside another scroll view. It then builds and lays out every row at once, and the list is no longer lazy. I use a `CustomScrollView` with slivers.

## React Native

I measure two threads. Native scrolling runs on the main thread, and new rows are rendered on the JS thread. A busy JS thread gives blank rows, and a busy main thread gives a real stutter. For a large feed I use FlashList, which re-renders a mounted cell with a new item.

```tsx
<FlashList
  data={posts}
  keyExtractor={(post) => post.id}
  renderItem={({ item }) => <PostRow post={item} />}
  onEndReached={loadMore}   // ignores calls while a page is loading
/>

const PostRow = memo(function PostRow({ post }: { post: Post }) {
  return (
    <View style={styles.row}>
      <Image source={post.photoUrl} recyclingKey={post.id} style={styles.photo} />
      <Text>{post.title}</Text>
    </View>
  );
});
```

`Image` comes from expo-image, and `recyclingKey` clears the old photo when a cell gets a new post. The trap is to raise `windowSize` in FlatList first. That renders more rows in advance, on the same JS thread that was already late. I make the row cheaper first, and keep the JS thread free while scrolling.

## Changing platform

- **From iOS or RecyclerView to Flutter:** there is no cell to reuse and no `prepareForReuse`. State inside a row is lost when it scrolls away, unless you keep it alive or store it outside.
- **From Flutter to React Native with FlashList:** the opposite. State inside a row stays with the cell and appears on another post. Use `useRecyclingState`, or keep that state outside the row.
- **From native to React Native:** a perfectly smooth scroll can still show empty space. Watch the JS frame rate, not only the UI frame rate.
- **From SwiftUI to Compose:** without a `key`, an item is identified by its position. Insert one post at the top, and remembered state moves to the wrong post.

## What a lead adds

Agree on one slow reference device and one number, such as the hitch ratio or the 95th percentile frame time. Then run a scripted scroll of the feed in CI, so a heavy new row fails a build and not a release. I also ask the backend for two things that no client fix can replace: image URLs in the size we show, and the width and height of each image, so rows never change height while loading.
