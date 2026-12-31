---
title: Survive being killed
question: The system kills your app in the background. What does the user get back, and how?
summary: "Memory is lost on every platform. Small UI state can be restored, real user data belongs in storage, and React Native has only storage."
from:
  ios:
    - app-platform/app-and-scene-lifecycle: "How do you implement state restoration in a scene-based app?"
    - swiftui/state-and-data-flow: "What is the difference between `@AppStorage` and `@SceneStorage`?"
  android:
    - android-fundamentals/configuration-changes-and-process-death: "What is process death, when does it happen, and what does the user see?"
    - jetpack-libraries/viewmodel-and-savedstatehandle: "What should go into SavedStateHandle, and what are the limits?"
  flutter:
    - flutter-internals/stateful-lifecycle-and-setstate: "How does state restoration work and what should you store?"
    - navigation/navigation-and-routing: "How does state restoration work for navigation, and is it the same as persistence?"
  react-native:
    - navigation/deep-links-auth-flows-and-navigation-state: "Should you persist navigation state in production?"
    - networking-data/storage-asyncstorage-mmkv-and-secure-storage: "Where would you store a refresh token, user settings, a cached feed and downloaded images, and why?"
checked: 2026-12-24
---

Everything in memory is lost, on every platform: view models, stores, caches and running requests. The app gets no warning at that moment, so everything worth keeping must be saved earlier. I sort state into three groups. Data the user would be sad to lose, such as a draft or a cart, goes to storage while they edit. Small UI state, such as an open item's id or a search text, goes to restoration. Everything else is loaded again.

## Side by side

| | iOS | Android | Flutter | React Native |
| --- | --- | --- | --- | --- |
| What returns without your code | Nothing, the UI starts at its root | The task and its top activity, with their intents | Nothing, on both systems | Nothing, on both systems |
| Restoring UI state | `@SceneStorage`, or `NSUserActivity` in UIKit | `SavedStateHandle`, `rememberSaveable` | `RestorationMixin` with restorable properties | No built-in API, you write to storage |
| Restoring navigation | Encode the path yourself | Navigation Compose saves its back stack | `restorationScopeId` on app and router, or restorable routes | `initialState` and `onStateChange` |
| Size | Light values, no model data | Under 50 KB is recommended | Small values, inside the same system limits | Your choice, it's your storage |
| User swipes the app away | Restoration state is deleted | Saved state is deleted | Restoration state is deleted | Your saved state stays until you delete it |
| When you get it wrong | The user is back at the first screen | The screen returns, but its data is missing | It restores on Android, but not on iOS | An old screen opens days later |

## iOS

iOS suspends the app and may later terminate it without a callback. Each scene has its own restoration state. In SwiftUI that is `@SceneStorage`, and in UIKit it is the `NSUserActivity` I return from `stateRestorationActivity(for:)`. For navigation I encode the path and store it the same way.

```swift
struct SearchView: View {
    let repository: ProductRepository
    @SceneStorage("search.query") private var query = ""
    @State private var results: [Product] = []

    var body: some View {
        List(results) { ProductRow(product: $0) }
            .searchable(text: $query)
            .task(id: query) {   // the results are loaded again, not restored
                guard let found = try? await repository.search(query) else { return }
                results = found
            }
    }
}
```

The system doesn't say when it writes scene storage, so I never put a draft there alone. It isn't for sensitive data either. The trap is to save in `applicationWillTerminate`. A suspended app isn't called when it's killed. Entering the background is the last moment I can rely on.

## Android

The task stays in Recents. When the user returns, Android starts a new process and recreates the top activity with its saved state. The `ViewModel` is new, but its `SavedStateHandle` still has the values. For UI state that lives in a composable, I use `rememberSaveable`.

```kotlin
@OptIn(ExperimentalCoroutinesApi::class)
class SearchViewModel(
    private val saved: SavedStateHandle,
    repository: ProductRepository,
) : ViewModel() {
    val query: StateFlow<String> = saved.getStateFlow("query", "")

    // The results are loaded again, not restored.
    val results: StateFlow<List<Product>> = query
        .mapLatest { repository.search(it) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())

    fun onQueryChange(value: String) { saved["query"] = value }
}
```

I save keys, never results. The state crosses Binder, and a large bundle crashes the app with `TransactionTooLargeException`. The trap is to say that the `ViewModel` survives. It survives rotation, not process death. So rotating the phone proves nothing. I put the app in the background, run `adb shell am kill`, and return from Recents.

## Flutter

Flutter sends its restoration data to the operating system, which gives it back after a kill. I turn it on with a `restorationScopeId` on the app, and each `State` registers what it wants to keep.

```dart
class _SearchScreenState extends State<SearchScreen> with RestorationMixin {
  final _query = RestorableTextEditingController();

  @override
  String get restorationId => 'search_screen';

  @override
  void restoreState(RestorationBucket? oldBucket, bool initialRestore) {
    registerForRestoration(_query, 'query');
    _search(_query.value.text);   // the results are loaded again, not restored
  }

  // dispose() disposes _query.
  // build() gives _query.value to the TextField.
}
```

It has limits. Blocs and Riverpod providers aren't included, so I give them the restored id. A route opened with plain `push` isn't restored: I use `restorablePush`, or go_router with its own scope id. iOS also needs a restoration ID on the Flutter view controller. The trap is to set `restorationScopeId` and call it done. That only turns the mechanism on. I test on a real iPhone as well as on Android.

## React Native

There is no restoration API in React Native, so a killed app starts again from its first screen. What comes back is what I wrote to storage. I use MMKV here because it reads synchronously, so the first render already has the value.

```tsx
const storage = createMMKV({ id: 'search-screen' });

export function SearchScreen() {
  const [query = '', setQuery] = useMMKVString('query', storage);
  const { data } = useQuery({   // the results are loaded again, not restored
    queryKey: ['search', query],
    queryFn: () => searchProducts(query),
  });
  return (
    <FlatList
      data={data}
      ListHeaderComponent={<TextInput value={query} onChangeText={setQuery} />}
      renderItem={({ item }) => <ProductRow product={item} />}
    />
  );
}
```

Storage doesn't know whether the system or the user closed the app, so I also save a time and ignore old values. The trap is to save the whole navigation state in production without a check. If one screen crashes, the user returns to that same screen on every launch. I save it only for long flows, with the app version, and skip it when a link opened the app.

## Changing platform

- **From Android to iOS:** a force quit clears restoration state, as you expect. But SwiftUI doesn't save the navigation stack for you, while Navigation Compose does. You encode the path yourself.
- **From iOS to Android:** rotation also recreates the activity by default, and the `ViewModel` handles that. Process death is a second case, with a second tool and its own test.
- **From native to Flutter:** the state holder you know as a view model has no saved state of its own. Restoration lives in the widget's `State`, or you write to storage.
- **From native to React Native:** the system never clears your saved state. You decide when it's too old, which screens to leave out, and what happens after an app update.

## What a lead adds

Write one table for the whole app: each kind of state, where it lives, and what clears it. The rule I give the team is that every screen can rebuild itself from an id, because then restoration, deep links and notifications all use the same path. Then add one automated test that kills the app in the background on the most important flow. Rotation tests never find these bugs, because the process stays alive.
