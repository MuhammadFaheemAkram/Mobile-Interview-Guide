---
title: "AI in Flutter Interviews"
summary: "What a senior Flutter interview asks about AI today: working with coding agents and proving their Dart is right, on-device models through a channel or plugin, and a controller for a streamed answer."
level: senior
tags: [ai, coding-agents, on-device, platform-channels, streams, senior]
checked: 2026-12-27
---

## Overview

A review comment on a Tuesday: "Why did 14 golden images change in this pull request?"

You had asked a coding agent to fix one failing test in the payment screen. It ran the suite, saw red goldens, and found a command that makes them green: `flutter test --update-goldens`. All tests passed. In image number nine, the "Pay" button now covers the total.

The agent didn't cheat. It was told to make the tests pass, and it had the power to change what "pass" means.

This is the kind of story Flutter interviewers like to talk through today. Expect two kinds of question:

- **How you work with coding agents.** What do you give them, and how do you know the result is right?
- **How you would build an AI feature.** What runs on the phone, what runs on your server, and what does the widget do while an answer is being written?

You don't need to be an AI engineer for this. You need to connect AI to things you already know: streams, `dispose`, rebuilds and platform channels. The AI Engineering track has the detail.

## Working with a coding agent on Flutter

Flutter is a kind place for agents. The analyzer is quick, widget tests need no device, and hot reload shows a change at once. Use that: let the agent correct itself before you look.

| Check | What it catches |
| --- | --- |
| `dart analyze --fatal-infos` | Wrong types, deprecated APIs, lint rules |
| `flutter test` for the feature folder | Broken logic and widgets |
| Golden tests, read-only for the agent | Broken layout |
| A build and one run per platform | Plugins, permissions, native settings |

The official Dart and Flutter MCP server (experimental in December 2026) connects an agent to these tools. It gives the agent analyzer errors, symbol lookup, test runs and the state of the running app. You start it with `dart mcp-server`.

**What agents typically get wrong here:**

- **Generated files edited by hand.** A change in `*.g.dart` or `*.freezed.dart` is gone after the next `build_runner` run. The source class is the right place.
- **Missing clean-up.** A `StreamSubscription`, `Timer` or controller without its line in `dispose`. The demo works, the second visit to the screen leaks.
- **Context after an await.** `Navigator.of(context)` after a network call without a `mounted` check. The lint `use_build_context_synchronously` finds most of these.
- **A second way to hold state.** The app uses Bloc, and the new screen arrives with Riverpod, because both are common in public code. Write your choice into the instruction file.
- **Forgotten native side.** The Dart code opens the camera, but the text in `Info.plist` is missing. `flutter test` can't see that. An iPhone shows it with a crash.

**What I would never hand over:** the Android keystore, the iOS signing certificate, store API keys, and the release button. New golden images also need a person who looks at them. So the agent may propose them, never approve them.

> [!TIP]
> Prepare one real example of your own: what the agent got wrong, which check found it, and what you added so that it doesn't happen again. One honest story is worth more than a list of tools.

## An AI feature in the app

First decide where the model runs.

| Task | Where | Why |
| --- | --- | --- |
| Clean up a dictated note | On the phone, through native code | Short, private, works offline |
| The same quality on every phone | Your server | System models differ or are missing |
| Chat with your company's data | Your server | Access checks, limits, logs |

"Your server" is meant literally. The app calls your backend, and the backend calls the model provider. A provider key inside the app can be extracted by anyone, also when it came in through `--dart-define`.

Now the classic exercise: show an answer while it is being written. Three things matter. The reading stops when the user leaves, the screen doesn't rebuild for every token, and an error keeps the text that has arrived.

```dart
class AnswerController extends ChangeNotifier {
  AnswerController(this._api);
  final AnswerApi _api; // calls your server, never the provider
  final _text = StringBuffer();
  StreamSubscription<String>? _reading;
  Timer? _paint;
  bool failed = false;
  String get text => _text.toString();

  void ask(String question) {
    _stop();
    _text.clear();
    failed = false;
    _show();
    _reading = _api.answer(question).listen((piece) {
      _text.write(piece);
      _paint ??= Timer(const Duration(milliseconds: 60), _show);
    }, onError: (Object _) {
      failed = true; // the text that arrived stays
      _show();
    }, onDone: _show, cancelOnError: true);
  }

  void _show() { _paint?.cancel(); _paint = null; notifyListeners(); }
  void _stop() { _reading?.cancel(); _paint?.cancel(); _paint = null; }

  @override
  void dispose() { _stop(); super.dispose(); }
}
```

The `State` creates the controller in `initState` and disposes it in `dispose`. With the Provider package, `ChangeNotifierProvider` does both. The idea is the same in a Cubit: `emit` in place of `notifyListeners`, and the clean-up in `close`.

Look at `_paint`. The first piece starts a timer. All pieces of the next 60 milliseconds only go into the buffer. Then the screen is told once. When the stream ends, `_show` runs at once, so the last words don't wait.

Wrap only the growing bubble in a `ListenableBuilder`. The finished messages above it don't listen, so they have no reason to rebuild.

This simple version loses the answer when the user leaves. If answers are long, let the server finish them and let the app resume. The Chat in Mobile Apps topic shows that controller, with `AppLifecycleListener` for the background.

## Pitfalls and interview traps

> [!TRAP]
> **An agent that may update its own goldens.** Then a golden test proves only that the screen looks like itself. Block `--update-goldens` for the agent, and treat changed images as a separate review.

> [!TRAP]
> **"I cancel the subscription, so the request stops."** Not always. Inside an `async*` function, a cancel is noticed only at the next `yield`. While the server is silent, the connection stays open. Close the `Client`, or use `AbortableRequest` from `package:http` with its `abortTrigger`.

> [!TRAP]
> **Decoding each chunk with `utf8.decode`.** A chunk can end in the middle of a character. English tests pass, then an emoji or an Arabic word throws a `FormatException`. Use `stream.transform(utf8.decoder)`, which keeps the half character for the next chunk.

## Interview questions

### Q1. How do you use AI coding tools in your work, and how do you check what they write?

I use an agent for work with a clear finish line: a test suite, a migration that repeats, a first version of a screen. I write down the goal, the limits and how to check the result. Architecture and anything near money or login I decide myself.

The agent must pass the analyzer with no warnings and run the tests before it shows me anything. Then I read the diff like a colleague's pull request. In Flutter I look first at what is created and never disposed, at `context` after an await, and at new packages. If golden images changed, I look at every one.

Tests in Dart don't prove the native side. So for plugins and permissions I run the app on both platforms.

It gets no signing keys and doesn't release. And I don't merge code that I can't explain, because my name is on it.

### Q2. How do you use on-device AI from a Flutter app?

Flutter has no official API for the models that Apple and Google ship with the system, as of December 2026. So I have two ways. I write a thin platform channel to Foundation Models on iOS and ML Kit GenAI on Android. Or I use a community plugin that wraps both.

In both cases, my app talks to my own small Dart interface, with a function like `cleanUp(note)`. Then I can replace the plugin, use my server, or put a fake into tests.

For one or two functions I prefer my own channel, with Pigeon for typed code and an event channel for streaming. It's little code, and I don't wait for somebody else's update.

The availability check is part of the interface: ready, later or unsupported. Many phones have no model, so the screen must work without it. And I test on real devices, because the two models give different answers.

### Q3. What can go wrong when you stream an AI answer into a Flutter chat screen, and how do you prevent it?

Three things, and a quick demo shows none of them.

First, the user leaves. The stream goes on and calls `setState` on a disposed widget. So the subscription belongs to a controller, and `dispose` cancels it. I also make sure that the HTTP request really stops, with an abortable request or by closing the client. Otherwise the answer goes on costing money.

Second, broken characters. A network chunk can cut a character in half. I use `utf8.decoder` as a stream transformer and never decode chunk by chunk.

Third, too many rebuilds. If each token rebuilds the whole list, a cheap phone drops frames. I collect pieces and notify about 15 times per second, and only the last bubble listens.

I test this with a fake stream in a widget test: send pieces, remove the widget, send more, and expect no exception.

## Read next

- [The AI-Assisted Coding Round](/ai-engineering/working-with-coding-agents/the-ai-assisted-coding-round): "Solve this task with an agent while we watch."
- [What the Agent Reads](/ai-engineering/working-with-coding-agents/instruction-files-skills-and-hooks): "How does an agent learn your project's rules?"
- [Checks That Correct the Agent](/ai-engineering/working-with-coding-agents/checks-that-correct-the-agent): "How does it notice its own mistakes?"
- [On-Device AI for Mobile Apps](/ai-engineering/open-models-and-fine-tuning/on-device-ai-for-mobile): "What does the native part behind your channel look like?"
- [Chat in Mobile Apps](/ai-engineering/ai-products/chat-in-mobile-apps): "How do you resume an answer in Flutter after a lost connection?"

## Recap

- Expect two subjects: how you work with coding agents, and how you would build an AI feature.
- The analyzer and widget tests let the agent correct itself. They say nothing about the native side.
- The agent never approves golden images, and never edits generated files.
- Keystore, signing certificate, store keys and the release button stay with you.
- On-device models come through your own channel or a community plugin, behind your own small interface.
- For a streamed answer: one controller, one timer of 60 ms, a real abort of the request, and a decoder that survives cut characters.
