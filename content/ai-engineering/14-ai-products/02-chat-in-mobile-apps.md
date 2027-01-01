---
title: Chat in Mobile Apps
summary: "Build an AI chat that survives a locked phone: answers written by a worker, events with ids that the app can resume, optimistic messages, Markdown while it streams, a local cache, push and limits, with FastAPI, Flutter and SwiftUI code."
level: advanced
tags: [ai, chat, mobile, flutter, swiftui, streaming, fastapi]
checked: 2026-12-23
---

## Overview

A delivery company has an app for its drivers. A driver asks the assistant: "The customer isn't here and the parcel needs a signature. What now?" The answer begins to appear. Then a customer calls. The app goes to the background, and the phone closes the connection. One minute later the driver comes back.

What should be on the screen? The full answer, of course. In many apps there is half a sentence, a spinner that never ends, or the question appears twice.

A chat screen looks easy: a list, a text field, some bubbles. The hard part is that **three things have different lives**:

- the **screen**, which can disappear at any moment,
- the **connection**, which breaks in every tunnel,
- the **answer**, which needs 5 to 60 seconds and costs money.

If you connect them, the answer dies together with the connection. This topic separates them. It is a likely interview question for people with a mobile background, because you know both sides.

The Streaming Responses topic teaches the simple version, where one request carries one answer. Here we build the version that can be resumed.

## How it works under the hood

### Two designs

| | Answer lives in the request | Answer lives in a worker |
| --- | --- | --- |
| Phone goes to background | Answer is cut | Answer is finished |
| Second device | Sees nothing | Can follow the same answer |
| Server deploy | Cuts open answers | Job can be taken over |
| Parts to build | API | API, worker, event store |
| User leaves | Cost stops | Cost goes on, needs a limit |

Choose the first one for short answers, or for a first release. Choose the second when answers take more than about 10 seconds, when users often switch apps, or when an answer is expensive. Measure how often users leave before the end. That number decides.

### The path of one message

```mermaid
sequenceDiagram
  participant App
  participant API
  participant W as Worker
  participant R as Redis
  App->>API: POST message with its own id
  API-->>App: 202 and the answer id
  App->>API: GET events after 0
  W->>R: event 1, event 2
  R-->>App: events through the API
  Note over App: phone locked, connection lost
  W->>R: events 3 to 9, done
  App->>API: GET events after 2
  R-->>App: events 3 to 9, done
```

There are four ideas in this picture:

1. **Sending and reading are two requests.** The POST only stores the question and starts the work.
2. **Each event has an id that grows.** The app remembers the last one it has used.
3. **The worker writes events to a store**, here a Redis Stream. It doesn't know who is listening.
4. **The finished text goes to Postgres.** Redis is only for the time while the answer is being written.

### What the phone does to your connection

- **iOS** suspends an app a short time after it leaves the screen. Open sockets are then lost.
- **Android** gives more freedom, but battery saving cuts connections as well.
- Moving from Wi-Fi to mobile data changes the IP address, and the connection is gone.

So don't fight for the connection. Close it when the app is hidden, and continue when it is visible again.

> [!NOTE]
> **Coming from mobile or backend:** you know this from downloads. A download task belongs to the system, not to the view controller, and it can continue at byte 5,000. Here the worker is the download task, and the event id is the byte position.

### Optimistic messages

The user's message appears at once, before the server has it. For that, the app creates the message id itself, a random UUID. This id does two jobs:

- The list has a stable key, so the bubble doesn't jump when the server answers.
- If the app sends the same message again after a timeout, the server sees the known id and doesn't start a second answer.

| Message state | Screen |
| --- | --- |
| Sending | Bubble slightly pale |
| Sent | Normal |
| Failed | Red mark, "Tap to try again", text is kept |

The answer isn't optimistic. You can't guess it. Show an honest waiting state.

### Markdown that isn't finished

Models like to write Markdown: lists, bold words, tables, code. While it streams, the text is broken most of the time. `**Call the cus` has an opening mark and no closing one, so the screen shows two stars, and a moment later everything jumps.

Four rules:

- **Update 10 to 20 times per second**, not for each piece.
- **Close open marks** before you render an unfinished text. Problem 1 shows how.
- **Don't load images** from the answer. An image address can carry private data to a foreign server, and a chat view loads it without a tap. The Prompt Injection topic explains this attack.
- **Links open only after a tap**, and the user can see the domain.

Often the better cure is the prompt: "Short paragraphs and simple lists. No tables, no headings."

### The local cache

A driver without a signal should still read yesterday's answers. Store chats in a local database (Drift or sqflite in Flutter, SwiftData or GRDB on iOS):

- **The server is the truth.** The cache is a copy that may be deleted at any time.
- Show the cache first, then ask the server for everything changed since the last sync.
- Unsent messages also live here, so they survive a restart.
- Delete the cache on logout. Chats are often the most private data in the app.

### Long work and push

If an answer needs minutes, say so: "I'm checking 40 deliveries. I'll let you know." When it's done, the server sends a push with the chat id and a neutral sentence. The answer itself never goes into the push, because it can appear on a locked screen. A push can also get lost, so the app asks for open answers on each start.

### Login and limits

- Check on **every** route that the chat belongs to the user, also on the events route. A random id is not a permission.
- An access token can expire during a long answer. Check it when the connection opens. For a reconnect, the app refreshes the token first.
- Limit the length of a message, the requests per minute, the open answers (one is usual) and the cost per day.
- Without accounts, also check that requests come from your real app: App Attest on iOS, Play Integrity on Android. It isn't perfect, but it stops simple scripts.

## Code examples

### Tables and the two ids

```python
import os
import uuid

from sqlalchemy import ForeignKey, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

engine = create_async_engine(os.environ["DATABASE_URL"])
Db = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class Chat(Base):
    __tablename__ = "chats"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    user_id: Mapped[int]


class Message(Base):
    __tablename__ = "messages"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    chat_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("chats.id"))
    role: Mapped[str]
    text: Mapped[str] = mapped_column(server_default="")
    status: Mapped[str]  # writing, complete, stopped, failed
```

The app makes the id of the question. The server **derives** the id of the answer from it, so the same question always leads to the same answer id:

```python
def answer_id_for(question_id: uuid.UUID) -> uuid.UUID:
    return uuid.uuid5(question_id, "answer")


async def add_question(chat_id: uuid.UUID, question_id: uuid.UUID, text: str) -> bool:
    """True if this is new, False if the app sent it again."""
    question = dict(id=question_id, chat_id=chat_id, role="user",
                    text=text, status="complete")
    async with Db.begin() as db:
        new = await db.scalar(insert(Message).values(question)
                              .on_conflict_do_nothing().returning(Message.id))
        if new:
            db.add(Message(id=answer_id_for(question_id), chat_id=chat_id,
                           role="assistant", status="writing"))
    return new is not None
```

### The worker writes, and doesn't care who reads

```python
import asyncio
import logging
from collections.abc import AsyncIterator

import redis.asyncio as redis

log = logging.getLogger("chat")
# longer than the 10 s blocking read below: the default is only 5 s
cache = redis.from_url(os.environ["REDIS_URL"], decode_responses=True,
                       socket_timeout=15)


async def write_answer(answer_id: uuid.UUID, pieces: AsyncIterator[str]) -> None:
    key, text, status = f"answer:{answer_id}", "", "failed"
    try:
        async with asyncio.timeout(120):  # nobody watches, so we need a limit
            async for piece in pieces:
                text += piece
                await cache.xadd(key, {"type": "delta", "text": piece})
                if await cache.exists(f"stop:{answer_id}"):
                    status = "stopped"
                    break
            else:
                status = "complete"
    except Exception:
        log.exception("answer %s failed", answer_id)
    async with Db.begin() as db:
        await db.execute(update(Message).where(Message.id == answer_id)
                         .values(text=text, status=status))
    await cache.xadd(key, {"type": "done", "status": status})
    await cache.expire(key, 3600)
```

`done` comes **after** the save in Postgres. So when the app sees `done`, a reload shows the same text.

Real code collects pieces for about 50 ms before it writes one event. The row with the status `writing` is also the job: the Background Jobs and Batch Processing topic shows how a worker claims it. If a worker dies and another one starts again, the text is a new one, so it must first send an event that tells the app to clear the bubble.

### The routes

The owner check is a dependency. It must run **before** the stream starts, because a `404` inside the generator would come too late: status 200 is already sent.

```python
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from pydantic import BaseModel, Field

app = FastAPI()


def current_user(x_user: Annotated[int, Header()]) -> int:
    return x_user  # stands for your real token check


User = Annotated[int, Depends(current_user)]


async def own_answer(answer_id: uuid.UUID, user: User) -> Message:
    async with Db() as db:
        found = await db.scalar(select(Message).join(Chat).where(
            Message.id == answer_id, Chat.user_id == user))
    if found is None:
        raise HTTPException(404)
    return found  # the session is closed before the stream starts


class NewMessage(BaseModel):
    id: uuid.UUID
    text: str = Field(min_length=1, max_length=4000)
```

```python
from fastapi.sse import EventSourceResponse, ServerSentEvent


@app.post("/chats/{chat_id}/messages", status_code=202)
async def send(chat_id: uuid.UUID, new: NewMessage, user: User):
    async with Db() as db:
        if not await db.scalar(select(Chat.id).where(
                Chat.id == chat_id, Chat.user_id == user)):
            raise HTTPException(404)
    await add_question(chat_id, new.id, new.text)
    return {"answer_id": answer_id_for(new.id)}


@app.post("/answers/{answer_id}/stop", status_code=204)
async def stop(answer: Annotated[Message, Depends(own_answer)]):
    await cache.set(f"stop:{answer.id}", 1, ex=600)


@app.get("/answers/{answer_id}/events", response_class=EventSourceResponse)
async def events(answer: Annotated[Message, Depends(own_answer)],
                 after: Annotated[str, Query(pattern=r"^\d+(-\d+)?$")] = "0"):
    key = f"answer:{answer.id}"
    wait = 10_000 if answer.status == "writing" else 1  # milliseconds
    while True:
        batch = await cache.xread({key: after}, block=wait)
        if not batch:  # silence: is the worker still writing?
            async with Db() as db:
                row = await db.get(Message, answer.id)
            if row.status != "writing":
                yield ServerSentEvent(data={"type": "reload"})
                return
            continue
        [(_, items)] = batch
        for after, event in items:
            yield ServerSentEvent(data={"id": after, **event})
            if event["type"] == "done":
                return
```

Every Redis Stream entry gets an id that grows. We use it as our event id. It travels inside the JSON, so each event is still one `data:` line, and the small parsers from the Streaming Responses topic work without a change.

If the events are gone, because the answer is older than an hour, the app gets `reload` and loads the message from Postgres.

### Try it: cut the connection and continue

```python
import json

import httpx


async def fake_model():
    for piece in ["Take a photo ", "of the door, ", "then choose ", "*Not at home*."]:
        yield piece


async def read(http, answer_id, after="0"):
    response = await http.get(f"/answers/{answer_id}/events", params={"after": after})
    lines = response.text.splitlines()
    return [json.loads(line[5:]) for line in lines if line.startswith("data:")]
```

```python
async def demo():
    async with engine.begin() as db:
        await db.run_sync(Base.metadata.create_all)
    chat, question = uuid.uuid4(), uuid.uuid4()
    async with Db.begin() as db:
        db.add(Chat(id=chat, user_id=7))
    http = httpx.AsyncClient(transport=httpx.ASGITransport(app),
                             headers={"x-user": "7"}, base_url="http://test")
    body = {"id": str(question), "text": "Customer isn't here. What now?"}
    first = await http.post(f"/chats/{chat}/messages", json=body)
    again = await http.post(f"/chats/{chat}/messages", json=body)
    print("same answer:", first.json() == again.json())

    answer_id = answer_id_for(question)
    await write_answer(answer_id, fake_model())
    everything = await read(http, answer_id)
    print("all events:", len(everything))
    for event in await read(http, answer_id, after=everything[1]["id"]):
        print(event["type"], event.get("text") or event["status"])
    stranger = await http.get(f"/answers/{answer_id}/events", headers={"x-user": "8"})
    print("stranger:", stranger.status_code)

    await cache.aclose()
    await engine.dispose()


asyncio.run(demo())
```

```text
same answer: True
all events: 5
delta then choose 
delta *Not at home*.
done complete
stranger: 404
```

The app was away for the last two pieces and gets exactly those. The repeated POST didn't create a second answer.

### Flutter: the controller

The mobile code is shortened. The Swift part was run with a fake API, the Dart parts were not compiled. `api.events` parses the lines as in the Streaming Responses topic.

```dart
class ChatController extends ChangeNotifier {
  ChatController(this.api, this.store, this.chatId) {
    _life = AppLifecycleListener(onHide: _pause, onResume: _resume);
  }
  final ChatApi api;
  final ChatStore store; // local database
  final String chatId;
  late final AppLifecycleListener _life;
  final messages = <ChatMessage>[]; // id, text, status, lastEvent
  StreamSubscription<ChatEvent>? _events;
  Timer? _paint;
  bool _closed = false;

  Future<void> send(String text) async {
    final mine = ChatMessage.mine(id: const Uuid().v4(), text: text);
    messages.add(mine); // optimistic
    await store.save(mine);
    notifyListeners();
    await submit(mine);
  }

  Future<void> submit(ChatMessage mine) async { // also used by "Try again"
    try {
      final answerId = await api.send(chatId, mine.id, mine.text);
      mine.status = 'sent';
      final answer = messages.putAnswer(answerId); // finds it or adds it
      _follow(answer);
    } on ApiException catch (e) {
      mine.note = e.userText; // for 429: "Try again in 40 seconds"
      mine.status = 'failed';
    }
    await store.save(mine);
    notifyListeners();
  }
```

"Try again" uses the **same** id. That is what makes a retry safe when the first request did arrive but its answer got lost.

```dart
  void _follow(ChatMessage answer) {
    if (_closed) return; // the user left while we were sending
    _events?.cancel();
    _events = api.events(answer.id, after: answer.lastEvent).listen((event) {
      switch (event) {
        case Delta(:final id, :final text):
          answer.text += text;
          answer.lastEvent = id; // always together with the text
          _paint ??= Timer(const Duration(milliseconds: 60), () {
            _paint = null;
            notifyListeners();
          });
        case Done(:final status):
          answer.status = status;
          store.save(answer);
          notifyListeners();
        case Reload():
          _load(answer.id); // GET the message and replace the text
      }
    }, onError: (_) => _retryLater(answer)); // 1, 2, 4 ... seconds
  }

  void _pause() => _events?.cancel(); // the worker goes on

  void _resume() {
    final open = messages.lastOrNull;
    if (open != null && open.status == 'writing') _follow(open);
  }

  @override
  void notifyListeners() {
    if (!_closed) super.notifyListeners();
  }

  @override
  void dispose() {
    _closed = true;
    _life.dispose();
    _events?.cancel();
    _paint?.cancel();
    super.dispose();
  }
}
```

Look at the timer. Events may arrive 50 times per second, but the screen is told at most about 16 times. Give each bubble its own key, so finished ones aren't rebuilt.

### SwiftUI: the same idea

```swift
@MainActor @Observable
final class ChatModel {
    var messages: [ChatMessage] = []
    private var reading: Task<Void, Never>?
    private let api: ChatAPI

    init(api: ChatAPI) { self.api = api }

    func follow(_ answerID: UUID) {
        reading?.cancel()
        reading = Task {
            guard let i = messages.firstIndex(where: { $0.id == answerID })
            else { return }
            let last = messages[i].lastEvent
            do {
                for try await event in api.events(answerID, after: last) {
                    switch event {
                    case let .delta(id, text):
                        messages[i].text += text
                        messages[i].lastEvent = id
                    case let .done(status):
                        messages[i].status = status
                    case .reload:
                        messages[i] = try await api.message(answerID)
                    }
                }
            } catch { /* try again later if status is still .writing */ }
        }
    }
    func pause() { reading?.cancel() }
}
```

The view watches `scenePhase`: `.background` calls `pause()`, and `.active` calls `follow` for the open answer. The index is safe only while messages are added at the end. Otherwise, look the message up by id for each event.

## Pitfalls and interview traps

> [!TRAP]
> **Saving the text and the event id at different moments.** If the text is stored and the id isn't, a resume repeats the last words. Change both together, in memory and in the database.

> [!TRAP]
> **A new message id for each retry.** The first request arrived, only the response was lost. With a new id, the server sees a second question, and the user gets two answers and pays twice.

> [!TRAP]
> **A worker without a time limit.** In the simple design, the user's leaving stops the cost. Here nobody stops it. Set a maximum time, a maximum output and a limit of open answers per user.

> [!TRAP]
> **Sending the whole history from the app.** Then a changed app can write its own "assistant said" messages, or skip your limits. The app sends one message and an id. The server loads the history.

> [!TRAP]
> **Trusting that the push arrives.** It may be switched off, delayed or lost. Push is a hint. The state comes from the API each time the app opens.

## Interview questions

### Q1. Describe the architecture of an AI chat in a mobile app.

The app sends a message with an id that it created itself. My backend checks the user, stores the question, creates an empty answer and returns its id. A worker loads the history, calls the model and writes small events into Redis. At the end it saves the full text in Postgres.

The app reads the events over SSE. Each event has an id, so after a lost connection the app continues at the right place.

The key, the prompt, the limits and the choice of the model stay on the server. If I change the provider, no app update is needed.

### Q2. Why not call the model provider directly from the app?

The key would be in the app, and anybody can take it out of the app package. Then strangers use it on my bill.

Also, I can't enforce limits in the app, because the user controls the device. I can't change the prompt or the model without a store release. And I have no logs, no checks and no safe way to use company data.

Some providers offer short-lived tokens for clients, mainly for live voice, where an extra hop costs time. Even then my server creates the token, after it has checked the user.

### Q3. What happens when the app goes to the background in the middle of an answer?

The system suspends the app soon, and the connection dies. I treat this as normal. When the app is hidden, I close the stream myself. The worker continues, because it doesn't depend on the connection.

When the app comes back, it looks for answers with the status "writing" and opens the stream with the last event id. It gets the missing events, or a signal to load the finished message.

If the work takes minutes, a push tells the user when it's done. For short answers a push would only annoy.

### Q4. What is optimistic UI, and where do you use it in a chat?

Showing the result of an action before the server has confirmed it. In a chat, the user's own message appears at once and is confirmed a moment later.

It's safe because the content is known, and failure is easy to show: a red mark and "Tap to try again". The client creates the id, so a retry can't produce a duplicate.

I don't use it for actions of the assistant. "Your delivery was moved" must not appear before the server has really moved it. An early success message there is simply a false statement.

### Q5. How does resuming a stream work?

Each event gets an id that grows. The client stores the last id together with the text. On reconnect it sends that id, and the server returns everything after it, then the live events.

The SSE standard has this idea built in, with the `Last-Event-ID` header. I use a query parameter, because my client is no browser and it's easy to test.

The server needs a place where events survive for a while. A Redis Stream fits well: the entry ids grow, and a blocking read starts "after id X". After an hour the events are deleted, and the client loads the full text from Postgres.

### Q6. What is wrong with this code?

```dart
Future<void> send(String text) async {
  final res = await http.post(url, body: {'text': text, 'history': jsonEncode(all)});
  setState(() {
    all.add(Message('user', text));
    all.add(Message('assistant', res.body));
  });
}
```

The user's message appears only after the full answer is there, so the screen looks frozen for ten seconds. If the request fails, the text is lost.

There is no message id, so a retry after a timeout creates a second answer. The status code isn't checked, so an error page becomes an assistant message. If the user leaves the screen, `setState` runs on a disposed widget.

And the app sends the history. That trusts the client, grows with every message, and lets a modified app invent earlier answers.

### Q7. How do you render Markdown while it streams?

I collect pieces and update the screen about 15 times per second. Only the last bubble is parsed again. The finished ones stay as they are.

The unfinished text often has an open code block or bold mark, so I close it for display only. The stored text isn't changed.

For safety, I switch off images and raw HTML, and links open only after a tap with the domain visible. An answer could contain a prepared address that carries private data away.

I also reduce the problem at the source: the prompt asks for short paragraphs and simple lists, because wide tables don't work on a phone.

### Q8. What do you store on the device?

The messages, their status, the last event id and the unsent ones. Then the chat opens at once, also without a network, and a message written in a tunnel isn't lost.

The server stays the truth. The app syncs everything that changed since the last time, and it can delete and rebuild the cache whenever the format changes.

Chats can be very private. So I use the protected storage of the platform, exclude the database from backups when the client needs that, delete it on logout, and never write message texts into crash reports or analytics.

### Q9. How do you limit usage per user?

On the server, in three ways: requests per minute, one open answer at a time, and a cost budget per day. The budget is the one that protects the bill, because one message with a long history can cost as much as 50 short ones.

The checks run before the worker starts. The response is `429` with the time until the next try, and the app shows it as a clear sentence.

For chats without a login I also use App Attest or Play Integrity, and a low limit per device.

### Q10. (Senior) 3,000 drivers have the chat open at the same time. What breaks in your design?

First I check what "open" means. Only drivers who are waiting for an answer hold a stream. If answers take 12 seconds and 20 start per second, that's about 240 streams.

In my simple version, each stream holds one Redis connection in a blocking read. That's the first limit I'd hit. The fix is one reader per server process, which passes events to the local streams. A short polling loop on Redis is another option.

Next comes the provider's token limit. The worker queue protects it: answers wait a moment instead of failing, and the app shows "You're next". Postgres gets only one write per answer, so it isn't the problem.

### Q11. (Senior) Your team has three weeks. Resumable streams, or something simpler?

I'd look for the number first: how often do users leave before the end? If there is no data, I ask how long answers will be.

For answers under about ten seconds, I'd ship the simple design: the request carries the answer, and the server saves what it has. With one change: when the client disappears, the server finishes the answer, up to a time limit, and saves it. The app loads it when it comes back. That gives most of the benefit without Redis streams and event ids.

I'd choose the message id from the app and the status field on day one, because adding those later needs a migration and an app update. The rest can come when the numbers ask for it.

### Q12. (Senior) After a release, users see some answers twice. How do you find the cause?

I ask which kind of "twice". The same text repeated inside one bubble points to resume: the text was kept, but the last event id wasn't, so the client reads events again. Two bubbles with different texts point to two answers for one question.

For the second kind I check the database: two answers with near times and two different question ids mean that the app creates a new id on each retry. I'd look at the release diff for exactly that, and at networks with timeouts, because there it happens most.

The quick fix is on the server, since an app update takes days: for the same text in the same chat within a minute or two, return the id of the first answer. Then comes the real fix in the app, with a test that loses the response on purpose.

> [!SENIOR]
> In this topic you have an advantage over most backend engineers: say what the phone really does. Suspension, network change, killed app, expired token, push that never comes. Then show which part of the server design answers each one.

## Problem solving

### Problem 1: Close open marks

While text streams in, `**Call the cus` shows raw stars. Write a function that closes open bold marks and code blocks for display. The stored text must not change.

#### Solution

```python
FENCE = "`" * 3


def for_display(text: str) -> str:
    lines = text.split("\n")
    open_code = sum(line.lstrip().startswith(FENCE) for line in lines) % 2 == 1
    if open_code:
        return text + "\n" + FENCE
    outside = text.split(FENCE)[-1]  # the part after the last code block
    if text.endswith("*") and not text.endswith("**"):
        return text[:-1] if outside.count("**") % 2 == 0 else text + "*"
    return text + "**" if outside.count("**") % 2 == 1 else text


for part in ["**Call the cus", "**Call** the cus", "Scan:\n```\nid 4",
             "Now *", "Hi **a*"]:
    print(repr(for_display(part)))
```

```text
'**Call the cus**'
'**Call** the cus'
'Scan:\n```\nid 4\n```'
'Now '
'Hi **a**'
```

The rules are simple on purpose. A single star at the end may be the first half of `**`, so it is hidden until the next piece comes. If a rare case looks wrong, it is wrong for 60 milliseconds. The finished message is rendered without this function.

Say in the interview: this is a pure function, so it moves into Dart or Swift with the same small tests, and it runs only for the one bubble that is growing.

## Recap

- Screen, connection and answer have different lives. Don't connect them.
- Sending is a POST with an id made by the app. Reading is a separate stream that can be resumed.
- Every event has a growing id. Store it together with the text.
- The worker needs its own limits, because nobody's leaving stops it.
- Check the owner on every route, before the stream starts.
- Close the stream when the app is hidden, and continue when it is visible.
- Optimistic for the user's message, never for the assistant's actions.
- Update the screen about 15 times per second, close open marks, load no images.
- Cache on the device, truth on the server, push only as a hint.
- For short answers, the simple design may be enough. Let a number decide.
