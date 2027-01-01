---
title: AI in a Flutter App
summary: "Two system models that stream in different ways behind one Dart interface: choosing packages by owner, a Pigeon stream, a stop button that reaches the model, FFI in an isolate, and tests with a fake."
level: senior
tags: [mobile, flutter, dart, pigeon, ffi, isolates, streaming]
checked: 2026-12-31
---

## Overview

A lift technician dictates a note, and the app turns it into a clean sentence. The Dart side has one line that matters, `text += event`. The Android developer shows the feature, and it's perfect. On the iPhone, the same Dart code shows this:

```text
Android   The door sticks
iPhone    TheThe doorThe door sticks
```

Google's ML Kit sends **pieces**: each event is the next bit of text. Apple's Foundation Models sends **snapshots**: each event is the whole text so far. The Dart code was written for one of them.

The models live on the native side, and there are at least two of them, with different habits. Dart needs **one** contract that hides the difference: how text arrives, how a request ends, what each failure is called.

"On-Device AI for Mobile Apps" shows the first small interface, and "AI in Flutter Work" shows a controller that paints a streamed answer without rebuilding for each piece. This page goes behind them. Interviewers like to ask:

- Which package would you trust, and how do you check?
- The user presses stop. What really stops?
- Your own model blocks for 20 milliseconds per token. Where does it run?
- How do you test all this without a phone?

## How it works under the hood

### Packages: look at the owner and at what's finished

There's no official Flutter API for the system models. These are the packages that you'll meet, with their state on pub.dev on 31 December 2026:

| Package | Published by | For |
| --- | --- | --- |
| `firebase_ai` 5.3 | firebase.google.com | Cloud models through Firebase |
| `flutter_local_ai` 0.6 | vezz.io | The system models of both platforms |
| `flutter_edge_ai` 2.9 | sashadenisov.dev | Your own language model, several engines |
| `flutter_litert` 4.5 | google.dev | Small classic models |

The way of checking stays the same:

- **Who publishes it?** Google's name in the title isn't Google as the owner. The `google_mlkit_...` packages come from flutter-ml.dev, a community group, and say so in their README.
- **What's finished?** The README of `google_mlkit_genai_prompt` 0.4.2 says that the status check works on Android, while the call that generates text still returns "not implemented". The version number doesn't tell you that.
- **What stands behind it?** The add-on of `flutter_edge_ai` for system models is a thin layer over `flutter_local_ai`, and that one brings Firebase libraries and network permissions on Android. Read this before you promise that nothing leaves the phone.
- **Is it alive?** `tflite_flutter` and `flutter_gemma` are both marked as discontinued, each with a successor under another name.

A rule of thumb: a package for prototypes and for heavy engines such as llama.cpp, your own channel for one or two functions of the system models.

### One contract for two habits

Choose snapshots or pieces, write it into the comment of the interface, and convert at the edge. **Snapshots are the better contract for a screen.** If one gets lost or is skipped, the next one repairs it. If a piece gets lost, the text stays wrong forever. Structured answers also arrive as "the object so far", and that has no useful pieces.

Snapshots have a price. Each event carries the whole text, so a long answer copies much more. For an answer of several pages, send at most one snapshot every 50 milliseconds.

The contract also needs a word for each way of ending:

| End | Who decides | The screen shows |
| --- | --- | --- |
| Done | Model | The text, ready to use |
| Stopped | User | The text so far, marked as cut off |
| Failed | System | The text so far, and "try again" |
| Not here | Device | The normal form, no error |

A stream alone knows only "done" and "error". If a stopped answer looks the same as a finished one, somebody will save half a note.

### Pigeon can carry the stream

Pigeon generates typed code for both sides of a channel. The Platform Channels topic in the Flutter track explains it. For AI answers one part is new: since version 31 (32 was current at the end of December 2026), a `@HostApi` method can simply return a `Stream`. The older `@EventChannelApi` was removed in version 31, so older examples no longer work with it.

The new form fixes two old problems. A stream can take **typed arguments**, so the note travels with the call that starts it. And each subscription has its own cancel, which reaches the native side: Pigeon cancels the coroutine in Kotlin or the stream in Swift.

### Stop must travel the whole way

The user taps stop, or leaves the screen. The controller, the channel, the native task and the model must all hear it:

```mermaid
sequenceDiagram
  participant S as Screen
  participant C as Dart
  participant N as Native
  S->>C: stop
  C->>N: cancel
  N->>N: end the task
  N-->>C: ended
  C-->>S: stopped
```

If the chain breaks in the middle, the screen looks right, and the model goes on writing for nobody. The user notices it at the next request. An Apple session handles one request at a time, and on Android each app has a quota. So the forgotten answer makes the new one fail.

Two rules keep the chain whole. **Await the cancel** before you start the next request. And give each start a number, because two quick taps can both wait for the same cancel and then both start.

Going to the background counts as a stop too. On Android most calls to the system model work only while the app is in the foreground. Stop on purpose and keep the text, instead of showing an error when the user comes back.

### Your own model: a call that blocks

With a runtime such as llama.cpp there's a C library and `dart:ffi`. A foreign call is direct, and it **blocks the isolate** that makes it. At 20 milliseconds per token, the UI isolate can't draw a single smooth frame. So the model gets an isolate of its own that lives as long as the model.

Then comes the surprise: the stop message doesn't arrive. An isolate reads its messages only when its event loop gets a turn. A loop that calls the next token again and again never gives it one. The message lies in the mailbox until all tokens are written.

There are three ways out:

1. **Give way after each token**, with a short `await`. Simple, and it stops after one more token.
2. **A flag in native memory** that the library checks. Any isolate can set it with a tiny foreign call, because native memory isn't bound to an isolate. This works even while one long call is running.
3. **The library makes its own thread** and calls back through `NativeCallable.listener`. Then no isolate is blocked. The callback returns nothing and runs in Dart some time later, so the library must keep the text it points to alive until then.

One option looks attractive and is a trap: `isLeaf: true`. It makes foreign calls cheaper, but a thread inside such a call can't take part when the garbage collector needs all isolates of the group to pause. The others wait until the call returns, so your model isolate can freeze the UI isolate. Leaf calls are for tiny functions, never for "next token".

The weights live in native memory. They aren't copied between isolates, and they don't show up in the Dart heap. Look at the memory in Xcode or Android Studio, and free the model yourself.

### Rebuild one bubble, not the list

A chat with 200 messages has 200 finished texts and one that changes. Keep them in two places: finished messages in a list that changes once per answer, and the live answer in its own `ValueNotifier`. Only the bubble at the bottom listens to the second one.

When the answer ends, put it into the list and clear the live one **in the same turn of the event loop**. With an `await` between, the text appears twice or disappears for a frame.

## Code examples

The Dart and widget parts ran on Flutter 3.50 with Dart 3.14. The Swift and Kotlin parts follow the documentation of December 2026. The Swift part ran in the Simulator behind the channel that Pigeon 32 made, the Kotlin part was only compiled.

### The contract, and one line to keep it

```dart
Stream<String> apple() =>
    Stream.fromIterable(['The', 'The door', 'The door sticks']);
Stream<String> mlKit() => Stream.fromIterable(['The', ' door', ' sticks']);

/// Turns pieces into snapshots, so the app knows only one kind of stream.
Stream<String> grown(Stream<String> pieces) async* {
  final text = StringBuffer();
  await for (final piece in pieces) {
    text.write(piece);
    yield text.toString();
  }
}

Future<void> main() async {
  print((await apple().toList()).join()); // TheThe doorThe door sticks
  print(await apple().last);              // The door sticks
  print(await grown(mlKit()).last);       // The door sticks
}
```

### The channel: one definition, two implementations

```dart
// pigeons/notes.dart, input for the generator (Pigeon 31 or later)
import 'package:pigeon/pigeon.dart';

@HostApi()
abstract class NoteHostApi {
  /// Snapshots: every event is the whole text so far.
  Stream<String> cleanUp(String note);
}
```

By default, Pigeon asks for a `Flow` in Kotlin and an `AsyncThrowingStream` in Swift. ML Kit sends pieces, so the Kotlin side collects them:

```kotlin
class NoteApi(private val model: GenerativeModel) : NoteHostApi {
    override fun cleanUp(note: String): Flow<String> = flow {
        val text = StringBuilder()
        model.generateContentStream("Clean up this note, add nothing:\n$note")
            .collect { chunk ->
                text.append(chunk.candidates[0].text)
                emit(text.toString())
            }
    }
}
```

On iOS each event is already a snapshot. The line with `onTermination` carries the stop:

```swift
final class NoteApi: NoteHostApi {
    func cleanUp(note: String) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let session = LanguageModelSession(
                        instructions: "Clean up the note. Add nothing.")
                    for try await part in session.streamResponse(to: note) {
                        continuation.yield(part.content)
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
```

In a real app, translate the errors here into a few codes of your own (`busy`, `tooLong`, `refused`). Pigeon turns a thrown `PigeonError` or `FlutterError` into a `PlatformException` in Dart. And check availability in a separate method before you call this one.

### The controller: one request, a real end

```dart
enum Phase { idle, writing, done, stopped, failed }
typedef Live = ({String text, Phase phase});

class NoteController {
  NoteController(this._assistant, this._onChange);
  final NoteAssistant _assistant;          // your interface, not a package
  final void Function(Live) _onChange;
  StreamSubscription<String>? _reading;
  Live _live = (text: '', phase: Phase.idle);
  int _turn = 0;

  void _set(String text, Phase phase) =>
      _onChange(_live = (text: text, phase: phase));

  Future<void> start(String note) async {
    final stopped = stop();
    final mine = _turn;
    await stopped;                         // the old request has really ended
    if (mine != _turn) return;             // a newer tap was faster
    _set('', Phase.writing);
    _reading = _assistant.cleanUp(note).listen(
          (all) => _set(all, Phase.writing),
          onError: (Object _) => _set(_live.text, Phase.failed),
          onDone: () => _set(_live.text, Phase.done),
          cancelOnError: true,
        );
  }

  Future<void> stop() async {
    final mine = ++_turn;
    await _reading?.cancel();              // a second call waits for the same end
    if (mine == _turn && _live.phase == Phase.writing) {
      _set(_live.text, Phase.stopped);
    }
  }
}
```

### The test: a fake that counts

The fake plays a script and knows how many requests are running. `finally` in an `async*` function runs also when the listener cancels:

```dart
class FakeAssistant implements NoteAssistant {
  FakeAssistant(this.script);
  final List<String> script;
  var running = 0;

  @override
  Stream<String> cleanUp(String note) async* {
    running++;
    try {
      for (final snapshot in script) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
        yield snapshot;
      }
    } finally {
      running--;
    }
  }
}
```

A small `main` finished one answer, stopped the next one after 8 milliseconds, and then tapped start twice without waiting:

```text
The door sticks | done
stopped, still running: 0
two quick taps, running: 1
```

Without the line `if (mine != _turn) return;` the last number is 2. The two taps must also be tested **while** an answer runs. If `stop` cleared `_reading` before the cancel had ended, the second tap would find nothing to wait for and start too early.

### The stop message that nobody reads

`nextToken` blocks for 20 milliseconds, like a foreign call. The main isolate sends "stop" after 210 milliseconds. The answer would have 100 tokens.

```dart
void nextToken() => sleep(const Duration(milliseconds: 20));

Future<void> worker((SendPort, bool) setup) async {
  final (out, givesWay) = setup;
  final inbox = ReceivePort();
  var stopped = false;
  inbox.listen((_) => stopped = true);
  out.send(inbox.sendPort);
  var made = 0;
  while (made < 100 && !stopped) {
    nextToken();
    made++;
    if (givesWay) await Future<void>.delayed(Duration.zero);
  }
  inbox.close();
  out.send(made);
}
```

```text
plain loop: 100 tokens
gives way:  11 tokens
```

The `await` must reach the event loop. `await null` isn't enough: it continues in the microtask queue, before any message is read.

### The widget: only the last bubble listens

```dart
ListView.builder(
  reverse: true,
  itemCount: history.length + 1,
  itemBuilder: (context, i) => i == 0
      ? ValueListenableBuilder<Live>(
          valueListenable: live,
          builder: (_, value, _) => AnswerBubble(value),
        )
      : MessageBubble(history[history.length - i]),
)
```

`live` is a `ValueNotifier<Live>` that the controller fills through `_onChange`. A record compares by value, so an event with the same text causes no rebuild.

## Pitfalls and interview traps

> [!TRAP]
> **`text += event` for every stream.** It's right for pieces and wrong for snapshots, and it looks fine on the platform that you test. Decide in the native layer, and write the choice into the interface.

> [!TRAP]
> **"I cancel the subscription in `dispose`, so it's stopped."** Dart stops listening. Whether the model stops depends on your native code. Put a log line at the native end and look for it.

> [!TRAP]
> **`Isolate.run` for each question to your own model.** It works and loads 1 GB every time. The model needs one isolate that stays, or a handle in native memory that outlives them.

> [!SENIOR]
> Count what a wrapper costs you over a year: two system models, each with a yearly big update, and a package owner between you and them. Your own channel of 150 lines may be cheaper than waiting for somebody's release in September. For a full engine with six platforms, it's the other way round.

## Interview questions

### Q1. How do you connect a Flutter app to the AI models that iOS and Android ship?

Through native code, because the models have only Swift and Kotlin interfaces. I define a small Dart interface for my feature, for example `cleanUp(note)`, and behind it a Pigeon channel with one implementation per platform.

For a streamed answer, a Pigeon host method returns a `Stream`. In Swift I return an async stream around the Foundation Models session, in Kotlin a flow around ML Kit.

The interface also says whether the model is there: ready, later or unsupported. Many phones have none, so the screen must work without it.

A community package can replace my channel. I like that for prototypes. In a product I check who maintains it and still keep my interface in front.

### Q2. A streamed AI answer is correct on Android and shows repeated words on iOS. Why?

The two platforms stream in different ways. ML Kit sends new pieces that the app adds up. Apple's Foundation Models sends snapshots, so each event holds the full text so far. If Dart adds events together, Android is right, and iOS repeats the beginning again and again.

I fix it at the edge, not with an `if (Platform.isIOS)` in the widget. The contract of my interface says "every event is the whole text", and the Kotlin side collects its pieces before it sends them.

I prefer snapshots because a skipped event does no harm. And I add one test per platform on a real device: the last event must equal the final text.

### Q3. How do you choose a Flutter package for an AI feature?

I look at four things. Who publishes it: the publisher on pub.dev counts, not the name in the title. What is really finished: I read the README for words like "not implemented", because a version number doesn't tell me. What it depends on, since some packages are thin layers over another one-person package. And how fast it followed the last big system release.

Then I build my hardest case with it: stream, cancel in the middle, background, a phone without a model. That tells more than the example app.

If it's small, I write my own channel. If it brings a whole engine for several platforms, I take the package, pin the version, and hide it behind my interface.

### Q4. The user presses stop during an on-device answer. What has to happen?

The stop must reach the model. The controller cancels its stream subscription. The channel passes that on, and the native task is cancelled, a coroutine in Kotlin or a `Task` in Swift. Only then does the phone stop working.

I await the cancel before I start anything new, because a system session handles one request at a time. Otherwise the next question fails with "busy", and it looks like a random error.

In the UI, "stopped" is its own state. The text stays, marked as incomplete, and it isn't saved as a finished note.

To prove it, I log the end on the native side and measure the time between tap and that line on a slow phone.

### Q5. Your own model runs through `dart:ffi`. Where do you run it, and how do you cancel?

In one long-lived isolate, because a foreign call blocks the isolate that makes it, and one token can take 20 milliseconds or more. The weights are in native memory, so I send only text and small messages.

Cancelling is the tricky part. A message to that isolate is read only when its event loop gets a turn. In a tight loop that never happens. So I give way after each token, or I set a flag in native memory that the library checks. The flag also helps while a long prompt is being read, which is one single long call.

I don't mark that call as a leaf call. It would keep the garbage collector waiting, and the UI could freeze although the work is in another isolate.

### Q6. What is wrong with this code?

```dart
class _ChatState extends State<Chat> {
  String answer = '';
  void ask(String q) {
    assistant.answer(q).listen((text) {
      setState(() => answer = text);
    });
  }
  @override
  Widget build(BuildContext context) =>
      ListView(children: [...messages.map(Bubble.new), Bubble(answer)]);
}
```

The subscription isn't kept. So nobody can stop it, a second question runs next to the first one, and both write into `answer`. When the user leaves, `setState` is called on a disposed state.

There's no `onError`. A busy model or a missing one becomes an unhandled error, and the user sees nothing.

And each event rebuilds the whole list. `ListView(children:)` creates all bubbles each time, maybe fifty times a second. I'd use a builder, put the live answer into its own notifier, and let only the last bubble listen.

Last, `text` must be a snapshot here. If one platform sends pieces, only the last one is visible.

### Q7. How do you test an AI feature in Flutter without a device?

Most of it with a fake behind my interface. It plays a script: two snapshots and an end, an error in the middle, silence, a phone without a model. With it I test the controller and every state of the screen in widget tests.

The fake also counts running requests. So a test can say: after leaving the screen, the number is zero, and after two quick taps it's one.

What a fake can't prove is the native side. For that I have a few integration tests on real phones: text arrives in more than one event, the last event is the full text, stop ends the native task.

### Q8. (Senior) Your team wants one Dart package for all AI features of five apps. How do you design it?

Small and by task. The package offers functions such as "clean up a note" and "suggest a category", with a result type, the state of the model and where the answer was made. It doesn't offer `prompt(String)`. With a free prompt, five apps invent fifty prompts, and nobody can test them.

Inside there are adapters: system model per platform, our server, a fake. Which one runs is decided by rules that we can change from outside, by device and system version.

Prompts and test examples live with the function. A change needs green tests on both platforms.

### Q9. (Senior) The AI package you depend on is marked as discontinued. What do you do?

I look at three questions first. Is there a named successor with the same people? How deep is it in our code? And what forces us to move, and when? A discontinued package goes on working until a new Flutter, Xcode or Android version breaks it. That's usually autumn.

If only one adapter imports it, the move is a task of days. I write the new adapter next to the old one, run the same examples through both, and compare answers, speed and memory. For models that users have already downloaded, I check whether the new package can read the same files. If not, thousands of phones download 1 GB again, and that needs a plan.

Without a successor, I'd write my own channel, or fork if somebody on the team can read the native code.

### Q10. (Senior) Users report that the AI button does nothing about once in ten times. How do you find it?

"Does nothing" usually means that an error was swallowed. So I look for places where the stream ends without a visible state: no `onError`, or a `catch` that only logs.

Then I ask what's special about these one in ten. My first suspect is an earlier request that still runs. The user left the screen, Dart stopped listening, the native task went on, and the next request is refused as busy.

The logs need start, end and reason, with a number per request and no content. If starts and ends don't match, I've found it.

I reproduce it with a slow answer: start, go back, open again, start. The repair is a cancel that is awaited down to the native task, and "busy" as a state with a sentence and a retry.

## Problem solving

### Problem 1: Not every snapshot must be painted

A model sends 60 snapshots a second. Write a Dart stream transformer as a function that passes on at most one per time slot, always the newest, and never loses the last one.

#### Solution

```dart
Stream<T> newest<T>(Stream<T> source, Duration slot) async* {
  final watch = Stopwatch()..start();
  var shownAt = -slot;
  T? held;
  var waiting = false;
  await for (final event in source) {
    if (watch.elapsed - shownAt >= slot) {
      shownAt = watch.elapsed;
      waiting = false;
      yield event;
    } else {
      held = event;
      waiting = true;
    }
  }
  if (waiting) yield held as T;
}

Future<void> main() async {
  final fast = Stream.periodic(const Duration(milliseconds: 10), (i) => i);
  final seen = await newest(
      fast.take(50), const Duration(milliseconds: 100)).toList();
  print('${seen.length} of 50, last is ${seen.last}');
}
```

```text
6 of 50, last is 49
```

It works only because the events are snapshots. With pieces, every dropped event would be a hole in the text.

It has one weakness: if the model pauses in the middle, the held snapshot waits until the next event comes. For a screen, a timer is better, as in the controller of "AI in Flutter Work".

## Recap

- The models are native. Your Dart code sees one small interface for the feature, never the package.
- ML Kit streams pieces, Apple streams snapshots. Choose snapshots as the contract and convert in the native layer.
- Judge packages by publisher, unfinished parts, and what stands behind them.
- Since Pigeon 31, a host method can return a `Stream` with arguments, and cancel reaches the native side.
- Await the cancel, and number the starts. Otherwise two requests run, and one of them fails as busy.
- A blocking foreign call belongs in a long-lived isolate. Give way after each token or use a native flag, or stop won't be heard.
- Test with a fake that plays scripts and counts running requests.
