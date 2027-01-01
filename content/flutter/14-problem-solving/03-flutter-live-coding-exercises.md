---
title: Flutter Live Coding Exercises
summary: Ten realistic Flutter live-coding tasks with complete solutions, from debounced search and pagination to a tested BLoC feature and an offline-aware retry button, plus what the interviewer is scoring.
level: senior
tags: [flutter, live-coding, widgets, state, testing, performance]
checked: 2026-12-23
---

## Overview

A Flutter live-coding round asks you to build a small, realistic feature in 45 to 60 minutes, usually in a fresh project or a prepared starter. The interviewer is not checking whether you remember every widget's parameters. They are checking whether the code you write would survive production: lifecycles handled, async races closed, state modelled clearly, the UI responsive to loading and error, and the result testable.

Each exercise below has a brief, a complete solution, and a list of what the interviewer looks for. The solutions are deliberately close to what you can write in the time: one file, small classes, no code generation. Practise each one with a timer, then compare.

> [!NOTE]
> Code in this guide imports `package:material_ui/material_ui.dart`. Since Flutter 3.50 the in-framework `package:flutter/material.dart` is deprecated in favour of the standalone package. The widget names are unchanged.

## How live-coding rounds are run

Most companies use one of three formats:

| Format | What you get | What to prioritise |
| --- | --- | --- |
| Blank project | A brief and `flutter create` | Working feature first, then structure |
| Starter repo | Models and a fake API already written | Read the code first, follow its conventions |
| Bug hunt | A working but broken screen | Explain each bug, its symptom and the fix before typing |

Whatever the format, a strong round follows the same shape:

1. **Clarify for 3 to 5 minutes.** Ask about states (empty, loading, error), platform targets, whether tests are expected, and which packages are allowed.
2. **Sketch the state model first.** Write the sealed state classes or the fields of your view model before any widget. Say it out loud: "the screen has four states".
3. **Build the happy path end to end.** A feature that works with rough edges beats a perfect half-feature.
4. **Close the lifecycle gaps.** Dispose controllers and timers, guard against `setState` after `dispose`, discard stale async results.
5. **Add one test** if time allows, or describe exactly what you would test and how.

```mermaid
flowchart LR
  A["Clarify states and scope"] --> B["Model state"]
  B --> C["Happy path UI"]
  C --> D["Loading, empty, error"]
  D --> E["Lifecycle and races"]
  E --> F["Test or test plan"]
```

> [!SENIOR]
> Narrate decisions, not keystrokes. "I am putting the debounce in the view model rather than the widget so I can test it with fake time" tells the interviewer more than ten minutes of silent typing. Seniors also mention what they would do with more time: extract a repository, add golden tests, handle accessibility.

## Pitfalls and interview traps

> [!TRAP]
> **Calling `setState` after an `await` without checking `mounted`.** The widget may have been disposed while the request was running. In debug this throws "setState() called after dispose()". Check `if (!mounted) return;` after every `await` in a `State`, or move async work out of the widget.

> [!TRAP]
> **Creating the future inside `build`.** `FutureBuilder(future: api.fetch())` starts a new request on every rebuild, which can be many times per second during an animation or keyboard open. Create the future once, in `initState` or in a state holder, and pass the stored future.

> [!TRAP]
> **Ignoring out-of-order responses.** A debounce reduces requests but does not stop an older, slower response from overwriting a newer one. You need a request id, a cancel token, or a stream operator that switches to the latest request.

> [!TRAP]
> **No keys on stateful list items that can move.** State is matched by type and position. Remove or reorder items without keys and a checkbox or text field's state appears on the wrong row.

> [!WARNING]
> Timers, `AnimationController`s, `TextEditingController`s, `FocusNode`s, `ScrollController`s and stream subscriptions all need disposal. Interviewers often open the `dispose` method first.

## Interview questions

### Q1. Where should async work live in a live-coding solution: in the State or in a separate class?

Put it in a separate class, a view model, a Cubit or a Notifier, as soon as there is more than one request or any race to handle. The widget then only renders state and forwards user intents. This makes the logic testable with plain unit tests and fake time, and it replaces a `mounted` check after every `await` with one disposed guard inside the state holder. For a ten-line one-off fetch, a `State` with a stored future is acceptable, and saying "I would extract this if it grows" shows judgement.

### Q2. How do you test code that uses timers, such as a debounce or countdown?

Inject the duration, and run the test under fake time. In widget tests, `tester.pump(const Duration(milliseconds: 300))` advances the fake clock that `flutter_test` already uses. For plain unit tests, `fakeAsync` from `package:fake_async` lets you call `elapse` and `flushMicrotasks`. Never use real `Future.delayed` waits in tests; they are slow and flaky.

### Q3. What do you do when you run out of time?

Stop adding features, make sure what you have runs, and spend the last five minutes describing what is missing and how you would build it. Name the specific gaps: "error retry is not wired", "no test for the stale response". An honest, prioritised list scores better than a half-typed function that does not compile.

### Q4. Which state management should you use in a live-coding round?

Use what the company uses if they say so. Otherwise use what you can write fastest without code generation: a `ChangeNotifier` with `ListenableBuilder`, or a Cubit. Explain that the choice is about the time box, and say how it would map to the team's real approach. Avoid setting up code generation in a timed round.

## Problem solving

### Problem 1: Searchable list with debounce and stale-request cancellation

Build a search screen. As the user types, query an API, but only after 300 ms without typing. Show idle, loading, results, empty and error states. A slow response for an old query must never replace the results of a newer query.

#### Solution

```dart
import 'dart:async';

import 'package:material_ui/material_ui.dart';

class Product {
  const Product({required this.id, required this.name});
  final String id;
  final String name;
}

abstract interface class ProductApi {
  Future<List<Product>> search(String query);
}

sealed class SearchState {
  const SearchState();
}

final class SearchIdle extends SearchState {
  const SearchIdle();
}

final class SearchLoading extends SearchState {
  const SearchLoading();
}

final class SearchSuccess extends SearchState {
  const SearchSuccess(this.results);
  final List<Product> results;
}

final class SearchFailure extends SearchState {
  const SearchFailure(this.message);
  final String message;
}

class SearchViewModel extends ChangeNotifier {
  SearchViewModel(this._api, {this.debounce = const Duration(milliseconds: 300)});

  final ProductApi _api;
  final Duration debounce;
  Timer? _timer;
  int _latestRequestId = 0; // Only the request holding the latest id may change the state.
  bool _disposed = false;

  SearchState _state = const SearchIdle();
  SearchState get state => _state;

  void onQueryChanged(String query) {
    _timer?.cancel(); // Debounce: only the last keystroke in the window survives.
    final trimmed = query.trim();
    if (trimmed.isEmpty) {
      _latestRequestId++; // Drop any request in flight: its results no longer match the empty box.
      _emit(const SearchIdle());
      return;
    }
    _timer = Timer(debounce, () => _search(trimmed));
  }

  Future<void> _search(String query) async {
    final requestId = ++_latestRequestId;
    _emit(const SearchLoading());
    try {
      final results = await _api.search(query);
      if (requestId != _latestRequestId) return; // A newer request started: drop this one.
      _emit(SearchSuccess(results));
    } catch (_) {
      if (requestId != _latestRequestId) return;
      _emit(const SearchFailure('Search failed. Check your connection.'));
    }
  }

  void _emit(SearchState next) {
    if (_disposed) return;
    _state = next;
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    super.dispose();
  }
}

class SearchPage extends StatefulWidget {
  const SearchPage({super.key, required this.api});
  final ProductApi api;

  @override
  State<SearchPage> createState() => _SearchPageState();
}

class _SearchPageState extends State<SearchPage> {
  late final _viewModel = SearchViewModel(widget.api);

  @override
  void dispose() {
    _viewModel.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Search')),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(16),
            child: TextField(
              onChanged: _viewModel.onQueryChanged,
              textInputAction: TextInputAction.search,
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search),
                hintText: 'Search products',
              ),
            ),
          ),
          Expanded(
            // Only this subtree rebuilds when the search state changes.
            child: ListenableBuilder(
              listenable: _viewModel,
              builder: (context, _) => switch (_viewModel.state) {
                SearchIdle() => const Center(child: Text('Start typing to search')),
                SearchLoading() => const Center(child: CircularProgressIndicator()),
                SearchFailure(:final message) => Center(child: Text(message)),
                SearchSuccess(:final results) when results.isEmpty =>
                  const Center(child: Text('No products found')),
                SearchSuccess(:final results) => ListView.builder(
                    itemCount: results.length,
                    itemBuilder: (context, i) => ListTile(
                      key: ValueKey(results[i].id),
                      title: Text(results[i].name),
                    ),
                  ),
              },
            ),
          ),
        ],
      ),
    );
  }
}
```

A unit test that proves the race is closed, using fake time:

```dart
import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';

class ControllableApi implements ProductApi {
  final calls = <String>[];
  final _pending = <String, Completer<List<Product>>>{};

  @override
  Future<List<Product>> search(String query) {
    calls.add(query);
    return (_pending[query] = Completer<List<Product>>()).future;
  }

  void respond(String query, List<Product> results) => _pending[query]!.complete(results);
}

void main() {
  test('debounces keystrokes into one request', () {
    fakeAsync((async) {
      final api = ControllableApi();
      final vm = SearchViewModel(api);
      vm
        ..onQueryChanged('f')
        ..onQueryChanged('fl')
        ..onQueryChanged('flutter');
      async.elapse(const Duration(milliseconds: 300));
      expect(api.calls, ['flutter']);
    });
  });

  test('a slow stale response does not overwrite newer results', () {
    fakeAsync((async) {
      final api = ControllableApi();
      final vm = SearchViewModel(api);
      vm.onQueryChanged('fl');
      async.elapse(const Duration(milliseconds: 300));
      vm.onQueryChanged('flutter');
      async.elapse(const Duration(milliseconds: 300));

      api.respond('flutter', [const Product(id: '2', name: 'Flutter in Action')]);
      api.respond('fl', [const Product(id: '1', name: 'Flask')]); // Arrives last.
      async.flushMicrotasks();

      final state = vm.state as SearchSuccess;
      expect(state.results.single.name, 'Flutter in Action');
    });
  });
}
```

**What the interviewer looks for**

- Debounce and race handling are separate concerns, and you handle both.
- The timer is cancelled in `dispose`, and nothing notifies after disposal.
- States are explicit, including empty results, not a pile of booleans.
- Bonus: real cancellation of the network call. With `dio`, pass a `CancelToken` and cancel the previous one when a new search starts, which also saves bandwidth. With streams, a "switch map" operator such as `switchMap` from `rxdart` gives the same behaviour declaratively.

### Problem 2: Paginated infinite list with loading, error and retry

Show a feed that loads 20 items per page. Load the next page as the user nears the end. Show a footer spinner while loading, a retry button if a page fails, and an end message when there is nothing more. Support pull to refresh. Never load the same page twice at once.

#### Solution

```dart
import 'dart:collection';

import 'package:material_ui/material_ui.dart';

class Post {
  const Post({required this.id, required this.title});
  final String id;
  final String title;
}

class PageResult<T> {
  const PageResult({required this.items, required this.hasMore});
  final List<T> items;
  final bool hasMore;
}

abstract interface class FeedRepository {
  Future<PageResult<Post>> fetchPage(int page, {int pageSize = 20});
}

class FeedViewModel extends ChangeNotifier {
  FeedViewModel(this._repository);

  final FeedRepository _repository;
  final _items = <Post>[];
  int _nextPage = 1;
  int _requestedPage = 1; // What retry() asks for again.
  int _generation = 0; // Bumped by every load, so a refresh makes an older load's answer ignored.
  bool _hasMore = true;
  bool _isLoading = false;
  Object? _error;
  bool _disposed = false;

  UnmodifiableListView<Post> get items => UnmodifiableListView(_items);
  bool get hasMore => _hasMore;
  bool get isLoading => _isLoading;
  Object? get error => _error;

  Future<void> loadMore() async {
    if (_isLoading || !_hasMore) return; // Guard against duplicate page loads.
    await _load(_nextPage);
  }

  Future<void> refresh() => _load(1); // The old posts stay on screen until page 1 arrives.

  Future<void> retry() async {
    if (!_isLoading) await _load(_requestedPage);
  }

  Future<void> _load(int pageNumber) async {
    final generation = ++_generation;
    _requestedPage = pageNumber;
    _isLoading = true;
    _error = null;
    _notify();
    try {
      final page = await _repository.fetchPage(pageNumber);
      if (generation != _generation) return; // A refresh replaced this load.
      if (pageNumber == 1) _items.clear();
      _items.addAll(page.items);
      _hasMore = page.hasMore;
      _nextPage = pageNumber + 1;
    } catch (e) {
      if (generation != _generation) return;
      _error = e;
    }
    _isLoading = false;
    _notify();
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

class FeedPage extends StatefulWidget {
  const FeedPage({super.key, required this.repository});
  final FeedRepository repository;

  @override
  State<FeedPage> createState() => _FeedPageState();
}

class _FeedPageState extends State<FeedPage> {
  static const _loadThreshold = 600.0; // Pixels from the end that trigger the next page.
  late final _viewModel = FeedViewModel(widget.repository);
  final _scrollController = ScrollController();

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_maybeLoadMore);
    // After each change, check again: a short first page may not fill the screen.
    _viewModel.addListener(_scheduleFillCheck);
    _viewModel.loadMore();
  }

  void _scheduleFillCheck() {
    WidgetsBinding.instance.addPostFrameCallback((_) => _maybeLoadMore());
  }

  void _maybeLoadMore() {
    if (!mounted || !_scrollController.hasClients) return;
    if (_viewModel.error != null) return; // Wait for the user to press retry.
    if (_scrollController.position.extentAfter < _loadThreshold) {
      _viewModel.loadMore();
    }
  }

  @override
  void dispose() {
    _scrollController.dispose();
    _viewModel
      ..removeListener(_scheduleFillCheck)
      ..dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Feed')),
      body: ListenableBuilder(
        listenable: _viewModel,
        builder: (context, _) {
          final vm = _viewModel;
          final items = vm.items;
          if (items.isEmpty) {
            if (vm.error != null) return _ErrorView(onRetry: vm.retry);
            if (vm.isLoading) return const Center(child: CircularProgressIndicator());
            if (!vm.hasMore) return const Center(child: Text('Nothing here yet'));
          }
          return RefreshIndicator(
            onRefresh: vm.refresh,
            child: ListView.builder(
              controller: _scrollController,
              physics: const AlwaysScrollableScrollPhysics(), // Pull to refresh on short lists.
              itemCount: items.length + 1, // One extra row for the footer.
              itemBuilder: (context, index) {
                if (index < items.length) {
                  final post = items[index];
                  return ListTile(key: ValueKey(post.id), title: Text(post.title));
                }
                return _Footer(viewModel: vm);
              },
            ),
          );
        },
      ),
    );
  }
}

class _Footer extends StatelessWidget {
  const _Footer({required this.viewModel});
  final FeedViewModel viewModel;

  @override
  Widget build(BuildContext context) {
    final Widget child;
    if (viewModel.isLoading) {
      child = const CircularProgressIndicator();
    } else if (viewModel.error != null) {
      child = TextButton(onPressed: viewModel.retry, child: const Text('Retry'));
    } else if (!viewModel.hasMore) {
      child = const Text("You're all caught up");
    } else {
      child = const SizedBox.shrink();
    }
    return Padding(padding: const EdgeInsets.all(24), child: Center(child: child));
  }
}

class _ErrorView extends StatelessWidget {
  const _ErrorView({required this.onRetry});
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Text('Could not load the feed'),
          const SizedBox(height: 12),
          FilledButton(onPressed: onRetry, child: const Text('Try again')),
        ],
      ),
    );
  }
}
```

**What the interviewer looks for**

- One guard prevents duplicate loads, and a generation counter stops a refresh from mixing with a stale page. A failed refresh keeps the posts already on screen.
- Every state is visible: first-load spinner, first-load error, footer spinner, footer retry, end of list, empty.
- The list is lazy (`ListView.builder`) and rows have stable keys.
- The "short first page" case is handled, which most candidates miss.
- Follow-ups: cursor-based pagination instead of page numbers (stable when items are inserted), caching pages for offline use, and `package:infinite_scroll_pagination` if the team already uses it.

### Problem 3: Countdown timer widget with proper disposal

Build `CountdownTimer(duration: ..., onFinished: ...)` that shows `mm:ss`, calls `onFinished` once, restarts if the parent passes a new duration, and does not drift.

#### Solution

```dart
import 'dart:async';

import 'package:material_ui/material_ui.dart';

class CountdownTimer extends StatefulWidget {
  const CountdownTimer({
    super.key,
    required this.duration,
    this.onFinished,
    this.createStopwatch = Stopwatch.new,
  });

  final Duration duration;
  final VoidCallback? onFinished;

  /// A real [Stopwatch] ignores fake time, so widget tests pass `clock.stopwatch`
  /// from `package:clock`, which follows `tester.pump`.
  final Stopwatch Function() createStopwatch;

  @override
  State<CountdownTimer> createState() => _CountdownTimerState();
}

class _CountdownTimerState extends State<CountdownTimer> {
  Timer? _ticker;
  // Monotonic: not affected by the user changing the clock.
  late final _stopwatch = widget.createStopwatch();
  Duration _remaining = Duration.zero;
  bool _finished = false;

  @override
  void initState() {
    super.initState();
    _start();
  }

  @override
  void didUpdateWidget(CountdownTimer oldWidget) {
    super.didUpdateWidget(oldWidget);
    // A new duration from the parent restarts the countdown. build() runs next anyway.
    if (oldWidget.duration != widget.duration) _start();
  }

  void _start() {
    _ticker?.cancel();
    _finished = false;
    _stopwatch
      ..reset()
      ..start();
    _remaining = widget.duration;
    // Tick faster than once a second so the display never lags by almost a full second.
    _ticker = Timer.periodic(const Duration(milliseconds: 200), (_) => _tick());
  }

  void _tick() {
    // Derive from elapsed time instead of decrementing, so missed ticks cannot cause drift.
    final remaining = widget.duration - _stopwatch.elapsed;
    if (remaining <= Duration.zero) {
      _ticker?.cancel();
      _stopwatch.stop();
      setState(() => _remaining = Duration.zero);
      if (!_finished) {
        _finished = true;
        widget.onFinished?.call();
      }
      return;
    }
    // Only rebuild when the visible second changes.
    if (_secondsCeil(remaining) != _secondsCeil(_remaining)) {
      setState(() => _remaining = remaining);
    } else {
      _remaining = remaining;
    }
  }

  static int _secondsCeil(Duration d) => (d.inMilliseconds / 1000).ceil();

  @override
  void dispose() {
    _ticker?.cancel(); // Without this the timer keeps firing and calls setState on a dead State.
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final total = _secondsCeil(_remaining);
    final minutes = (total ~/ 60).toString().padLeft(2, '0');
    final seconds = (total % 60).toString().padLeft(2, '0');
    return Text(
      '$minutes:$seconds',
      style: Theme.of(context).textTheme.displayMedium?.copyWith(
            fontFeatures: const [FontFeature.tabularFigures()], // Digits do not jitter.
          ),
    );
  }
}
```

**What the interviewer looks for**

- The timer is cancelled in `dispose` and on restart.
- Remaining time is computed from a monotonic stopwatch, not by subtracting one second per tick, and the stopwatch can be replaced in tests.
- `didUpdateWidget` handles a changed duration, which shows you know the State outlives the widget.
- `onFinished` fires exactly once, and rebuilds happen once per visible second.
- Follow-up: for a countdown that must survive the app being backgrounded or killed, such as an OTP resend or a ride arrival, persist the deadline (ideally from server time) and recompute on resume.

### Problem 4: Form with validation and async submit

Build a sign-up form with email and password. Validate on the client, disable the button while submitting, prevent double submits, and show a server error "email already registered" on the email field.

#### Solution

```dart
import 'package:material_ui/material_ui.dart';

class EmailTakenException implements Exception {
  const EmailTakenException();
}

class SignUpForm extends StatefulWidget {
  const SignUpForm({super.key, required this.onSubmit});

  /// Throws [EmailTakenException] when the server rejects the email.
  final Future<void> Function(String email, String password) onSubmit;

  @override
  State<SignUpForm> createState() => _SignUpFormState();
}

class _SignUpFormState extends State<SignUpForm> {
  final _formKey = GlobalKey<FormState>();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _passwordFocus = FocusNode();
  bool _submitting = false;
  // Quiet until the first submit, then errors update as the user types.
  AutovalidateMode _autovalidateMode = AutovalidateMode.disabled;
  String? _emailServerError; // Shown through the validator so it uses the normal error UI.
  String? _formError;

  static final _emailPattern = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$');

  String? _validateEmail(String? value) {
    final email = value?.trim() ?? '';
    if (email.isEmpty) return 'Enter your email';
    if (!_emailPattern.hasMatch(email)) return 'Enter a valid email';
    return _emailServerError;
  }

  String? _validatePassword(String? value) {
    final password = value ?? '';
    if (password.length < 8) return 'Use at least 8 characters';
    if (!password.contains(RegExp(r'\d'))) return 'Include at least one number';
    return null;
  }

  Future<void> _submit() async {
    if (_submitting) return; // Second guard against double submit via keyboard.
    setState(() {
      _emailServerError = null;
      _formError = null;
      _autovalidateMode = AutovalidateMode.onUserInteraction;
    });
    if (!_formKey.currentState!.validate()) return;

    FocusScope.of(context).unfocus();
    setState(() => _submitting = true);
    try {
      await widget.onSubmit(_email.text.trim(), _password.text);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Account created')),
      );
    } on EmailTakenException {
      if (!mounted) return;
      setState(() => _emailServerError = 'This email is already registered');
      _formKey.currentState!.validate(); // Re-run validators to show the server error.
    } catch (_) {
      if (!mounted) return;
      setState(() => _formError = 'Something went wrong. Please try again.');
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _passwordFocus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Form(
      key: _formKey,
      autovalidateMode: _autovalidateMode,
      child: AutofillGroup(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextFormField(
              controller: _email,
              enabled: !_submitting,
              keyboardType: TextInputType.emailAddress,
              textInputAction: TextInputAction.next,
              autofillHints: const [AutofillHints.email],
              decoration: const InputDecoration(labelText: 'Email'),
              validator: _validateEmail,
              onChanged: (_) {
                if (_emailServerError != null) setState(() => _emailServerError = null);
              },
              onFieldSubmitted: (_) => _passwordFocus.requestFocus(),
            ),
            const SizedBox(height: 16),
            TextFormField(
              controller: _password,
              focusNode: _passwordFocus,
              enabled: !_submitting,
              obscureText: true,
              textInputAction: TextInputAction.done,
              autofillHints: const [AutofillHints.newPassword],
              decoration: const InputDecoration(labelText: 'Password'),
              validator: _validatePassword,
              onFieldSubmitted: (_) => _submit(),
            ),
            if (_formError case final message?) ...[
              const SizedBox(height: 12),
              Text(message, style: TextStyle(color: colors.error)),
            ],
            const SizedBox(height: 24),
            FilledButton(
              onPressed: _submitting ? null : _submit, // null disables the button.
              child: _submitting
                  ? const SizedBox.square(
                      dimension: 20,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        semanticsLabel: 'Creating account',
                      ),
                    )
                  : const Text('Create account'),
            ),
          ],
        ),
      ),
    );
  }
}
```

**What the interviewer looks for**

- `GlobalKey<FormState>` with validators, and validation feedback that does not shout before the first submit (`disabled`, then `onUserInteraction`). Setting `onUserInteraction` on the `Form` from the start is a trap: typing in one field validates them all.
- Double submit prevented both by disabling the button and by a guard in `_submit`.
- `mounted` checked after every `await`; controllers and focus nodes disposed.
- Server errors mapped to the right field and cleared when the user edits it.
- Keyboard flow (`textInputAction`, focus moves), autofill hints, and an accessible loading state.

### Problem 5: Custom animated progress ring

Build a circular progress ring that animates smoothly when `progress` changes, shows the percentage in the middle, uses the theme colours, and is accessible to screen readers.

#### Solution

```dart
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

class ProgressRing extends StatelessWidget {
  const ProgressRing({
    super.key,
    required this.progress,
    this.size = 120,
    this.strokeWidth = 10,
    this.duration = const Duration(milliseconds: 600),
  });

  final double progress; // 0.0 to 1.0
  final double size;
  final double strokeWidth;
  final Duration duration;

  @override
  Widget build(BuildContext context) {
    final target = progress.clamp(0.0, 1.0).toDouble();
    final colors = Theme.of(context).colorScheme;
    return Semantics(
      label: 'Progress',
      value: '${(target * 100).round()} percent',
      child: RepaintBoundary(
        // Animates from the current value to the new target whenever progress changes.
        child: TweenAnimationBuilder<double>(
          tween: Tween<double>(begin: 0, end: target),
          duration: duration,
          curve: Curves.easeOutCubic,
          builder: (context, value, _) => CustomPaint(
            painter: _RingPainter(
              progress: value,
              strokeWidth: strokeWidth,
              color: colors.primary,
              trackColor: colors.primary.withValues(alpha: 0.15),
            ),
            child: SizedBox.square(
              dimension: size,
              child: Center(
                child: ExcludeSemantics( // The Semantics above already reads the value.
                  child: Text(
                    '${(value * 100).round()}%',
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _RingPainter extends CustomPainter {
  const _RingPainter({
    required this.progress,
    required this.strokeWidth,
    required this.color,
    required this.trackColor,
  });

  final double progress;
  final double strokeWidth;
  final Color color;
  final Color trackColor;

  @override
  void paint(Canvas canvas, Size size) {
    // Deflate so the stroke is drawn fully inside the widget's bounds.
    final rect = (Offset.zero & size).deflate(strokeWidth / 2);
    final track = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth
      ..color = trackColor;
    final arc = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = strokeWidth
      ..strokeCap = StrokeCap.round
      ..color = color;

    canvas.drawArc(rect, 0, 2 * math.pi, false, track);
    if (progress <= 0) return; // No stray round cap at 0%.
    // Start at 12 o'clock (-pi/2) and sweep clockwise.
    canvas.drawArc(rect, -math.pi / 2, 2 * math.pi * progress, false, arc);
  }

  @override
  bool shouldRepaint(_RingPainter oldDelegate) =>
      oldDelegate.progress != progress ||
      oldDelegate.color != color ||
      oldDelegate.trackColor != trackColor ||
      oldDelegate.strokeWidth != strokeWidth;
}
```

**What the interviewer looks for**

- A correct `CustomPainter` with a precise `shouldRepaint`, and the stroke kept inside the bounds.
- Implicit animation with `TweenAnimationBuilder`, which animates from the current value when the target changes.
- Theme colours and `withValues(alpha: ...)` rather than hard-coded colours.
- Semantics with a meaningful value, and the duplicate text excluded.
- Senior follow-up: `TweenAnimationBuilder` rebuilds its builder every frame. For a ring that animates constantly, drive the painter with an `AnimationController` passed as the painter's `repaint` listenable, so each frame only repaints and skips build and layout. The `RepaintBoundary` keeps those repaints from spreading to the rest of the screen.

### Problem 6: Master-detail responsive layout

Build an inbox. On narrow screens, tapping a message pushes a detail page. On wide screens (840 logical pixels and up), show the list and the selected message side by side.

#### Solution

```dart
import 'package:material_ui/material_ui.dart';

class Message {
  const Message({required this.id, required this.subject, required this.body});
  final String id;
  final String subject;
  final String body;
}

class InboxPage extends StatefulWidget {
  const InboxPage({super.key, required this.messages});
  final List<Message> messages;

  @override
  State<InboxPage> createState() => _InboxPageState();
}

class _InboxPageState extends State<InboxPage> {
  static const _expandedBreakpoint = 840.0; // Material "expanded" window width.
  String? _selectedId;

  Message? get _selected =>
      widget.messages.where((m) => m.id == _selectedId).firstOrNull;

  void _openOnNarrow(Message message) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          appBar: AppBar(title: Text(message.subject)),
          body: MessageDetail(message: message),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Inbox')),
      // LayoutBuilder reacts to the space this widget gets, not the whole screen,
      // so it also works in split-screen and inside other layouts.
      body: LayoutBuilder(
        builder: (context, constraints) {
          final isWide = constraints.maxWidth >= _expandedBreakpoint;
          final list = MessageList(
            messages: widget.messages,
            selectedId: isWide ? _selectedId : null,
            onSelect: (message) {
              setState(() => _selectedId = message.id); // Remember it for rotation.
              if (!isWide) _openOnNarrow(message);
            },
          );
          if (!isWide) return list;

          final selected = _selected;
          return Row(
            crossAxisAlignment: CrossAxisAlignment.stretch, // Short messages start at the top.
            children: [
              SizedBox(width: 360, child: list),
              const VerticalDivider(width: 1),
              Expanded(
                child: selected == null
                    ? const Center(child: Text('Select a message'))
                    // Key by id so the detail's own state resets per message.
                    : MessageDetail(key: ValueKey(selected.id), message: selected),
              ),
            ],
          );
        },
      ),
    );
  }
}

class MessageList extends StatelessWidget {
  const MessageList({
    super.key,
    required this.messages,
    required this.selectedId,
    required this.onSelect,
  });

  final List<Message> messages;
  final String? selectedId;
  final ValueChanged<Message> onSelect;

  @override
  Widget build(BuildContext context) {
    return ListView.builder(
      key: const PageStorageKey('inbox-list'), // Keeps the scroll offset when the layout switches.
      itemCount: messages.length,
      itemBuilder: (context, index) {
        final message = messages[index];
        return ListTile(
          key: ValueKey(message.id),
          selected: message.id == selectedId,
          title: Text(message.subject, maxLines: 1, overflow: TextOverflow.ellipsis),
          onTap: () => onSelect(message),
        );
      },
    );
  }
}

class MessageDetail extends StatelessWidget {
  const MessageDetail({super.key, required this.message});
  final Message message;

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Text(message.body, style: Theme.of(context).textTheme.bodyLarge),
    );
  }
}
```

**What the interviewer looks for**

- `LayoutBuilder` on available width rather than device type or orientation.
- Selection state lifted to the parent so it survives switching between layouts.
- Keys on the detail so its internal state does not leak between messages.
- Senior follow-up: on resize from narrow to wide while a detail route is pushed, the pushed page stays on top. The robust fix is to make selection part of the URL, for example `/inbox/:id` with `go_router`, and render either layout from the route. That also gives deep links and web support for free.

### Problem 7: A BLoC feature end to end, with tests

Build a todo list with a Cubit: load todos from a repository, show loading and error with retry, and toggle a todo optimistically, rolling back if the save fails. Write unit tests for the Cubit and one widget test.

#### Solution

```dart
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:material_ui/material_ui.dart';

class Todo {
  const Todo({required this.id, required this.title, this.done = false});
  final String id;
  final String title;
  final bool done;

  Todo copyWith({bool? done}) => Todo(id: id, title: title, done: done ?? this.done);
}

abstract interface class TodoRepository {
  Future<List<Todo>> fetchTodos();
  Future<void> setDone(String id, bool done);
}

sealed class TodosState {
  const TodosState();
}

final class TodosInitial extends TodosState {
  const TodosInitial();
}

final class TodosLoading extends TodosState {
  const TodosLoading();
}

final class TodosLoaded extends TodosState {
  const TodosLoaded(this.todos);
  final List<Todo> todos;
}

final class TodosError extends TodosState {
  const TodosError(this.message);
  final String message;
}

class TodosCubit extends Cubit<TodosState> {
  TodosCubit(this._repository) : super(const TodosInitial());

  final TodoRepository _repository;

  Future<void> load() async {
    emit(const TodosLoading());
    try {
      final todos = await _repository.fetchTodos();
      if (!isClosed) emit(TodosLoaded(todos)); // Emitting after close throws.
    } catch (_) {
      if (!isClosed) emit(const TodosError('Could not load your todos'));
    }
  }

  Future<void> toggle(String id) async {
    final current = state;
    if (current is! TodosLoaded) return;
    final done = !current.todos.firstWhere((t) => t.id == id).done;
    emit(TodosLoaded(_withDone(current.todos, id, done))); // Optimistic: the UI updates immediately.
    try {
      await _repository.setDone(id, done);
    } catch (_) {
      // Roll back this todo only, in the latest list: others may have been toggled since.
      final latest = state;
      if (isClosed || latest is! TodosLoaded) return;
      emit(TodosLoaded(_withDone(latest.todos, id, !done)));
    }
  }

  static List<Todo> _withDone(List<Todo> todos, String id, bool done) =>
      [for (final todo in todos) todo.id == id ? todo.copyWith(done: done) : todo];
}

class TodosPage extends StatelessWidget {
  const TodosPage({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocProvider(
      create: (context) => TodosCubit(context.read<TodoRepository>())..load(),
      child: const TodosView(),
    );
  }
}

class TodosView extends StatelessWidget {
  const TodosView({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Todos')),
      body: BlocBuilder<TodosCubit, TodosState>(
        builder: (context, state) => switch (state) {
          TodosInitial() || TodosLoading() => const Center(child: CircularProgressIndicator()),
          TodosError(:final message) => Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(message),
                  const SizedBox(height: 12),
                  FilledButton(
                    onPressed: () => context.read<TodosCubit>().load(),
                    child: const Text('Retry'),
                  ),
                ],
              ),
            ),
          TodosLoaded(:final todos) => ListView.builder(
              itemCount: todos.length,
              itemBuilder: (context, index) {
                final todo = todos[index];
                return CheckboxListTile(
                  key: ValueKey(todo.id),
                  value: todo.done,
                  title: Text(todo.title),
                  onChanged: (_) => context.read<TodosCubit>().toggle(todo.id),
                );
              },
            ),
        },
      ),
    );
  }
}
```

The tests, with `bloc_test` and `mocktail`:

```dart
import 'package:bloc_test/bloc_test.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mocktail/mocktail.dart';

class MockTodoRepository extends Mock implements TodoRepository {}

void main() {
  const todo = Todo(id: '1', title: 'Write tests');
  late MockTodoRepository repository;

  setUp(() => repository = MockTodoRepository());

  group('TodosCubit', () {
    blocTest<TodosCubit, TodosState>(
      'load emits loading then loaded',
      setUp: () => when(() => repository.fetchTodos()).thenAnswer((_) async => [todo]),
      build: () => TodosCubit(repository),
      act: (cubit) => cubit.load(),
      expect: () => [
        isA<TodosLoading>(),
        isA<TodosLoaded>().having((s) => s.todos, 'todos', [todo]),
      ],
    );

    blocTest<TodosCubit, TodosState>(
      'load emits error when the repository throws',
      setUp: () => when(() => repository.fetchTodos()).thenThrow(Exception('offline')),
      build: () => TodosCubit(repository),
      act: (cubit) => cubit.load(),
      expect: () => [isA<TodosLoading>(), isA<TodosError>()],
    );

    blocTest<TodosCubit, TodosState>(
      'toggle is optimistic and rolls back when saving fails',
      setUp: () => when(() => repository.setDone('1', true))
          .thenAnswer((_) async => throw Exception('offline')),
      build: () => TodosCubit(repository),
      seed: () => const TodosLoaded([todo]),
      act: (cubit) => cubit.toggle('1'),
      expect: () => [
        isA<TodosLoaded>().having((s) => s.todos.single.done, 'done', true),
        isA<TodosLoaded>().having((s) => s.todos.single.done, 'done', false),
      ],
    );
  });

  testWidgets('shows todos and saves a toggle', (tester) async {
    when(() => repository.fetchTodos()).thenAnswer((_) async => [todo]);
    when(() => repository.setDone('1', true)).thenAnswer((_) async {});

    await tester.pumpWidget(
      MaterialApp(
        home: RepositoryProvider<TodoRepository>.value(
          value: repository,
          child: const TodosPage(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Write tests'), findsOneWidget);
    await tester.tap(find.byType(Checkbox));
    await tester.pump();

    verify(() => repository.setDone('1', true)).called(1);
  });
}
```

**What the interviewer looks for**

- Sealed states and an exhaustive `switch` in the UI, so a new state cannot be forgotten.
- The Cubit depends on an interface, injected through `RepositoryProvider`, so tests can mock it.
- Optimistic update with a rollback that touches only the failed item (restoring a saved copy of the whole list would undo other toggles), and no `emit` after `close`.
- Tests at two levels: the Cubit's state sequence with `blocTest`, and one widget test proving the wiring.
- Follow-ups: what happens if the user taps twice quickly (two saves in flight; consider per-item pending state or `bloc_concurrency` transformers with a Bloc), and how the same feature looks in Riverpod 3 with an `AsyncNotifier`.

### Problem 8: Fix a buggy widget

The screen below works in a demo but has at least five production bugs. Find each one, explain the symptom, and fix it.

```dart
import 'dart:async';

import 'package:material_ui/material_ui.dart';

class Achievement {
  const Achievement(this.title);
  final String title;
}

class TaskItem {
  const TaskItem(this.id, this.title);
  final String id;
  final String title;
}

abstract interface class ProfileApi {
  Future<List<TaskItem>> fetchTasks();
  Future<List<Achievement>> fetchAchievements();
}

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key, required this.api});
  final ProfileApi api;

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> with SingleTickerProviderStateMixin {
  late final AnimationController _pulse;
  List<TaskItem> _tasks = [];

  @override
  void initState() {
    super.initState();
    _pulse = AnimationController(vsync: this, duration: const Duration(seconds: 1))
      ..repeat(reverse: true)
      ..addListener(() => setState(() {})); // Bug A
    Timer.periodic(const Duration(seconds: 30), (_) => _refresh()); // Bug B
    _refresh();
  }

  Future<void> _refresh() async {
    final tasks = await widget.api.fetchTasks();
    setState(() => _tasks = tasks); // Bug C
  }

  @override
  void dispose() {
    super.dispose(); // Bug D
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.of(context).size.width; // Bug E
    return Scaffold(
      body: ListView(
        children: [
          Transform.scale(
            scale: 1 + _pulse.value * 0.05,
            child: CircleAvatar(radius: width * 0.1),
          ),
          FutureBuilder<List<Achievement>>(
            future: widget.api.fetchAchievements(), // Bug F
            builder: (context, snapshot) => Text('${snapshot.data?.length ?? 0} achievements'),
          ),
          for (final task in _tasks) EditableTaskTile(task: task), // Bug G
        ],
      ),
    );
  }
}

class EditableTaskTile extends StatefulWidget {
  const EditableTaskTile({super.key, required this.task});
  final TaskItem task;

  @override
  State<EditableTaskTile> createState() => _EditableTaskTileState();
}

class _EditableTaskTileState extends State<EditableTaskTile> {
  late final _controller = TextEditingController(text: widget.task.title);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => TextField(controller: _controller);
}
```

#### Solution

| Bug | Symptom | Fix |
| --- | --- | --- |
| A: `setState` on every animation tick | The whole screen, including the list and the `FutureBuilder`, rebuilds every frame: a rebuild storm | Scope the animation: `ScaleTransition` or `AnimatedBuilder` around the avatar only |
| B: periodic timer never stored or cancelled | Keeps firing after the screen closes, leaks the State, and keeps making network calls | Store the `Timer` and cancel it in `dispose` |
| C: `setState` after `await` without a `mounted` check | "setState() called after dispose()" when the user leaves during a request | `if (!mounted) return;` before `setState` |
| D: `dispose` disposes nothing | The `AnimationController` keeps ticking; debug builds throw "was disposed with an active Ticker" | Dispose the controller and cancel the timer, then call `super.dispose()` last |
| E: `MediaQuery.of(context)` | The screen depends on all of `MediaQuery`, so it rebuilds on keyboard open, insets and text scale changes | `MediaQuery.sizeOf(context)` subscribes only to size |
| F: future created in `build` | A new network request on every rebuild, which with bug A means every frame | Create the future once in `initState` and store it |
| G: stateful rows without keys | After a refresh that removes or reorders tasks, text being edited appears on the wrong task | `ValueKey(task.id)` on each row |

```dart
class _ProfileScreenState extends State<ProfileScreen> with SingleTickerProviderStateMixin {
  late final AnimationController _pulse;
  late final Animation<double> _scale;
  late final Future<List<Achievement>> _achievements; // Created once.
  Timer? _refreshTimer;
  List<TaskItem> _tasks = [];

  @override
  void initState() {
    super.initState();
    _pulse = AnimationController(vsync: this, duration: const Duration(seconds: 1))
      ..repeat(reverse: true);
    _scale = Tween<double>(begin: 1, end: 1.05).animate(_pulse);
    _achievements = widget.api.fetchAchievements();
    _refreshTimer = Timer.periodic(const Duration(seconds: 30), (_) => _refresh());
    _refresh();
  }

  Future<void> _refresh() async {
    try {
      final tasks = await widget.api.fetchTasks();
      if (!mounted) return; // The screen may have closed during the request.
      setState(() => _tasks = tasks);
    } catch (_) {
      // Keep the last good data; a real screen would surface a non-blocking error.
    }
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    _pulse.dispose();
    super.dispose(); // Last, after releasing our own resources.
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width; // Rebuild on size changes only.
    return Scaffold(
      body: ListView(
        children: [
          // Only the transition rebuilds and repaints each frame; this build() does not run.
          ScaleTransition(
            scale: _scale,
            child: CircleAvatar(radius: width * 0.1),
          ),
          FutureBuilder<List<Achievement>>(
            future: _achievements,
            builder: (context, snapshot) => Text('${snapshot.data?.length ?? 0} achievements'),
          ),
          for (final task in _tasks) EditableTaskTile(key: ValueKey(task.id), task: task),
        ],
      ),
    );
  }
}
```

**What the interviewer looks for**

- You explain the symptom of each bug, not only the fix. "It rebuilds 60 times a second" is the insight.
- You know the narrow `MediaQuery` accessors such as `sizeOf`, `paddingOf` and `textScalerOf`.
- You verify the fix: the "Highlight repaints" and rebuild-tracking tools in DevTools, or a widget test that disposes the screen mid-request.
- Senior addition: you would also move `_refresh` and the timer out of the widget into a view model, and pause polling when the app is in the background with an `AppLifecycleListener`.

### Problem 9: Image grid with caching

Show a grid of a few hundred remote photos. Keep scrolling smooth and memory low, fade images in, show a placeholder while loading and an icon on error.

#### Solution

```dart
import 'package:material_ui/material_ui.dart';

class PhotoGrid extends StatelessWidget {
  const PhotoGrid({super.key, required this.urls});
  final List<String> urls;

  static const _maxTileExtent = 180.0;

  @override
  Widget build(BuildContext context) {
    // Decode at the size we display, not the original resolution.
    final cacheWidth = (_maxTileExtent * MediaQuery.devicePixelRatioOf(context)).round();
    return GridView.builder(
      padding: const EdgeInsets.all(8),
      gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
        maxCrossAxisExtent: _maxTileExtent,
        mainAxisSpacing: 8,
        crossAxisSpacing: 8,
      ),
      itemCount: urls.length,
      itemBuilder: (context, index) => PhotoTile(
        key: ValueKey(urls[index]),
        url: urls[index],
        cacheWidth: cacheWidth,
      ),
    );
  }
}

class PhotoTile extends StatelessWidget {
  const PhotoTile({super.key, required this.url, required this.cacheWidth});
  final String url;
  final int cacheWidth;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return ClipRRect(
      borderRadius: BorderRadius.circular(8),
      child: ColoredBox(
        color: colors.surfaceContainerHighest, // Placeholder colour while loading.
        child: Image.network(
          url,
          fit: BoxFit.cover,
          cacheWidth: cacheWidth, // Wraps the provider in ResizeImage: far less memory.
          frameBuilder: (context, child, frame, wasSynchronouslyLoaded) {
            if (wasSynchronouslyLoaded) return child; // From memory cache: no fade.
            return AnimatedOpacity(
              opacity: frame == null ? 0 : 1,
              duration: const Duration(milliseconds: 250),
              child: child,
            );
          },
          errorBuilder: (context, error, stackTrace) => Center(
            child: Icon(Icons.broken_image_outlined, color: colors.onSurfaceVariant),
          ),
        ),
      ),
    );
  }
}
```

`Image.network` only caches decoded images in memory through Flutter's `ImageCache`. For a disk cache that survives restarts, the common choice is `cached_network_image`:

```dart
import 'package:cached_network_image/cached_network_image.dart';
import 'package:material_ui/material_ui.dart';

class CachedPhotoTile extends StatelessWidget {
  const CachedPhotoTile({super.key, required this.url, required this.cacheWidth});
  final String url;
  final int cacheWidth;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return CachedNetworkImage(
      imageUrl: url,
      fit: BoxFit.cover,
      memCacheWidth: cacheWidth, // Same idea: decode at display size.
      placeholder: (context, url) => ColoredBox(color: colors.surfaceContainerHighest),
      errorWidget: (context, url, error) => const Icon(Icons.broken_image_outlined),
    );
  }
}
```

**What the interviewer looks for**

- A lazy `GridView.builder`, never a `GridView` with a list of children for hundreds of items.
- Decoding at display size with `cacheWidth` or `memCacheWidth`. A 4000 by 4000 photo decoded in full takes about 64 MB of memory (4 bytes per pixel); at tile size it takes a tiny fraction of that.
- With `BoxFit.cover`, a wide photo decoded to the tile's width is shorter than the tile and gets scaled up, so it looks soft. Square thumbnails from the server fix that.
- The difference between the in-memory `ImageCache` (decoded images, limited by count and bytes) and a disk cache (encoded bytes).
- Placeholder, fade-in and error states without layout jumps, because grid tiles have a fixed size.
- Follow-ups: request thumbnails from the server or a CDN at the right size, `precacheImage` for the next screen, tuning `PaintingBinding.instance.imageCache.maximumSizeBytes`, and checking memory in the DevTools memory view.

### Problem 10: Offline-aware "retry when back online" button

After a failed request, show a Retry button. If the device is offline when pressed, change it to "Waiting for connection" and retry automatically as soon as the network returns. The user can cancel the wait. Make the connectivity source replaceable in tests.

#### Solution

```dart
import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:material_ui/material_ui.dart';

/// The app's own abstraction, so widgets and tests do not depend on the plugin.
abstract interface class ConnectivityStatus {
  Future<bool> isOnline();
  Stream<bool> get onChange;
}

class ConnectivityPlusStatus implements ConnectivityStatus {
  ConnectivityPlusStatus([Connectivity? connectivity])
      : _connectivity = connectivity ?? Connectivity();

  final Connectivity _connectivity;

  // Current versions of connectivity_plus report a list of active connection types.
  static bool _hasNetwork(List<ConnectivityResult> results) =>
      results.any((r) => r != ConnectivityResult.none);

  @override
  Future<bool> isOnline() async => _hasNetwork(await _connectivity.checkConnectivity());

  @override
  Stream<bool> get onChange =>
      _connectivity.onConnectivityChanged.map(_hasNetwork).distinct();
}

enum _RetryPhase { idle, checking, waitingForNetwork, retrying }

class RetryWhenOnlineButton extends StatefulWidget {
  const RetryWhenOnlineButton({
    super.key,
    required this.connectivity,
    required this.onRetry,
  });

  final ConnectivityStatus connectivity;

  /// Should report its own failures through app state; errors are logged here.
  final Future<void> Function() onRetry;

  @override
  State<RetryWhenOnlineButton> createState() => _RetryWhenOnlineButtonState();
}

class _RetryWhenOnlineButtonState extends State<RetryWhenOnlineButton> {
  _RetryPhase _phase = _RetryPhase.idle;
  StreamSubscription<bool>? _waitForOnline;

  Future<void> _onPressed() async {
    if (_phase != _RetryPhase.idle) return; // A second tap can arrive before the next frame.
    setState(() => _phase = _RetryPhase.checking); // Disables the button from the next frame on.
    // Listen before asking, so a network that returns during the check is not missed.
    // The first "online" event triggers exactly one retry.
    _waitForOnline = widget.connectivity.onChange
        .where((online) => online)
        .take(1)
        .listen((_) => _retry());
    bool online;
    try {
      online = await widget.connectivity.isOnline();
    } catch (_) {
      online = true; // The check itself failed: let the request decide.
    }
    // The widget is gone, or an "online" event already started the retry.
    if (!mounted || _phase != _RetryPhase.checking) return;
    if (online) {
      await _retry();
    } else {
      setState(() => _phase = _RetryPhase.waitingForNetwork);
    }
  }

  Future<void> _retry() async {
    unawaited(_waitForOnline?.cancel());
    _waitForOnline = null;
    if (!mounted) return;
    setState(() => _phase = _RetryPhase.retrying);
    try {
      await widget.onRetry();
    } catch (error, stack) {
      FlutterError.reportError(FlutterErrorDetails(exception: error, stack: stack));
    } finally {
      if (mounted) setState(() => _phase = _RetryPhase.idle);
    }
  }

  void _cancelWait() {
    unawaited(_waitForOnline?.cancel());
    _waitForOnline = null;
    setState(() => _phase = _RetryPhase.idle);
  }

  @override
  void dispose() {
    _waitForOnline?.cancel(); // No retry may fire after the widget is gone.
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return switch (_phase) {
      _RetryPhase.idle => FilledButton.icon(
          onPressed: _onPressed,
          icon: const Icon(Icons.refresh),
          label: const Text('Retry'),
        ),
      _RetryPhase.waitingForNetwork => OutlinedButton.icon(
          onPressed: _cancelWait,
          icon: const Icon(Icons.wifi_off),
          label: const Text('Waiting for connection. Tap to cancel'),
        ),
      _RetryPhase.checking || _RetryPhase.retrying => const FilledButton(
          onPressed: null,
          child: SizedBox.square(
            dimension: 20,
            child: CircularProgressIndicator(strokeWidth: 2, semanticsLabel: 'Retrying'),
          ),
        ),
    };
  }
}
```

A fake for tests drives the network state directly:

```dart
import 'dart:async';

class FakeConnectivity implements ConnectivityStatus {
  FakeConnectivity({required this.online});

  bool online;
  final _changes = StreamController<bool>.broadcast();

  @override
  Future<bool> isOnline() async => online;

  @override
  Stream<bool> get onChange => _changes.stream;

  void setOnline(bool value) {
    online = value;
    _changes.add(value);
  }
}
```

**What the interviewer looks for**

- The plugin hidden behind an app-owned interface, with a fake for tests.
- The subscription cancelled on success, on cancel and on dispose, so a retry never fires on a dead widget.
- Exactly one retry per reconnect (`take(1)`), no double retries while one is in flight, and no gap between checking the network and listening to it.
- The key caveat: connectivity is not reachability. Being on Wi-Fi does not mean the backend is reachable (captive portals, VPNs, DNS failures). Treat connectivity as a hint to retry, and treat the request result as the truth.
- Follow-ups: retrying on app resume with `AppLifecycleListener`, backoff with jitter for automatic retries, and moving this into an offline queue for writes so the user does not have to stay on the screen.

## Recap

- Model state first: sealed classes or explicit fields for loading, empty, error and success.
- Debounce reduces requests; request ids, cancel tokens or switch-map prevent stale results.
- Check `mounted` after every `await` in a `State`, or keep async work in a view model or Cubit.
- Never create futures in `build`; store them once.
- Dispose timers, controllers, focus nodes and subscriptions, and call `super.dispose()` last.
- Use narrow accessors such as `MediaQuery.sizeOf` and scope animations with transitions to avoid rebuild storms.
- Key stateful list items by a stable id.
- Decode images at display size and use lazy builders for long lists and grids.
- Hide plugins behind app interfaces so features are testable with fakes and fake time.
- Leave time to test or to describe exactly what you would test.
