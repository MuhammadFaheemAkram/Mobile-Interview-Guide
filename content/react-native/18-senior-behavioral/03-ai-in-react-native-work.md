---
title: "AI in React Native Interviews"
summary: "What a senior React Native interview asks about AI today: working with coding agents and proving their code is right, on-device models with expo-ai or a native module, and a hook for a streamed answer."
level: senior
tags: [react-native, ai, coding-agents, expo, streaming, hooks, senior]
checked: 2026-12-27
---

## Overview

Demo day. On the web, the assistant's answer appears word by word. In the React Native app there is a spinner for nine seconds, and then the whole answer lands at once.

The hook is the same. A coding agent copied it from the web project. It crashed at `response.body.getReader()`, because React Native's own `fetch` has no readable `body`. So the agent looked for something that works and wrote `await response.text()`. The crash was gone, the types were fine, the test with a mocked `fetch` was green.

And the feature was gone too.

This is the special problem of AI and React Native: most JavaScript that a model has seen was written for the browser. Expect two kinds of question:

- **How you work with coding agents.** What do you give them, and how do you know the result is right?
- **How you would build an AI feature.** What runs on the phone, what runs on your server, and what does the screen do while an answer is being written?

You don't need to be an AI engineer for this. You need to connect AI to things you already know: effects, renders, native modules and builds. The AI Engineering track has the detail.

## Working with a coding agent on React Native

An agent is only as good as the checks it can run by itself. Here the quick checks are very quick, and they are blind to everything native.

| Check | What it catches |
| --- | --- |
| `npx tsc --noEmit` and ESLint | Wrong props, broken rules of hooks |
| Jest with React Native Testing Library | Broken behaviour, with mocked native code |
| `npx expo-doctor` | Package versions that don't fit the SDK |
| A development build and one end-to-end flow | Native modules, permissions, real networking |

The last row is the one that people skip. After every change to a native package or a config plugin, somebody must build and open the app. An agent can help: with the Expo MCP server and a running dev server, it can take screenshots, tap by `testID` and collect logs. Some parts of that server need a paid plan.

**What agents typically get wrong here:**

- **Browser code.** `localStorage`, `window`, CSS or a streaming `fetch` body. It may pass a test that runs in Node and fail on the phone.
- **Edited native folders.** In a project with Continuous Native Generation, the next `npx expo prebuild --clean` deletes changes in `ios/` and `android/`. They belong in a config plugin.
- **Packages with plain `npm install`.** That takes the newest version, not the one for your SDK. `npx expo install` picks the matching one.
- **Old bridge modules.** Much public code uses `NativeModules` and `RCT_EXPORT_METHOD`. For new code, ask for a Turbo Module or an Expo module.
- **Memo everywhere.** With the React Compiler switched on, a new layer of `useMemo` and `useCallback` is mostly noise.

**What I would never hand over:** the keystore, signing certificates, store API keys and the token that can publish an over-the-air update. That last one matters most here. An update reaches users in minutes and passes no store review.

> [!TIP]
> Prepare one real example of your own: what the agent got wrong, which check found it, and what you added so that it doesn't happen again. One honest story is worth more than a list of tools.

## An AI feature in the app

First decide where the model runs.

| Task | Where | Why |
| --- | --- | --- |
| Suggest tags for a private note | On the phone, through a native module | Short, private, works offline |
| Phones without a system model | Your server, or no AI | Many devices don't have one |
| Chat with your company's data | Your server | Access checks, limits, logs |

"Your server" is meant literally. The app calls your backend, and the backend calls the model provider. A provider key in the JavaScript bundle can be read by anyone, also when it comes from an `EXPO_PUBLIC_` variable.

Now the classic exercise: show an answer while it is being written. Three things matter. The reading stops when the user leaves, the screen doesn't render for every token, and an error keeps the text that has arrived.

```tsx
import { useEffect, useRef, useState } from 'react';

export function useAnswer() {
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  const running = useRef<AbortController | null>(null);

  useEffect(() => () => running.current?.abort(), []);   // the user left

  async function ask(question: string) {
    running.current?.abort();
    const { signal } = (running.current = new AbortController());
    let all = '';
    const paint = () => { if (!signal.aborted) setText(all); };
    paint();
    setFailed(false);
    const timer = setInterval(paint, 60);
    try {
      for await (const piece of streamAnswer(question, signal)) all += piece;
    } catch {
      if (!signal.aborted) setFailed(true);
    } finally {
      clearInterval(timer);
      paint();
    }
  }
  return { text, failed, ask };
}
```

`streamAnswer` lives in your API layer and calls your server with `fetch` from `expo/fetch`. That one has a real stream as `response.body`. It reads with `getReader()`, decodes with `decoder.decode(value, { stream: true })` and yields the text of each event. The Networking & the API Layer topic shows the reading loop.

The text grows in a plain variable. State changes at most every 60 milliseconds. Each question has its own signal, so a late piece of an old answer can't write into the new one.

Call the hook in the component of the last bubble or just above it, not at the top of the screen. Then the finished messages don't render with it.

This simple version loses the answer when the user leaves. If answers are long, let the server finish them and let the app resume. The Chat in Mobile Apps topic explains that design.

## Pitfalls and interview traps

> [!TRAP]
> **"Jest is green, so the stream works."** Jest runs in Node, usually with a mocked `fetch`, and a mock streams if you tell it to. React Native's own `fetch` doesn't. Test the parser in Jest, and the stream on a device.

> [!TRAP]
> **Checking `error.name === 'AbortError'`.** In `expo/fetch`, an abort before the response starts throws a `FetchError` without that name. The user leaves, and your code reports an error. Ask your own `signal.aborted`.

> [!TRAP]
> **Calling `setState` for every token.** Fifty renders per second, each with a Markdown parse, keep the JavaScript thread busy, and taps feel late. Collect first, then set state on a timer.

## Interview questions

### Q1. How do you use AI coding tools in your work, and how do you check what they write?

I use an agent for work with a clear finish line: a test suite, a migration that repeats, a first version of a screen. I write down the goal, the limits and how to check the result. Architecture and anything near money or login I decide myself.

The agent must pass TypeScript, ESLint and Jest before it shows me anything. Then I read the diff like a colleague's pull request. In React Native I look first for browser code, for effects without clean-up, and for new packages. A package can bring native code, permissions and a security risk.

Those checks don't see the native side. So after a native change I want a real build on both platforms.

It gets no signing keys, and it can't publish an over-the-air update. And I don't merge code that I can't explain, because my name is on it.

### Q2. What are your options for on-device AI in a React Native app?

The models come from the system: Apple's Foundation Models from iOS 26, and Gemini Nano on some Android phones. JavaScript needs a native module to reach them.

In an Expo app, I'd look at `expo-ai`. It's new in SDK 59, which was in beta in December 2026, and gives one API for both systems, with streaming and typed results. It doesn't run in Expo Go, so I need a development build. In a bare app there are community packages, for example Callstack's for Apple's model. For one small function, my own Turbo Module or Expo module is also fine.

Whichever I choose, my screens call my own function, such as `suggestTags(note)`. It first checks availability, because many phones have no model or are still downloading it. Then the normal form must do the job. And I test on real phones, since the two models answer differently.

### Q3. An AI answer streams word by word on the web, but arrives in one block in your React Native app. Why, and what do you do?

I'd look at the client first. React Native's own `fetch` is built on `XMLHttpRequest` and gives me the body only when it's complete. There is no readable `response.body`. So web code either crashes, or somebody replaced it with `response.text()`, which waits for the end.

In an Expo app I use `expo/fetch`. Its body is a real stream, and since SDK 56 it's also the global `fetch`. In a bare app I can install the Expo modules, or read `responseText` in the progress event of `XMLHttpRequest`, or use a library for server-sent events.

If the client is right, I check the way: a proxy that collects the response, or compression. `curl -N` against the same address shows whether the pieces arrive one by one.

Then I test on a real phone and add a note to the project's instruction file, because the next agent will bring the same web code.

## Read next

- [The AI-Assisted Coding Round](/ai-engineering/working-with-coding-agents/the-ai-assisted-coding-round): "Solve this task with an agent while we watch."
- [What the Agent Reads](/ai-engineering/working-with-coding-agents/instruction-files-skills-and-hooks): "How does an agent learn that this isn't a web project?"
- [Checks That Correct the Agent](/ai-engineering/working-with-coding-agents/checks-that-correct-the-agent): "How does it notice its own mistakes?"
- [On-Device AI for Mobile Apps](/ai-engineering/open-models-and-fine-tuning/on-device-ai-for-mobile): "What can the system models do, and where do they stop?"
- [Chat in Mobile Apps](/ai-engineering/ai-products/chat-in-mobile-apps): "What happens to the answer when the connection breaks?"

## Recap

- Expect two subjects: how you work with coding agents, and how you would build an AI feature.
- Agents bring browser habits. Types and Jest don't notice, a real build does.
- Keep native changes in config plugins, and add packages with `npx expo install`.
- Signing keys, store keys and the update token stay with you.
- On-device models need a native module: `expo-ai`, a community package or your own.
- For a streamed answer: `expo/fetch`, one `AbortController` per question, text in a variable, state every 60 ms.
