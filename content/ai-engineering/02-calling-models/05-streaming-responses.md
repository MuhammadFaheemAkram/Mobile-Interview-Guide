---
title: Streaming Responses
summary: "Show the answer while the model writes it: provider events, SSE through FastAPI to Flutter and iOS, stopping when the user leaves, errors in mid-stream and saving the result."
level: advanced
tags: [ai, streaming, sse, fastapi, flutter, ios]
checked: 2026-12-23
---

## Overview

A model writes its answer piece by piece. Without streaming, your code waits until the last piece is ready and then shows everything at once. With **streaming**, each piece travels to the screen as soon as it exists.

Think of a library assistant that answers "Which books about space are good for a ten-year-old?". The full answer needs ten seconds. With a spinner, ten seconds feel broken. With streaming, the first words appear in less than a second, and the child reads while the rest arrives.

The total time is the same. Only the **wait for the first words** changes, and that is the wait people notice.

Showing the pieces is the easy part. Interviewers ask about the rest:

- How do pieces travel from the provider, through your server, to a phone?
- What happens when the user closes the screen in the middle?
- How does the app know that the answer is complete, and not just interrupted?
- What do you save?

## How it works under the hood

### Two times to measure

- **Time to first token (TTFT)**: from the request until the first piece arrives.
- **Total time**: until the last piece.

Suppose the first token comes after 0.4 seconds, and then 50 tokens per second. An answer of 500 tokens takes 0.4 + 500 / 50 = 10.4 seconds. Without streaming, the user sees nothing for 10.4 seconds. With streaming, reading starts after 0.4.

One warning for current models: many **think** before they write. During that time there is no visible text, so the first *visible* token can come after several seconds, even with streaming. Show a state such as "Thinking about it" and use a lower thinking effort for chat.

### The path of the pieces

There are two streams, not one. The provider streams to your backend, and your backend streams to the app.

```mermaid
sequenceDiagram
  participant App
  participant API as Your backend
  participant Model
  App->>API: POST question
  API->>Model: Request with streaming on
  Model-->>API: Provider events
  API-->>App: delta, delta, delta
  Model-->>API: Finished, usage
  API->>API: Save the answer
  API-->>App: done
```

Both usually use **server-sent events (SSE)**: one long HTTP response with small text messages in it. The Python track explains the format in its topic on streaming and WebSockets.

Don't forward the provider's events directly. Translate them into three or four events of your own. Then the app doesn't change when you change the provider, and no internal details reach the phone.

### Events of the three providers

| | OpenAI | Claude | Gemini |
| --- | --- | --- | --- |
| Turn on | `stream=True` | `messages.stream()` | `stream=True` |
| Text piece | `response.output_text.delta` | `text_delta` | `step.delta` |
| Good end | `response.completed` | `message_stop` | `interaction.completed` |
| Cut by limit | `response.incomplete` | stop reason `max_tokens` | status `incomplete` |

A piece of text is called a **delta**, which means "the difference to before". Usage numbers come at the end, with the last events.

### The end of the stream is not success

This is the most important detail of this topic. A `for` loop over a stream can end for four reasons, and it looks almost the same each time:

1. The answer is complete.
2. The output limit cut it.
3. The provider had an error in the middle.
4. The connection was closed early.

Here is what the SDKs of December 2026 do in the last two cases. It was tested against a local server that breaks on purpose:

| Situation | OpenAI, raw events | Claude, `messages.stream()` |
| --- | --- | --- |
| Error in mid-stream | An `error` or `response.failed` event, **no exception** | `APIStatusError` with status 200 |
| Connection closed cleanly but early | Loop ends, **no exception** | Loop ends, `stop_reason` is `None` |

So the rule is: an answer is good only if you have **seen the good end event**. Everything else is a failure, even without an exception.

### When the user leaves

If the user closes the chat after two seconds, the model would go on writing for eight more. You pay for text that nobody reads.

Stopping works through the chain. The app closes its connection. Your server notices and cancels the request handler. The handler closes the connection to the provider. For a normal streaming request, that is also how OpenAI's documentation tells you to cancel: close the connection.

> [!NOTE]
> **Coming from mobile or backend:** on the phone, leaving a SwiftUI view cancels its `.task`, and in Flutter you cancel a subscription in `dispose`. The new idea is that your cancel has a price tag three systems away.

Expect to pay for the input and for what was written so far, perhaps a little more. Check it in your real usage.

### Stop or continue?

Stopping is not always right. A phone goes into the background when a call comes in, and the system closes the socket. The user returns after a minute and expects the answer.

For short chat answers, tie the generation to the request and let it stop. For long or expensive answers, run it as a background job, and let the app load the result later.

A **Stop button** is different from a lost connection. It is a clear wish, so send it as its own request, and stop in both designs. The Chat in Mobile Apps topic builds the second design.

### Proxies love to buffer

Between your server and the phone sit Nginx, a load balancer, maybe a CDN. Many collect a response before passing it on, to be efficient. Then your stream arrives as one block at the end. It works on your laptop and fails in production.

Check three things: buffering is off for this route, compression doesn't hold small pieces back, and the idle timeout is longer than the longest silence. Thinking models can be silent for a long time, so send a small comment line every 15 seconds to keep the connection alive. FastAPI's built-in SSE support does this for you.

## Code examples

### Read a stream from each provider

Claude's SDK has a helper that gives you only text, and the complete message at the end:

```python
import anthropic

client = anthropic.Anthropic()
with client.messages.stream(
    model="claude-haiku-5-5",
    max_tokens=2000,
    messages=[{"role": "user", "content": "Two space books for a child?"}],
) as stream:
    for piece in stream.text_stream:
        print(piece, end="", flush=True)
    final = stream.get_final_message()

print(final.stop_reason, final.usage.output_tokens)
```

OpenAI gives you typed events, and you look for the end yourself:

```python
from openai import OpenAI

client = OpenAI()
finished = None
for event in client.responses.create(
    model="gpt-6-luna", input="Two space books for a child?", stream=True
):
    if event.type == "response.output_text.delta":
        print(event.delta, end="", flush=True)
    elif event.type == "response.completed":
        finished = event.response

if finished is None:
    raise RuntimeError("the stream ended without a complete answer")
print(finished.usage.output_tokens)
```

Gemini looks similar. Keep the client in a variable: `genai.Client().interactions...` in one line fails, because the client is closed when nothing refers to it.

```python
from google import genai

gemini = genai.Client()
for event in gemini.interactions.create(
    model="gemini-helium", input="Two space books for a child?", stream=True
):
    if event.event_type == "step.delta" and event.delta.type == "text":
        print(event.delta.text, end="", flush=True)
    elif event.event_type == "interaction.completed":
        print(event.interaction.status, event.interaction.usage.total_output_tokens)
```

### One small shape for your own code

Your endpoint should not know these event names. Hide them behind a generator that yields two simple types:

```python
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass


@dataclass
class Delta:
    text: str


@dataclass
class End:
    reason: str  # "complete", "cut" or "refused"
    tokens_out: int


Source = Callable[[str], AsyncIterator[Delta | End]]
```

This is the version for Claude. The `async with` block closes the connection when we leave it for any reason, including a cancel:

```python
import anthropic

claude = anthropic.AsyncAnthropic(timeout=30)


async def from_claude(question: str) -> AsyncIterator[Delta | End]:
    async with claude.messages.stream(
        model="claude-haiku-5-5",
        max_tokens=2000,
        messages=[{"role": "user", "content": question}],
    ) as stream:
        async for piece in stream.text_stream:
            yield Delta(piece)
        final = await stream.get_final_message()
    if final.stop_reason is None:
        raise ConnectionError("the stream ended early")
    reasons = {"end_turn": "complete", "refusal": "refused"}
    reason = reasons.get(final.stop_reason, "cut")
    yield End(reason, final.usage.output_tokens)
```

### The endpoint

The app receives `delta` events and then exactly one `done` or `failed`. If it sees neither, the connection was lost.

```python
from contextlib import aclosing

from fastapi import FastAPI
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, Field

app = FastAPI()
saved: list[tuple[str, str]] = []  # stands for the database


async def save(text: str, status: str) -> None:
    saved.append((status, text))


class Question(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


def event(kind: str, **data) -> ServerSentEvent:
    return ServerSentEvent(data={"type": kind, **data})
```

Each event is one JSON object with a `type` field. That makes the parser in the app very small.

```python
import anyio


def add_route(app: FastAPI, source: Source) -> None:
    @app.post("/answers", response_class=EventSourceResponse)
    async def answer(question: Question) -> AsyncIterator[ServerSentEvent]:
        text, status = "", "stopped"  # true if the user leaves
        try:
            async with aclosing(source(question.text)) as pieces:
                async for piece in pieces:
                    if isinstance(piece, Delta):
                        text += piece.text
                        yield event("delta", text=piece.text)
                    else:
                        status = piece.reason
            if status == "stopped":  # no End was seen
                status = "failed"
        except Exception:  # log it; a cancel is no Exception and passes
            status = "failed"
        finally:
            with anyio.fail_after(5, shield=True):
                await save(text, status)
        if status == "failed":
            yield event("failed", code="model_error")
        else:
            yield event("done", status=status)
```

Four details to explain in an interview:

- `aclosing` closes the source at once when we leave the block. Without it, the connection to the provider may stay open until the garbage collector runs.
- The `finally` block runs after success, error and cancel, so a stopped answer is saved with what the user has read.
- `shield=True` protects the save. In a cancelled request, a plain `await save(...)` is cancelled as well, and the text is lost. After 5 seconds it gives up with an error, so `done` is never sent for a text that wasn't saved.
- `done` goes out **after** the save. If the app sees `done`, a reload will show the same text.

Now test it with fake sources, one good and one that breaks:

```python
from fastapi.testclient import TestClient


async def good(question):
    yield Delta("Try ")
    yield Delta("a star atlas.")
    yield End("complete", 5)


async def broken(question):
    yield Delta("Try ")
    raise ConnectionError("provider went away")


for source in (good, broken):
    app = FastAPI()
    add_route(app, source)
    response = TestClient(app).post("/answers", json={"text": "Space books?"})
    print(response.status_code, saved[-1])
    print(response.text.strip().splitlines()[-1])
```

```text
200 ('complete', 'Try a star atlas.')
data: {"type": "done", "status": "complete"}
200 ('failed', 'Try ')
data: {"type": "failed", "code": "model_error"}
```

Look at the second case: the HTTP status is 200, although the answer failed. The status goes out before the first piece, so it can't change later. Only the event tells the truth.

### Prove that leaving stops the model

`TestClient` can't disconnect in the middle, so this test starts a real server on a free port:

```python
import asyncio
import socket

import httpx
import uvicorn


async def endless(question):
    try:
        while True:
            await asyncio.sleep(0.01)
            yield Delta("word ")
    finally:
        print("model call closed")


async def leave_early():
    app = FastAPI()
    add_route(app, endless)
    sock = socket.create_server(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
    task = asyncio.create_task(server.serve([sock]))
    url = f"http://127.0.0.1:{sock.getsockname()[1]}/answers"
    async with httpx.AsyncClient(trust_env=False) as http:
        async with http.stream("POST", url, json={"text": "Hi"}) as response:
            async for line in response.aiter_lines():
                if line.startswith("data:"):
                    break  # the user closes the screen
    await asyncio.sleep(0.2)
    print("saved as", saved[-1][0])
    server.should_exit = True
    await task


asyncio.run(leave_early())
```

```text
model call closed
saved as stopped
```

Without this test you find a broken chain on the bill.

### Read it in Flutter

Both clients below are shortened. The Swift one was run with prepared answers, this one was not compiled. It uses `AbortableRequest` from `package:http` 1.5 or later.

```dart
Stream<String> askLibrary(
  http.Client client, Uri url, String question, Future<void> stop,
) async* {
  final request = http.AbortableRequest('POST', url, abortTrigger: stop)
    ..headers['Content-Type'] = 'application/json'
    ..body = jsonEncode({'text': question});
  final response = await client.send(request);
  if (response.statusCode != 200) throw HttpFailure(response.statusCode);

  final lines = response.stream
      .transform(utf8.decoder)
      .transform(const LineSplitter());
  await for (final line in lines) {
    if (!line.startsWith('data:')) continue; // comments and empty lines
    final event = jsonDecode(line.substring(5)) as Map<String, dynamic>;
    switch (event['type']) {
      case 'delta': yield event['text'] as String;
      case 'done': return;
      case 'failed': throw AnswerFailed(event['code'] as String);
    }
  }
  throw ConnectionLost(); // no done and no failed
}
```

Complete `stop` in `dispose` or when the user taps Stop. Use `utf8.decoder` on the stream, not on each chunk, because one letter can be split between two chunks.

### Read it in Swift

```swift
func askLibrary(_ request: URLRequest) -> AsyncThrowingStream<String, Error> {
    AsyncThrowingStream { continuation in
        let task = Task {
            do {
                let (bytes, response) = try await URLSession.shared.bytes(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                    throw AnswerError.http
                }
                for try await line in bytes.lines where line.hasPrefix("data:") {
                    let data = Data(line.dropFirst(5).utf8)
                    let event = try JSONDecoder().decode(ServerEvent.self, from: data)
                    switch event.type {
                    case "delta": continuation.yield(event.text ?? "")
                    case "done": return continuation.finish()
                    default: throw AnswerError.failed
                    }
                }
                throw AnswerError.connectionLost
            } catch { continuation.finish(throwing: error) }
        }
        continuation.onTermination = { _ in task.cancel() }
    }
}
```

`bytes.lines` skips empty lines. In SSE, an empty line separates events, so a general parser breaks here. Our format is safe, because each event is exactly one `data:` line.

### Turn buffering off in Nginx

```nginx
location /answers {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_buffering off;
    gzip off;
    proxy_read_timeout 120s;   # longest silence, not total time
}
```

FastAPI's `EventSourceResponse` also sends the header `X-Accel-Buffering: no`, which switches buffering off for that response. Keep both: the header protects you when someone changes the Nginx file. Test through the real domain with `curl -N`, which shows pieces as they arrive.

### Structured output that is not complete yet

If the model writes JSON, you can still show progress. Pydantic's parser can read a JSON text that stops in the middle:

```python
from pydantic_core import from_json

pieces = ['{"title": "Star At', 'las", "pages": 4', '8, "ages": [8, 9', ", 10]}"]
text = ""
for piece in pieces:
    text += piece
    print(from_json(text, allow_partial=True))
```

```text
{}
{'title': 'Star Atlas', 'pages': 4}
{'title': 'Star Atlas', 'pages': 48, 'ages': [8, 9]}
{'title': 'Star Atlas', 'pages': 48, 'ages': [8, 9, 10]}
```

Look at `pages`: first 4, then 48. A half number is a valid number. Use partial data only for display. Save it or act on it only after the good end and full validation.

## Pitfalls and interview traps

> [!TRAP]
> **Treating the end of the loop as success.** A cut connection can end the loop without an exception. Save an answer as complete only after the provider's good end event, and give your app its own `done` event.

> [!TRAP]
> **Retrying after the first piece.** The second answer has other words, so the user sees a text that changes or repeats. Retry freely before the first piece. After it, show what you have with a "Try again" button.

> [!TRAP]
> **Holding a database session during the stream.** A stream can stay open for a minute. With a pool of 15 connections, 15 readers block the whole API. Load, close the session, stream, then open a new one to save.

> [!TRAP]
> **Redrawing the full message for every piece.** At 50 pieces per second, parsing Markdown each time makes a phone hot and the scrolling rough. Collect pieces and update the screen about 10 to 20 times per second.

## Interview questions

### Q1. Why do we stream answers from a language model?

Because the wait feels much shorter. A model writes token by token, so a long answer can take ten seconds, but the first words are often ready in less than one.

The total time and the price stay the same. People can also stop early when they see that the answer goes in the wrong direction, which does save money.

I don't stream when a program reads the result, or when the full answer must be checked before anyone sees it.

### Q2. Which transport do you choose between your backend and the app?

SSE over a normal POST, in most cases. The data flows in one direction, from server to app. It is plain HTTP, so authentication, load balancers and logs work as usual, and a new question is simply a new request.

WebSockets make sense when both sides talk at any time, such as live voice or a chat between several people. They need more work: reconnects, heartbeats, and routing when there are many servers.

I define my own small set of events, `delta`, `done` and `failed`, and don't forward the provider's. Then an old app version still works after I change the model or the provider.

### Q3. How does the app know that the answer is complete?

By an explicit event. My server sends exactly one `done` or `failed` at the end. If the app sees neither, the connection was lost.

The status code can't help, because 200 is sent before the first word. The end of the stream can't either: a proxy that restarts can close it cleanly.

On the server I follow the same rule with the provider. For OpenAI I wait for `response.completed`. An `error`, `response.failed` or `response.incomplete` event is not a success, and the raw stream doesn't raise an exception for them. For Claude, I check that the final message has a stop reason.

### Q4. The user closes the app in the middle of an answer. What happens?

The socket closes. The server notices, and FastAPI cancels the streaming generator. My code leaves its `async with` block, which closes the connection to the provider, and the provider stops generating. In the `finally` block I save the partial text with the status "stopped".

Two things often break this. Code that reads the provider in a separate task is not cancelled together with the request. And a save in a cancelled request is cancelled as well, unless I shield it.

I test it with a real server and a client that leaves early. If the product should finish the answer in the background, I move the generation to a job, so that it doesn't depend on the connection.

### Q5. What is wrong with this endpoint?

```python
@app.post("/answers")
async def answer(q: Question, session: SessionDep):
    chat = await load_chat(session, q.chat_id)

    async def body():
        text = ""
        async for piece in model(chat, q.text):
            text += piece
            yield f"data: {piece}\n\n"
        await save(session, chat, text)

    return StreamingResponse(body(), media_type="text/event-stream")
```

Pieces are sent raw. If a piece contains a line break, the SSE message is broken and text disappears. Each piece should be JSON.

There is no end event, so the app can't tell a full answer from a cut one. If the model fails in the middle, the stream just stops. The text is saved only when everything goes well, so stopped answers are lost.

The session may stay open during the whole stream and block a connection. And I miss the check that this chat belongs to this user.

### Q6. It streams on your laptop, but in production the text arrives all at once. Why?

Something between the server and the phone collects the response. First suspect is Nginx with `proxy_buffering` on. Others are gzip, which waits for enough data to compress, a CDN, a load balancer, or a middleware in my app that reads the full body.

I find it by testing one layer at a time with `curl -N`: first the app's own port on the server, then through Nginx, then the public address. The layer where the pieces turn into a block is the guilty one.

Then I turn buffering off for this route only, and add the check to the release test: the first event must arrive clearly before the last one.

### Q7. How do you handle an error in the middle of the stream?

I can't change the status code any more, so the error is an event with a stable code, such as `model_error`. The message of the exception goes to my log, not to the user.

The app keeps the text, marks it as incomplete and offers "Try again". I don't restart automatically, because the new answer would differ from the half that the user has just read.

Before the first piece it is different: nothing is visible yet, so I retry quietly or use a second model. That is why I wait for the first piece before I decide that a call has started well.

### Q8. Can you stream structured output?

Yes. A parser that accepts incomplete JSON gives me the fields that exist so far. It is good for a form that fills itself, or cards that appear one by one.

But partial data is for the eyes only. A number can be 4 before it becomes 48. I save or act only after the end event and full validation.

Often a simpler design is better: stream a line per item (JSON Lines), so each finished line is complete and can be validated alone.

### Q9. You must check answers for forbidden content. How does that work with streaming?

It is a real conflict: what has been shown can't be taken back. I choose by risk.

For low risk, I stream directly and run the check on the growing text. If it fails, I stop and replace the message. The user may have seen a sentence.

For medium risk, I hold back a small buffer, for example one sentence, check it and then release it. The start is a bit later, and the text comes in steps.

For high risk, such as medical dosing, I don't stream. I show progress states ("Searching", "Checking the answer") and then the approved text. The Guardrails and Moderation topic covers the checks.

### Q10. What do you measure for a streaming feature?

Time to first **visible** piece, measured in the app and not only on the server, because the phone network and proxies are part of it. Then total time and tokens per second. I look at p50 and p95, split by model and feature.

Next are the end states: the share of complete, cut, failed and stopped answers. If "stopped" goes up, the answers may be too long or too slow. If streams end without any end event, I look at proxies and timeouts.

A longer time to first token after a release usually means a longer prompt, more thinking, or a step before the model that got slower, such as search.

### Q11. How many open streams can your server hold, and what is the limit?

An open stream mostly waits, so an async server holds thousands with little CPU. The limits are elsewhere: the provider's rate limits, open file limits, memory per stream, and any database connection that I hold by mistake.

I calculate with arrival rate times duration. With 5 new answers per second and 12 seconds each, 60 streams are open. That is little for the server but maybe too much for the token limit at the provider.

Deploys need care as well. A restart cuts every open stream. I stop accepting new ones, give the running ones 30 to 60 seconds, and the app offers a retry for the rest.

> [!SENIOR]
> Say the formula out loud: open streams = arrivals per second x average seconds. Then ask which limit is hit first. In most AI products, it is the provider's tokens per minute, not your CPU.

### Q12. Product wants answers to survive when the phone goes into the background. What changes?

The generation can't belong to the HTTP request any more. The POST creates an answer row and a job, and returns an id. A worker runs the model and writes the pieces into Redis or Postgres with a sequence number.

The app opens a stream for that id and sends the last number it has. After coming back, it reconnects and gets the rest, or loads the finished text. If it took long, a push notification tells the user.

The costs are real: a worker, storage for pieces and more states. Also, closing the app no longer stops the spending, so I need a stop endpoint and a time limit. For answers under 10 seconds, I'd first try the simple version and reload the saved text.

> [!SENIOR]
> Offer both designs with the number that decides: how often do users leave before the end, and how long is a typical answer? Building the resumable version for 1% of sessions is hard to defend.

## Problem solving

### Problem 1: Parse a stream from any chunks

The network cuts data wherever it likes: in the middle of a word, a line or even one letter. Write a parser that receives byte chunks and yields the JSON events. Don't use an SSE library.

#### Solution

```python
import codecs
import json
from collections.abc import Iterable, Iterator


def events(chunks: Iterable[bytes]) -> Iterator[dict]:
    decoder = codecs.getincrementaldecoder("utf-8")()
    buffer = ""
    data: list[str] = []
    for chunk in chunks:
        buffer += decoder.decode(chunk)  # keeps half a letter for later
        *lines, buffer = buffer.split("\n")  # the last part may be incomplete
        for line in lines:
            line = line.rstrip("\r")
            if line.startswith("data:"):
                data.append(line[5:].removeprefix(" "))
            elif line == "" and data:  # an empty line ends the event
                yield json.loads("\n".join(data))
                data.clear()


wire = ': ping\n\ndata: {"text": "Café"}\n\ndata: {"text": " open"}\n\n'.encode()
one_byte_each = [wire[i : i + 1] for i in range(len(wire))]
print(list(events(one_byte_each)))  # -> [{'text': 'Café'}, {'text': ' open'}]
print(list(events([wire])) == list(events(one_byte_each)))  # -> True
```

Points to say out loud:

- The test with one byte per chunk is the hardest case, and it costs nothing to write.
- `é` is two bytes. Decoding each chunk alone would fail exactly here.
- Data left in the buffer at the end is an incomplete event. Drop it: the connection was cut.

## Recap

- Streaming shortens the wait for the first words. Total time and price stay the same.
- There are two streams: provider to backend, and backend to app. Translate the events in between.
- The end of the loop is not success. Wait for the provider's good end event.
- Send your app `delta`, then exactly one `done` or `failed`. Neither means a lost connection.
- When the user leaves, the cancel must reach the provider. Test it with a real server.
- Save in `finally`, protected from the cancel, with a status: complete, cut, failed or stopped.
- Retry only before the first piece.
- Turn off proxy buffering for the route, and send a comment during long silence.
- Partial JSON is for display only.
