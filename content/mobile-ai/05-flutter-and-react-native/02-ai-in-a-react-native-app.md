---
title: AI in a React Native App
summary: "expo-ai and its neighbours, who owns a model that JavaScript loaded, what one token costs on its way to the screen, a small module of your own, over-the-air updates, and tests without a phone."
level: senior
tags: [mobile, react-native, expo, jsi, streaming, memory, testing]
checked: 2026-12-31
---

## Overview

A bird ringing station uses an app that turns spoken notes into records, with its own small language model. A tester opens the notes screen, goes back, and does this three times quickly. The app disappears. There's no red box, no JavaScript error, nothing in the crash tool of the JavaScript side.

This was the code, and it passed a review:

```tsx
useEffect(() => {
  let context: LlamaContext | null = null;
  initLlama({ model: path, n_ctx: 2048 }).then((c) => { context = c; });
  return () => { context?.release(); };
}, []);
```

It has a clean-up, and the clean-up does nothing. Loading takes seconds. The user leaves before, so `context` is still `null`. Then the model arrives, and nobody owns it. Three visits, three models in memory, and the system closes the app.

JavaScript has a garbage collector, and a model of a gigabyte doesn't live there. Small JavaScript objects hold very large native ones.

"AI in React Native Work" covers the streaming hook for an answer from your server and why React Native's own `fetch` can't stream. This page is about models on the phone:

- Which package, and what does it hide from you?
- Who loads a model, who frees it, and when?
- What does one token cost on its way to the screen?
- What can an over-the-air update not bring?

## How it works under the hood

### The packages, and what each is for

Checked on npm and in the repositories on 31 December 2026:

| Package | By | Runs |
| --- | --- | --- |
| `expo-ai` | Expo | The system models of Apple and Android |
| `@react-native-ai/apple`, `/android`, `/llama`, `/core-ai` 0.13 | Callstack | System models or your own, behind the Vercel AI SDK |
| `react-native-executorch` 1.0 | Software Mansion | Your own models in the `.pte` format, also vision and speech |
| `llama.rn` 0.13 | mybigday | GGUF files with llama.cpp |

For small classic models there's `react-native-fast-tflite`.

Three facts help with the choice:

- **`expo-ai` is new.** It belongs to SDK 59, which was in beta in December 2026 with the stable version planned for early January.
- **`react-native-executorch` reached 1.0** in December 2026. Older tutorials show another interface. Its README also says that downloads of its ready models send an anonymous event, which you can switch off. Read such lines before you promise "nothing leaves the phone".
- **All of them need native code.** None runs in Expo Go. You need a development build from day one.

If you already use the AI SDK on the web, Callstack's packages keep the same functions. Otherwise start with `expo-ai`.

### What expo-ai decides for you

Apple's model streams snapshots, the whole text so far. ML Kit on Android sends new pieces. `expo-ai` gives you **snapshots on both**, so you replace the text and never append. A slow screen may skip some of them, and nothing is lost.

For typed answers, you pass a schema, and here the platforms are not equal. On Apple devices the system limits what the model can write, if the model supports your schema. On Android the package asks for JSON, checks it, and lets the model repair it, by default once. Both end with a checked value, but a repair takes a second round and can fail too, and there may be no updates before the final value. The field `format` in the result tells you which way it was: `constrained` or `validated`. Log it.

Some errors need their own plan:

| Code | What to do |
| --- | --- |
| `ERR_MODEL_NOT_READY` | Offer the download on Android, wait on Apple |
| `ERR_APP_BACKGROUND` | Keep the input, offer to try again |
| `ERR_CONTEXT_WINDOW_EXCEEDED` | Shorten or split the text |
| `ERR_VALIDATION_RETRIES_EXHAUSTED` | Show the empty form |
| `ERR_ABORTED` | Nothing, the user wanted it |

The second one is only on Android, where the system model works for apps in the foreground. The user looks at a message for two seconds, and your request is over.

### A model needs an owner outside the component

A component comes and goes: navigation, React's Strict Mode in development, Fast Refresh. A model should be loaded once and stay for a while. These two lifetimes don't fit, so a screen must never own a model. It **borrows** it.

The owner is one object at module level with four rules:

1. The first borrower starts the loading. Everybody else gets the same promise.
2. Giving back works at any time, also while it's still loading.
3. After the last return, the owner waits a little, perhaps 30 seconds, before it frees the memory.
4. A new load begins only after the old model is really gone. Otherwise two are in memory at the peak, and the peak is what kills the app.

Add one more reaction: when the system warns about low memory and nobody borrows, free it at once.

This applies to your own models. System models live in the system, and there you hold only a light session.

### What a token costs on its way

A piece of text travels from the native thread over **JSI** to the JavaScript thread, then through React to the main thread. JSI is the direct connection between JavaScript and C++. There's no JSON in between as in the old bridge, so people say "it's free now". The crossing is cheap. These two things aren't:

- **It needs the JavaScript thread.** If that's busy with a big list, all pieces wait there and arrive together.
- **Each state change is a render.** At 40 tokens a second, that's 40 renders, perhaps with Markdown.

And snapshots grow. An answer of 1,200 pieces with 4 characters each has 4,800 characters. Sent as pieces, 4,800 characters cross. Sent as a snapshot per piece, it's 2,882,400. With one snapshot for every twelve pieces, it's 242,400.

So let the **native side** set the pace: one snapshot every 50 to 100 milliseconds. A limit in JavaScript is too late, because then the crossing has been paid.

```mermaid
flowchart TD
  A["Model writes a token"] --> B["Native: collect 60 ms"]
  B --> C["One snapshot to JavaScript"]
  C --> D["Store, outside React"]
  D --> E["Only the live bubble renders"]
```

### Your own module: start, cancel and one event

For one or two functions, an own module is small. The shape that works is not "a promise that streams". It's three parts: `start(id, input)`, `cancel(id)`, and an event that carries the id.

The id matters. Events go to every listener, so two open answers would mix without it. And a late event of a cancelled answer can be recognised.

On top, JavaScript builds something pleasant: an async generator with an `AbortSignal`. Its `finally` block is the only place that cleans up, and it runs in all four cases: finished, failed, aborted, or the reader simply stopped reading.

### Updates over the air bring only JavaScript

An app with over-the-air updates has two halves with different ages. New JavaScript can arrive tonight. A new native function, a newer engine or another minimum version of Android needs a store release.

So JavaScript that calls `cancel` may meet an old app that has only `start`. Expo ties updates to builds with a **runtime version**: an update loads only on a build with the same one. With the policy `appVersion`, somebody must remember to raise the version when native code changes. The policy `fingerprint` changes by itself, at the price of more builds. Still check for a late function before you call it.

Model files are a third half. A prompt that was tuned for model 3 may land on a phone that still has model 2. Keep prompt and model name together, and let the app choose the pair that it has.

> [!NOTE]
> **Coming from mobile or backend:** the model's owner is like a database connection pool. Handlers borrow and give back, the pool decides when to open and close.

## Code examples

The TypeScript parts without React ran in Node 22 with fakes. The components and the Swift part follow the documentation of December 2026. They were compiled with `expo-ai` 0.4 and Expo 59, but not run on a device.

### System model with expo-ai

```tsx
import { generateAsync, LanguageModelError, schema } from 'expo-ai';

const record = schema.object({
  species: schema.string({ description: 'As spoken, empty if missing' }),
  ring: schema.string({ description: 'Ring number, empty if missing' }),
  age: schema.enum(['young', 'adult', 'unknown']),
});

export async function readNote(note: string, signal: AbortSignal) {
  try {
    const result = await generateAsync(note, {
      instructions: 'Fill in the record. Never invent a value.',
      schema: record,
      signal,
      timeoutMs: 20_000,
    });
    return { kind: 'ok' as const, value: result.value, how: result.format };
  } catch (error) {
    if (signal.aborted) return { kind: 'stopped' as const };
    const code = error instanceof LanguageModelError ? error.code : 'UNKNOWN';
    return { kind: 'failed' as const, code };
  }
}
```

There's no time limit by default, so set one. And check the ring number again with your own rule: a schema proves the shape and not the truth.

### The owner

```typescript
export class ModelHolder<T> {
  #load: () => Promise<T>;
  #free: (model: T) => Promise<void>;
  #keepMs: number;
  #model: Promise<T> | null = null;
  #freed: Promise<unknown> = Promise.resolve();
  #users = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(load: () => Promise<T>, free: (m: T) => Promise<void>, keepMs: number) {
    this.#load = load; this.#free = free; this.#keepMs = keepMs;
  }

  borrow(): { model: Promise<T>; giveBack: () => void } {
    clearTimeout(this.#timer);
    this.#users++;
    const model = (this.#model ??= this.#freed.then(this.#load));
    model.catch(() => { if (this.#model === model) this.#model = null; });
    let returned = false;
    const giveBack = () => {
      if (returned) return;
      returned = true;
      if (--this.#users === 0) {
        this.#timer = setTimeout(() => this.#drop(), this.#keepMs);
      }
    };
    return { model, giveBack };
  }

  #drop() {
    const old = this.#model;
    this.#model = null;
    if (old) this.#freed = old.then(this.#free).catch(() => {});
  }
}
```

A failed load is forgotten, so the next borrower tries again. Three quick visits against a fake that counts, first with the logic of the effect above, then with the holder:

```text
first version: loads 3, most at once 3, still alive 3
holder       : loads 1, most at once 1, still alive 0
```

In the screen, the effect becomes `const { model, giveBack } = notesModel.borrow(); return giveBack;`.

### The native part

```swift
import ExpoModulesCore
import FoundationModels

public class NoteModelModule: Module {
  private var running: [String: Task<Void, Never>] = [:]

  public func definition() -> ModuleDefinition {
    Name("NoteModel")
    Events("onText")

    // both run on the JavaScript thread, so the dictionary is safe
    Function("start") { (id: String, note: String) in
      self.running[id] = Task { await self.write(id, note) }
    }
    Function("cancel") { (id: String) in
      self.running.removeValue(forKey: id)?.cancel()
    }
  }

  private func write(_ id: String, _ note: String) async {
    guard #available(iOS 26.0, *) else {
      return sendEvent("onText", ["id": id, "error": "unsupported"])
    }
    do {
      let session = LanguageModelSession(instructions: "Clean up the note.")
      for try await part in session.streamResponse(to: note) {
        sendEvent("onText", ["id": id, "text": part.content])
      }
      sendEvent("onText", ["id": id, "end": true])
    } catch {
      sendEvent("onText", ["id": id, "error": "failed"])
    }
  }
}
```

Three things are left out to keep it short: the limit of one event per 60 milliseconds, real error codes, and cancelling everything in `OnDestroy`. The Kotlin part has the same shape, with a coroutine and a `StringBuilder`, because ML Kit sends pieces.

### The JavaScript part on top

```typescript
type TextEvent = { id: string; text?: string; end?: boolean; error?: string };
let last = 0;

export async function* cleanUp(
  native: NoteModelNative, note: string, signal: AbortSignal,
) {
  const id = String(++last);
  let news: TextEvent | null = null;      // only the newest snapshot matters
  let wake = () => {};
  const listener = native.addListener('onText', (event) => {
    if (event.id !== id) return;
    news = { ...news, ...event };         // an end keeps the last text
    wake();
  });
  const onAbort = () => wake();
  signal.addEventListener('abort', onAbort);
  try {
    if (signal.aborted) return;
    native.start(id, note);
    while (!signal.aborted) {
      const event = news as TextEvent | null;
      news = null;
      if (!event) { await new Promise<void>((next) => { wake = next; }); continue; }
      if (event.text !== undefined) yield event.text;
      if (event.error) throw new Error(event.error);
      if (event.end) return;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    listener.remove();
    native.cancel(id);                    // also after a normal end
  }
}
```

There's no queue. If three snapshots arrive while the screen is busy, the reader sees only the last one. `cancel` after a normal end removes the finished task from the native dictionary.

### Test it with a fake module

The fake keeps a set of running ids and its listeners. The test sends two snapshots at once, one event for a stranger's id, and an end. A second run aborts after the first text:

```text
[ 'Ring 4711', 'Ring 4711, left leg.' ] running 0 listeners 0
cancelled [ '1', '2' ] running 0 listeners 0
```

These counts are the real test. Forgotten listeners and tasks don't show in a demo.

### Render only the bubble that changes

```tsx
function LiveBubble({ id }: { id: string }) {
  const subscribe = useCallback((tell: () => void) => live.subscribe(id, tell), [id]);
  const text = useSyncExternalStore(subscribe, () => live.get(id));
  return <Text>{text}</Text>;
}
```

`live` is a small store outside React: a `Map` from message id to text, with listeners **per id**. With 40 bubbles listening and 300 updates to the last one, a count in Node showed 300 calls for that bubble and none for the other 39. The list itself gets new data only when the answer is finished.

## Pitfalls and interview traps

> [!TRAP]
> **A clean-up that reads a variable which is filled later.** `context?.release()` looks careful and does nothing while the model is loading. The clean-up must wait for the same promise, or the component must not own the model at all.

> [!TRAP]
> **"JSI is synchronous, so I can call the model directly."** A synchronous call blocks the JavaScript thread for the whole answer. Use it for "is it ready?", and nothing longer.

> [!TRAP]
> **Starting in Expo Go and adding AI later.** The packages need native code, so the first AI commit also brings development builds, other build times and a higher minimum version of Android (8.0, API 26, for `expo-ai`).

> [!SENIOR]
> Decide who may add native code. An AI feature in React Native is a native dependency with a yearly rhythm of system updates. A team without anyone who can read Swift and Kotlin should stay with one maintained package and a server, and say so before the plan is made.

## Interview questions

### Q1. Which options do you have for running AI models on the phone in React Native?

Two groups. The first uses the models that the system brings: Apple's Foundation Models and Gemini Nano. In an Expo app that's `expo-ai`, new with SDK 59, or Callstack's packages if we already use the Vercel AI SDK. Nothing to download for us, but only newer phones have a model.

The second brings its own model: ExecuTorch through `react-native-executorch`, or GGUF files through `llama.rn`. Then I control the version and carry the download, the memory and the licence.

For scanning or classifying I need no language model, and a small LiteRT model is enough.

All need a development build. And my screens call my own function, such as `readNote`, so the package can change without them.

### Q2. A React Native app with its own model is closed by the system, without a JavaScript error. What do you check?

Memory outside JavaScript. The model lives in native memory, so the JavaScript heap looks harmless, and the crash tool for JavaScript sees nothing. The system simply ends the process.

First I count loads against releases. A typical mistake is loading in an effect: the user leaves before the model is ready, the clean-up finds nothing to release, and the model stays. Three visits, three models.

Then I look at the peak: a second model that loads before the first is gone, or a context that's larger than needed.

I confirm it in Xcode or Android Studio while I open and close the screen ten times. The repair is one owner at module level, from which screens borrow. And I add a test with a fake that counts living models.

### Q3. Does JSI make streaming tokens to JavaScript free?

The crossing became cheap, since there's no JSON and no batching as with the old bridge. But each token still needs the JavaScript thread, and if I set state each time, a render follows.

There's also the size. If each event holds the whole text so far, the total grows with the square of the length. For 1,200 small pieces, that's almost three million characters instead of about five thousand.

So I collect on the native side and send one snapshot every 60 milliseconds or so. In JavaScript the text goes into a store outside React, and only the live bubble listens.

### Q4. How would you design a native module that streams text from a model?

With three parts: `start` with an id and the input, `cancel` with the id, and an event that carries the id, the text so far, and an end or error.

The id separates parallel answers, because every listener gets every event. It also lets me ignore late events of a cancelled answer.

In JavaScript I wrap this into an async generator with an `AbortSignal`. Its `finally` block removes the listener and calls `cancel`, whatever happened: finished, failed, aborted, or the component stopped reading.

Both native functions are quick. The work runs in a task or coroutine, and the native side limits how often it sends. I test the generator with a fake module and check that no task and no listener is left.

### Q5. What is wrong with this component?

```tsx
function Answer({ prompt }: { prompt: string }) {
  const [text, setText] = useState('');
  useEffect(() => {
    generateAsync(prompt, {
      onUpdate: ({ text: part }) => setText((old) => old + part),
    });
  }, [prompt]);
  return <Text>{text}</Text>;
}
```

`generateAsync` from `expo-ai` gives snapshots, the complete text so far. This code appends them, so the beginning repeats. It should be `setText(part)`.

Nothing stops the work. If the prompt changes or the user leaves, the old answer goes on and writes into the same state. I'd create an `AbortController` in the effect, pass its signal, and abort in the clean-up.

There's no `catch`. On a phone without a model, or when the app goes to the background on Android, the promise rejects and the user sees an empty screen.

And the final value is ignored. Updates are provisional. The result of the promise is the checked answer, so I set that at the end.

### Q6. How do you handle that the same typed request behaves differently on iOS and Android?

I expect it, because the way is different. On Apple devices the system limits the output to my schema while the model writes. On Android the library asks for JSON, checks it, and gives the model another try if it's broken. So it can take longer there and end with "no valid answer".

My code treats this as a normal result: the form opens empty, with the spoken note next to it. I log which way was used and how often it failed, per platform and device type.

I also make the task easier: few fields, short lists of allowed values, no nesting, and a value for "unknown".

And I test with the same examples on both. A schema only guarantees the shape. Whether the ring number is the one in the note, I check with a rule of my own.

### Q7. What can an over-the-air update change in an AI feature, and what not?

It can change JavaScript: prompts, schemas, rules, when we use the phone and when the server, the look of the screen. That's very useful, because I can repair a bad prompt within the hour.

It can't change native code: a newer engine, a new function in our module, another minimum system version. That needs a store release. So updates are bound to a runtime version, and new JavaScript never lands on an app that lacks the function.

A model file is separate again. It arrives by its own download, and some phones will still have the old one. I keep prompt and model version as a pair.

### Q8. How do you test on-device AI in React Native?

In three layers. My own function is mocked in component tests, so I can show every state: loading, no model, text, stopped, failed.

One level lower, I test the wrapper around the native module with a fake that sends events by hand. There I count: no listener left, no task left, an event with a foreign id is ignored. `llama.rn` also brings a ready mock for Jest.

The third layer runs on real phones, with a build and not in Expo Go. A few flows: the answer arrives, stop works, background and back, a phone without a model.

### Q9. (Senior) Your company has five Expo apps and wants on-device AI in all of them. How do you start?

With one feature in one app, and with numbers first: how many of our users have a phone with a system model? If it's a fifth, the version without AI is the main product, and that decides the budget.

I'd take `expo-ai` if the SDK is up to date, behind a small package of our own with functions by task. It holds prompts, schemas, error handling, logging without content, and a switch per device type. The apps don't import the AI library directly.

I'd avoid our own model at the beginning: the download, the memory work and weak phones need a team.

After two months I look at use, corrections and failures by platform. Then the second app follows, or we stop.

### Q10. (Senior) Typing gets slow while the model answers. The team blames React Native. How do you find out?

I separate the threads. If scrolling with a finger is smooth and only typing or buttons are late, the JavaScript thread is busy. If everything stutters, it's the main thread or the phone as a whole.

For the first case I count renders and events per second during an answer. Often there are 40 state changes a second at the top of the screen, and each draws all messages and parses Markdown. I collect on the native side, move the text into a store, and let one bubble render.

If the phone as a whole is slow, the model takes the processor or the GPU. Then I try fewer threads, a smaller model, and look at the temperature after five minutes.

## Problem solving

### Problem 1: Two screens, one model, one wish

Screen A summarises a long note, which takes 15 seconds. The user opens screen B and wants a title for another note. The engine can do one job at a time. What do you build?

#### Solution

The owner gets a waiting line, and the wishes get a rank. Decide the product question first: is anyone still waiting for A?

- If the user **left** A, abort its job. The screen's clean-up does that already through the signal.
- If A should finish in the background, B waits. Show "one moment" and not an empty field.
- If B is small and urgent, stop A, do B, and start A again. That's allowed only because A has no side effects.

```typescript
class OneAtATime {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(job: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    const turn = this.#tail.then(() => {
      signal.throwIfAborted();            // left while waiting: never start
      return job(signal);
    });
    this.#tail = turn.catch(() => {});    // an error must not block the line
    return turn;
  }
}
```

The important line is `throwIfAborted`. Without it, somebody who opened five notes quickly waits for four answers that nobody will read. Check that your JavaScript engine has this method, or test `signal.aborted` and throw yourself.

## Recap

- Small JavaScript objects hold very large native ones. The garbage collector doesn't know that.
- A screen borrows a model and never owns it. One holder loads once, waits before freeing, and never has two at the same time.
- `expo-ai` gives snapshots on both platforms: replace, don't append. Typed answers are weaker on Android, so log the way and plan for failure.
- Send one snapshot per 60 milliseconds from the native side. JSI is cheap, renders aren't.
- Module shape: `start(id)`, `cancel(id)`, one event with the id, and an async generator whose `finally` cleans up.
- No Expo Go. Over-the-air updates bring prompts, not native code or engines.
- Test with fakes that count tasks, listeners and living models.
