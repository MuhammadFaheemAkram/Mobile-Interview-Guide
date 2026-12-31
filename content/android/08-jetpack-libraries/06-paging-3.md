---
title: Paging 3
summary: "How Paging 3 loads large lists in pages: PagingSource and its keys, Pager and PagingConfig, the PagingData stream and cachedIn, LoadState, invalidation and refresh keys, RemoteMediator with Room, Compose and RecyclerView integration, transformations, testing, the 3.5 APIs and when not to use Paging."
level: advanced
tags: [android, kotlin, paging, room, compose, recyclerview, flow, offline-first]
checked: 2026-12-23
---

## Overview

Paging 3 is the Jetpack library for loading a long list a page at a time as the user scrolls. It gives you a coroutine and Flow based pipeline: a **`PagingSource`** loads one page for a key, a **`Pager`** turns that into a `Flow<PagingData<T>>`, and a presenter in the UI (`collectAsLazyPagingItems` in Compose, `PagingDataAdapter` in RecyclerView) tells the pipeline which items are on screen so it can fetch more before the user reaches the end. A **`RemoteMediator`** adds the offline-first variant: the network fills a Room table, and the list is paged from the database.

What it handles for you is the tedious and bug-prone part of infinite lists: deduplicating concurrent requests, prefetch distance, retry, load state for headers and footers, keeping scroll position when the data refreshes, dropping pages to bound memory, placeholders, and diffing.

Interviewers ask about Paging for two reasons. It is the standard answer for "build a feed" and "paginated list from an API" in live coding and system design rounds, and its mechanism (invalidation, refresh keys, `cachedIn`, the `RemoteMediator` contract) is where most production bugs live: duplicated items, lists that jump to the top, endless refresh loops, `PagingData` collected twice. A senior candidate should also know when Paging is the wrong tool.

Lazy layouts in depth live in Lazy Lists & Scrolling Performance, Room's internals in Room, and API pagination contracts (offset vs cursor) in API Layer Design, Errors & Caching.

## How it works under the hood

### The pipeline

```mermaid
flowchart LR
  subgraph Data["Data layer"]
    PS["PagingSource: load one page for a key"]
    RM["RemoteMediator: fetch network page, write to Room"]
    DB["Room table"]
  end
  subgraph VM["ViewModel"]
    P["Pager with PagingConfig"]
    F["Flow of PagingData, transformed, cachedIn"]
  end
  subgraph UI["UI"]
    PR["Presenter: LazyPagingItems or PagingDataAdapter"]
    L["LazyColumn or RecyclerView"]
  end
  P -->|"calls factory"| PS
  P --> F --> PR --> L
  L -->|"item access is a viewport hint"| PR
  PR -->|"hint"| P
  P -->|"boundary reached"| RM
  RM --> DB
  DB -->|"invalidation"| PS
```

The parts:

- **`PagingSource<Key, Value>`** is a snapshot of a data set. Its `load(params)` returns one page with the keys of the previous and next pages. It is **immutable in spirit**: when the underlying data changes, you do not mutate it, you **invalidate** it and the `Pager` asks the factory for a new one.
- **`Pager`** owns a `PageFetcher`. For each `PagingSource` generation it creates a fetcher snapshot that tracks loaded pages, in-flight loads and the last viewport hint, and emits **page events** (refresh, insert pages, drop pages, load state updates).
- **`PagingData<T>`** is not a list. It is a container for that stream of page events plus a channel back to the fetcher for hints, retry and refresh. Every invalidation produces a **new `PagingData`** emitted by `Pager.flow`.
- **The presenter** (`PagingDataPresenter`, public since 3.3, under `LazyPagingItems`, `AsyncPagingDataDiffer` and `PagingDataAdapter`) applies page events to a list snapshot the UI can read, diffs a new generation against the old one, and converts **item access into viewport hints**. Reading `items[index]` is what tells Paging "the user is here, prefetch around it".

### PagingSource and keys

```mermaid
sequenceDiagram
  participant UI
  participant Pager
  participant PS as PagingSource
  UI->>Pager: collect flow
  Pager->>PS: load Refresh key null, loadSize 60
  PS-->>Pager: Page items 0 to 59, prevKey null, nextKey 3
  Pager-->>UI: PagingData generation 1
  UI->>Pager: access index 45, within prefetchDistance of the end
  Pager->>PS: load Append key 3, loadSize 20
  PS-->>Pager: Page items 60 to 79, nextKey 4
  Pager-->>UI: insert page
  Note over PS: data changed, invalidate called
  Pager->>Pager: new PagingSource from factory
  Pager->>PS: getRefreshKey with old state, anchorPosition 70
  Pager->>PS: load Refresh key near 70
  Pager-->>UI: PagingData generation 2, diffed, scroll position kept
```

`load` receives `LoadParams.Refresh`, `Append` or `Prepend`, each with a `key` and a `loadSize` (the first load uses `initialLoadSize`, three page sizes by default). It returns:

| Result | Meaning |
| --- | --- |
| `LoadResult.Page(data, prevKey, nextKey)` | A page. `null` for a key means that end of the list is reached. Optional `itemsBefore` and `itemsAfter` enable placeholders |
| `LoadResult.Error(throwable)` | The load failed; the matching `LoadState` becomes `Error` and the UI can `retry()` |
| `LoadResult.Invalid()` | This source is stale (for example, it detected a changed database); Paging invalidates it and starts a new generation |

The key type is your choice and should match the backend contract:

| Key | Example | Strength | Weakness |
| --- | --- | --- | --- |
| Page number | `?page=3` | Simple | Items shift when data is inserted at the top: duplicates or gaps |
| Offset | `LIMIT 20 OFFSET 60` | What Room generates; supports jumping and placeholders | Same shifting problem on live data; `OFFSET` gets slower for large offsets |
| Cursor or keyset | `?after=msg_123`, `WHERE id < :lastId` | Stable under inserts, efficient at any depth | No random access, no item counts, so no placeholders or jumping |

For a live feed backed by a server, a cursor is the right contract. For a local Room table, Room's generated offset source is fine for most lists.

### `getRefreshKey` and keeping the position

When a source is invalidated, the new generation must start **near where the user is looking**, otherwise the list jumps to the top. `getRefreshKey(state: PagingState)` computes that key from `state.anchorPosition` (the most recently accessed index) and the loaded pages:

```kotlin
override fun getRefreshKey(state: PagingState<Int, Article>): Int? =
    state.anchorPosition?.let { anchor ->
        val page = state.closestPageToPosition(anchor)
        page?.prevKey?.plus(1) ?: page?.nextKey?.minus(1)
    }
```

For item-keyed sources (cursors), return the key of the item closest to the anchor (`state.closestItemToPosition(anchor)`, or `closestItemAroundPosition`, added in 3.4 for item-keyed refreshes where a suitable item lies near, but not exactly at, the anchor). Then load a page **around** that key, not starting at it, or the item at the anchor ends up at the top of the screen and the list visibly shifts. Returning `null` restarts from the initial key.

### PagingConfig

| Parameter | Default | What it controls |
| --- | --- | --- |
| `pageSize` | Required | Items per append or prepend load. Several screens' worth: too small means many requests |
| `prefetchDistance` | `pageSize` | How far from the loaded edge an access triggers the next load. Zero is allowed only with placeholders enabled |
| `initialLoadSize` | `pageSize * 3` | First load, enough to fill the screen and some scrolling |
| `enablePlaceholders` | `true` | Show `null` items for unloaded positions if the source reports counts |
| `maxSize` | Unbounded | Drop pages far from the viewport once this many items are loaded. Must be at least `pageSize + 2 * prefetchDistance` |
| `jumpThreshold` | Disabled | Scrolling beyond loaded items by this many triggers a refresh at the new position (supported by Room's source) |

`maxSize` matters for long sessions: a feed with images where the user scrolls 5,000 items keeps 5,000 objects in memory unless pages are dropped. Dropped pages reload through prepend when the user scrolls back, so the source must support both directions.

### Placeholders

If the source returns `itemsBefore` and `itemsAfter` and placeholders are enabled, the presenter reports the **full count** and returns `null` for positions not yet loaded. The scrollbar is accurate and fast flings are smooth because the list does not grow as it loads. Room's generated source supports this. Remote sources usually do not know the total, and a cursor API never does, so most network lists run without placeholders. In Compose, items may then be `null` and the item content must draw a placeholder row.

### LoadState

Every `PagingData` reports `CombinedLoadStates`:

| Field | Meaning |
| --- | --- |
| `refresh`, `prepend`, `append` | Convenience states: from the mediator when there is one, otherwise from the source |
| `source` | `LoadStates` of the `PagingSource` |
| `mediator` | `LoadStates` of the `RemoteMediator`, or `null` |

Each `LoadState` is `NotLoading(endOfPaginationReached)`, `Loading` or `Error(error)`. The UI maps `refresh` to a full-screen loader, error or empty state, and `append` to a footer row with a spinner or a retry button. 3.3 added `hasError`, `isIdle` and the `awaitNotLoading()` flow extension.

A common subtlety: with a `RemoteMediator`, `refresh` can be `Loading` while the source has already shown cached rows; distinguish "showing cache while the network refresh runs" (`mediator.refresh is Loading`, items present) from "first launch, nothing cached" (`itemCount == 0`).

### Invalidation

Invalidation is the only way data changes reach a paged list:

1. Something calls `pagingSource.invalidate()`. For Room-generated sources this happens automatically when any table the query reads is written, through Room's invalidation tracker. For network sources you call it (pull to refresh via `LazyPagingItems.refresh()` does it for you).
2. The `Pager` asks the factory for a **new** source and calls its `getRefreshKey` with the `PagingState` of the old generation. Returning the same instance throws: a `PagingSource` is single-use.
3. The new generation loads around the refresh key, and the presenter diffs it against the previous list (with your `DiffUtil.ItemCallback` in RecyclerView, by keys in Compose), so unchanged rows do not flicker.

This is why "edit one item in a paged list" is done by **writing to the source of truth and invalidating**, not by mutating the list. It is also why invalidating too often (on every websocket event, say) produces constant reloads and jank: batch writes, or debounce invalidation.

### RemoteMediator: offline-first paging

```mermaid
sequenceDiagram
  participant UI
  participant Pager
  participant RM as RemoteMediator
  participant API
  participant DB as Room
  participant PS as RoomPagingSource
  Pager->>RM: initialize
  RM-->>Pager: LAUNCH_INITIAL_REFRESH or SKIP_INITIAL_REFRESH
  Pager->>PS: load Refresh from cache
  PS-->>UI: cached rows shown immediately
  Pager->>RM: load REFRESH
  RM->>API: GET first page
  API-->>RM: items and next cursor
  RM->>DB: transaction, clear, insert items and remote keys
  DB-->>PS: invalidate
  Pager->>PS: new source, load around refresh key
  PS-->>UI: fresh rows
  UI->>Pager: scroll near end of cached data
  Pager->>RM: load APPEND with PagingState
  RM->>API: GET next page using stored cursor
  RM->>DB: insert items and keys
  RM-->>Pager: MediatorResult Success endOfPaginationReached false
```

`RemoteMediator` (still marked `@ExperimentalPagingApi`) never gives items to the UI. It only **fills the database** when the `PagingSource` reaches a boundary of local data:

- `initialize()` decides whether to refresh from the network on start (`LAUNCH_INITIAL_REFRESH`) or show the cache only (`SKIP_INITIAL_REFRESH`, for example when the cache is younger than a TTL).
- `load(loadType, state)` is called with `REFRESH`, `PREPEND` or `APPEND`. You find the remote key for that edge, fetch, and write items **and** keys in one transaction. Return `MediatorResult.Success(endOfPaginationReached)` or `MediatorResult.Error(e)`.
- Where does the next key come from? The `PagingState` only holds **local** items. Store the network cursor per item or per query in a **remote keys table** written in the same transaction. Reading "the last item's remote key" gives the cursor for `APPEND`.

The database is the single source of truth: the UI shows whatever is in Room, works offline, and survives process death. The cost is complexity (two tables, ordering, cache eviction) and the need for a stable sort order in the query that matches the server's.

### `cachedIn` and why PagingData is single-collection

`Pager.flow` is a **cold** flow: each collector creates its own fetcher, loads from scratch and holds its own pages. And a single `PagingData` can only be collected **once**; a second collection throws `IllegalStateException` ("collect twice from pageEventFlow").

`cachedIn(scope)` fixes both: it multicasts the flow, caches loaded pages in the scope, and replays them to new collectors. Placed in the ViewModel with `viewModelScope`, a configuration change re-collects the cached pages instead of reloading the network. Rules of thumb:

- Apply **transformations before `cachedIn`**, so they run once per page, not on every new collector.
- Call `cachedIn` **once**, in the ViewModel, and expose that flow. Calling `pager.flow.cachedIn(...)` inside a function the UI calls creates a new pager per call.
- Combining with other flows (filters, selection) **after** `cachedIn` is fine for cheap operations but creates new `PagingData` objects on every emission; changing the **query** should change the pager instead, with `flatMapLatest`.

### Transformations and separators

`PagingData` supports `map`, `filter`, `flatMap`, `insertSeparators`, `insertHeaderItem` and `insertFooterItem`. They operate on loaded pages lazily. `insertSeparators { before, after -> ... }` is the tool for date headers in a chat or "Today / Yesterday" groups: it sees adjacent items, including `null` at the edges, and returns a separator or `null`. Because separators depend on neighbours, the result type is usually a sealed `UiModel` of item and header.

### Presenting: Compose and RecyclerView

In Compose, `collectAsLazyPagingItems()` collects the flow inside composition and exposes `itemCount`, `get(index)` (which sends a hint), `peek(index)` (which does not), `loadState`, `retry()`, `refresh()` and `itemSnapshotList`. Since 3.2 the lazy-layout-agnostic helpers `itemKey { }` and `itemContentType { }` are the way to give stable keys (the old `items(lazyPagingItems)` extension is deprecated).

In Views, `PagingDataAdapter` (built on `AsyncPagingDataDiffer`) takes a `DiffUtil.ItemCallback`, receives data through `submitData(lifecycle, data)` or the suspend `submitData(data)`, and composes with `LoadStateAdapter` through `withLoadStateHeaderAndFooter`.

### Versions worth knowing (December 2026)

| Version | Date | Change |
| --- | --- | --- |
| 3.2 | Jul 2023 | Paging Compose stable, `itemKey` and `itemContentType`, `paging-testing` (`TestPager`, `asSnapshot`, `asPagingSourceFactory`) |
| 3.3 | May 2024 | Multiplatform `paging-common`, `paging-testing`, `paging-compose`; public `PagingDataPresenter`; `hasError`, `isIdle`, `awaitNotLoading` |
| 3.4 | Jan 2026 | More KMP targets (desktop, native, web), `closestItemAroundPosition`, placeholders in `PagingData.from`, default `minSdk` 23 |
| 3.5 | May 2026 | `Flow<PagingData>.asItemSnapshotListFlow()`, plus `Pager` extensions to append, prepend, refresh and retry manually |

The 3.5 additions change one old limitation. Before them, the loaded items were only reachable through a presenter in the UI. `asItemSnapshotListFlow()` converts the paged stream into a `Flow<ItemSnapshotList>` that the ViewModel can combine with other state, hold in a `StateFlow` or edit in memory. In that mode nothing reads items through a presenter, so there are no viewport hints, and you drive loading yourself with the `Pager` append and prepend extensions (from a "near the end" signal in the UI) and recover with refresh and retry. It suits screens where paged data is one part of a larger UI state; the classic presenter path is still the simpler default. Check the exact signatures in the API reference before relying on them.

### When not to use Paging

- **Small or bounded lists** (a settings screen, 200 contacts already in memory): a `StateFlow<List<T>>` and a `LazyColumn` are simpler and fully editable.
- **Lists with heavy local mutation** (drag to reorder, multi-select edits) that you do not want to round-trip through a database: Paging's model is "write to the source and invalidate".
- **A "load more" button with tens of items**: a few lines of state in the ViewModel are easier to reason about and test.
- **Complex bidirectional realtime lists** (chat with live inserts at both ends, jump to a message): Paging works with Room and a mediator, but many chat apps write a custom windowed loader because invalidation on every incoming message is expensive. Know both options.

Use Paging when the list is genuinely large or unbounded, comes from a database or an API in pages, and benefits from prefetch, page dropping, placeholders and load states.

## Code examples

### A network PagingSource with a cursor API

```kotlin
interface SearchApi {
    @GET("search/repos?sort=stars") // most stars first
    suspend fun search(
        @Query("q") query: String,
        @Query("after") cursor: String?,
        @Query("limit") limit: Int,
    ): SearchResponse // items plus nextCursor (null on the last page)
}

class RepoSearchPagingSource(
    private val api: SearchApi,
    private val query: String,
) : PagingSource<String, Repo>() {

    override suspend fun load(params: LoadParams<String>): LoadResult<String, Repo> {
        return try {
            val response = api.search(query, cursor = params.key, limit = params.loadSize)
            LoadResult.Page(
                data = response.items,
                prevKey = null,                       // forward-only cursor: no prepend
                // Guard against a backend that repeats the cursor on the last page;
                // Paging throws if two sequential pages report the same nextKey.
                nextKey = response.nextCursor?.takeIf { it != params.key },
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            LoadResult.Error(e)
        } catch (e: HttpException) {
            LoadResult.Error(e)
        }
    }

    // A forward-only cursor cannot restart in the middle, so refresh starts from the top.
    override fun getRefreshKey(state: PagingState<String, Repo>): String? = null
}
```

Returning `null` from `getRefreshKey` is honest for a forward-only cursor: after pull to refresh the list starts at the top, which is what users expect from search results. For a list where position must survive refresh, the backend needs a way to load "around" an item (a bidirectional cursor or `before` and `after` parameters).

### The ViewModel: query changes, transformations, separators, `cachedIn`

```kotlin
sealed interface RepoUiModel {
    data class Row(val repo: Repo) : RepoUiModel
    data class Header(val label: String) : RepoUiModel
}

@HiltViewModel
class RepoSearchViewModel @Inject constructor(
    private val api: SearchApi,
    private val savedStateHandle: SavedStateHandle,
) : ViewModel() {

    val query: StateFlow<String> = savedStateHandle.getStateFlow("query", "")

    @OptIn(ExperimentalCoroutinesApi::class, FlowPreview::class)
    val results: Flow<PagingData<RepoUiModel>> = query
        .debounce(300)
        .map { it.trim() }
        .distinctUntilChanged()
        .flatMapLatest { q ->                          // new query: new Pager, old one cancelled
            if (q.isEmpty()) flowOf(PagingData.empty())
            else Pager(
                // No maxSize: pages dropped from the top could not be reloaded with a forward-only cursor.
                config = PagingConfig(pageSize = 30, prefetchDistance = 10, enablePlaceholders = false),
                pagingSourceFactory = { RepoSearchPagingSource(api, q) }, // new instance every time
            ).flow
        }
        .map { paging ->
            paging
                .filter { !it.archived }
                .map { RepoUiModel.Row(it) }
                .insertSeparators<RepoUiModel.Row, RepoUiModel> { before, after ->
                    // A header whenever the star bucket changes. Results are sorted by stars, so each
                    // bucket appears once and its header key is unique.
                    val afterBucket = after?.repo?.starBucket() ?: return@insertSeparators null
                    if (before?.repo?.starBucket() != afterBucket) RepoUiModel.Header(afterBucket) else null
                }
        }
        .cachedIn(viewModelScope)                      // last: survives rotation, one fetcher

    fun onQueryChange(value: String) { savedStateHandle["query"] = value }
}

private fun Repo.starBucket(): String = when {
    stars >= 10_000 -> "10k+ stars"
    stars >= 1_000 -> "1k+ stars"
    else -> "Under 1k stars"
}
```

Transformations happen before `cachedIn`, so each page is transformed once. The query lives in `SavedStateHandle`, so after process death the screen restores the search and the pager reloads it. `flatMapLatest` cancels the previous pager when the query changes.

### Compose: keys, load states, footer retry and pull to refresh

```kotlin
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RepoSearchScreen(viewModel: RepoSearchViewModel = hiltViewModel()) {
    val items = viewModel.results.collectAsLazyPagingItems()
    val refresh = items.loadState.refresh

    PullToRefreshBox(
        isRefreshing = refresh is LoadState.Loading && items.itemCount > 0,
        onRefresh = { items.refresh() },
    ) {
        when {
            refresh is LoadState.Loading && items.itemCount == 0 -> FullScreenLoading()
            refresh is LoadState.Error && items.itemCount == 0 ->
                FullScreenError(refresh.error) { items.retry() }
            refresh is LoadState.NotLoading && items.itemCount == 0 -> EmptyResults()
            else -> LazyColumn(Modifier.fillMaxSize()) {
                items(
                    count = items.itemCount,
                    key = items.itemKey { model ->
                        when (model) {
                            is RepoUiModel.Row -> "repo-${model.repo.id}"
                            is RepoUiModel.Header -> "header-${model.label}"
                        }
                    },
                    contentType = items.itemContentType { it::class },
                ) { index ->
                    // items[index] sends a viewport hint; placeholders would be null here.
                    when (val model = items[index]) {
                        is RepoUiModel.Row -> RepoRow(model.repo)
                        is RepoUiModel.Header -> SectionHeader(model.label)
                        null -> RepoRowPlaceholder()
                    }
                }
                item(key = "append-footer", contentType = "footer") {
                    when (val append = items.loadState.append) {
                        is LoadState.Loading -> LoadingRow()
                        is LoadState.Error -> RetryRow(append.error) { items.retry() }
                        is LoadState.NotLoading -> if (append.endOfPaginationReached) EndOfListRow()
                    }
                }
            }
        }
    }
}
```

Keys must be **unique across the whole list**, including separators, or `LazyColumn` throws. Prefixing by type avoids collisions between a header and an item with the same numeric id. Reading `items[index]` inside `items { }` is correct; reading it for every index outside the lazy scope (to compute something) would trigger loads for the whole list, so use `peek` or `itemSnapshotList` for that.

### Offline-first: Room, a remote keys table and a RemoteMediator

```kotlin
// Room 2.x APIs. The key includes feedId, so one post can be in several feeds.
@Entity(tableName = "posts", primaryKeys = ["feedId", "id"], indices = [Index("feedId", "position")])
data class PostEntity(
    val id: String,
    val feedId: String,
    val position: Int,           // server order, so the local sort matches the backend
    val author: String,
    val body: String,
)

@Entity(tableName = "feed_keys")
data class FeedKeyEntity(
    @PrimaryKey val feedId: String,
    val nextCursor: String?,     // null: end of feed reached
    val refreshedAt: Long,       // last full refresh, not the last append
)

@Dao
interface PostDao {
    @Query("SELECT * FROM posts WHERE feedId = :feedId ORDER BY position")
    fun pagingSource(feedId: String): PagingSource<Int, PostEntity> // Room generates it

    @Upsert suspend fun upsertAll(posts: List<PostEntity>)
    @Query("DELETE FROM posts WHERE feedId = :feedId") suspend fun clear(feedId: String)
    @Query("SELECT MAX(position) FROM posts WHERE feedId = :feedId") suspend fun maxPosition(feedId: String): Int?
}

@Dao
interface FeedKeyDao {
    @Query("SELECT * FROM feed_keys WHERE feedId = :feedId") suspend fun get(feedId: String): FeedKeyEntity?
    @Upsert suspend fun upsert(key: FeedKeyEntity)
}

@OptIn(ExperimentalPagingApi::class)
class FeedRemoteMediator(
    private val feedId: String,
    private val api: FeedApi,
    private val db: AppDatabase,
    private val clock: () -> Long = System::currentTimeMillis,
) : RemoteMediator<Int, PostEntity>() {

    override suspend fun initialize(): InitializeAction {
        val key = db.feedKeyDao().get(feedId)
        val fresh = key != null && clock() - key.refreshedAt < CACHE_TTL_MS
        // Fresh cache: show it and do not hit the network on start.
        return if (fresh) InitializeAction.SKIP_INITIAL_REFRESH else InitializeAction.LAUNCH_INITIAL_REFRESH
    }

    override suspend fun load(loadType: LoadType, state: PagingState<Int, PostEntity>): MediatorResult {
        val cursor: String? = when (loadType) {
            LoadType.REFRESH -> null
            LoadType.PREPEND -> return MediatorResult.Success(endOfPaginationReached = true) // feed only grows down
            LoadType.APPEND -> {
                val key = db.feedKeyDao().get(feedId)
                    // No key yet: the refresh has not written one; do not report the end.
                    ?: return MediatorResult.Success(endOfPaginationReached = false)
                key.nextCursor ?: return MediatorResult.Success(endOfPaginationReached = true)
            }
        }

        return try {
            val page = api.feed(feedId, after = cursor, limit = state.config.pageSize)
            db.withTransaction {
                if (loadType == LoadType.REFRESH) db.postDao().clear(feedId)
                val start = if (loadType == LoadType.REFRESH) 0 else (db.postDao().maxPosition(feedId) ?: -1) + 1
                db.postDao().upsertAll(page.items.mapIndexed { i, dto -> dto.toEntity(feedId, start + i) })
                // An append must not make an old feed look fresh, so it keeps the refresh time.
                val refreshedAt =
                    if (loadType == LoadType.REFRESH) clock()
                    else db.feedKeyDao().get(feedId)?.refreshedAt ?: clock()
                db.feedKeyDao().upsert(FeedKeyEntity(feedId, page.nextCursor, refreshedAt))
            }
            MediatorResult.Success(endOfPaginationReached = page.nextCursor == null)
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            MediatorResult.Error(e)
        } catch (e: HttpException) {
            MediatorResult.Error(e)
        }
    }

    private companion object { const val CACHE_TTL_MS = 30 * 60 * 1000L }
}

@OptIn(ExperimentalPagingApi::class)
class FeedRepository @Inject constructor(private val api: FeedApi, private val db: AppDatabase) {
    fun feed(feedId: String): Flow<PagingData<PostEntity>> = Pager(
        config = PagingConfig(pageSize = 25, prefetchDistance = 15, enablePlaceholders = true),
        remoteMediator = FeedRemoteMediator(feedId, api, db),
        pagingSourceFactory = { db.postDao().pagingSource(feedId) },
    ).flow
}
```

Everything that changes the visible list happens inside **one transaction**: clearing on refresh, inserting rows, writing the next cursor. Room then invalidates the generated `PagingSource` once, and the new generation loads around the user's position. The `position` column keeps the local order identical to the server's; sorting by a timestamp that two posts share would make order unstable across invalidations. Clearing everything on refresh is the simple strategy; a feed that must keep deep history offline can instead mark rows stale and prune old feeds in a periodic worker.

### RecyclerView: PagingDataAdapter with header and footer

```kotlin
class PostAdapter : PagingDataAdapter<PostEntity, PostViewHolder>(DIFF) {
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = PostViewHolder.create(parent)
    override fun onBindViewHolder(holder: PostViewHolder, position: Int) {
        getItem(position)?.let(holder::bind) ?: holder.bindPlaceholder() // getItem sends the hint
    }
    private companion object {
        val DIFF = object : DiffUtil.ItemCallback<PostEntity>() {
            override fun areItemsTheSame(old: PostEntity, new: PostEntity) = old.id == new.id
            override fun areContentsTheSame(old: PostEntity, new: PostEntity) = old == new
        }
    }
}

class FeedFragment : Fragment(R.layout.fragment_feed) {
    private val viewModel: FeedViewModel by viewModels()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        val adapter = PostAdapter()
        val binding = FragmentFeedBinding.bind(view)
        binding.list.adapter = adapter.withLoadStateHeaderAndFooter(
            header = RetryLoadStateAdapter(adapter::retry),
            footer = RetryLoadStateAdapter(adapter::retry),
        )
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { viewModel.feed.collectLatest { adapter.submitData(it) } }
                launch {
                    adapter.loadStateFlow.collect { states ->
                        binding.swipeRefresh.isRefreshing = states.mediator?.refresh is LoadState.Loading
                    }
                }
            }
        }
        binding.swipeRefresh.setOnRefreshListener { adapter.refresh() }
    }
}
```

`collectLatest` matters: `submitData` suspends while that generation is presented, so a new `PagingData` must cancel the previous call.

### Testing the source, the mediator and the ViewModel

```kotlin
class RepoSearchPagingSourceTest {
    private val api = FakeSearchApi(totalItems = 45, pageSizeCap = 20)

    @Test
    fun `refresh then append follows the cursor and stops at the end`() = runTest {
        val pager = TestPager(PagingConfig(pageSize = 20, enablePlaceholders = false), RepoSearchPagingSource(api, "kotlin"))

        val first = pager.refresh() as PagingSource.LoadResult.Page
        assertThat(first.data).hasSize(20)          // refresh asked for 60, the fake caps at 20
        assertThat(first.nextKey).isNotNull()

        pager.append()
        val last = pager.append() as PagingSource.LoadResult.Page
        assertThat(last.data).hasSize(5)
        assertThat(last.nextKey).isNull()
    }

    @Test
    fun `io failure becomes LoadResult Error`() = runTest {
        api.failNextWith(IOException("offline"))
        val pager = TestPager(PagingConfig(pageSize = 20), RepoSearchPagingSource(api, "kotlin"))
        assertThat(pager.refresh()).isInstanceOf(PagingSource.LoadResult.Error::class.java)
    }
}

class RepoSearchViewModelTest {
    @get:Rule val mainDispatcherRule = MainDispatcherRule() // cachedIn uses viewModelScope

    @Test
    fun `results include headers and filter archived repos`() = runTest {
        val vm = RepoSearchViewModel(FakeSearchApi(totalItems = 100), SavedStateHandle(mapOf("query" to "kotlin")))
        // asSnapshot collects, performs scroll operations, and returns the loaded items as a List.
        val items: List<RepoUiModel> = vm.results.asSnapshot { scrollTo(index = 50) }

        assertThat(items.filterIsInstance<RepoUiModel.Header>()).isNotEmpty()
        assertThat(items.filterIsInstance<RepoUiModel.Row>().none { it.repo.archived }).isTrue()
    }
}

@OptIn(ExperimentalPagingApi::class)
@RunWith(AndroidJUnit4::class)
class FeedRemoteMediatorTest {
    private val db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), AppDatabase::class.java).build()

    @Test
    fun `refresh writes rows and key, reports more pages`() = runTest {
        val mediator = FeedRemoteMediator("home", FakeFeedApi(pages = 3), db, clock = { 0L })
        val state = PagingState<Int, PostEntity>(pages = emptyList(), anchorPosition = null, config = PagingConfig(25), leadingPlaceholderCount = 0)

        val result = mediator.load(LoadType.REFRESH, state)

        assertThat(result).isInstanceOf(RemoteMediator.MediatorResult.Success::class.java)
        assertThat((result as RemoteMediator.MediatorResult.Success).endOfPaginationReached).isFalse()
        assertThat(db.feedKeyDao().get("home")?.nextCursor).isNotNull()
    }
}
```

`TestPager` drives a `PagingSource` directly (refresh, append, prepend, `getLastLoadedPage`). `asSnapshot` exercises the whole ViewModel pipeline including transformations. For a mediator, an in-memory Room database and a fake API test the transaction logic. `asPagingSourceFactory()` (on a `List` or a `Flow<List>`) builds a fake source factory when you test code that consumes a `Pager`.

## Pitfalls and interview traps

> [!TRAP]
> **"`PagingData` is a list I can read."** It is a stream of page events with a back channel for hints. You cannot get its items in the ViewModel through the classic API; the presenter in the UI owns the snapshot. Since 3.5, `asItemSnapshotListFlow()` gives the ViewModel an `ItemSnapshotList`, but then you drive loading yourself.

> [!TRAP]
> **"Collect `pager.flow` wherever you need it."** Each collector of the cold flow starts a new fetcher and reloads, and one `PagingData` cannot be collected twice (it throws). Call `cachedIn(viewModelScope)` once in the ViewModel and expose that flow.

> [!WARNING]
> A `pagingSourceFactory` that returns the **same** `PagingSource` instance (`pagingSourceFactory = { source }`) crashes on the first invalidation, because a source is single-use. The lambda must construct a new source every call.

> [!TRAP]
> **"To update one item, change it in the list."** Paging has no in-place mutation in the presenter path. Write the change to the source of truth (Room) and let invalidation reload around the user's position, or overlay local state (a set of liked ids) with `combine` and `map` after `cachedIn` for instant feedback.

> [!WARNING]
> Duplicate keys crash `LazyColumn` ("Key was already used"). They appear with page-number or offset APIs on live data: an insert at the top shifts the next page by one and the last item of page 1 comes back as the first item of page 2. Use a cursor API, or deduplicate in the mediator by upserting by primary key.

> [!TRAP]
> **"`getRefreshKey` can just return `null`."** Then every invalidation restarts at the top. A hand-written source that is invalidated on every write then jumps to the top when the user taps "like". (Room's generated source already implements it.) Return a key near `state.anchorPosition`, and load around it.

> [!WARNING]
> A `RemoteMediator` that inserts rows and writes the next cursor in **separate** transactions can be invalidated between them; the next `APPEND` then reads a stale cursor and loads the same page twice, or skips one. Write items and keys in one `withTransaction` block.

> [!TRAP]
> **"Prefetch is controlled by `pageSize`."** It is controlled by `prefetchDistance` (default equal to `pageSize`) and by **item access**. Code that reads `lazyPagingItems[i]` for every index (for example to compute a total) triggers loads for the entire list. Use `peek` or `itemSnapshotList` for reads that should not prefetch.

> [!TRAP]
> **"Paging is always the right choice for lists."** For bounded lists or lists edited heavily in memory, Paging adds generations, invalidation and load-state plumbing for no benefit. A `StateFlow<List<T>>` is simpler and fully testable.

## Interview questions

### Q1. What problem does Paging 3 solve, and what are its main components?

It loads large or unbounded lists incrementally while handling the hard parts: prefetching before the user reaches the end, deduplicating concurrent loads, retry, load states for headers and footers, keeping position across refreshes, dropping far-away pages, placeholders and diffing.

The components: `PagingSource` loads one page for a key; `Pager` with a `PagingConfig` turns a source factory into a `Flow<PagingData<T>>`; `PagingData` is a stream of page events; a presenter (`LazyPagingItems` in Compose, `PagingDataAdapter` in Views) applies those events and turns item access into load hints; `RemoteMediator` optionally fills a database from the network for offline-first paging.

### Q2. How does Paging know when to load the next page?

Through **viewport hints**. When the UI reads an item through the presenter (`lazyPagingItems[index]` or `getItem(position)`), the presenter sends a hint with the accessed index and its distance from the loaded edges. If the distance falls within `prefetchDistance`, the fetcher starts an `APPEND` (or `PREPEND`) load. Loads in the same direction are serialised, so fast scrolling does not fire duplicate requests.

The consequence is that access drives loading, not scroll events. Reading every index outside the lazy layout triggers loading everything; `peek(index)` and `itemSnapshotList` read without hints.

### Q3. What do `LoadResult.Page`, `Error` and `Invalid` mean?

`Page(data, prevKey, nextKey)` is a successful load; a `null` key means that edge of the list has been reached. With `itemsBefore` and `itemsAfter` it also enables placeholders. `Error(throwable)` sets the matching `LoadState` to `Error` and keeps what is already loaded; the UI calls `retry()` to repeat the failed load. `Invalid()` says this source is stale: Paging invalidates it and starts a new generation from the factory.

A detail interviewers like: return `Error` for expected failures (I/O, HTTP), but rethrow `CancellationException`, because loads are cancelled when the user leaves or the source is invalidated.

### Q4. What is invalidation and how does `getRefreshKey` work?

A `PagingSource` represents a snapshot of data. When the data changes, the source is **invalidated** (automatically by Room's invalidation tracker, or manually through `invalidate()` or `refresh()`). The `Pager` then constructs a **new** source from the factory, calls its `getRefreshKey(state)` with the old generation's state, and loads from that key. The presenter diffs the new list against the old one.

`getRefreshKey` uses `state.anchorPosition`, the last accessed index, plus the loaded pages to compute a key near the user. For page keys, take the closest page and derive its key from neighbours; for item keys, use the closest item. Returning `null` restarts at the top, which is right for search results and wrong for a feed the user is reading.

### Q5. Why do you need `cachedIn`, and where do you put it?

`Pager.flow` is cold: each collector starts its own fetcher, and a `PagingData` can only be collected once. `cachedIn(scope)` shares the flow, keeps loaded pages in that scope and replays them to new collectors. In the ViewModel with `viewModelScope`, rotation re-collects cached pages instead of reloading from the network.

Put it once, at the end of the transformation chain in the ViewModel, so transformations run once per page. Do not call it inside a function the UI invokes on every composition, and do not put it in a repository with an application scope unless you deliberately want the cache to outlive the screen.

### Q6. How do you handle a search query that changes?

Make the pager a function of the query: `queryFlow.debounce(300).distinctUntilChanged().flatMapLatest { q -> Pager(config) { Source(api, q) }.flow }.cachedIn(viewModelScope)`. `flatMapLatest` cancels the old pager when the query changes, and each query gets fresh sources.

Store the query in `SavedStateHandle` so it survives process death. An empty query maps to `PagingData.empty()`, which since 3.3 reports `NotLoading` immediately so the UI shows the empty state without flashing a loader.

### Q7. How do you show loading, error and empty states?

Read `loadState` from the presenter. `refresh` drives full-screen states: `Loading` with no items is the initial spinner, `Error` with no items is a full-screen error with retry, `NotLoading` with zero items is the empty state. `append` (and `prepend`) drive a footer row: spinner, retry button, or "end of list" when `endOfPaginationReached` is true.

With a `RemoteMediator`, use `mediator.refresh` for pull-to-refresh indicators and `source` states for what the database is doing, because cached items may already be visible while the network refresh runs. Errors in `append` should never wipe the list.

### Q8. What is a `RemoteMediator` and how does it differ from a network `PagingSource`?

A network `PagingSource` loads pages from the API straight into memory; the list is lost with the process and there is no offline mode. A `RemoteMediator` never feeds the UI: the `PagingSource` reads Room, and when it reaches the end of local data the `Pager` calls `mediator.load(APPEND, state)`, which fetches the next network page and writes it to the database. Room invalidates the source and the new rows appear.

Benefits: offline support, instant cached start, survival across process death, a single source of truth that other screens can update. Costs: schema for items and remote keys, ordering that must match the server, cache eviction, more code to test. `initialize()` lets you skip the network refresh when the cache is fresh.

### Q9. Why does a RemoteMediator need a remote keys table?

`PagingState` passed to the mediator only contains **local** items. The network cursor for the next page is server state that is not in the item rows. So you store it: per query (one row with `nextCursor`) or per item (prev and next keys for each item, which also supports prepend from any item). It must be written in the **same transaction** as the items, otherwise an invalidation in between leads to reading a stale cursor and loading a page twice or skipping one.

### Q10. How do placeholders work, and when would you disable them?

If the source reports `itemsBefore` and `itemsAfter` and `enablePlaceholders` is true, the presenter exposes the full item count and returns `null` for positions not loaded yet. Scrollbars are accurate and the list does not grow under the user's finger. Room's generated source reports counts, so placeholders work well for local data.

Disable them when the source cannot know the count (cursor APIs, most network sources), when rows have very different heights so a placeholder of the wrong size causes jumps, or when the design simply has no placeholder row. With them enabled, item content must handle `null`.

### Q11. What do `maxSize` and page dropping do?

`maxSize` bounds how many items stay loaded. When exceeded, pages far from the viewport are dropped, and if the user scrolls back, they reload with a prepend (or append). It must be at least `pageSize + 2 * prefetchDistance`.

It matters for long sessions over rich items: a feed scrolled for 20 minutes can hold thousands of objects with large strings. The trade-off is re-loading when scrolling back (cheap from Room, costly from the network), and the source must support loading in both directions.

### Q12. How do you add date headers or ads between items?

With `PagingData` transformations: map items into a sealed UI model, then `insertSeparators { before, after -> }` returns a header when the date of `after` differs from `before`, or `null`. Ads at fixed positions can be done the same way using a position counter carried in the model, or by having the backend include them. `insertHeaderItem` and `insertFooterItem` add a single item at the ends.

Apply them in the ViewModel before `cachedIn`. Separator keys must be unique and stable (`"header-2026-12-19"`), or the lazy list crashes or loses position.

### Q13. How do you implement "like" on an item in a paged list?

The canonical way: write the change to Room (or the source of truth), which invalidates the source; the new generation loads around the anchor and the diff updates only that row. With a good `getRefreshKey` and stable keys, the user sees no jump.

For instant feedback with a network-only source, keep a small overlay state, for example a `StateFlow<Set<String>>` of locally liked ids, and `combine` it with the cached paging flow, mapping each item to apply the overlay. Then sync the like through the API (or WorkManager) and drop the overlay entry when the server confirms. Since 3.5 a third option is `asItemSnapshotListFlow()` with in-memory edits, at the cost of driving loads manually.

### Q14. How do you test Paging code?

Three layers. **Source**: `TestPager(config, source)` calls `refresh`, `append`, `prepend` and returns `LoadResult`s to assert on keys, data and errors. **Pipeline**: `flow.asSnapshot { scrollTo(index) }` collects a `Flow<PagingData>` (including transformations and separators) and returns the loaded items as a `List`; a main dispatcher rule is needed because `cachedIn` uses `viewModelScope`. **Mediator**: call `mediator.load(loadType, PagingState(...))` against an in-memory Room database and a fake API, then assert on rows and keys.

For code that consumes a `Pager`, `list.asPagingSourceFactory()` or `flowOfLists.asPagingSourceFactory(scope)` produce fake sources. UI tests can then use `PagingData.from(list)` for static content.

### Q15. What are the common causes of duplicated items or a list jumping to the top?

Duplicates: offset or page-number APIs on live data (inserts shift pages), a mediator that appends without upserting by primary key, a cursor read from a stale key because items and keys were written in separate transactions, or a backend that repeats the last cursor. Paging throws if two sequential pages report the same key, so guard against repeated cursors.

Jumping: a hand-written source whose `getRefreshKey` returns `null` while every write invalidates it, unstable keys in the lazy layout (index-based keys), a sort order that is not total (two rows with the same timestamp swap between generations), or a new `Pager` created on recomposition instead of a cached flow.

> [!SENIOR]
> Tie each symptom to the mechanism (generations, anchor and refresh key, diff by key) and to the fix at the right layer: backend contract (cursor), database (total order, single transaction), ViewModel (one cached pager), UI (stable keys). That is the difference between "I added a distinct" and understanding the system.

### Q16. When would you not use Paging?

When the list is small or bounded and fits in memory; when it is edited heavily in memory (reorder, bulk select) and round-tripping through invalidation is awkward; when a simple "load more" over a few dozen items is enough; and sometimes for realtime bidirectional lists like chat, where invalidating on every incoming message is expensive and a custom windowed loader over Room can be simpler.

Paging earns its complexity for large, paged, scroll-driven lists where prefetch, page dropping, load states and offline caching all matter: feeds, search results, catalogues, histories.

### Q17. Design the paging layer for a news feed with offline support, server ranking and new items arriving at the top.

Backend contract first: cursor-based pagination over a **ranked snapshot** (`feed?session=abc&after=cursor`), so ranking changes do not shift pages mid-session; new items are announced separately ("12 new posts"). Client: a `RemoteMediator` writes items with a `position` from the server and a per-feed keys row (snapshot id, next cursor, updated time) in one transaction. `initialize()` skips the network refresh if the cache is younger than a TTL. The `PagingSource` is Room's, ordered by `position`, placeholders on, `maxSize` set for long sessions.

New items: a "new posts" pill, triggered by a push or a lightweight poll while visible. Tapping it calls `refresh()`, which requests a new snapshot, clears and reloads, and scrolls to the top deliberately. Likes and comments counts update via writes to Room. Images are prefetched by the image loader for items within the prefetch window. Metrics: time to first content from cache, append error rate, duplicates detected (by key) in debug builds.

> [!SENIOR]
> The senior move is to fix pagination stability on the **server contract** (snapshot plus cursor) rather than fighting duplicates on the client, and to separate "new content available" from "refresh the list" so the user's reading position is never yanked. The System Design section's news feed case study goes further.

## Problem solving

### Problem 1: Find the bugs in this ViewModel and screen

```kotlin
class OrdersViewModel(private val api: OrdersApi) : ViewModel() {
    private val source = OrdersPagingSource(api)

    fun orders(status: String): Flow<PagingData<Order>> =
        Pager(PagingConfig(pageSize = 5)) { source }                     // 1, 2
            .flow
            .cachedIn(viewModelScope)                                    // 3
            .map { data -> data.filter { it.status == status } }         // 4
}

@Composable
fun OrdersScreen(vm: OrdersViewModel, status: String) {
    val orders = vm.orders(status).collectAsLazyPagingItems()           // 3
    val total = (0 until orders.itemCount).sumOf { orders[it]?.amount ?: 0 } // 5
    LazyColumn {
        items(orders.itemCount, key = { it }) { i ->                    // 6
            orders[i]?.let { OrderRow(it) }
        }
    }
}
```

#### Solution

1. **Reused source instance**: the factory returns the same `PagingSource`, which crashes on the first invalidation. Build a new one in the lambda.
2. **`pageSize = 5`** is far too small: many tiny requests, and the first screen needs several round trips. Use a size that covers a few screens, such as 20 to 50.
3. **A new `Pager` and a new `cachedIn` on every call**: `orders(status)` runs on every recomposition, so each one starts a new fetch, and the cache is never reused. Expose one flow built from a `StateFlow` of the status with `flatMapLatest`.
4. **Filtering by status on the client after paging**: if the server returns 50 orders and none match, pages arrive empty and the user sees nothing while the pager keeps loading. Pass the status to the API so the server filters, and apply transformations before `cachedIn`.
5. **Reading every index** triggers loads for the entire list and computes a misleading total (only loaded items). Get totals from the API, or use `itemSnapshotList` if a "loaded so far" sum is really wanted.
6. **Index as key** breaks state and animations when items shift. Use `orders.itemKey { it.id }`.

```kotlin
class OrdersViewModel(private val api: OrdersApi, savedStateHandle: SavedStateHandle) : ViewModel() {
    private val status = savedStateHandle.getStateFlow("status", "OPEN")

    @OptIn(ExperimentalCoroutinesApi::class)
    val orders: Flow<PagingData<Order>> = status
        .flatMapLatest { s -> Pager(PagingConfig(pageSize = 30)) { OrdersPagingSource(api, s) }.flow }
        .cachedIn(viewModelScope)
}
```

### Problem 2: A `PagingSource` over a page-numbered API with a known total

The API is `GET /products?page=N&size=S` returning `items` and `totalCount`. Pages are numbered from 1. Implement a source that supports placeholders and keeps position on refresh.

#### Solution

```kotlin
class ProductPagingSource(private val api: ProductApi) : PagingSource<Int, Product>() {

    override val jumpingSupported: Boolean = true // allow refresh at a far position (with jumpThreshold)

    override suspend fun load(params: LoadParams<Int>): LoadResult<Int, Product> {
        val page = params.key ?: 1
        // Page-numbered API: request a fixed page size so page N always covers the same offsets,
        // even though Paging asks for initialLoadSize on refresh.
        val size = PAGE_SIZE
        return try {
            val response = api.products(page = page, size = size)
            val itemsBefore = (page - 1) * size
            val itemsAfter = (response.totalCount - itemsBefore - response.items.size).coerceAtLeast(0)
            LoadResult.Page(
                data = response.items,
                prevKey = if (page == 1) null else page - 1,
                nextKey = if (itemsAfter == 0) null else page + 1,
                itemsBefore = itemsBefore,
                itemsAfter = itemsAfter,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            LoadResult.Error(e)
        }
    }

    override fun getRefreshKey(state: PagingState<Int, Product>): Int? =
        state.anchorPosition?.let { anchor -> anchor / PAGE_SIZE + 1 } // page containing the anchor

    companion object { const val PAGE_SIZE = 30 }
}

val pager = Pager(
    PagingConfig(pageSize = ProductPagingSource.PAGE_SIZE, initialLoadSize = ProductPagingSource.PAGE_SIZE,
        enablePlaceholders = true, jumpThreshold = ProductPagingSource.PAGE_SIZE * 3),
) { ProductPagingSource(api) }
```

Points to explain: with a page-number API, `initialLoadSize` must equal the page size (or the source must request several pages), otherwise page 2 overlaps the bigger first load. Placeholders work because the total is known, and `getRefreshKey` can compute the page containing the anchor directly, which is the advantage of positional keys. The weakness remains that inserts on the server shift pages; if the catalogue changes while users browse, a cursor or a stable sort with a snapshot is better.

### Problem 3: Show the number of unread items above a paged inbox

The inbox is paged from Room. The header must show "N unread" for the whole inbox, not just loaded items, and update live.

#### Solution

Do not derive it from `PagingData`: the presenter only knows loaded items. Query the count separately and combine at the UI state level:

```kotlin
@Dao
interface MailDao {
    @Query("SELECT * FROM mail ORDER BY receivedAt DESC, id DESC")
    fun pagingSource(): PagingSource<Int, MailEntity>

    @Query("SELECT COUNT(*) FROM mail WHERE read = 0")
    fun unreadCount(): Flow<Int>
}

@HiltViewModel
class InboxViewModel @Inject constructor(dao: MailDao) : ViewModel() {
    val mail: Flow<PagingData<MailEntity>> =
        Pager(PagingConfig(pageSize = 40)) { dao.pagingSource() }.flow.cachedIn(viewModelScope)

    val unread: StateFlow<Int> = dao.unreadCount()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), 0)
}
```

Both flows are driven by Room's invalidation tracker, so marking a mail read updates the count and the row. The `ORDER BY receivedAt DESC, id DESC` adds a tie-breaker so the order is total and items do not swap between generations. Cost: one cheap `COUNT` per write; add an index on `read` if the table is large.

## Recap

- Paging 3 pipeline: `PagingSource` (one page per key) to `Pager` and `PagingConfig` to `Flow<PagingData>` to a presenter; item access in the UI sends viewport hints that drive prefetch.
- `PagingData` is a stream of page events, not a list, and is single-collection; `cachedIn(viewModelScope)` once, after transformations, makes it survive rotation.
- A `PagingSource` is a single-use snapshot: data changes invalidate it, the factory builds a new one, and `getRefreshKey` from `anchorPosition` keeps the user's position.
- Choose keys from the backend contract: cursors are stable under inserts; offsets and page numbers allow placeholders and jumping but shift on live data.
- `LoadState` has `refresh`, `prepend`, `append`, plus `source` and `mediator`; refresh drives full-screen states, append drives the footer, errors never wipe loaded items.
- `RemoteMediator` fills Room at the boundaries; the UI pages from Room; items and remote keys go in one transaction; `initialize()` can skip refresh when the cache is fresh.
- `maxSize` drops far pages for long sessions; placeholders need counts and make items nullable.
- In Compose use `collectAsLazyPagingItems`, `itemKey` with unique stable keys and `itemContentType`; in Views `PagingDataAdapter` with `collectLatest` and `withLoadStateHeaderAndFooter`.
- Test with `TestPager`, `asSnapshot` and a mediator against in-memory Room; 3.5 adds `asItemSnapshotListFlow` and manual append, prepend, refresh and retry.
- Skip Paging for bounded lists or heavy in-memory editing; use it for large, scroll-driven, paged data.
