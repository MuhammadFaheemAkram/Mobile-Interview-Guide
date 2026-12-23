---
title: "Lists: FlatList, SectionList & FlashList"
summary: How virtualised lists render only a window of rows, how FlatList's mount-and-unmount model differs from FlashList v2's cell recycling, and how to tune, paginate, measure and debug long lists at senior level.
level: advanced
tags: [react-native, lists, flatlist, sectionlist, flashlist, virtualisation, performance]
---

## Overview

Almost every app is a list: a feed, a chat, search results, a settings screen. Rendering 5,000 rows with `items.map()` inside a `ScrollView` creates 5,000 React elements, 5,000 shadow nodes in Fabric's C++ tree and 5,000 native views, on every platform, before the first frame. Memory and start time explode. A **virtualised list** renders only the rows near the viewport and fills the rest of the scroll content with empty space of the right size.

React Native gives you three tools:

- **`FlatList`**: the core virtualised list for a flat array. Built on `VirtualizedList`.
- **`SectionList`**: the same engine with grouped data and section headers.
- **`FlashList`** (Shopify, `@shopify/flash-list`): a third-party list that **recycles** cells instead of mounting and unmounting them. Version 2 (2025) was rewritten for the New Architecture, needs no size estimates and adds masonry layout.

Interviewers ask about lists because they expose whether you understand React rendering under load: why rows flash blank during a fast fling, why a checkbox state jumps to another row, why `onEndReached` fires three times, why a list re-renders every row when one item changes, and when you would pick FlashList over FlatList. A senior answer also covers measurement (how you know the list is janky), item types, pagination and chat-style lists.

This topic covers the list components. Re-render mechanics are in the state and render cycle topic, memoisation in the memoisation and React Compiler topic, and server pagination in the TanStack Query topic.

## How it works under the hood

### Why a ScrollView is not a list

`ScrollView` renders **all** its children. It is right for a screen of mixed content that fits in a few viewports (a profile page, a form). For data of unknown or large length, use a list component. The rule of thumb: if the content comes from an array whose length you do not control, it is a list.

### VirtualizedList: the render window

`FlatList` and `SectionList` are thin wrappers over `VirtualizedList`. It keeps a **render window**: a contiguous range of item indices that are mounted. Everything outside the window is replaced by spacer views whose height is the estimated or measured height of the missing rows.

The window is measured in **viewport lengths**. `windowSize={21}` (the default) means the visible area plus up to 10 screens above and 10 below. As you scroll, the list:

1. Reads the scroll offset from the native scroll event.
2. Computes the new window from known row offsets.
3. Schedules rendering of new rows in batches (`maxToRenderPerBatch`, default 10, every `updateCellsBatchingPeriod`, default 50 ms) at a lower priority than user interaction.
4. **Unmounts** rows that fell out of the window. Their React state is destroyed and their native views are released.

```mermaid
flowchart TB
  A["Rows far above: spacer only"] --> B["Rows above viewport: mounted"]
  B --> C["Visible viewport"]
  C --> D["Rows below viewport: mounted"]
  D --> E["Rows far below: spacer only"]
  F["Scroll event"] --> G["Recompute window"]
  G --> H["Mount new rows in batches"]
  G --> I["Unmount rows outside window"]
```

### How FlatList knows row positions

To compute the window, the list needs every row's offset. It learns heights by **measuring** rows after they mount (`onLayout` on each cell). Until a row has been measured, offsets below it are estimates, which is why `scrollToIndex` to an unmeasured row can land in the wrong place or throw.

`getItemLayout` removes measurement entirely for fixed-height rows: you return `{ length, offset, index }` and the list computes positions arithmetically. It is the single biggest FlatList optimisation when rows have a known height.

### Why fast scrolling shows blank areas

Rendering new rows happens on the **JS thread**: React must call your `renderItem`, reconcile, and commit through Fabric before the UI thread can mount views. Scrolling happens on the **UI thread** and never waits for JS. If you fling faster than JS can render batches, the viewport reaches spacer areas that have no content yet: blank space. Bigger windows reduce blanks but cost memory and JS time; cheaper rows reduce blanks for free.

### FlatList is a PureComponent

`VirtualizedList` only re-renders when its props change shallowly. If `renderItem` reads something that is not in `data` (a selected id in parent state), the list will not re-render when it changes. Pass it through `extraData`. Conversely, if you pass a new `renderItem` arrow function every render, every visible row re-renders on every parent render.

### FlashList v2: recycling instead of unmounting

FlashList keeps a **pool of cells** per item type. When a row scrolls out, its cell is not unmounted: the same React component instance (and the same native views) is moved to the new position and re-rendered with the new item's props. Mounting is the expensive part (creating shadow nodes, native views, running effects), so reusing cells means far less work per scrolled row.

Key mechanics of v2:

- **New Architecture only.** It relies on Fabric's synchronous layout: it renders cells, measures them in a layout effect, and corrects positions **before the frame is painted**. That is why v2 needs no `estimatedItemSize` (the v1 prop is deprecated and ignored).
- **Item types.** `getItemType` returns a type per item ("text", "image", "ad"). Each type has its own recycle pool, so an image cell is never reused for a text row. `maxItemsInRecyclePool` caps a pool when you have many types.
- **Masonry** is a `masonry` prop on `FlashList` (the separate `MasonryFlashList` is deprecated); `optimizeItemArrangement` reorders items to balance column heights.
- **`maintainVisibleContentPosition`** is on by default, so prepending items (older chat messages) does not jump the content. With `startRenderingFromBottom`, chat lists no longer need `inverted`.
- **`onStartReached`** for loading content at the top.
- New hooks: `useRecyclingState` (state that resets when dependencies change, for example the item id), `useLayoutState` (state whose change tells the list to re-measure), `useMappingHelper` (recycling-friendly keys for `.map()` inside a cell), and `useFlashListContext`.
- The ref type is `FlashListRef<T>`, with methods such as `scrollToIndex`, `getVisibleIndices` and `getLayout`.

### Recycling means state follows the cell, not the item

This is the most important consequence. A `useState` inside a recycled row belongs to the **cell**, so when the cell is reused for item 57, it still holds item 3's state. An "expanded" flag or a half-typed comment appears on the wrong row. In FlatList the same bug happens differently: state is **lost** when the row unmounts. In both, keep row state outside the row (keyed by item id in a parent store), or in FlashList use `useRecyclingState(initial, [item.id])`.

### Comparison with UIKit and Flutter

| | UIKit `UICollectionView` | Flutter `ListView.builder` | RN `FlatList` | RN `FlashList` v2 |
| --- | --- | --- | --- | --- |
| Strategy | Recycle cells by reuse identifier | Build lazily, dispose off-screen elements beyond `cacheExtent` | Mount a window, unmount outside it | Recycle cells by item type |
| Off-screen state | Kept in the cell, must be reset in `prepareForReuse` | Lost unless `AutomaticKeepAliveClientMixin` | Lost on unmount | Kept in the cell; reset with `useRecyclingState` |
| Sizes | Self-sizing via Auto Layout, or fixed | Measured by slivers, `itemExtent` for fixed | Measured after mount, or `getItemLayout` | Measured synchronously before paint |
| Equivalent of reuse id | `reuseIdentifier` | Not applicable | Not applicable | `getItemType` |
| Prefetch | `UICollectionViewDataSourcePrefetching` | `cacheExtent` | `windowSize` | `drawDistance` |

> [!NOTE]
> **Coming from Flutter or iOS:** FlatList behaves like Flutter's `ListView.builder` (lazy build, dispose off-screen, state lost unless kept alive). FlashList behaves like `UICollectionView` with `dequeueReusableCell(withReuseIdentifier:)`: `getItemType` is your reuse identifier and `useRecyclingState` is your `prepareForReuse`. The bug classes carry over exactly: Flutter developers lose state on scroll, UIKit developers see stale state in a reused cell.

### SectionList

`SectionList` takes `sections: Array<{ title, data: Item[] }>` and flattens them internally into one virtualised sequence of headers, items and footers. `renderSectionHeader` draws headers; `stickySectionHeadersEnabled` makes them stick (on by default only on iOS, following the platform convention). FlashList has no section component: you flatten sections yourself into a typed array, use `getItemType` to separate headers from rows, and pass header indices to `stickyHeaderIndices`.

### Keys

Lists need a stable identity per item. `keyExtractor` returns a string key; without it, FlatList reads `item.key`, then `item.id`, then falls back to the index with a warning. Index keys break when items are inserted or removed: React matches rows by position, so state and animations attach to the wrong data. Keys and identity are covered in depth in the reconciliation topic.

In FlashList, do **not** put a `key` prop on the root of the item you render: a changing key forces React to unmount and remount the cell, which defeats recycling. FlashList manages cell keys itself; your `keyExtractor` tells it which item is which for layout and `maintainVisibleContentPosition`.

## Code examples

### A tuned FlatList with fixed-height rows

```tsx
import { memo, useCallback } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View, type ListRenderItem } from 'react-native';

type Contact = { id: string; name: string; phone: string };

const ROW_HEIGHT = 64;

// memo: a row re-renders only when its own props change.
const ContactRow = memo(function ContactRow({
  contact,
  selected,
  onPress,
}: {
  contact: Contact;
  selected: boolean;
  onPress: (id: string) => void;
}) {
  return (
    <Pressable
      onPress={() => onPress(contact.id)}
      style={[styles.row, selected && styles.selected]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text style={styles.name}>{contact.name}</Text>
      <Text style={styles.phone}>{contact.phone}</Text>
    </Pressable>
  );
});

export function ContactList({
  contacts,
  selectedId,
  onSelect,
}: {
  contacts: Contact[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  // Stable function identity so FlatList and rows do not re-render needlessly.
  // With the React Compiler enabled, this manual useCallback is unnecessary.
  const renderItem = useCallback<ListRenderItem<Contact>>(
    ({ item }) => (
      <ContactRow contact={item} selected={item.id === selectedId} onPress={onSelect} />
    ),
    [selectedId, onSelect],
  );

  return (
    <FlatList
      data={contacts}
      renderItem={renderItem}
      keyExtractor={(item) => item.id}
      // Fixed height: positions are computed, never measured.
      getItemLayout={(_, index) => ({ length: ROW_HEIGHT, offset: ROW_HEIGHT * index, index })}
      // Render about one screen first for a fast first paint.
      initialNumToRender={12}
      // Smaller window: less memory, more risk of blanks on very fast flings.
      windowSize={11}
      ItemSeparatorComponent={Separator}
      ListEmptyComponent={<Text style={styles.empty}>No contacts yet</Text>}
    />
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

const styles = StyleSheet.create({
  row: { height: ROW_HEIGHT, paddingHorizontal: 16, justifyContent: 'center' },
  selected: { backgroundColor: '#e8f0fe' },
  name: { fontSize: 16, fontWeight: '600' },
  phone: { fontSize: 13, color: '#666' },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: '#ddd' },
  empty: { padding: 24, textAlign: 'center' },
});
```

Note that `getItemLayout` must include separators in its arithmetic if they have height. Here the separator is a hairline and is ignored for simplicity; in production compute `offset` with the separator height added.

### A FlashList v2 feed with several item types

```tsx
import { FlashList } from '@shopify/flash-list';
import { Image, Text, View } from 'react-native';

type FeedItem =
  | { kind: 'text'; id: string; body: string }
  | { kind: 'photo'; id: string; uri: string; aspectRatio: number }
  | { kind: 'ad'; id: string; campaignId: string };

export function Feed({
  items,
  onLoadMore,
}: {
  items: FeedItem[];
  onLoadMore: () => void;
}) {
  return (
    <FlashList
      data={items}
      keyExtractor={(item) => item.id}
      // One recycle pool per kind: a photo cell is never reused for a text post.
      getItemType={(item) => item.kind}
      renderItem={({ item }) => {
        switch (item.kind) {
          case 'text':
            return <Text style={{ padding: 16 }}>{item.body}</Text>;
          case 'photo':
            return (
              <Image
                source={{ uri: item.uri }}
                style={{ width: '100%', aspectRatio: item.aspectRatio }}
              />
            );
          case 'ad':
            return <AdSlot campaignId={item.campaignId} />;
        }
      }}
      onEndReached={onLoadMore}
      onEndReachedThreshold={0.5}
      // No estimatedItemSize: v2 measures synchronously before paint.
    />
  );
}

function AdSlot({ campaignId }: { campaignId: string }) {
  return (
    <View style={{ height: 120, margin: 16, backgroundColor: '#f2f2f2' }}>
      <Text>Sponsored: {campaignId}</Text>
    </View>
  );
}
```

### Row state that survives recycling correctly

```tsx
import { useRecyclingState } from '@shopify/flash-list';
import { Pressable, Text, View } from 'react-native';

type Post = { id: string; title: string; body: string };

export function ExpandablePost({ post }: { post: Post }) {
  // Resets to false whenever this cell is reused for a different post id.
  // A plain useState here would carry "expanded" over to an unrelated post.
  const [expanded, setExpanded] = useRecyclingState(false, [post.id]);

  return (
    <View style={{ padding: 16 }}>
      <Text style={{ fontWeight: '600' }}>{post.title}</Text>
      <Text numberOfLines={expanded ? undefined : 2}>{post.body}</Text>
      <Pressable onPress={() => setExpanded((value) => !value)}>
        <Text style={{ color: '#1a73e8' }}>{expanded ? 'Show less' : 'Show more'}</Text>
      </Pressable>
    </View>
  );
}
```

`useRecyclingState` also tells FlashList that the layout may change when the state changes, so the expanded cell is re-measured. If the state must survive scrolling far away and back, keep it in a parent map keyed by `post.id` instead.

### SectionList with sticky headers

```tsx
import { SectionList, Text, View } from 'react-native';

type Country = { code: string; name: string };
type Section = { title: string; data: Country[] };

export function CountryPicker({
  sections,
  onPick,
}: {
  sections: Section[];
  onPick: (code: string) => void;
}) {
  return (
    <SectionList
      sections={sections}
      keyExtractor={(item) => item.code}
      renderItem={({ item }) => (
        <Text style={{ padding: 12 }} onPress={() => onPick(item.code)}>
          {item.name}
        </Text>
      )}
      renderSectionHeader={({ section }) => (
        <View style={{ backgroundColor: '#fafafa', padding: 8 }}>
          <Text style={{ fontWeight: '700' }}>{section.title}</Text>
        </View>
      )}
      // Default is true on iOS only; set it explicitly for consistent behaviour.
      stickySectionHeadersEnabled
    />
  );
}
```

### Infinite scroll that does not fire twice

```tsx
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Text } from 'react-native';

type Page<T> = { items: T[]; nextCursor: string | null };
type Order = { id: string; total: string };

export function OrderHistory({ fetchPage }: { fetchPage: (cursor: string | null) => Promise<Page<Order>> }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // A ref, not state: it must flip synchronously, before React re-renders.
  const loading = useRef(false);

  const loadMore = useCallback(async () => {
    if (loading.current || !hasMore) return;     // onEndReached can fire several times
    loading.current = true;
    try {
      const page = await fetchPage(cursor);
      setOrders((previous) => [...previous, ...page.items]);
      setCursor(page.nextCursor);
      setHasMore(page.nextCursor !== null);
    } finally {
      loading.current = false;
    }
  }, [cursor, hasMore, fetchPage]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const page = await fetchPage(null);
      setOrders(page.items);
      setCursor(page.nextCursor);
      setHasMore(page.nextCursor !== null);
    } finally {
      setRefreshing(false);
    }
  }, [fetchPage]);

  return (
    <FlatList
      data={orders}
      keyExtractor={(order) => order.id}
      renderItem={({ item }) => <Text style={{ padding: 16 }}>{item.total}</Text>}
      onEndReached={loadMore}
      onEndReachedThreshold={0.5}            // half a viewport from the end
      refreshing={refreshing}                  // built-in pull to refresh
      onRefresh={refresh}
      ListFooterComponent={hasMore ? <ActivityIndicator style={{ margin: 16 }} /> : null}
      onLayout={() => {
        if (orders.length === 0) void loadMore();   // first page
      }}
    />
  );
}
```

In production, `useInfiniteQuery` from TanStack Query handles cursors, deduplication and refetching; that is covered in the TanStack Query topic. The ref guard is still the right answer when asked to build it by hand.

### Viewability for impressions and autoplay

```tsx
import { useRef } from 'react';
import { FlatList, Text, type ViewToken } from 'react-native';

type Story = { id: string; headline: string };

export function StoryList({ stories, track }: { stories: Story[]; track: (id: string) => void }) {
  // Both the config and the callback must keep the same identity for the list's lifetime.
  // Changing onViewableItemsChanged on the fly throws an invariant error.
  const viewabilityPairs = useRef([
    {
      viewabilityConfig: { itemVisiblePercentThreshold: 60, minimumViewTime: 500 },
      onViewableItemsChanged: ({ changed }: { changed: ViewToken<Story>[] }) => {
        for (const token of changed) {
          if (token.isViewable && token.item) track(token.item.id);
        }
      },
    },
  ]);

  return (
    <FlatList
      data={stories}
      keyExtractor={(story) => story.id}
      renderItem={({ item }) => <Text style={{ padding: 24 }}>{item.headline}</Text>}
      viewabilityConfigCallbackPairs={viewabilityPairs.current}
    />
  );
}
```

The callback closes over the first `track`. If `track` can change, read it through a ref updated on every render, or use `useEffectEvent` (React 19.2) for the handler.

### A masonry grid with FlashList v2

```tsx
import { FlashList } from '@shopify/flash-list';
import { Image } from 'react-native';

type Pin = { id: string; uri: string; aspectRatio: number };

export function PinGrid({ pins }: { pins: Pin[] }) {
  return (
    <FlashList
      data={pins}
      masonry                       // replaces the deprecated MasonryFlashList
      numColumns={2}
      optimizeItemArrangement       // balance column heights by reordering
      keyExtractor={(pin) => pin.id}
      renderItem={({ item }) => (
        <Image
          source={{ uri: item.uri }}
          style={{ width: '100%', aspectRatio: item.aspectRatio, borderRadius: 8 }}
        />
      )}
    />
  );
}
```

## Pitfalls and interview traps

> [!TRAP]
> "FlatList recycles rows like `UITableView`." It does not. FlatList mounts and unmounts rows inside a window; FlashList recycles. The consequences differ: FlatList loses row state on scroll, FlashList keeps it on the wrong item. Saying which list does which is a quick seniority signal.

> [!TRAP]
> A selected row does not highlight when selection changes. `renderItem` reads `selectedId` from parent state, but `data` did not change, so the PureComponent list skips rendering. Pass `extraData={selectedId}` or include `selectedId` in the dependency array of a memoised `renderItem` (a new function identity also triggers a re-render).

> [!TRAP]
> Putting `key={item.id}` on the root element returned by a FlashList `renderItem`. Each reuse gets a new key, React unmounts and remounts the subtree, and recycling silently stops working. Use `keyExtractor` for identity and let FlashList key the cells.

> [!WARNING]
> Nesting a vertical `FlatList` inside a vertical `ScrollView` disables virtualisation: the outer scroll view gives the list unlimited height, so it renders every row. React Native warns "VirtualizedLists should never be nested inside plain ScrollViews with the same orientation". Use the list's `ListHeaderComponent` and `ListFooterComponent` for the surrounding content.

> [!TRAP]
> `onEndReached` firing multiple times is expected, not a bug: it can fire on layout, on each scroll event near the end and again after new data arrives. Guard with an in-flight ref and a `hasMore` flag. Guarding with state alone races, because state updates are not visible until the next render.

> [!WARNING]
> Inline heavy work in `renderItem` (date formatting, sorting, regex) runs on the JS thread for every row in every batch. During a fling it competes with rendering the next batch and causes blank areas. Precompute derived fields when data arrives, not during render.

> [!TRAP]
> `removeClippedSubviews` is not a free win. It detaches off-screen native views, which saves memory on Android (where it is on by default) but has historically caused missing content bugs, especially with sticky headers and transforms. Measure before enabling it on iOS.

> [!TRAP]
> Using `inverted` for chat and then wondering why accessibility order, `ListHeaderComponent` and scroll indicators behave upside down. `inverted` flips the list with a transform. FlashList v2 offers `maintainVisibleContentPosition` with `startRenderingFromBottom` as a non-inverted alternative.

## Interview questions

### Q1. Why can you not render a long list with `ScrollView` and `map`?

Because `ScrollView` renders every child immediately. For 5,000 items React creates 5,000 elements, Fabric creates 5,000 shadow nodes in its C++ tree and runs layout for all of them, and the platform creates 5,000 native views. That costs start time, JS heap, native memory and layout time, all before the first frame, and every update re-renders the whole tree.

A virtualised list renders only the rows near the viewport and represents the rest as empty space of the right size, so cost is proportional to what is visible, not to data size. `ScrollView` is still right for a bounded screen of mixed content such as a settings page or a form. My rule is: if the length comes from data I do not control, it is a list component.

### Q2. How does FlatList decide which rows to render?

It is built on `VirtualizedList`, which keeps a **render window**: a contiguous range of indices that are mounted, measured in viewport lengths by `windowSize` (default 21: the screen plus ten above and ten below). On scroll, it reads the offset, computes which indices should be in the window from known row offsets, renders new rows in batches of `maxToRenderPerBatch` with low priority, and unmounts rows that left the window. Spacer views stand in for everything outside.

Row offsets come from measuring each cell after it mounts, unless you provide `getItemLayout`. `initialNumToRender` controls the first batch, which matters for time to first content. The design deliberately keeps scrolling on the UI thread and rendering on the JS thread, so scrolling is always smooth but content can lag behind: that lag is the blank area you see on a fast fling.

### Q3. What causes blank areas during fast scrolling, and how do you reduce them?

Scrolling runs on the UI thread and does not wait for JavaScript. New rows must be rendered by React on the JS thread, committed through Fabric and mounted natively. If the user flings faster than JS can produce batches, the viewport reaches spacers with no content.

Reductions, in order of value: make rows cheaper (no heavy computation in render, smaller trees, memoised rows, avoid inline images without fixed sizes), provide `getItemLayout` so the list does not wait for measurement, keep the JS thread free during scroll (no expensive effects or logging on scroll events), switch to FlashList so most scrolled rows reuse a mounted cell instead of mounting a new one, and only then raise `windowSize` or `maxToRenderPerBatch`, which trade memory and JS time for fewer blanks. I measure with the Frames track in the React Native DevTools Performance panel and look at JS frame time while flinging, not just at the visual result.

### Q4. What does `getItemLayout` do and when can you use it?

It tells the list each row's length and offset without measuring. FlatList calls it with the data and an index and expects `{ length, offset, index }`. With it, the list can compute the window arithmetically, jump to any index with `scrollToIndex` immediately, and skip the asynchronous measurement pass.

You can use it when row heights are known in advance: fixed heights, or heights you can compute from data (for example a known header height plus fixed rows). Remember separators and headers: `offset` must include them or positions drift. When heights are truly dynamic (wrapped text, images with unknown aspect ratio), do not fake it; inaccurate layouts cause overlapping or jumping rows. That case is where FlashList v2's synchronous measurement shines.

### Q5. Explain FlashList's recycling. How is it different from FlatList?

FlatList mounts rows when they enter the window and unmounts them when they leave. Mounting a row creates React fibers, Fabric shadow nodes, native views and runs effects, and unmounting tears them down. During scrolling that churn is most of the cost.

FlashList keeps a pool of mounted cells per item type. When a row leaves the viewport, its cell goes back to the pool; when a new row enters, FlashList takes a cell of the same type and re-renders it with the new item's props. React sees a prop update on an existing component instead of a mount, and the native views are reused. It is the same idea as `UICollectionView` reuse identifiers, with `getItemType` playing the role of the reuse identifier.

Version 2 adds that it is New Architecture only and measures cells synchronously in a layout effect, correcting positions before paint, so you no longer pass `estimatedItemSize`. The trade-off is the reuse contract: anything a row keeps locally (state, refs, animated values, in-flight image loads) must be reset when the item changes.

> [!SENIOR]
> I frame the choice by measurement, not fashion: FlatList is fine for a few hundred simple rows. For large or heterogeneous feeds, chat, grids and masonry, FlashList v2 usually wins on JS frame time and memory. I would prove it on a low-end Android device with a scripted fling, comparing dropped JS frames before and after, because that is the device class where list performance is decided.

### Q6. A user expands a post, scrolls down, and a different post appears expanded. What is happening and how do you fix it?

That is the recycling bug. The list is FlashList (or any recycling list), and `expanded` is `useState` inside the row component. The state belongs to the cell instance, and the cell was reused for a different post, so it kept `expanded = true`.

Fixes: use `useRecyclingState(false, [post.id])`, which resets the state when the item id changes and also tells FlashList to re-measure; or lift the state into the parent as a `Set` or map of expanded ids, which also keeps it when the user scrolls far away and back. The FlatList version of the same bug is the opposite symptom: the post collapses again when you scroll away and back, because the row unmounted. Lifting state fixes both.

### Q7. Why does `onEndReached` fire more than once, and how do you build reliable infinite scroll?

`onEndReached` fires whenever the distance from the end crosses `onEndReachedThreshold` (measured in viewport lengths, default 2): on initial layout if the content is short, on scroll events near the end, and again after the new page renders if the content still does not fill past the threshold. It is a hint, not an event you get once.

A reliable implementation keeps an in-flight flag in a ref (so it flips synchronously), a `hasMore` flag from the server cursor, and ignores calls while loading or when exhausted. It shows a footer spinner, handles errors with a retry button in the footer instead of retrying automatically in a loop, and deduplicates items by id when merging pages because cursors and live inserts can overlap. In production I use TanStack Query's `useInfiniteQuery`, which provides `fetchNextPage`, `hasNextPage` and `isFetchingNextPage` and already deduplicates concurrent fetches.

### Q8. What is `extraData` and why does FlatList need it?

`VirtualizedList` is a PureComponent: it re-renders only when its props change shallowly. If a row's rendering depends on something outside `data` (a selected id, a theme flag, a "now" timestamp), changing that value does not change any list prop, so visible rows keep stale output. `extraData` is a prop whose only job is to make the list re-render when it changes.

If you memoise `renderItem` with `useCallback` and include the dependency in its array, the new function identity also triggers a re-render, so `extraData` becomes redundant. What you must avoid is mutating `data` in place: the array reference stays the same and the list never updates. Always create a new array.

### Q9. What is wrong with this code?

```tsx
function Messages({ messages }: { messages: Message[] }) {
  const [seen, setSeen] = useState<Set<string>>(new Set());
  return (
    <FlatList
      data={messages}
      renderItem={({ item }) => <Row item={item} seen={seen.has(item.id)} />}
      onViewableItemsChanged={({ viewableItems }) => {
        setSeen(new Set([...seen, ...viewableItems.map((token) => token.key)]));
      }}
    />
  );
}
```

Three problems. First, `onViewableItemsChanged` is a new function every render, and FlatList does not support changing it on the fly: it throws an invariant error after the first re-render. Keep it stable with `useRef` or `viewabilityConfigCallbackPairs` in a ref. Second, the callback reads `seen` from the closure, so even if it were stable it would read a stale set; use the updater form `setSeen((previous) => ...)`. Third, there is no `keyExtractor`, so `token.key` falls back to `item.key`, `item.id` or the index. Add `keyExtractor={(item) => item.id}`.

There is also a performance smell: updating parent state on every viewability change re-renders the list and all visible rows. For read receipts, I would batch the ids in a ref and flush to the store on an interval or on blur.

### Q10. How do you build a chat list that opens at the newest message and loads history when scrolling up?

The classic approach is `FlatList` with `inverted`: it renders index 0 at the bottom by flipping the list, so newest-first data appears naturally, and "load older" becomes `onEndReached`. It works but flips things you may not expect: header and footer swap, accessibility traversal and some gestures need care.

With FlashList v2 I can keep data in chronological order and use `maintainVisibleContentPosition` with `startRenderingFromBottom`, plus `onStartReached` to load older messages. Because maintaining position is on by default, prepending a page of history does not move what the user is reading. Either way, the senior details are: stick to the bottom only when the user is already near the bottom (otherwise show a "new messages" pill), key messages by a stable client id so an optimistic message does not remount when the server id arrives, and give each message type its own `getItemType`.

### Q11. How would you implement sections with sticky headers in FlashList, which has no SectionList?

Flatten the sections into one array of a discriminated union, for example `{ kind: 'header', title }` and `{ kind: 'row', item }`. Compute the header indices while flattening and pass them as `stickyHeaderIndices`. Use `getItemType={(entry) => entry.kind}` so header cells and row cells have separate recycle pools. Render by switching on `kind`.

Flattening is a `useMemo` over the sections (or automatic with the React Compiler), and it is cheap compared to rendering. This is also more flexible than `SectionList`: you can insert ads, dividers or "load more" rows as other kinds without fighting the section shape. In v2, sticky headers are animated, which removed the gaps v1 showed between consecutive sticky headers.

### Q12. When is `keyExtractor` with index acceptable, and when does it break?

Index keys are acceptable only for static lists that never reorder, insert or delete: a fixed menu. They break whenever the order changes. React matches rows by key, so after inserting at the top every row's key now points to different data: local state, focus, text input contents and layout animations attach to the wrong item, and every row re-renders because its props changed.

Use a stable id from the data. If the server does not provide one, generate a client id when the item is created (not during render) and keep it. For optimistic items, generate a client id and keep it as the key after the server responds, mapping the server id separately, so the row does not remount when the request completes.

### Q13. A product grid of 2,000 items with images stutters on mid-range Android. How do you investigate?

I start by measuring rather than guessing: release build on the device, React Native DevTools Performance panel with the Frames track, scripted flings. I check whether the JS frame time or the UI frame time is the problem.

If JS is the bottleneck: profile which components render during scroll, make cells cheaper, memoise them, move per-row computation out of render, and switch to FlashList with `numColumns` so cells are recycled. If the UI thread is the bottleneck: images are the usual suspect. Decoding full-size photos into small thumbnails costs main-thread time and memory, so request server-resized images, use an image library with memory and disk caching and downsampling (covered in the images topic), and avoid shadows and overdraw in each cell.

Then I verify memory with the Android Studio profiler while scrolling to the end and back, because image grids often leak native bitmap memory. Each change is measured separately so I can tell the team which one mattered.

### Q14. What does `windowSize` trade off? Would you ever lower it?

`windowSize` is how many viewport lengths of rows stay mounted. A large window means more rows are ready when the user scrolls, so fewer blank areas, but more memory and more JS work to render and keep rows that may never be seen. A small window saves memory and initial work but shows blanks on fast scrolls.

I lower it (for example to 5 to 11) for lists of heavy rows such as video previews, maps or large images, where memory pressure is the real risk, especially on Android devices with little RAM. I raise it rarely and only after making rows cheaper, because a bigger window treats the symptom. For FlashList, the equivalent knob is `drawDistance` in pixels, and recycling makes the trade-off less painful.

### Q15. How does list virtualisation interact with accessibility and testing?

Rows outside the window do not exist in the native hierarchy, so a screen reader cannot reach them until the list renders them, and VoiceOver or TalkBack scrolling must trigger rendering. Lists handle this, but custom headers, inverted lists and nested scroll views can break the reading order. Test with the screen reader on, not just visually.

For tests, the same fact matters: in React Native Testing Library, only rendered rows are queryable. A test that looks for item 500 must scroll first or set `initialNumToRender` high in the test. In end-to-end tests with Detox or Maestro, scroll until visible rather than asserting on off-screen rows. Testing strategy is covered in the testing topics.

### Q16. What does this render after the button is pressed?

```tsx
function Todos() {
  const [todos, setTodos] = useState([{ id: '1', title: 'Buy milk' }]);
  return (
    <>
      <Button
        title="Add"
        onPress={() => {
          todos.push({ id: String(todos.length + 1), title: 'New' });
          setTodos(todos);
        }}
      />
      <FlatList data={todos} keyExtractor={(t) => t.id} renderItem={({ item }) => <Text>{item.title}</Text>} />
    </>
  );
}
```

Still only "Buy milk". The handler mutates the existing array and passes the same reference to `setTodos`. React compares state with `Object.is`, sees no change and bails out of re-rendering, and even if something else re-rendered the component, FlatList would see the same `data` reference and skip. The array now has two items in memory but the UI shows one. The fix is `setTodos((previous) => [...previous, { id: String(Date.now()), title: 'New' }])`, or any new array. Immutability is not style in React; it is how change is detected.

### Q17. When would you pick FlashList, FlatList or a plain ScrollView for a new screen? How do you make that a team standard?

`ScrollView` for bounded content of mixed shape that fits in a few screens. `FlatList` or `SectionList` for simple, homogeneous lists of moderate size where you want zero dependencies, or for code that must stay in the core. `FlashList` v2 as the default for feeds, chat, grids, masonry and any list that can grow large or has mixed item types.

To make it a standard, I would write a short decision note in the design system docs, provide a wrapped `AppList` component that sets sensible defaults (key extraction from `id`, empty and error states, pagination footer), add a lint rule that flags `ScrollView` with `.map()` over a prop array, and include a list performance check in the release checklist for screens that changed. The value is consistency: every list handles empty, error, loading and pagination the same way.

> [!SENIOR]
> Migrating an existing app from FlatList or FlashList v1 to v2 is mostly mechanical (drop estimates, change the ref type to `FlashListRef`, replace `MasonryFlashList` with the `masonry` prop), but recycling exposes latent bugs: row-local state, uncancelled image loads and animated values that assume a fresh mount. I would migrate screen by screen behind a flag and audit each row component for local state before switching.

### Q18. How do you scroll to a specific item reliably?

With fixed heights, provide `getItemLayout` and call `listRef.current?.scrollToIndex({ index, animated: true })`. Without it, FlatList may not know the offset of an unmeasured row and calls `onScrollToIndexFailed`; the standard recovery is to scroll to the approximate offset it gives you (`averageItemLength * index`), wait for rows to render, then retry `scrollToIndex`.

FlashList v2 improved `scrollToIndex` precision because it measures synchronously and corrects layout, and its ref (`FlashListRef<T>`) exposes `scrollToItem`, `getVisibleIndices` and `getLayout`. For "scroll to message from a push notification" in chat, the robust approach is to load the window of data around that message first, render it, then scroll, and highlight the target so the user sees where they landed.

## Problem solving

### Problem 1: Fix the selection bug and the wasted renders

```tsx
function Picker({ items }: { items: Option[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <FlatList
      data={items}
      renderItem={({ item, index }) => (
        <Row key={index} option={item} isSelected={selected === item.id} onPress={() => setSelected(item.id)} />
      )}
    />
  );
}
```

Selection sometimes does not update visually on some devices, and profiling shows every row re-renders on every tap. Explain and fix.

#### Solution

Problems: no `keyExtractor`, so identity falls back to `item.key`, `item.id` or the index (the `key` prop inside `renderItem` is ignored by FlatList for cell identity); a new inline `renderItem` and a new `onPress` closure per row on every render, so every memoised row would re-render anyway; and nothing guarantees the list re-renders when `selected` changes except the new `renderItem` identity, which is accidental.

```tsx
import { memo, useCallback, useState } from 'react';
import { FlatList, Pressable, Text, type ListRenderItem } from 'react-native';

type Option = { id: string; label: string };

const Row = memo(function Row({
  option,
  isSelected,
  onSelect,
}: {
  option: Option;
  isSelected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <Pressable onPress={() => onSelect(option.id)} accessibilityState={{ selected: isSelected }}>
      <Text style={{ padding: 16, fontWeight: isSelected ? '700' : '400' }}>{option.label}</Text>
    </Pressable>
  );
});

export function Picker({ items }: { items: Option[] }) {
  const [selected, setSelected] = useState<string | null>(null);

  // Stable across renders: setSelected never changes identity.
  const onSelect = useCallback((id: string) => setSelected(id), []);

  const renderItem = useCallback<ListRenderItem<Option>>(
    ({ item }) => <Row option={item} isSelected={item.id === selected} onSelect={onSelect} />,
    [selected, onSelect],
  );

  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.id}
      renderItem={renderItem}
      extraData={selected}   // explicit: rows depend on selection
    />
  );
}
```

Now a tap re-renders only the two rows whose `isSelected` changed, because `memo` compares props and `onSelect` is stable. With the React Compiler enabled, the `useCallback` calls can go, but the stable keys and `extraData` reasoning still apply.

### Problem 2: Flatten sections for FlashList with sticky headers

Write a function that turns `{ title: string; data: T[] }[]` into a flat array plus `stickyHeaderIndices`, and render it with FlashList.

#### Solution

```tsx
import { useMemo } from 'react';
import { FlashList } from '@shopify/flash-list';
import { Text, View } from 'react-native';

type Section<T> = { title: string; data: T[] };
type Entry<T> = { kind: 'header'; id: string; title: string } | { kind: 'row'; id: string; item: T };

export function flattenSections<T extends { id: string }>(sections: Section<T>[]) {
  const entries: Entry<T>[] = [];
  const stickyHeaderIndices: number[] = [];
  for (const section of sections) {
    stickyHeaderIndices.push(entries.length);       // index of the header we are about to add
    entries.push({ kind: 'header', id: `header:${section.title}`, title: section.title });
    for (const item of section.data) {
      entries.push({ kind: 'row', id: item.id, item });
    }
  }
  return { entries, stickyHeaderIndices };
}

type Contact = { id: string; name: string };

export function ContactsBySection({ sections }: { sections: Section<Contact>[] }) {
  const { entries, stickyHeaderIndices } = useMemo(() => flattenSections(sections), [sections]);

  return (
    <FlashList
      data={entries}
      keyExtractor={(entry) => entry.id}
      getItemType={(entry) => entry.kind}          // headers and rows never share cells
      stickyHeaderIndices={stickyHeaderIndices}
      renderItem={({ item: entry }) =>
        entry.kind === 'header' ? (
          <View style={{ backgroundColor: '#f5f5f5', padding: 8 }}>
            <Text style={{ fontWeight: '700' }}>{entry.title}</Text>
          </View>
        ) : (
          <Text style={{ padding: 12 }}>{entry.item.name}</Text>
        )
      }
    />
  );
}
```

The header id is prefixed so it cannot collide with a row id. The function is pure and easy to unit test. The discriminated union gives exhaustive narrowing in `renderItem`.

### Problem 3: Diagnose the jank

A team reports that a 300-row FlatList of transactions drops frames only while scrolling. Each row calls `formatCurrency(amount, locale)` (which creates a new `Intl.NumberFormat`), renders a relative date with `moment().fromNow()`, and the screen has an `onScroll` handler that calls `setState` with the offset to fade a header. What would you change, in what order?

#### Solution

1. **The `onScroll` state update is the first suspect.** Every scroll event sets state in the screen, re-renders the screen and, through a new `renderItem` or props, possibly the list. Scroll events arrive at up to 60 or 120 per second. Drive the header fade with an animated value on the UI thread (`Animated.event` with the native driver, or a Reanimated scroll handler), so scrolling causes no React renders at all. Animations are covered in the animations topics.
2. **Per-row formatting cost.** Creating `Intl.NumberFormat` per row is expensive; create one formatter per locale and reuse it, or format once when data arrives and store `displayAmount` on the item. Replace the date library call with a precomputed relative label refreshed on a timer, or `Intl.RelativeTimeFormat` with a cached formatter.
3. **Row memoisation and stable callbacks**, so rows that did not change do not re-render.
4. **`getItemLayout`** if rows are fixed height.
5. Only then consider FlashList. At 300 rows, FlatList is usually fine once rendering is cheap.

Measure after each step with the Performance panel's Frames track so the team learns which change mattered.

## Recap

- `ScrollView` renders everything; lists virtualise. Use a list whenever the length comes from data.
- FlatList and SectionList (`VirtualizedList`) mount a window of rows measured in viewport lengths (`windowSize` 21 by default) and unmount the rest; blank areas appear when JS rendering falls behind UI-thread scrolling.
- `getItemLayout` removes measurement for known heights; `extraData` re-renders a PureComponent list when rows depend on outside state; never mutate `data`.
- FlashList v2 recycles cells per `getItemType`, is New Architecture only, measures synchronously before paint (no `estimatedItemSize`), supports `masonry`, `onStartReached` and `maintainVisibleContentPosition` by default.
- Recycling keeps state in the cell: reset with `useRecyclingState(initial, [item.id])` or lift state out. Never put a changing `key` on a FlashList row root.
- FlatList is like Flutter's `ListView.builder`; FlashList is like `UICollectionView` reuse, with `getItemType` as the reuse identifier.
- `onEndReached` fires repeatedly by design; guard with a ref and `hasMore`, or use `useInfiniteQuery`.
- `onViewableItemsChanged` and its config must be stable for the list's lifetime.
- Diagnose list jank by measuring JS versus UI frame time on a low-end Android release build before changing knobs.
