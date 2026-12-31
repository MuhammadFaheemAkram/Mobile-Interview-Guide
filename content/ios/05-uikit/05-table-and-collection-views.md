---
title: Table & Collection Views
summary: Cell reuse and its traps, diffable data sources with identifiers, reconfigure versus reload, compositional layout, cell registrations and content configurations, SwiftUI cells, prefetching, smooth scrolling and pagination.
level: advanced
tags: [uikit, uicollectionview, uitableview, diffable, compositional-layout, performance, pagination]
checked: 2026-12-23
---

## Overview

"While scrolling fast, the wrong face appears next to a name. How do you fix it?" Many candidates answer at once: clear the image in `prepareForReuse`. The interviewer writes that down as code and says: "This is in the App Store. The wrong face is still there. Why?"

```swift
override func prepareForReuse() {
    super.prepareForReuse()
    avatarView.image = nil
}

func configure(with user: User) {
    Task { avatarView.image = await loader.image(for: user.avatarURL) }
}
```

The cell was cleared correctly. But the download for row 3 was still running, and it finished after the same cell had become row 40. One cell shows many rows during its life, so slow work has to check which row it belongs to now. The example **An image cell that cannot show the wrong image** below has the complete fix.

Lists are most of the screens in most apps, and UIKit problems show up there first: wrong images, "invalid number of items" crashes, janky scrolling, pagination that requests the same page three times. The modern stack is:

- `UICollectionView` for almost everything (including lists, via `UICollectionLayoutListConfiguration`), with `UITableView` still common in older code.
- **Diffable data sources** (iOS 13+) with snapshots of **identifiers**.
- **Compositional layout** (iOS 13+) for any layout, including nested horizontal sections.
- **Cell registrations** and **content configurations** (iOS 14+), and `UIHostingConfiguration` (iOS 16+) for SwiftUI cells.

Expect questions that go one level down: why snapshots should hold IDs and not models, `reconfigureItems` versus `reloadItems`, how prefetching changes when `cellForItemAt` runs, and how to build pagination that does not duplicate requests.

## How it works under the hood

### Why cells are reused

Creating a cell means allocating views, layers and constraints, and possibly loading a nib. Scrolling a list of 10,000 rows at 120 Hz cannot afford that for each row. So a list only keeps cells for the visible area plus a small margin. When a cell scrolls out, it goes into a **reuse queue** keyed by its reuse identifier; when a new row is needed, `dequeueReusableCell` returns a queued cell if there is one, or creates a new one. Memory use stays proportional to the screen, not to the data.

```mermaid
flowchart LR
  A["Row scrolls off screen"] --> B["didEndDisplaying"]
  B --> C["Cell enters reuse queue"]
  C --> D["dequeue for a new row"]
  D --> E["prepareForReuse"]
  E --> F["cell provider configures it for the new item"]
  F --> G["willDisplay, then on screen"]
  G --> A
```

The consequence: **a cell is a view that shows different items over its lifetime**. Anything that outlives a single configuration (an image download, a timer, a subscription, a closure that captured the old item) can deliver results to a cell that now shows a different item.

### `prepareForReuse` and its traps

`prepareForReuse()` is called on a cell just before `dequeue` returns it. Apple's guidance is to reset only state that is **not** content: selection, editing, alpha, transforms, in-flight work. Content (text, image, colours) should always be set fully by the configure step, because a cell can also be configured without being reused. The traps:

| Trap | What goes wrong | Fix |
|---|---|---|
| Image load finishes after reuse | Row 3 shows row 40's image for a moment, or permanently | Cancel the task in `prepareForReuse` and check the item ID before assigning |
| Resetting content only in `prepareForReuse` | A new cell (not reused) or a reconfigured cell keeps stale values from a previous configure path | Set every field in configure, every time |
| Forgetting to call `super` | Base class state is not reset | Always call `super.prepareForReuse()` |
| Expensive work in `prepareForReuse` | Runs for every reused cell during scrolling | Keep it cheap |
| Expecting it on reconfigure | `reconfigureItems` reuses the same cell **without** calling `prepareForReuse` | Make configure idempotent |

### Data source versus delegate

The **data source** answers "what": number of sections and items, and the cell for each item. The **delegate** (`UICollectionViewDelegate`, which for flow layout extends into `UICollectionViewDelegateFlowLayout`) answers "how and what happened": selection, highlight, display callbacks (`willDisplay`, `didEndDisplaying`), context menus, scroll events (it inherits from `UIScrollViewDelegate`). With a diffable data source, the data source is the `UICollectionViewDiffableDataSource` object and you only write the cell provider; you still implement the delegate yourself.

### Diffable data sources

The classic data source had a fatal weakness: you mutated the model and then told the collection view exactly which index paths changed with `performBatchUpdates`. If the counts did not match, UIKit raised "Invalid update: invalid number of items in section", a crash that was common in production.

Diffable data sources replace index arithmetic with **snapshots**. A snapshot (`NSDiffableDataSourceSnapshot<SectionID, ItemID>`) is a value describing which sections and items exist and in what order. You build a new one and call `apply(_:animatingDifferences:)`. The data source diffs the old and new snapshots by identifier and performs the inserts, deletes and moves itself.

```mermaid
flowchart LR
  M["Model store: dictionary of id to model"] --> S["Build snapshot of IDs"]
  S --> A["apply snapshot"]
  A --> D["Diff by identifier"]
  D --> U["Batch updates: inserts, deletes, moves"]
  U --> P["Cell provider looks up the model by ID"]
  M --> P
```

Rules worth saying out loud:

- **Identifiers must be unique** across the whole snapshot. The same one twice in a single `appendItems` call crashes. One that is already in the snapshot doesn't: its item moves to the new place, and UIKit only logs a message.
- **Identity is the hash and equality of the identifier.** If your item type is the full model and `Hashable` is synthesised from all its fields, then changing `isFavourite` produces a *different* item: the diff sees a delete plus an insert, the cell is replaced instead of updated, selection and scroll anchors are lost, and animations look wrong. Worse, the old model stays captured in the data source.
- So: **put stable IDs in snapshots and look up the current model from a store** in the cell provider. To tell the list an item's content changed, call `reconfigureItems` (iOS 15+) or `reloadItems` with its ID.
- Apply snapshots consistently from one queue. The main queue is the simplest; applying from a single background queue is allowed but you must never mix queues.
- Since iOS 15, `apply(_:animatingDifferences: false)` diffs without animation instead of calling `reloadData`; use `applySnapshotUsingReloadData(_:)` when you really want a full reload (for example to reset after a large data change).
- **Section snapshots** (`NSDiffableDataSourceSectionSnapshot`, iOS 14+) model one section as a tree with parent and child items and expand or collapse state, for outlines and sidebars.

### `reconfigureItems` versus `reloadItems`

| | `reloadItems` | `reconfigureItems` (iOS 15+) |
|---|---|---|
| Cell | Dequeues a **new** cell (the old one goes to the queue) | Calls the cell provider with the **existing** cell |
| `prepareForReuse` | Yes, on the dequeued cell | No |
| Visual | Cross-fade replacement | In-place update, no flicker |
| Self-sizing | Re-measured | Re-measured |
| Cost | Higher | Lower |
| Use for | Changing the cell type or a full reset | Content updates: like count, download progress, favourite state |

For cells driven by an `@Observable` model in `configurationUpdateHandler` on iOS 26 (or iOS 18 with `UIObservationTrackingEnabled`), you often do not need either: the handler reruns automatically when the properties it read change.

### Compositional layout

Compositional layout describes a layout as nested building blocks:

```mermaid
flowchart TD
  L["UICollectionViewCompositionalLayout"] --> S["NSCollectionLayoutSection"]
  S --> G["NSCollectionLayoutGroup: horizontal, vertical or custom"]
  G --> I["NSCollectionLayoutItem"]
  G --> G2["nested groups"]
  S --> H["boundary supplementary items: headers, footers"]
  S --> D["decoration items: section backgrounds"]
  I --> B["item supplementary items: badges"]
```

- **Sizes** use `NSCollectionLayoutDimension`: `.fractionalWidth`, `.fractionalHeight`, `.absolute`, or `.estimated` for self-sizing.
- **Items** are placed in **groups**, which repeat to fill a **section**. Groups can nest, which is how you build mosaics.
- **Orthogonal scrolling** (`section.orthogonalScrollingBehavior = .continuous`, `.groupPaging`, `.paging` and others) makes one section scroll horizontally inside a vertical list, with no nested collection view and no extra data source.
- **Supplementary items** are headers and footers (`boundarySupplementaryItems`, optionally `pinToVisibleBounds`) or views anchored to items, such as badges. **Decoration items** are section backgrounds.
- A **section provider** closure (`UICollectionViewCompositionalLayout { sectionIndex, environment in ... }`) returns a different section per index and reads `environment.container.effectiveContentSize` and traits to adapt columns to width.
- **Lists**: `UICollectionLayoutListConfiguration` (iOS 14+) gives table-view-style lists with swipe actions, separators and headers, which is why `UITableView` is rarely needed in new code.
- `visibleItemsInvalidationHandler` lets you adjust visible items while a section scrolls orthogonally (scale the centred card, parallax).

### Cell registration and content configurations

Cell registrations (iOS 14+) replace string reuse identifiers and casting:

```swift
let registration = UICollectionView.CellRegistration<UICollectionViewListCell, Track.ID> { cell, indexPath, id in
    // configure
}
// in the cell provider:
collectionView.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: id)
```

The registration must be created **once, outside** the cell provider. Creating it inside the provider makes a new registration every time, which defeats reuse; since iOS 15 UIKit raises an exception for it.

**Content configurations** separate what a cell shows from which view class shows it. `UIListContentConfiguration` (`.cell()`, `.subtitleCell()`, `.valueCell()`, `.sidebarCell()` and more) describes text, secondary text, image and their properties; assigning it to `cell.contentConfiguration` makes the system build and update an optimised content view. `UIBackgroundConfiguration` does the same for backgrounds. Configurations are values, and the cell recomputes them from `UICellConfigurationState` (selected, highlighted, disabled, editing, expanded) in `updateConfiguration(using:)` or `configurationUpdateHandler`.

`UIHostingConfiguration` (iOS 16+) is a content configuration whose content is a SwiftUI view. It is the cleanest way to adopt SwiftUI inside an existing UIKit list: the collection view keeps reuse, prefetching and diffable updates, and SwiftUI renders the cell. Use `.margins(_:_:)` to control insets and `.background { }` for a SwiftUI background. Self-sizing works automatically.

### Prefetching

There are two independent prefetching mechanisms:

1. **Data prefetching**: `UICollectionViewDataSourcePrefetching` (`collectionView.prefetchDataSource`). UIKit calls `prefetchItemsAt` with index paths that will likely appear soon, and `cancelPrefetchingForItemsAt` when they no longer will. Start image downloads or database reads there and cache the results.
2. **Cell prefetching** (`isPrefetchingEnabled`, on by default since iOS 10): UIKit creates and configures cells **before** they are visible, spread across frames, to keep each frame's work small.

Cell prefetching has a consequence: **`cellForItemAt` does not mean visible**. A cell can be configured, then never shown (if the user changes direction), and `willDisplay` can come much later. Start "visible-only" work (autoplay video, impression analytics, animations) in `willDisplay` and stop it in `didEndDisplaying`.

### Smooth scrolling checklist

| Area | Do |
|---|---|
| Cell configuration | Precompute view models (formatted strings, attributed text) off the main thread; configure is just assignments |
| Images | Downsample to the cell's pixel size off main, cache decoded images, cancel on reuse |
| Layout | No constraint churn; fixed or estimated sizes; consider manual layout for the hottest cell |
| Layers | `shadowPath` on shadows, no masks, opaque backgrounds, no blur per cell |
| Updates | Apply snapshots only when data changed; `reconfigureItems` over `reloadItems` over `reloadData` |
| Main thread | No synchronous I/O, Core Data faults or JSON decoding while scrolling |
| Measurement | Animation Hitches instrument, `XCTOSSignpostMetric.scrollingAndDecelerationMetric`, MetricKit `MXAnimationMetric` |

### Pagination

A solid pagination design has four parts:

1. **A cursor-based API** (`nextCursor`) instead of page numbers, so inserts on the server do not cause duplicates or gaps.
2. **A trigger**: start loading when the user is a few items from the end. Prefetching (`prefetchItemsAt` containing an index near the end) or `willDisplay` of an item within a threshold both work.
3. **A single-flight guard**: a state machine (`idle`, `loading`, `failed`, `exhausted`) so triggers that fire many times during one scroll cause one request.
4. **A footer item** in its own section that shows loading, error with retry, or nothing, applied in the same snapshot as the data.

Appending to a snapshot (`snapshot.appendItems(newIDs, toSection: .main)`) and applying it inserts only the new rows, so the list does not jump.

## Code examples

### Diffable data source with IDs and a model store

```swift
import UIKit

struct Track: Identifiable, Sendable {
    let id: UUID
    var title: String
    var artist: String
    var isFavourite: Bool
}

@MainActor
final class TrackStore {
    private(set) var order: [Track.ID] = []
    private var byID: [Track.ID: Track] = [:]

    func replaceAll(_ tracks: [Track]) {
        order = tracks.map(\.id)
        byID = Dictionary(uniqueKeysWithValues: tracks.map { ($0.id, $0) })
    }
    func track(_ id: Track.ID) -> Track? { byID[id] }
    func toggleFavourite(_ id: Track.ID) { byID[id]?.isFavourite.toggle() }
}

final class TracksViewController: UIViewController {
    nonisolated enum Section { case main } // identifiers must be Sendable, so no main-actor `Hashable`
    private let store = TrackStore()
    private var collectionView: UICollectionView!
    private var dataSource: UICollectionViewDiffableDataSource<Section, Track.ID>!

    override func viewDidLoad() {
        super.viewDidLoad()
        let config = UICollectionLayoutListConfiguration(appearance: .plain)
        collectionView = UICollectionView(frame: view.bounds,
                                          collectionViewLayout: UICollectionViewCompositionalLayout.list(using: config))
        collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(collectionView)

        // Created once, outside the cell provider.
        let registration = UICollectionView.CellRegistration<UICollectionViewListCell, Track.ID> { [weak self] cell, _, id in
            guard let track = self?.store.track(id) else { return }
            var content = cell.defaultContentConfiguration()
            content.text = track.title
            content.secondaryText = track.artist
            content.image = UIImage(systemName: track.isFavourite ? "heart.fill" : "heart")
            cell.contentConfiguration = content
        }
        dataSource = UICollectionViewDiffableDataSource(collectionView: collectionView) { cv, indexPath, id in
            cv.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: id)
        }
    }

    func show(_ tracks: [Track]) {
        store.replaceAll(tracks)
        var snapshot = NSDiffableDataSourceSnapshot<Section, Track.ID>()
        snapshot.appendSections([.main])
        snapshot.appendItems(store.order)
        dataSource.apply(snapshot, animatingDifferences: true)
    }

    func toggleFavourite(_ id: Track.ID) {
        store.toggleFavourite(id)
        var snapshot = dataSource.snapshot()
        snapshot.reconfigureItems([id]) // same identity, new content: update the existing cell in place
        dataSource.apply(snapshot, animatingDifferences: false)
    }
}
```

### Compositional layout with a carousel section and a grid section

```swift
import UIKit

enum HomeSection: Int { case featured, grid }

@MainActor
func makeHomeLayout() -> UICollectionViewLayout {
    UICollectionViewCompositionalLayout { sectionIndex, environment in
        switch HomeSection(rawValue: sectionIndex) {
        case .featured:
            let item = NSCollectionLayoutItem(layoutSize: .init(widthDimension: .fractionalWidth(1),
                                                                heightDimension: .fractionalHeight(1)))
            let group = NSCollectionLayoutGroup.horizontal(
                layoutSize: .init(widthDimension: .fractionalWidth(0.85), heightDimension: .absolute(220)),
                subitems: [item])
            let section = NSCollectionLayoutSection(group: group)
            section.orthogonalScrollingBehavior = .groupPagingCentered // horizontal carousel, no nested collection view
            section.interGroupSpacing = 12
            section.contentInsets = .init(top: 8, leading: 16, bottom: 8, trailing: 16)
            return section

        case .grid, .none:
            // Adapt the column count to the available width.
            let columns = environment.container.effectiveContentSize.width > 700 ? 4 : 2
            let item = NSCollectionLayoutItem(layoutSize: .init(widthDimension: .fractionalWidth(1.0 / CGFloat(columns)),
                                                                heightDimension: .estimated(180)))
            // Insets are ignored on an axis with an estimated size, so only the horizontal ones are set here.
            item.contentInsets = .init(top: 0, leading: 6, bottom: 0, trailing: 6)
            let group = NSCollectionLayoutGroup.horizontal(
                layoutSize: .init(widthDimension: .fractionalWidth(1), heightDimension: .estimated(180)),
                repeatingSubitem: item, count: columns)
            let section = NSCollectionLayoutSection(group: group)
            section.interGroupSpacing = 12 // vertical spacing between rows
            let header = NSCollectionLayoutBoundarySupplementaryItem(
                layoutSize: .init(widthDimension: .fractionalWidth(1), heightDimension: .estimated(44)),
                elementKind: UICollectionView.elementKindSectionHeader, alignment: .top)
            header.pinToVisibleBounds = true
            section.boundarySupplementaryItems = [header]
            return section
        }
    }
}
```

### A SwiftUI cell inside a UIKit list (iOS 16+)

```swift
import SwiftUI
import UIKit

struct TrackRow: View {
    let track: Track
    var body: some View {
        HStack {
            VStack(alignment: .leading) {
                Text(track.title).font(.headline)
                Text(track.artist).font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: track.isFavourite ? "heart.fill" : "heart")
        }
    }
}

@MainActor
func makeHostingRegistration(store: TrackStore) -> UICollectionView.CellRegistration<UICollectionViewCell, Track.ID> {
    UICollectionView.CellRegistration { cell, _, id in
        guard let track = store.track(id) else { return }
        cell.contentConfiguration = UIHostingConfiguration { TrackRow(track: track) }
            .margins(.horizontal, 16)
    }
}
```

### An image cell that cannot show the wrong image

```swift
import UIKit

final class PhotoCell: UICollectionViewCell {
    private let imageView = UIImageView()
    private var loadTask: Task<Void, Never>?
    private var representedID: String?

    override init(frame: CGRect) {
        super.init(frame: frame)
        imageView.contentMode = .scaleAspectFill
        imageView.clipsToBounds = true
        imageView.backgroundColor = .secondarySystemFill
        imageView.frame = contentView.bounds
        imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        contentView.addSubview(imageView)
    }

    required init?(coder: NSCoder) { fatalError() }

    func configure(id: String, url: URL, loader: ImageLoader) {
        loadTask?.cancel() // a reconfigure does not go through prepareForReuse
        representedID = id
        imageView.image = loader.cachedImage(for: url) // set content every time, even nil
        guard imageView.image == nil else { return }
        let targetSize = bounds.size
        loadTask = Task { [weak self] in
            let image = await loader.image(for: url, size: targetSize)
            guard let self, !Task.isCancelled, self.representedID == id else { return } // identity check
            self.imageView.image = image
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        loadTask?.cancel() // stop work for the old item
        loadTask = nil
        representedID = nil
    }
}

@MainActor
protocol ImageLoader {
    func cachedImage(for url: URL) -> UIImage?
    func image(for url: URL, size: CGSize) async -> UIImage?
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I made my model `Hashable` and used it as the item identifier." Then any change to any field changes the identity: the diff deletes and inserts instead of updating, selection and focus are lost, and the data source holds stale copies. Use stable IDs and look up the model in the cell provider.

> [!TRAP]
> "`prepareForReuse` is where I reset the cell's text and image." Reset *non-content* state there (tasks, selection, transforms). Always set content fully in configure, because reconfigured cells and freshly created cells never pass through `prepareForReuse`.

> [!WARNING]
> Creating a `CellRegistration` inside the cell provider closure throws an exception on iOS 15+. Create registrations once, for example as properties or local constants before building the data source.

> [!TRAP]
> "`cellForItemAt` is called when the cell becomes visible, so I start the video there." With cell prefetching, cells are configured ahead of time and some are never shown. Use `willDisplay` and `didEndDisplaying` for visibility.

> [!WARNING]
> Two equal identifiers in one `appendItems` call crash right there. An identifier that is already in the snapshot is harder to notice: UIKit moves the existing item and only logs a message, so a row jumps. Data from paginated APIs often contains duplicates at page boundaries; de-duplicate before appending.

> [!TRAP]
> "Diffable data sources make `reloadData` unnecessary, so I call `apply` with the full list on every tiny change." Each apply diffs the whole snapshot. For one changed item, mutate the current snapshot with `reconfigureItems` instead of rebuilding everything, and avoid applying identical snapshots in tight loops.

## Interview questions

### Q1. Why do table and collection views reuse cells?

Creating cells is expensive (views, layers, constraints, sometimes nibs), and scrolling must stay within an 8 to 16 ms frame budget. Reuse keeps only the visible cells plus a margin alive: cells that scroll out go into a reuse queue per identifier and are handed back by `dequeue` for new rows. Memory and creation cost then scale with the screen size, not with the data size. The price is that a cell instance displays many items over time, so any asynchronous work or state tied to an item must be cancelled or checked when the cell is reused.

### Q2. What should and should not go in `prepareForReuse`?

It should reset state that is not content and that would leak between items: cancel image loads and subscriptions, reset transforms and alpha changed by animations, stop timers and players, clear the represented item ID. It should not be the only place you clear content, because configure must always set every content field (text, image, colours, visibility) for the item it shows. Cells reconfigured with `reconfigureItems` and freshly created cells never pass through `prepareForReuse`, so content cleared only there will be stale in those paths. Keep it cheap because it runs on every reuse during scrolling, and always call `super`.

### Q3. Why do diffable data sources prevent "invalid number of items" crashes?

With the classic data source you changed the model and then described the change in index paths inside `performBatchUpdates`; UIKit checked that the counts before and after matched your description, and crashed if they did not, which was easy to get wrong with concurrent updates. A diffable data source owns the truth as a snapshot. You give it the complete new state, it computes the difference itself by comparing identifiers, and it performs consistent batch updates. There is no separate model count for UIKit to disagree with, so the whole class of mismatch crashes disappears. The remaining rule is that identifiers must be unique.

### Q4. Why should snapshot items be identifiers rather than full models?

The data source tracks identity through the item's hash and equality. If the item is the whole model with synthesised `Hashable`, changing any field (a like count, a favourite flag) makes a new identity: the diff produces a delete and an insert, the cell is replaced with a cross-fade, selection and scroll position anchors can be lost, and a new cell is dequeued for what should be a tiny update. The data source also keeps the old model copy, so the provider can render stale data. With stable IDs, structure changes (insert, delete, move) are expressed by the snapshot, content changes by `reconfigureItems`, and the cell provider always reads the current model from a store.

### Q5. What is the difference between `reconfigureItems` and `reloadItems`?

`reloadItems` treats the item as replaced: the collection view dequeues a new cell (running `prepareForReuse` on it), configures it, and swaps it in, usually with a cross-fade. `reconfigureItems` (iOS 15+) calls the cell provider again with the existing cell, without `prepareForReuse`, so it is cheaper, keeps transient cell state such as an in-progress animation, and does not flicker. Both re-measure self-sizing cells. Use `reconfigureItems` for content updates and `reloadItems` only when you need a fresh cell, for example when the cell type changes.

### Q6. Can you apply snapshots on a background queue?

Yes, but consistently. Diffing can be expensive for large data sets, so UIKit allows calling `apply` from a background queue, and it does the diff there and the UI updates on main. The rule is that you must always apply from the same queue: mixing main and background applies leads to assertions. Most apps apply on the main actor, which is simplest under Swift 6 strict concurrency, and only move to a dedicated serial queue if profiling shows diffing of very large snapshots is a problem. Also remember that since iOS 15, a non-animated apply still diffs; use `applySnapshotUsingReloadData` for a full reset.

### Q7. Explain the building blocks of compositional layout.

A layout is made of sections; a section is made of a repeating group; a group arranges items (or nested groups) horizontally, vertically or with a custom closure. Every size is an `NSCollectionLayoutDimension`: fractional of the container, absolute points, or estimated for self-sizing. Sections can have boundary supplementary items (headers and footers, optionally pinned), decoration items (backgrounds), insets, inter-group spacing and an orthogonal scrolling behaviour, which turns one section into a horizontal carousel inside a vertical list. Items can have supplementary items such as badges. A section provider closure builds a different section for each index and can read the layout environment's width and traits to adapt.

### Q8. How do you build a horizontally scrolling row inside a vertical list?

With compositional layout, set `orthogonalScrollingBehavior` on that section (`.continuous`, `.groupPaging`, `.groupPagingCentered`, `.paging` and others). The items stay in the same collection view and the same diffable data source, so there is no nested collection view inside a cell, no second data source and no manual saving of horizontal offsets on reuse. One difference to know: the horizontal movement does not go through the collection view's own `scrollViewDidScroll`; observe it with `visibleItemsInvalidationHandler`. The older approach, a collection view inside a table view cell, needed all of that by hand and was a common source of bugs.

### Q9. What do cell registrations and content configurations give you?

Registrations (iOS 14+) tie a cell class, an item type and a configuration closure together in a typed object, replacing string reuse identifiers and force casts. `dequeueConfiguredReusableCell(using:for:item:)` dequeues and configures in one call. Content configurations describe content as a value (`UIListContentConfiguration` with text, secondary text, image and styling) and let the system own an optimised content view; background configurations do the same for backgrounds. Both react to `UICellConfigurationState` (selected, highlighted, editing, disabled), so state-dependent styling goes in `configurationUpdateHandler` instead of overriding `isSelected`. The result is less custom cell code and correct Dynamic Type and accessibility behaviour.

### Q10. How would you put SwiftUI views in an existing UIKit list?

Use `UIHostingConfiguration` (iOS 16+) as the cell's `contentConfiguration` inside a normal cell registration. The collection view keeps doing reuse, prefetching, diffable updates and self-sizing, and SwiftUI renders the content. Tune insets with `.margins`, add a SwiftUI background with `.background`, and pass either a value or an `@Observable` model into the view. This is a low-risk migration path: you can move one cell type at a time to SwiftUI without rewriting the screen. Avoid embedding a full `UIHostingController` per cell, which is heavier and needs containment.

### Q11. What are the two kinds of prefetching, and how do they change your code?

Data prefetching (`UICollectionViewDataSourcePrefetching`) tells you which index paths will probably appear soon so you can start downloads or database reads early, and tells you to cancel when the user changes direction. Cell prefetching (`isPrefetchingEnabled`, on by default) makes the collection view create and configure cells before they are visible, spreading the work over frames. Because of cell prefetching, being configured does not mean being visible: start visibility work (autoplay, impression tracking) in `willDisplay`, stop it in `didEndDisplaying`, and keep configure itself cheap and free of side effects.

### Q12. Give your checklist for a smooth-scrolling feed.

Configure must be assignments only: build view models (formatted dates, attributed strings) off the main thread ahead of time. Images: downsample to the target pixel size off main, cache decoded results, cancel on reuse, check identity on completion. Layout: no constraint churn, estimated sizes that are close, manual layout for the heaviest cell if profiling demands it. Layers: `shadowPath`, no masks, opaque backgrounds, no blur in cells. Updates: minimal snapshots, `reconfigureItems` for content changes. No synchronous disk, database or decoding on main during scroll. Then measure on the slowest supported device and a 120 Hz device with the Animation Hitches instrument, and add a scroll performance test so regressions are caught in CI.

### Q13. How do you implement pagination so it never requests the same page twice?

Use a cursor from the API, not page numbers. Keep a small state machine in the view model: `idle`, `loading`, `failed(Error)`, `exhausted`. Trigger `loadNextPage()` from `prefetchItemsAt` or `willDisplay` when an item within a threshold of the end appears; the trigger does nothing unless the state is `idle`, and only the retry button leaves `failed`. On success, de-duplicate new IDs against existing ones, append them to the snapshot and apply, store the next cursor, and move to `exhausted` if there is none. On failure show a retry footer item. The footer is a separate section or item in the same snapshot, so loading and error states animate with the data.

### Q14. A user reports the wrong avatar briefly appears on rows while scrolling fast. Explain the cause and a complete fix.

The cell was reused for a new row while the previous row's image request was still running; when it completed, it set the old image on the cell that now represents a different user. A complete fix: in configure, set the image synchronously from a memory cache or to a placeholder (never leave the old image); store the represented item ID; start the load in a `Task` you keep; in `prepareForReuse` cancel that task; when the load finishes, check `Task.isCancelled` and that the represented ID still matches before assigning. Downsample in the loader to the cell size so decoding is cheap, and share in-flight requests in the loader so two cells asking for the same URL do not download twice.

### Q15. Would you still choose `UITableView` for a new screen? How would you plan a migration of a large table-based codebase?

For new UIKit screens, a collection view with `UICollectionLayoutListConfiguration` covers what table views do (swipe actions, separators, headers, outline sections) and adds compositional layout, so mixing lists with grids and carousels needs no second component. `UITableView` is still fully supported, and diffable data sources and content configurations work with it, so rewriting stable screens has no user value. A practical migration plan: first move existing tables to diffable data sources and content configurations (cheap, removes crash classes), then migrate screens to collection views only when they need new layout features, and adopt `UIHostingConfiguration` for new cell designs. Track crash-free sessions and hitch ratios per screen to show the migration is paying off.

## Problem solving

### Problem 1: Favourite toggle without flicker

A list shows tracks with a heart. Tapping the heart toggles the favourite state. In the current code the snapshot items are the `Track` structs and the row flickers and loses selection on every tap. Rewrite the update path.

#### Solution

The `TracksViewController` above shows the full pattern. The core of the fix:

```swift
// Before: items are models, so a changed field is a new identity.
// var snapshot = dataSource.snapshot()
// snapshot.deleteItems([oldTrack]); snapshot.appendItems([newTrack]) // ❌ delete + insert, flicker

// After: items are IDs; content changes are reconfigures.
func favouriteTapped(_ id: Track.ID) {
    store.toggleFavourite(id)
    var snapshot = dataSource.snapshot()
    snapshot.reconfigureItems([id]) // ✅ same cell, provider runs again with fresh data
    dataSource.apply(snapshot, animatingDifferences: false)
}
```

Because the identity does not change, the diff has no inserts or deletes, selection stays, and the existing cell is updated in place. If you target iOS 26 and the store is `@Observable`, reading the model inside the cell's `configurationUpdateHandler` makes even the explicit reconfigure unnecessary.

### Problem 2: Paginated feed with a loading footer

Build the view model and snapshot logic for an infinite feed using a cursor API. Show a loading footer while a page loads and a retry footer on error. Ensure there is at most one request in flight.

#### Solution

```swift
import UIKit

struct Page: Sendable { let items: [Post]; let nextCursor: String? }
struct Post: Identifiable, Sendable { let id: String; let text: String }

protocol FeedAPI: Sendable { func page(after cursor: String?) async throws -> Page }

@MainActor
final class FeedViewModel {
    enum LoadState: Equatable { case idle, loading, failed, exhausted }
    nonisolated enum Section: Hashable { case posts, footer }
    nonisolated enum Item: Hashable { case post(Post.ID), loading, retry }

    private let api: FeedAPI
    private(set) var posts: [Post.ID: Post] = [:]
    private var order: [Post.ID] = []
    private var cursor: String?
    private(set) var state: LoadState = .idle
    var onChange: ((NSDiffableDataSourceSnapshot<Section, Item>) -> Void)?

    init(api: FeedAPI) { self.api = api }

    func loadNextPageIfNeeded(visibleIndex: Int) {
        // Scrolling only triggers from idle; after a failure the user taps retry.
        guard state == .idle, visibleIndex >= order.count - 5 else { return }
        loadNextPage()
    }

    func loadNextPage() {
        guard state == .idle || state == .failed else { return } // single flight
        state = .loading
        Task {
            publish() // in the task, so a snapshot is never applied from inside willDisplay
            do {
                let page = try await api.page(after: cursor)
                for post in page.items where posts[post.id] == nil { // de-duplicate within and across pages
                    posts[post.id] = post
                    order.append(post.id)
                }
                cursor = page.nextCursor
                state = page.nextCursor == nil ? .exhausted : .idle
            } catch {
                state = .failed
            }
            publish()
        }
    }

    private func publish() {
        var snapshot = NSDiffableDataSourceSnapshot<Section, Item>()
        snapshot.appendSections([.posts, .footer])
        snapshot.appendItems(order.map(Item.post), toSection: .posts)
        switch state {
        case .loading: snapshot.appendItems([.loading], toSection: .footer)
        case .failed: snapshot.appendItems([.retry], toSection: .footer)
        case .idle, .exhausted: break
        }
        onChange?(snapshot)
    }
}
```

The controller calls `loadNextPageIfNeeded(visibleIndex:)` from `willDisplay` (or from `prefetchItemsAt` with the largest index), applies the snapshot from `onChange`, and calls `loadNextPage()` when the retry cell is tapped. The guard on `state` makes repeated triggers harmless, de-duplication protects against server-side shifts, and the footer is part of the same snapshot, so it animates in and out with the data.

### Problem 3: Visible-only autoplay

Video cards should autoplay only while at least 60 percent visible and pause otherwise, with at most one playing at a time. Sketch the approach and code.

#### Solution

```swift
import UIKit

protocol AutoplayCell: UICollectionViewCell {
    func play()
    func pause()
}

@MainActor
final class AutoplayCoordinator {
    private weak var current: AutoplayCell?

    func update(in collectionView: UICollectionView) {
        let visibleRect = CGRect(origin: collectionView.contentOffset, size: collectionView.bounds.size)
        let best = collectionView.visibleCells
            .compactMap { $0 as? AutoplayCell }
            .map { cell -> (AutoplayCell, CGFloat) in
                let overlap = cell.frame.intersection(visibleRect)
                let ratio = overlap.isNull ? 0 : (overlap.width * overlap.height) / (cell.frame.width * cell.frame.height)
                return (cell, ratio)
            }
            .filter { $0.1 >= 0.6 }
            .max { $0.1 < $1.1 }?.0

        guard best !== current else { return }
        current?.pause()
        best?.play()
        current = best
    }

    func didEndDisplaying(_ cell: UICollectionViewCell) {
        (cell as? AutoplayCell)?.pause()
        if cell === current { current = nil } // the same cell may be reused for another video
    }
}

// In the controller (also call update once after the first snapshot is applied):
// func scrollViewDidScroll(_ scrollView: UIScrollView) { autoplay.update(in: collectionView) }
// func collectionView(_ cv: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt: IndexPath) {
//     autoplay.didEndDisplaying(cell)
// }
```

Visibility is computed from `visibleCells` and geometry, never from `cellForItemAt`, because prefetched cells are configured before they are visible. `didEndDisplaying` guarantees a cell that leaves is paused even if no scroll event arrives. To keep `scrollViewDidScroll` cheap, the work is a few rectangle intersections; in a heavier implementation you would throttle it to once per frame.

## Recap

- Reuse keeps memory and creation cost proportional to the screen; a cell shows many items over its lifetime.
- `prepareForReuse`: cancel work and reset non-content state; configure always sets all content.
- Diffable data sources diff snapshots by identifier and remove index-mismatch crashes; identifiers must be unique.
- Put IDs in snapshots, models in a store; use `reconfigureItems` for content changes and `reloadItems` for full replacement.
- Compositional layout: items in groups in sections, fractional, absolute or estimated sizes, orthogonal scrolling, supplementary and decoration items.
- Create cell registrations once; use content configurations, and `UIHostingConfiguration` for SwiftUI cells.
- Data prefetching starts work early; cell prefetching means configure is not visibility, so use `willDisplay`.
- Pagination: cursor API, threshold trigger, single-flight state machine, de-duplication, footer item in the snapshot.
