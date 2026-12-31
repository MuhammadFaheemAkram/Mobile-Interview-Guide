---
title: Chat App
summary: "Messages that appear at once, survive a dead phone, and show in the same order for everybody. The app's outbox and the server's numbers are two halves of one promise."
level: senior
tags: [system-design, chat, realtime, sync, push]
question: "Design a chat app like WhatsApp: one-to-one and group chats, on several devices, and it has to work on a bad network."
joins:
  ios: system-design/design-chat-messaging-app
  android: system-design/design-chat-messaging-app
  flutter: system-design/design-chat-app
  react-native: system-design/design-chat-messaging-app
  python: system-design/design-a-chat-backend
checked: 2026-12-23
---

## Overview

> "Design a chat app like WhatsApp: one-to-one and group chats, on several devices, and it has to work on a bad network."

A chat app makes one promise with two halves. The **phone** promises: if you saw your message appear, it will be sent, even if the app dies now. The **server** promises: if I said "sent", the message is safe, it has its place, and every device will get it sooner or later.

Each half is useless alone. The interviewer wants to see you join them: the id that the phone makes, the number that the server gives back, and the one call that closes any gap.

Most candidates start with WebSockets. The socket is the least important part. It makes things fast, and nothing may depend on it.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| How big can a group be? | 500 people | One message can be copied to every device |
| Several devices per person? | Yes, up to 5 | Each device catches up by itself |
| Must it work offline? | Reading and writing | A local database and an outbox |
| Edit and delete? | Yes, for everyone | "New messages" isn't enough, we need "changes" |
| End-to-end encryption? | Later, don't block it | The server must not need to read the text |

**What it does:** send text and photos, show sent, delivered and read, work offline, notify when the app is closed.

**How well:** my own message appears at once. Others get it in under half a second when both are online. Nothing is lost after "sent", nothing shows twice, and everybody sees the same order.

**Out of scope:** calls, public channels, moving history to a new phone.

## Step 2: Estimates

| Number | How | What it decides |
| --- | --- | --- |
| 200 million messages a day | 5 million people x 40 | About 2,300 a second, 10,000 at the peak. Fine, if they are split by conversation id |
| 90,000 device copies a second | 40 sent and 150 received a day, on 2 devices, x 4 at the peak | Most writes are here. Small rows, split by device, written after the answer |
| 1 million open sockets | 20% of people at the peak | Connections are the real load: about 50 gateway processes with 20,000 each |
| 22 TB of text a year | 300 bytes a message | Too much for one database for long. Choose the split key now |
| 28 MB a year on one phone | 190 messages a day x 400 bytes | Text stays on the phone for ever. Only photos and videos need a clean-up |

The last line removes a whole feature from the app.

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `POST /conversations/{id}/messages` | Send. Can be repeated safely |
| `PATCH /conversations/{id}/messages/{message_id}` | Edit or delete for everyone, through the same outbox |
| `GET /sync?cursor=918272&limit=200` | Everything that this device missed |
| `GET /conversations/{id}/messages?before_seq=900` | Older history, from a position and not by page number |
| `POST /conversations/{id}/receipts` | "I have received up to 1884 and read up to 1881" |
| `WS /live` | The same events as `/sync`, but at once |

The phone sends, and the server answers:

```http
POST /v1/conversations/c_42/messages
Idempotency-Key: 0193f1c2-7a10-7c3e-9b1d-5f0c2a8e4411
{"kind": "text", "body": "Are you there?"}

201 Created
{"seq": 1881, "server_time": "2026-12-19T10:02:11Z"}
```

Photos go first and on their own: the phone uploads the file to storage, then sends a message that holds its id.

Three numbers carry the whole design. Learn who makes each one.

| Name | Made by | Answers the question |
| --- | --- | --- |
| Message id | The phone, at the tap | "Is this a retry of something I already have?" |
| `seq` | The server, per conversation | "Where does this message go on the screen?" |
| Cursor | The server, per device | "What has this device not seen yet?" |

The message id travels inside every event, so a phone can drop a message that it already has. An edit or a delete sends the whole message again with a higher version, and the phone keeps the highest. So a slow history page can't bring the old text back.

**Errors.** No answer, 408, 429 or 5xx: keep the message and try again with the same id. A 401: refresh the login once, then send again. Any other 4xx, such as "you are no longer in this group": stop, mark it as failed, and let the user decide.

**Too far behind.** The server keeps each device's log for 30 days. An older cursor gets `410`, and the phone [starts fresh](/system-design/building-blocks/sync): first a new cursor, then the list of chats and the newest messages. Its old copy goes, except what is still in the outbox. A new phone starts the same way.

**Change over time.** An old app will meet kinds of events that it doesn't know. It saves them as they came, moves its cursor past them, and shows "update the app to see this". It must never crash or stop there.

> [!NOTE]
> The four mobile pages of this guide use one cursor per device or per user. The Python page uses a change number per conversation and an inbox that lists them. Both work. The first makes the app simpler: one number to keep. The second makes the server cheaper: no log for every device. Say which one you pick, and why. Here it's the cursor.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Chat screen"] --> DB["Local database"]
    DB --> OUT["Outbox"]
    DB <--> SYNC["Sync"]
  end
  subgraph SRV["Server"]
    MSG["Message service"] --> FAN["Fan-out"]
    GW["Gateways"] <--> FAN
    PUSH["Push"] <--> FAN
    MSG --> PG["Messages and logs"]
    FAN --> PG
  end
  OUT -->|1| MSG
  SYNC <-->|2| GW
  SYNC <-->|3| PUSH
  SYNC -->|4| MSG
```

The numbered arrows are the contract:

1. **Send**, with the id that the phone made.
2. **Live events**, while the app is open.
3. **A wake-up**, when it isn't.
4. **Catch up**: everything after my cursor.

**Trace one message.** Ana taps Send. The app writes the message and an outbox row in one local transaction, and the bubble appears with a clock. The outbox sends it. The message service saves it, gives it `seq` 1881 and answers. The clock turns into one tick.

The same commit saves a small job: "tell the others about 1881". A fan-out worker takes it and writes an event into the log of every device in the chat, Ana's laptop too. If a device is connected, a gateway sends it the event. If it isn't, or if it doesn't confirm within a few seconds, a push goes out. Ben's app writes the message to his local database, and his screen redraws from there.

Three rules keep the picture honest:

- **The screen never waits for the network.** It shows the local database. Every network path only writes into it.
- **The answer to Ana depends on one database commit**, not on 500 deliveries. Fan-out happens after.
- **The fan-out job is in that commit.** Ben's phone only reads its own log. If the server died between "saved" and "told", Ben would never get the message, and no catch-up would find it. A worker may repeat a job, so an event that is already in a log isn't added again. The [Queues page](/system-design/building-blocks/queues) shows this pattern.

## Step 5: Deep dives

### The answer that got lost

Ana is in a lift. The server saved her message, but the answer never came back. Her phone can't tell this from "it never arrived". So it sends again.

This is safe only because both halves do their part. The phone uses **the same id** for every try, because the id was saved with the message at the tap. The server keeps that id with a unique constraint, and gives a repeat the first answer again.

```sql
CREATE TABLE messages (
  conversation_id bigint NOT NULL,
  seq             bigint NOT NULL,
  sender_id       bigint NOT NULL,
  client_id       uuid   NOT NULL, -- the id from the phone
  body            text,
  PRIMARY KEY (conversation_id, seq),
  UNIQUE (conversation_id, sender_id, client_id)
);
```

Giving out `seq` needs a lock on the conversation row: take the lock, look for the id, add one to the counter, insert, commit. Two people who write in the same chat wait for each other for a few milliseconds. Different chats never wait. The [Python page](/python/system-design/design-a-chat-backend) has the full code and a test with 40 requests at once.

The outbox has a rule of its own: **one message at a time in each chat**. Otherwise "Are you there?" times out, "Lunch?" goes through, and everybody sees them in the wrong order for ever. Different chats go side by side, so a stuck one doesn't stop the others.

### The message you don't know you missed

Sockets lose things. A phone changes from Wi-Fi to mobile, and an event falls in between. Nothing on the screen tells you.

So every event carries the device's cursor. The server gives these numbers out under a lock too, one row for each device, so they have no holes and appear in order. The rule on the phone is short: the next number is applied, an older one is dropped, and a jump means "ask the server".

```typescript
type Event = { cursor: number; text: string };

class Sync {
  cursor = 0;
  shown: string[] = [];
  private catchingUp: Promise<void> | null = null;
  private fetchAfter: (cursor: number) => Promise<Event[]>;

  constructor(fetchAfter: (cursor: number) => Promise<Event[]>) {
    this.fetchAfter = fetchAfter;
  }

  // Socket and catch-up both end here: one door for events.
  apply(event: Event) {
    if (event.cursor !== this.cursor + 1) return false;
    this.shown.push(event.text); // in the app: one transaction that
    this.cursor = event.cursor; //  saves the event and the cursor
    return true;
  }

  async onLive(event: Event) {
    if (this.apply(event) || event.cursor <= this.cursor) return;
    await this.catchUp(); // a jump: something is missing
    // Perhaps we joined a request that had asked too early. Once more.
    if (event.cursor > this.cursor) await this.catchUp();
  }

  // Several gaps at once share one request.
  catchUp() {
    return (this.catchingUp ??= this.run().finally(() => (this.catchingUp = null)));
  }

  private async run() {
    let page: Event[];
    while ((page = await this.fetchAfter(this.cursor)).length > 0) {
      page.forEach((event) => this.apply(event));
    }
  }
}
```

A small test. The server has five events, and the socket loses number 2 and repeats number 1:

```typescript
const log = ["Hi", "Are you there?", "Lunch?", "12:30", "Fine"].map(
  (text, index) => ({ cursor: index + 1, text }),
);
const sync = new Sync(async (after) => log.slice(after, after + 2));

await sync.onLive(log[0]);
await sync.onLive(log[0]); // sent twice
await sync.onLive(log[2]); // number 2 never came
console.log(sync.shown.join(" | "));
// -> Hi | Are you there? | Lunch? | 12:30 | Fine
```

One case is left: the lost event was the last one, so nothing shows the gap. Two things close it. The server's heartbeat carries the newest cursor, and the app always catches up when it opens or reconnects. The order matters there: connect first, then catch up, so nothing falls between the two.

### Read by everybody, without a million rows

A receipt for each message and each member means 500 rows for one message in a group of 500. That is more traffic than the chat itself.

People read from top to bottom. So one number per member is enough: "Ben has read up to 1881". It answers every question. Unread is the newest `seq` minus mine, without my own messages. The blue ticks appear when the lowest number of the others has reached my message. "Delivered" is a second number that works the same way: the highest message with no hole before it.

While Ben reads, his phone sends the highest number at most once a second, and the server keeps the larger one. So a late or repeated receipt changes nothing.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why nothing is lost |
| --- | --- | --- |
| The app is killed after Send | The clock, then a tick | The outbox row was saved with the message |
| The answer is lost | The clock stays longer | Same id, same answer |
| The server dies after the commit | Others get it later | The fan-out job was in the same commit |
| A gateway stops | Live events pause | Reconnect, then catch up from the cursor |
| A push never comes | No notification | The next open catches up |
| A phone was off for a month | The newest messages first | The server says "start fresh", and history loads on scroll |

**Protect the server from its own phones.** When a gateway restarts, 20,000 phones reconnect. They wait a random time first, and longer after each failure.

**Ship it** in this order: catch-up first, then the socket. The socket can then be switched off with a flag, and the app still works, only slower. **Watch** the time from tap to tick, and the share of catch-ups that found a gap. If that share grows, the live path is losing events.

**What I gave up.** One counter per conversation limits how fast a single chat can grow. That is fine for 500 people. For a public channel with a million readers I'd change my mind: no copies per device, and readers load the channel when they open it.

## What differs per platform

The contract is the same for everybody. What changes is what happens when the app isn't on the screen.

- **iOS:** the socket closes soon after the app leaves the screen. A push wakes a small extension with about 30 seconds and little memory, and it can save the message to a database that it shares with the app. It never moves the cursor, because an earlier push may be lost. The next catch-up brings the message again, and its id removes the double.
- **Android:** a high priority data message starts your own code, even while the phone sleeps, but it has to lead to a visible notification. If more than 100 messages are waiting for one device, all of them are dropped, and the app is told to catch up.
- **Flutter:** the push handler runs in a separate isolate on Android, so it opens the database itself. On iOS, text that has to be changed or decrypted before it shows needs a small extension in Swift.
- **React Native:** the iOS extension can't run JavaScript. On Android a handler in JavaScript is possible, but it starts the whole runtime for a push. So decrypting and saving a pushed message is best done in native code on both.

## What each level covers

### Mid-level

- **Requirements:** Asks how big groups can be and whether writing must work offline.
- **Contract:** Has a call to send, a call to load older messages, and a live connection.
- **Contract:** Loads history from a position, not by page number.
- **Contract:** Retries after no answer, a 429 or a 5xx, and stops on a clear refusal.
- **Drawing:** Puts a local database in the app and shows messages from it.
- **Drawing:** Separates saving a message from telling people about it.
- **Drawing:** Uses push when the app is closed.

### Senior

- **Estimates:** Finds that connections, storage and copies per device are the load, not saving a message.
- **Contract:** Lets the phone make the message id and send the same one on every retry.
- **Contract:** Lets the server number the messages of each conversation, and never sorts by a phone's clock.
- **Drawing:** Saves the message and its outbox row in one transaction, and sends one at a time per chat.
- **Drawing:** Saves the server's fan-out job in the same commit as the message.
- **Deep dives:** Shows how a phone notices a gap and closes it, also when no later event comes.
- **Deep dives:** Uses one "read up to" number per member, not one receipt per message.
- **Wrap-up:** Treats push and the socket as hints, so losing either one loses nothing.

### Staff

- **Requirements:** Names the size at which this design stops working, and what replaces it.
- **Estimates:** Chooses the key to split the database by before it is needed.
- **Contract:** Says what an app from last year does with an event it doesn't know.
- **Wrap-up:** Plans for all phones reconnecting at once.
- **Wrap-up:** Ships catch-up before the socket, with a switch and a number that tells when to use it.

## Pitfalls and interview traps

> [!TRAP]
> **"The WebSocket guarantees delivery."** It guarantees order while it is open, and nothing about what happens around it. Any answer that has no catch-up call loses messages, and the interviewer's next question will be about a tunnel.

> [!TRAP]
> **A new id for each try.** The phone sends, times out, makes a new id and sends again. Now the message shows twice for everybody, and the server had no way to know. The id is made once, at the tap, and saved.

> [!TRAP]
> **Sorting by time.** A message that waited an hour in an outbox would land an hour in the past, where nobody looks. Sort by `seq`. My own unsent messages go below everything, in the order I wrote them.

> [!TRAP]
> **Fan-out inside the send request.** Then one slow gateway makes sending slow for everybody.

## Interview questions

### Q1. Ana's phone sent a message but got no answer. What happens next, on both sides?

The phone keeps the message in its outbox and sends it again with the same id. It can't know whether the first try arrived, so it must not guess.

The server looks for that id in the conversation. If it's there, the first try worked, and the server returns the same `seq` as before. If not, it saves the message now. Either way there is exactly one message. This needs both halves: an id that is saved at the tap, and a unique constraint on the server.

### Q2. Why do you need three different numbers: a message id, a sequence number and a cursor?

They answer different questions. The message id is made by the phone and answers "is this a repeat?". The sequence number is given by the server per conversation and answers "where does it go on the screen?". The cursor is per device and answers "what has this device not seen?".

One number can't do all three. The phone can't make the order, because it doesn't know what others wrote. And the sequence number can't be the cursor, because edits, deletes and receipts are also changes, and they don't add a message.

### Q3. The socket is open and working. Why do you still need a catch-up call?

Because "open" is only what each side believes. A phone in a tunnel can look connected to the server for a minute. Events sent in that minute go nowhere.

Catch-up is one call: "everything after cursor 918,272". It runs when the app opens, after every reconnect, and whenever an event arrives with a number that is too high. Once this call exists, the socket can be as simple as possible, because losing an event is no longer a problem. It's only a delay.

### Q4. What does "sent" mean, and when may the app show one tick?

It means that the message is committed in the server's database, with its place in the conversation and the job to tell the others. Not that anybody received it.

The app shows the tick only after that answer. Before it, the message shows a clock, because a message that only exists on one phone can still be lost with the phone. Delivered and read are separate facts that arrive later. Mixing these up is how a user says "but it said sent".

### Q5. A group has 500 members. How do you show "read by" without killing the server?

With one number per member and conversation: the highest `seq` that this person has read. A message is read by everyone whose number has reached it.

The phone collects while the user scrolls and sends the highest number at most once a second. The server keeps the larger one, so repeats and late arrivals do no harm. In big groups I send the author a count, such as "read by 212", and load the names only when somebody opens the details.

### Q6. How would you add end-to-end encryption later without starting again?

I keep the server from needing the text from day one. It handles ids, order, cursors and sizes, and treats the body as bytes. Then encryption changes the body, not the design.

Three things do change. Search moves to the phone. Pushes can't hold readable text, so the phone decrypts it before showing it. And each device has its own keys, so a new device can't read old messages unless another device or an encrypted backup gives them. I'd tell the product team about that last one early, because users notice it.

### Q7. What changes when the group becomes a channel with a million readers?

Copying an event to every device stops making sense. One message would become millions of writes.

So I turn it around. The message is saved once, and only people who have the channel open are told "there is something new", at most once a second. Their apps load it from a cache. Nobody else gets anything until they open the channel. Read receipts become a count, and typing indicators go away. I'd make it a different kind of conversation in the contract, so the app knows which rules apply.

### Q8. A gateway with 20,000 connections restarts. What do you expect, and what have you prepared?

20,000 phones notice within seconds and want to connect again, check their login and catch up. If they all do it at once, the restart becomes an outage.

The phones wait a random time before the first try, and longer after each failure. The server can also send "come back in 40 seconds" before a planned restart. Catch-up is paged and cheap, and login checks are cached for a short time. I'd test this on purpose, because it happens at every deploy.

### Q9. How do you decide between a cursor per device and a change number per conversation?

I ask who should do the work. With a cursor per device, the server writes an entry for each device and the phone keeps one number. The app is simple, and it covers every kind of change. The cost is storage and writes on the server, which grow with the size of groups. And no copy may be lost, because the phone only reads its own log.

With a number per conversation, the server writes once. The phone first asks which conversations changed, then loads each one. That's better for large groups and for people who are away for weeks. For groups up to 500 I choose the cursor. I'd change my mind when large groups become normal.

### Q10. Which part of this would you build first, and why?

Sending over plain HTTP with the outbox, and the catch-up call. With only those two, the app is slow but correct: nothing is lost, nothing is doubled.

Then push, so people know that they should look. Then the socket, which makes it fast. If I built the socket first, the team would start to depend on it, and the missing catch-up would show up as bug reports about lost messages months later.

## Recap

- One promise, two halves: an outbox on the phone, and on the server one commit with the message, its number and the fan-out job.
- The phone makes the id at the tap and never changes it. The server returns the first answer for a repeat.
- The outbox sends one message at a time per chat. `seq` gives the order on the screen. The cursor says what a device has missed.
- The screen shows the local database. Socket, push and catch-up only write into it.
- A jump in the cursor means "ask". A heartbeat with the newest cursor finds a lost last event.
- Connect first, then catch up.
- Read receipts are one number per member.
- Push and the socket are hints. Losing either one costs time, never a message.
- Phones reconnect after a random wait.
- For a channel with a million readers: save once, let readers load.
