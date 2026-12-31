---
title: MVC, MVP, MVVM and MVI
summary: The four presentation patterns compared, MVVM as the official Flutter architecture guide defines it with complete code, MVI with BLoC, and how to choose for a team.
level: advanced
tags: [architecture, mvvm, mvi, bloc, mvc, mvp, presentation-layer]
checked: 2026-12-23
---

## Overview

MVC, MVP, MVVM and MVI are **presentation patterns**: they answer "where does UI logic live, and how does the screen learn about changes?". They are not whole-app architectures; each one sits in the presentation layer and talks to repositories or use cases below it.

Flutter interviews ask about them for two reasons. First, the Flutter team now publishes an official **app architecture guide** that recommends **MVVM** with views, view models, repositories and services, so "explain the recommended architecture" is a fair question. Second, BLoC, one of the most common state management libraries in large Flutter codebases, is effectively **MVI**: unidirectional data flow from events to states. A senior candidate should explain all four, show how each looks in Dart, and argue which one fits a given team.

## How it works under the hood

### The four patterns in one table

| | MVC | MVP | MVVM | MVI |
| --- | --- | --- | --- | --- |
| UI logic lives in | Controller | Presenter | ViewModel | Reducer or Bloc |
| View knows | Model and controller | Presenter, through a view interface | ViewModel, through bindings | Current state, sends intents |
| How the view updates | Observes the model, or controller pushes | Presenter calls view methods (`showLoading()`) | View observes ViewModel state | View renders each new immutable state |
| Data flow | Often bidirectional | Bidirectional through interface | Bidirectional (commands in, state out) | Strictly unidirectional loop |
| State shape | Mutable model | Spread across view calls | Observable properties | One immutable state per screen |
| Testing | Controller tests often need the view | Presenter tested with a fake view | ViewModel tested with no UI | Reducer is a pure function; easiest |
| Flutter shape | `StatefulWidget` plus a controller class | `State` implements a view interface | `ChangeNotifier` plus `ListenableBuilder`, Riverpod notifiers | BLoC, Redux, Riverpod with sealed state |
| Common today | Rare | Rare | Very common, officially recommended | Very common in large teams |

### Why MVVM fits Flutter naturally

Flutter's UI is a function of state: `build` reads state and returns widgets. MVVM's view model is exactly "the state plus the operations that change it". `ChangeNotifier` provides the observable part, `ListenableBuilder` provides the binding, and the widget does not need a reference back from the view model. Unlike classic MVP, the view model never calls the view, which avoids lifecycle bugs where a presenter calls into a disposed screen.

### Why MVI fits complex screens

MVI forces every change through one path: **intent (event) → reducer/handler → new state → render**. Because each state is a complete immutable snapshot, you can log every transition, replay bugs, and reason about concurrency (what happens if two events arrive at once). BLoC adds **event transformers** that make that concurrency explicit: process sequentially, drop while busy, or cancel the previous handler.

```mermaid
flowchart LR
  V["View"] -->|"event"| B["Bloc"]
  B -->|"calls"| R["Repository"]
  R -->|"data"| B
  B -->|"new state"| V
```

### The official Flutter architecture guide, in brief

The guide splits an app into:

- **UI layer**: **Views** (widgets with minimal logic) and **ViewModels** (one per view or feature; transform repository data into UI state and expose **Commands** for user actions).
- **Data layer**: **Repositories** (the source of truth for a type of data; handle caching, retries, error handling and expose domain models) and **Services** (stateless wrappers around one external source: an API, a plugin, a local file).
- **Domain layer** (optional): use cases, introduced only when logic is complex or shared.

Recommended supporting patterns: dependency injection (the sample uses `provider`), `ChangeNotifier`-based view models, a **Command** class wrapping each action, and a **Result** type for errors. Relationships are strict: views know only their view model; view models know repositories; repositories know services; services know nothing about the app.

## Code examples

### MVC in Flutter, briefly

A controller mutates the model and the view rebuilds. In Flutter it usually collapses into a `State` object, which is why pure MVC is rare.

```dart
class PromoModel {
  String code = '';
  Money? discount;
  String? error;
}

class PromoController {
  PromoController(this.model, this._api, this._onChanged);
  final PromoModel model;
  final PromoApi _api;
  final VoidCallback _onChanged; // usually the State's setState

  Future<void> apply() async {
    model.error = null;
    try {
      model.discount = await _api.validate(model.code);
    } on PromoException catch (e) {
      model.error = e.message;
    }
    _onChanged();
  }
}
```

Problems: mutable shared model, the controller depends on a UI callback, and nothing stops the view from mutating the model directly.

### MVP in Flutter, briefly

The presenter talks to the view only through an interface, which makes the presenter testable with a fake view.

```dart
abstract interface class PromoView {
  void showLoading(bool loading);
  void showDiscount(Money discount);
  void showError(String message);
}

class PromoPresenter {
  PromoPresenter(this._view, this._api);
  final PromoView _view;
  final PromoApi _api;

  Future<void> apply(String code) async {
    _view.showLoading(true);
    try {
      _view.showDiscount(await _api.validate(code));
    } on PromoException catch (e) {
      _view.showError(e.message);
    } finally {
      _view.showLoading(false); // may run after the screen is gone
    }
  }
}

class _PromoScreenState extends State<PromoScreen> implements PromoView {
  late final _presenter = PromoPresenter(this, widget.api);
  bool _loading = false;
  Money? _discount;
  String? _error;

  @override
  void showLoading(bool loading) {
    if (mounted) setState(() => _loading = loading);
  }

  @override
  void showDiscount(Money d) {
    if (mounted) setState(() => _discount = d);
  }

  @override
  void showError(String m) {
    if (mounted) setState(() => _error = m);
  }

  @override
  Widget build(BuildContext context) => const Placeholder(); // renders the fields above
}
```

The `mounted` checks everywhere are the tell: the presenter pushes into the view, so it must know whether the view still exists. MVVM and MVI invert that: the view subscribes and unsubscribes, and the view model never touches it. What remains is smaller: a view model must not notify, and a bloc must not emit, after it is disposed.

### MVVM per the official guide: a chat conversation

The feature: a conversation screen that loads history, shows new messages in real time and sends messages with optimistic UI.

#### Service: stateless, wraps one source

```dart
// data/services/chat_api_service.dart
class ChatApiService {
  ChatApiService({required Dio dio, required WebSocketConnector sockets})
      : _dio = dio,
        _sockets = sockets;

  final Dio _dio;
  final WebSocketConnector _sockets;

  Future<Result<List<MessageDto>>> history(String conversationId, {String? before}) async {
    try {
      final res = await _dio.get<List<dynamic>>(
        '/v1/conversations/$conversationId/messages',
        queryParameters: {'before': ?before}, // null-aware map entry: omitted when null
      );
      return Result.ok([
        // tryParse returns null for a message it cannot read, so one bad item
        // does not hide the rest.
        for (final m in res.data!) ?MessageDto.tryParse(m),
      ]);
    } on DioException catch (e) {
      return Result.error(e);
    }
  }

  Future<Result<MessageDto>> send(String conversationId, String text, String clientId) async {
    try {
      final res = await _dio.post<Map<String, dynamic>>(
        '/v1/conversations/$conversationId/messages',
        data: {'text': text, 'client_id': clientId}, // client_id makes retries idempotent
      );
      final dto = MessageDto.tryParse(res.data);
      if (dto == null) return const Result.error(FormatException('Unreadable message'));
      return Result.ok(dto);
    } on DioException catch (e) {
      return Result.error(e);
    }
  }

  Stream<MessageDto> incoming(String conversationId) =>
      _sockets
          .channel('conversation:$conversationId')
          .expand((json) => [?MessageDto.tryParse(json)]);
}
```

> [!NOTE]
> `{'before': ?before}` uses Dart's null-aware elements (Dart 3.8), which omit the entry when the value is null; `[?x]` does the same in a list. On older SDKs, write `{if (before != null) 'before': before}`.

#### Repository: source of truth, exposes domain models

```dart
// data/repositories/chat_repository.dart
abstract class ChatRepository {
  Stream<List<Message>> watch(String conversationId);
  Future<Result<void>> loadOlder(String conversationId);
  /// To retry a failed message, pass its [clientId] so the server can deduplicate.
  Future<Result<Message>> send(String conversationId, String text, {String? clientId});
}

class ChatRepositoryRemote implements ChatRepository {
  ChatRepositoryRemote({required ChatApiService api, required Uuid uuid, required String myUserId})
      : _api = api,
        _uuid = uuid,
        _me = myUserId;

  final ChatApiService _api;
  final Uuid _uuid;
  final String _me;

  // In-memory cache per conversation. A production version persists to SQLite.
  final _cache = <String, List<Message>>{};
  final _controllers = <String, StreamController<List<Message>>>{};

  @override
  Stream<List<Message>> watch(String id) => Stream.multi((out) {
        out.add(_cache[id] ?? const []); // every listener starts with the current list
        final sub = _changes(id).stream.listen(out.add);
        out.onCancel = sub.cancel;
      });

  StreamController<List<Message>> _changes(String id) => _controllers.putIfAbsent(id, () {
        StreamSubscription<MessageDto>? live;
        return StreamController<List<Message>>.broadcast(
          onListen: () {
            live = _api.incoming(id).listen((dto) => _upsert(id, dto.toDomain(_me)));
            // Newest page on every open, to pick up what arrived while nobody listened.
            // Production code pages back until it meets the cache, or a gap stays.
            unawaited(_load(id));
          },
          onCancel: () => live?.cancel(),
        );
      });

  @override
  Future<Result<void>> loadOlder(String id) {
    // Pending and failed messages have no server id yet.
    final oldest = _cache[id]?.where((m) => m.id != null).lastOrNull?.id;
    return _load(id, before: oldest);
  }

  Future<Result<void>> _load(String id, {String? before}) async {
    switch (await _api.history(id, before: before)) {
      case Ok(:final value):
        for (final dto in value) {
          _upsert(id, dto.toDomain(_me), notify: false);
        }
        _emit(id);
        return const Result.ok(null);
      case Error(:final error):
        return Result.error(error);
    }
  }

  @override
  Future<Result<Message>> send(String id, String text, {String? clientId}) async {
    clientId ??= _uuid.v4();
    // Optimistic insert: the UI shows the message immediately as pending.
    _upsert(id, Message.pending(clientId: clientId, text: text, authorId: _me));
    final result = await _api.send(id, text, clientId);
    switch (result) {
      case Ok(:final value):
        final sent = value.toDomain(_me);
        _upsert(id, sent); // replaces the pending message, matched by clientId
        return Result.ok(sent);
      case Error(:final error):
        final echo = _cache[id]!.where((m) => m.clientId == clientId && m.id != null).firstOrNull;
        if (echo != null) return Result.ok(echo); // the socket already delivered it
        _upsert(id, Message.failed(clientId: clientId, text: text, authorId: _me));
        return Result.error(error);
    }
  }

  void _upsert(String id, Message m, {bool notify = true}) {
    final list = [...?_cache[id]]..removeWhere((e) => e.sameAs(m));
    list
      ..add(m)
      ..sort((a, b) => b.sentAt.compareTo(a.sentAt)); // newest first; better: the server's sequence
    _cache[id] = List.unmodifiable(list);
    if (notify) _emit(id);
  }

  void _emit(String id) => _controllers[id]?.add(_cache[id] ?? const []);
}
```

#### ViewModel: UI state plus Commands

```dart
// ui/chat/view_models/chat_view_model.dart
class ChatViewModel extends ChangeNotifier {
  ChatViewModel({required ChatRepository repository, required this.conversationId})
      : _repository = repository {
    loadOlder = Command0<void>(() => _repository.loadOlder(conversationId));
    send = Command1<Message, String>(_send);
    retry = Command1<Message, Message>(
      (m) => _repository.send(conversationId, m.text, clientId: m.clientId),
    );
    _sub = _repository.watch(conversationId).listen((messages) {
      _messages = messages;
      notifyListeners();
    });
  }

  final ChatRepository _repository;
  final String conversationId;
  late final StreamSubscription<List<Message>> _sub;

  late final Command0<void> loadOlder;
  late final Command1<Message, String> send;
  late final Command1<Message, Message> retry;

  List<Message> _messages = const [];
  List<Message> get messages => _messages;

  Future<Result<Message>> _send(String text) async {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return Result.error(const FormatException('Empty message'));
    return _repository.send(conversationId, trimmed);
  }

  @override
  void dispose() {
    _sub.cancel();
    loadOlder.dispose();
    send.dispose();
    retry.dispose();
    super.dispose();
  }
}
```

`Command0` and `Command1` are the small `ChangeNotifier`-based classes shown in the Behavioral Patterns topic: each tracks `running`, `error`, `completed` and its last `Result`, and ignores `execute` while already running. A send can outlive the screen, so they must also skip `notifyListeners` once disposed.

#### View: minimal logic, binds to the view model

```dart
// ui/chat/widgets/chat_screen.dart
class ChatScreen extends StatefulWidget {
  const ChatScreen({super.key, required this.viewModel});
  final ChatViewModel viewModel;

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final _input = TextEditingController();

  @override
  void initState() {
    super.initState();
    widget.viewModel.send.addListener(_onSendChanged); // one-off effects live here
  }

  void _submit() {
    final text = _input.text;
    if (text.trim().isEmpty) return;
    _input.clear(); // from here on the pending bubble shows the text
    widget.viewModel.send.execute(text);
  }

  void _onSendChanged() {
    final send = widget.viewModel.send;
    if (send.error) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Message not sent. Tap it to retry.')),
      );
      send.clearResult();
    }
  }

  @override
  void dispose() {
    widget.viewModel.send.removeListener(_onSendChanged);
    _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final vm = widget.viewModel;
    return Column(
      children: [
        Expanded(
          child: ListenableBuilder(
            listenable: vm,
            builder: (context, _) => ListView.builder(
              reverse: true,
              itemCount: vm.messages.length,
              itemBuilder: (context, i) {
                final message = vm.messages[i]; // the list may shift before a tap
                return MessageBubble(
                  message: message,
                  onRetry: () => vm.retry.execute(message),
                );
              },
            ),
          ),
        ),
        Row(
          children: [
            Expanded(child: TextField(controller: _input)),
            ListenableBuilder(
              listenable: vm.send,
              builder: (context, _) => IconButton(
                icon: const Icon(Icons.send),
                onPressed: vm.send.running ? null : _submit,
              ),
            ),
          ],
        ),
      ],
    );
  }
}
```

#### Wiring with DI

```dart
// The official sample uses package:provider for DI.
MultiProvider(
  providers: [
    Provider(create: (_) => ChatApiService(dio: dio, sockets: sockets)),
    Provider<ChatRepository>(
      create: (context) => ChatRepositoryRemote(
        api: context.read(),
        uuid: const Uuid(),
        myUserId: session.userId,
      ),
    ),
  ],
  child: const App(),
);

// The provider creates the view model once per conversation and disposes it.
GoRoute(
  path: '/chat/:id',
  builder: (context, state) => ChangeNotifierProvider(
    key: ValueKey(state.pathParameters['id']), // a new id gets a new view model
    create: (context) => ChatViewModel(
      repository: context.read(),
      conversationId: state.pathParameters['id']!,
    ),
    child: Builder(builder: (context) => ChatScreen(viewModel: context.read())),
  ),
);
```

> [!WARNING]
> A view model created directly in a route builder (`ChatScreen(viewModel: ChatViewModel(...))`) is not disposed by anyone, and a new one is created each time the builder runs again. Either create it in a `StatefulWidget` that disposes it, use `ChangeNotifierProvider(create: ...)` which disposes for you, or use a Riverpod `autoDispose` notifier. Leaked view models keep socket subscriptions alive.

#### Testing the view model

```dart
class FakeChatRepository implements ChatRepository {
  final controller = StreamController<List<Message>>.broadcast();
  Result<Message> nextSend = Result.ok(sampleMessage);

  @override
  Stream<List<Message>> watch(String id) => controller.stream;
  @override
  Future<Result<void>> loadOlder(String id) async => const Result.ok(null);
  @override
  Future<Result<Message>> send(String id, String text, {String? clientId}) async => nextSend;
}

void main() {
  test('empty text fails without calling the repository', () async {
    final vm = ChatViewModel(repository: FakeChatRepository(), conversationId: 'c1');
    await vm.send.execute('   ');
    expect(vm.send.error, isTrue);
  });
}
```

### MVI with BLoC: place search with debounce and cancellation

Unidirectional: **events** describe intent, the **bloc** handles each event and emits immutable **states**, the **view** renders states and adds events.

```dart
// Events: what the user or system did.
sealed class PlaceSearchEvent {
  const PlaceSearchEvent();
}

final class QueryChanged extends PlaceSearchEvent {
  const QueryChanged(this.query);
  final String query;
}

final class PlaceSelected extends PlaceSearchEvent {
  const PlaceSelected(this.place);
  final Place place;
}

// State: one immutable snapshot of the screen.
sealed class PlaceSearchState {
  const PlaceSearchState();
}

final class SearchIdle extends PlaceSearchState {
  const SearchIdle({this.recent = const []});
  final List<Place> recent;
}

final class SearchLoading extends PlaceSearchState {
  const SearchLoading(this.query);
  final String query;
}

final class SearchResults extends PlaceSearchState {
  const SearchResults(this.query, this.places);
  final String query;
  final List<Place> places;
}

final class SearchFailed extends PlaceSearchState {
  const SearchFailed(this.query, {required this.retryable});
  final String query;
  final bool retryable;
}

final class PlaceChosen extends PlaceSearchState {
  const PlaceChosen(this.place);
  final Place place;
}

// Debounce then restart: wait for typing to pause, then cancel the handler still
// waiting for the previous query, so stale results can never overwrite fresh ones.
// During the pause itself the previous query's results can still appear.
EventTransformer<E> debounceRestartable<E>(Duration duration) =>
    (events, mapper) => restartable<E>().call(events.debounce(duration), mapper);

class PlaceSearchBloc extends Bloc<PlaceSearchEvent, PlaceSearchState> {
  PlaceSearchBloc({required PlacesRepository places, required GeoPoint near})
      : _places = places,
        _near = near,
        super(const SearchIdle()) {
    on<QueryChanged>(_onQuery, transformer: debounceRestartable(const Duration(milliseconds: 300)));
    on<PlaceSelected>((event, emit) => emit(PlaceChosen(event.place)));
  }

  final PlacesRepository _places;
  final GeoPoint _near;

  Future<void> _onQuery(QueryChanged event, Emitter<PlaceSearchState> emit) async {
    final q = event.query.trim();
    if (q.length < 3) return emit(const SearchIdle());
    emit(SearchLoading(q));
    try {
      final results = await _places.search(q, near: _near);
      emit(SearchResults(q, results)); // ignored automatically if this handler was cancelled
    } on PlacesException catch (e) {
      emit(SearchFailed(q, retryable: e.retryable));
    }
  }
}
```

`restartable` comes from `bloc_concurrency`; `debounce` is an extension from `stream_transform`. When a handler is cancelled by `restartable`, its `Emitter` is cancelled and later `emit` calls are ignored, which is exactly the stale-result protection you want. The HTTP request itself still runs to the end unless you cancel it too.

```dart
// View: render state, send events. No logic beyond mapping.
class PlaceSearchView extends StatelessWidget {
  const PlaceSearchView({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocListener<PlaceSearchBloc, PlaceSearchState>(
      // Only the first choice pops: a quick double tap must not pop twice.
      listenWhen: (prev, s) => prev is! PlaceChosen && s is PlaceChosen,
      listener: (context, s) => context.pop((s as PlaceChosen).place), // one-off effect
      child: Column(
        children: [
          TextField(
            onChanged: (q) => context.read<PlaceSearchBloc>().add(QueryChanged(q)),
          ),
          Expanded(
            child: BlocBuilder<PlaceSearchBloc, PlaceSearchState>(
              buildWhen: (_, s) => s is! PlaceChosen,
              builder: (context, state) => switch (state) {
                SearchIdle(:final recent) => RecentPlaces(places: recent),
                SearchLoading() => const Center(child: CircularProgressIndicator()),
                SearchResults(:final places) when places.isEmpty => const NoResults(),
                SearchResults(:final places) => PlaceList(places: places),
                SearchFailed(:final retryable) => SearchError(retryable: retryable),
                PlaceChosen() => const SizedBox.shrink(),
              },
            ),
          ),
        ],
      ),
    );
  }
}
```

```dart
// bloc_test makes the unidirectional contract easy to assert.
blocTest<PlaceSearchBloc, PlaceSearchState>(
  'debounces typing and emits results for the last query only',
  build: () => PlaceSearchBloc(places: FakePlaces(), near: karachi),
  act: (bloc) => bloc
    ..add(const QueryChanged('Dol'))
    ..add(const QueryChanged('Dolmen')),
  wait: const Duration(milliseconds: 350),
  expect: () => [
    isA<SearchLoading>().having((s) => s.query, 'query', 'Dolmen'),
    isA<SearchResults>().having((s) => s.query, 'query', 'Dolmen'),
  ],
);
```

These states are plain classes without value equality, so the test uses `isA<...>()` matchers. Writing `const SearchLoading('Dolmen')` in the `expect` list would fail unless the state has `==` and `hashCode` (by hand or with `equatable`).

### MVVM vs MVI with Riverpod

Riverpod can express either style. A `Notifier` with methods (`ref.read(provider.notifier).send(text)`) is MVVM. A `Notifier` whose state is a sealed class and that exposes a single `dispatch(Event e)` method is MVI. The library does not decide; the team's conventions do.

## Pitfalls and interview traps

> [!TRAP]
> "BLoC is an architecture" is a common wrong answer. BLoC is a **presentation-layer state management pattern** (and a library). You still need repositories, services and DI. Teams that put HTTP calls and JSON parsing inside blocs have MVI with no data layer, and their blocs become untestable.

> [!TRAP]
> Navigation, snackbars and dialogs triggered from `build` (for example `if (state is PlaceChosen) context.pop()` inside a `BlocBuilder`) fire on every rebuild and can throw during build. One-off **effects** belong in listeners: `BlocListener`, `ref.listen`, or a `Command` listener in `initState`. Interviewers often ask how you handle "single live events" because MVVM and MVI both model state, not events.

> [!WARNING]
> A single giant view model per screen with 30 fields and one `notifyListeners()` rebuilds the whole screen for every keystroke. Split view models by concern, expose sub-notifiers or commands, and listen with `ListenableBuilder` at the smallest subtree that needs each value.

> [!TRAP]
> Calling MVVM "two-way data binding" in Flutter is inaccurate. Flutter has no declarative binding engine like Android data binding or WPF. The view reads view model state in `build` and calls methods on events. It is MVVM's separation without the binding framework.

## Interview questions

### Q1. Explain MVC, MVP, MVVM and MVI in two sentences each.

**MVC**: a controller receives input and updates the model, and the view renders the model. Responsibilities blur easily and in Flutter it collapses into `State`. **MVP**: the presenter holds UI logic and drives a passive view through an interface such as `showLoading()`. It is testable but the presenter must track view lifecycle. **MVVM**: the view model exposes observable state and operations, and the view observes it without the view model knowing the view. It fits Flutter's "UI is a function of state" model. **MVI**: the view sends intents, a reducer produces a new immutable state, and the view renders it. Strictly unidirectional, very predictable, a bit more boilerplate.

### Q2. What does the official Flutter architecture guide recommend?

MVVM with a clear separation into a UI layer and a data layer, and an optional domain layer. Views are widgets with minimal logic; view models are `ChangeNotifier`s that convert repository data into UI state and expose Commands for user actions. Repositories are the source of truth for each data type and handle caching, retry and error handling; services are stateless wrappers around APIs, plugins or files. It recommends dependency injection, immutable data models, and `Result` types for errors. Use cases are added only when logic is complex or reused.

### Q3. What is a Command in that guide and why not just a method on the view model?

A Command is a small `ChangeNotifier` that wraps an async action and tracks whether it is running, whether its last result was an error, and the result itself. A plain method makes every view model reinvent `isLoading` and `error` fields for each action, and makes it easy to forget to disable a button during submission. With Commands, the view binds each button to its own command state, double submission is blocked, and loading and error handling look the same across the app.

### Q4. Why is BLoC considered MVI?

Because data flows one way: the UI adds events, the bloc handles them and emits new immutable states, and the UI rebuilds from state. There is no method that mutates state from outside, and every change is an event you can log. Cubit relaxes this slightly by replacing events with methods, which brings it closer to MVVM while keeping immutable states and the `emit` stream.

### Q5. How do you handle one-off effects like navigation or snackbars in MVVM and MVI?

Separate them from state. In BLoC, use `BlocListener` with `listenWhen`, which runs once per matching state change and never during build. In Riverpod, use `ref.listen`. In the official MVVM approach, listen to a Command in `initState` and react when it completes or fails, then clear its result. Some teams expose a separate effect stream from the view model. What I avoid is triggering navigation from `build`, because builds can run many times.

### Q6. How do event transformers in BLoC help with concurrency?

Each `on<Event>` registration can take a transformer that decides how concurrent events are processed. `sequential()` queues them, `droppable()` ignores new events while one is in progress (good for a "pay" button), `restartable()` cancels the in-flight handler when a new event arrives (good for search), and `concurrent()` processes them in parallel. Combined with a debounce from `stream_transform`, you get search-as-you-type with no stale results in a few lines. These come from the `bloc_concurrency` package.

### Q7. MVVM with ChangeNotifier or BLoC: which would you pick for a new team?

It depends on the team and the screens. For a team that is new to Flutter or a product with mostly CRUD screens, `ChangeNotifier` MVVM per the official guide has the least ceremony and is fully documented by the Flutter team. For a large team with complex, event-heavy screens (live trip tracking, chat, payments) I lean toward BLoC because unidirectional flow, explicit event concurrency and `bloc_test` make behaviour predictable across many contributors. Riverpod can do either style and adds strong DI and caching. Whatever I pick, I standardise one primary pattern per app; two competing patterns cost more than either one.

### Q8. How do you test a view model in the official MVVM approach?

As plain Dart with fake repositories. Construct the view model with fakes, call commands, and assert on state and command flags. The guide recommends fakes (hand-written implementations of the repository interfaces) over mocks, which keeps tests readable and avoids coupling to call sequences. For views, use widget tests with a view model built on fake repositories, and goldens for visual states.

### Q9. What are the downsides of MVI?

More boilerplate (event classes, state classes, transformers), a learning curve, and the temptation to put everything into one huge state class per screen, which hurts rebuild performance unless you use `buildWhen` or `BlocSelector`. It can also feel heavyweight for simple forms. And unidirectional flow does not remove the need for a data layer; blocs that call HTTP directly are hard to test.

### Q10. Where should formatting and localisation of view data happen?

In the presentation layer, close to the view. The view model may prepare display-ready values that depend on business state (for example "Arriving in 4 min"), but locale-dependent formatting that needs `BuildContext` (localisations, `MediaQuery` text scaling) belongs in the view or in small formatter helpers that receive the locale. Repositories and the domain return raw values such as `Money` and `Duration`, never strings.

> [!SENIOR]
> When an interviewer asks "which pattern?", answer with the decision criteria, not a favourite library: team size and experience, screen complexity and concurrency, testing culture, hiring pool, and how much the official documentation will help new joiners. Then name the guardrails that make any choice work at scale: one primary pattern per app, a template for new features, lint rules that keep data access out of widgets, and a reference feature that every new screen copies.

### Q11. How would you migrate a 200-screen app from scattered setState and GetX to a consistent pattern?

Incrementally, feature by feature, never as a big-bang rewrite. First, choose the target pattern and build one reference feature with tests, a Mason template and a short decision record. Second, introduce the data layer underneath first (repositories and services behind interfaces), since that unlocks testing regardless of the presentation pattern. Third, migrate screens when they are touched for product work, plus a small dedicated budget for the riskiest areas such as payments. Track progress with a simple metric, for example the number of files importing the old package, and add a lint that blocks new usages. Old and new can coexist for months as long as new code follows the rule.

## Recap

- MVC, MVP, MVVM and MVI are presentation patterns; all still need a data layer below them.
- MVP's presenter pushes into the view and must track its lifecycle; MVVM and MVI avoid that by having the view observe state.
- The official Flutter guide: views, `ChangeNotifier` view models with Commands, repositories as source of truth, stateless services, optional use cases, `Result` types, DI.
- Repositories expose domain models and handle caching, retry and optimistic updates; services wrap a single source.
- BLoC is MVI: events in, immutable states out; event transformers make concurrency explicit (`sequential`, `droppable`, `restartable`, `concurrent`).
- Keep one-off effects out of `build`: use listeners (`BlocListener`, `ref.listen`, Command listeners).
- Flutter has no binding engine; MVVM here means separation, not two-way binding.
- Pick one primary pattern per app based on team and screen complexity, and enforce it with templates and lints.
