---
title: Async & Concurrency
summary: The event loop, Futures, Streams, isolates and the concurrency patterns built on them, from the queue level up.
---

Dart runs your code on one thread per isolate, yet Flutter apps juggle network calls, animations, sockets and heavy parsing at the same time. This section explains how: the event loop and its two queues, what `async`/`await` turns into, how Streams deliver events, when real parallelism with isolates pays off, and the patterns (debounce, single-flight, token refresh, retry) that senior interviews expect you to write from scratch.
