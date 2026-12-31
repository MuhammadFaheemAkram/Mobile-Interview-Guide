---
title: Real-Time and Push
summary: "Polling, long polling, SSE, WebSocket and push: when each one fits, how a phone connects without missing anything, and what happens when 20,000 phones come back at once."
level: senior
tags: [system-design, realtime, websocket, sse, push]
checked: 2026-12-23
---

## Overview

A café app says "We're making your coffee". The cup has been on the counter for twelve minutes, and the phone was online all the time. Nothing in the server log looks wrong:

```text
08:30:00.1  GET /orders/77     200, status "making"
08:30:00.3  order 77 is ready  0 phones watching
08:30:00.6  socket open        watching order 77
```

The app loaded the order first and connected second. The news fell between the two.

So how does a phone find out that the server knows something new? One idea makes this simple: **a live path carries speed, not truth.** The truth is in the database, and the phone gets it with a call that it can repeat. A socket, a stream and a push are only faster ways to hear "look again". Then each of them may break, and the only damage is a delay.

Candidates who miss this build a socket that must never fail. On a phone it fails many times a day: in a lift, at a change from Wi-Fi to mobile, and each time the user looks at another app.

## Choose with two questions

**Is anybody looking at the screen?** If not, only push reaches the phone. Both systems stop an app's own connections soon after it leaves the screen.

**How long may it take?** If a minute is fine, you don't need a connection at all.

| Way | Fits when | Price |
| --- | --- | --- |
| Polling: ask every N seconds | Changes are rare, or a minute is fine | Most answers are "nothing new" |
| Long polling: the server holds the request until there is news | Something in between blocks better ways | One open request per phone |
| SSE: one long response, server to phone | Prices, progress, status, text that is being written | One direction only |
| WebSocket: both ways, always open | Chat, a live map, editing together | Your own protocol for answers, errors and reconnects |
| Push through APNs or FCM | The app is closed | May be late, merged or never come |

Start at the top, and go down only for a reason you can say.

**Polling is better than its reputation.** A million open apps that ask every 60 seconds make about 17,000 small requests a second. If the answer is the same for everybody, a CDN can give most of them. Every 10 seconds makes 100,000, and now a connection is cheaper. Let the server steer it: each answer says "ask again in 30 seconds". At night or in trouble, it says 300.

**SSE is the forgotten one.** (Server-Sent Events.) It's normal HTTP, so your login, proxies and logs work as before. Each event can have an id, and after a break the phone sends the last one back. If the phone only listens, and sends its few actions as ordinary calls, SSE is enough. For a live match or an order status, I'd choose it before a WebSocket.

What the phones and servers do in detail is on the platform pages, for example [realtime in React Native](/react-native/networking-data/realtime-websockets-and-graphql) and [streaming in Python](/python/web-apis-and-fastapi/streaming-websockets-files-and-background-work).

## Connect first, then catch up

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Screen"] --> DB["Local database"]
    DB <--> SYNC["Sync"]
  end
  subgraph SRV["Server"]
    API["API"] --> PG["Postgres"]
    GW["Gateways"] <--> FAN["Fan-out"]
    PUSH["Push sender"] <--> FAN
    FAN --> PG
  end
  SYNC -->|1| API
  SYNC <-->|2| GW
  SYNC <-->|3| PUSH
```

1. **Catch up:** everything after my cursor. The only path that must work.
2. **Live:** events or hints while the screen is open.
3. **Push:** a wake-up when it isn't.

On the server, **gateways** hold the open connections, and **fan-out** finds which phones must hear about a change. All three arrows end in the same local database, through the same code. So the screen doesn't know which path was faster.

When the app opens, it does two things: connect, and catch up. The order decides if you lose data. Here is a small server that writes a message exactly between the two steps:

```typescript
class Server {
  log: string[] = [];
  private listener: ((newest: number) => void) | null = null;

  write(text: string) {
    this.log.push(text);
    this.listener?.(this.log.length); // only a hint: "I'm at 2 now"
  }
  connect(listener: (newest: number) => void) {
    this.listener = listener;
  }
  after(cursor: number) {
    return this.log.slice(cursor);
  }
}

function openApp(connectFirst: boolean) {
  const server = new Server();
  const shown: string[] = [];
  const catchUp = () => shown.push(...server.after(shown.length));
  const connect = () =>
    server.connect((newest) => newest > shown.length && catchUp());

  server.write("Lunch?");
  const steps = connectFirst ? [connect, catchUp] : [catchUp, connect];
  steps[0]();
  server.write("12:30"); // exactly between the two steps
  steps[1]();
  return shown.join(" | ");
}

console.log(openApp(false)); // -> Lunch?
console.log(openApp(true)); // -> Lunch? | 12:30
```

Catch up first, and "12:30" falls into the gap: too late for the answer, too early for the socket. Nothing on the screen shows it. Connect first, and the worst case is hearing about it twice.

Notice what the event holds: only the newest number. That is the simplest live path there is. The phone compares and asks. It costs one more round trip, which is fine for an order status. In a chat, send the content too, because people feel 200 milliseconds there. Then one more rule is needed. If the phone has seen up to 7 and event 9 arrives, it must not note "seen up to 9". It asks for everything after 7.

## A dead line looks like a quiet one

A phone in a tunnel sends no goodbye. The server believes for minutes that it's connected. The phone believes the same about the server. So both sides need a **heartbeat**, a tiny message on a timer.

| Who | Does what | Example |
| --- | --- | --- |
| Phone | Sends a ping. No answer in time means reconnect | Every 25 s, wait 10 s |
| Server | Closes a line that was silent for too long | After 60 s |
| Server | Puts the newest cursor into its answer | "pong, I'm at 1881" |

The interval has a reason. Networks and load balancers drop lines that are silent for 30 to 120 seconds, so 15 to 30 seconds keeps them open. The third row costs nothing, and closes a hole: if the last event was lost, no later event shows it. The heartbeat does.

Two more things that a long life brings:

- **The login gets old.** The token was checked when the line opened, an hour ago. The server must close the line when the session ends or the user is blocked. The phone gets a fresh token and connects again.
- **The server forgets.** After a reconnect it doesn't know which rides or chats the phone was watching. The phone keeps that list and sends it again.

## When the app isn't on the screen

Now only push is left. You hand a message to Apple (**APNs**) or Google (**FCM**), and they deliver it over the one connection that the system keeps for all apps. That is why it's cheap for the battery, and why the rules are theirs.

| Fact | iOS (APNs) | Android (FCM) |
| --- | --- | --- |
| Size | 4 KB | 4 KB |
| Phone is offline | Keeps only one per app, usually the newest | Keeps up to 100. Over that, drops all and tells the app |
| Wake the app quietly | Low priority. Apple advises at most two or three an hour | A data message. High priority must lead to a visible notification |
| User stopped the app | After a force quit, quiet pushes don't arrive | After a force stop, nothing arrives |

Read the second row again. A phone that was off for a weekend gets **one** of your 40 pushes on iOS. A design that counts on each push has just lost 39 facts.

So a push is a hint with three small things in it: an id, where to look, and a text that is good enough to show.

```json
{
  "id": "evt_90812",
  "topic": "orders/o_77",
  "newest": 1843,
  "title": "Your order is on its way"
}
```

- **The id** removes doubles inside the app. The same event may arrive over the socket and as a push.
- **No private text.** It passes through somebody else's servers and can show on a locked screen. Send the id, and let the app fetch the rest. Or encrypt it, and decrypt it on the phone.
- **The address of the phone belongs to a person.** The app sends its push token at every start, because it can change. At sign-out, the server removes the link. If that call is lost, the next sign-in on this phone moves the token to the new person. Otherwise they read somebody else's news.
- **Dead tokens are deleted.** APNs answers `410`, FCM answers `404`. A list full of dead phones makes every campaign slow and every number wrong.

Should the server push when the socket is open? It can't be sure that anybody is looking. A common rule: send it live first. If the phone doesn't confirm in a few seconds, push. If both arrive, the id removes the double.

The details are on the push pages for [iOS](/ios/app-platform/push-notifications) and [Android](/android/android-fundamentals/notifications-and-push-messaging).

## When all phones come back at once

A gateway with 20,000 connections restarts. All its phones notice, and all of them reconnect. This is a **reconnect storm**, and you make one with every deploy.

```python
import random
from collections import Counter

random.seed(1)


def busiest_second(phones, spread):
    """All lose the line at once. Each waits a random time first."""
    arrivals = Counter(
        int(random.uniform(0, spread)) for _ in range(phones)
    )
    return max(arrivals.values())


def wait(attempt):
    """After a failed try: up to 2, 4, 8 ... seconds, never over 60."""
    return random.uniform(0, min(60, 2**attempt))


print(busiest_second(20_000, spread=1))   # -> 20000
print(busiest_second(20_000, spread=30))  # -> 745
```

A random wait of up to 30 seconds turns 20,000 logins in one second into 745 at most. But 30 seconds is long for a user who only walked out of a lift. The phone can tell the two cases apart:

- **My network changed.** I'm alone with this problem. Reconnect at once.
- **The server closed the line, or doesn't answer.** Probably everybody has this problem. Wait a random time first, and longer after each failure.

For a planned restart, the server does better. It closes the lines in small groups, and says "come back in 0 to 30 seconds".

The connection itself is the cheap part of a storm. What hurts is behind it: 20,000 token checks and 20,000 catch-up queries. So keep the catch-up query small and paged. If the cursor is already the newest, answer without touching the big tables.

> [!TIP]
> While the line is down, the app isn't broken. It shows local data, and actions go to the outbox. Say this in the round. The best protection against a storm is an app that nobody notices is reconnecting.

## In a design round

> "While the screen is open I use one connection, and it only makes things faster. The app connects first, then asks for everything after its cursor. Both sides send heartbeats, and the server's carries the newest cursor. When the app is closed, a push says 'look again', without private text. If the socket, the push, or both fail, the next open still gets everything. Phones wait a random time before they reconnect, so a deploy doesn't hit us like an attack."

Where it comes back:

- [Chat App](/system-design/app-and-server-cases/chat-app): socket, push and catch-up end in one door.
- [Ride-Hailing](/system-design/app-and-server-cases/ride-hailing): a live map while you look at it, a push when the driver arrives.
- [Live Prices](/system-design/more-cases/live-prices): only the newest value counts, so old events are thrown away.
- [Shared Editing](/system-design/more-cases/shared-editing): small edits travel both ways, many times a minute.

## Pitfalls and interview traps

> [!TRAP]
> **"We use WebSockets, so it's real-time."** That names a pipe. The interviewer waits for the rest: what happens to an event that was sent while the phone was in a tunnel? Without a number and a catch-up call, there is no answer.

> [!TRAP]
> **Keeping the socket open in the background.** The system stops the app and closes the line soon after the user leaves. Design for the closed app from the start: push, then catch up.

> [!TRAP]
> **Putting the data into the push.** "The push says that the order is paid, so the app shows paid." The push may be old, the second of three, or never come. It says which order to ask about. The server says what is true.

> [!TRAP]
> **Reconnecting in a tight loop.** The phone tries every second while the server is down. The user's battery goes empty, and the server gets a new crowd in each second in which it tries to start.

## Interview questions

### Q1. How do you choose between polling, SSE, a WebSocket and push?

I ask if anybody is looking, and how long it may take. If the app is closed, it's push, because nothing else reaches it. If it's open and a minute is fine, I poll, with an interval that the server can change.

If it must be faster, I ask who talks. When only the server talks, as in a live score, I take SSE, because it's plain HTTP. When both sides talk all the time, as in a chat or shared editing, I take a WebSocket. In every case there is also a normal call that brings the full state. I choose the live path for speed and that call for correctness, so I can change the first one later.

### Q2. The app has a socket and a catch-up call. In which order does it use them at start, and why?

Connect first, then catch up. If I catch up first, there is a small gap between the answer and the open socket. An event in that gap is in neither of them, and nothing tells me.

With the other order, the two overlap. An event may arrive over the socket and again in the catch-up answer. That is harmless, because each event has a number or an id, and the app ignores what it already has. If a live event arrives while the catch-up is still running, I let the catch-up finish and then look at the number again. Doing something twice is easy to handle. Missing something isn't.

### Q3. Why does a connection need a heartbeat, if TCP already notices broken lines?

TCP notices when it tries to send and gets no answer, and that can take minutes. If neither side sends, neither side notices at all. A phone that loses its network can't say goodbye.

So both sides send something small on a timer. The phone learns quickly that it must reconnect. The server can free the memory and stop showing the person as online. The timer also keeps the line open, because many networks drop quiet ones. I'd choose about 25 seconds. A shorter one wakes the radio more often and costs battery, and a longer one risks that somebody in between closes the line.

### Q4. Why can't you rely on push notifications to deliver data?

Because neither Apple nor Google promises delivery. If an iPhone is offline, only one push for the app is kept, usually the newest. Android keeps up to 100 and drops all of them when there are more. The user can switch notifications off, or stop the app by hand. Quiet pushes on iOS are limited to a few an hour.

So I treat it as a hint. It may tell the app where to look, and it may show a short text. The data comes from a call with a cursor. If the push never arrives, the next open of the app brings everything. The test is simple: switch push off and check that the app is still correct, only later.

### Q5. A gateway with 20,000 phones on it restarts during a deploy. How do you keep it harmless?

I spread the return. For a planned restart, the server closes connections in groups over a minute or two, and sends each phone a random time to wait. For a crash, the phones do it themselves: if the server closed the line, wait up to 30 seconds, and longer after each failure.

A phone that only changed its network may reconnect at once, because it's alone. Then I look behind the socket. Token checks and catch-up queries arrive in the same wave, so both must be cheap, and the common answer "nothing new" must be the cheapest. I'd run this as a test, because every deploy is one.

### Q6. How do you avoid showing the same news twice, once live and once as a push?

With one id for one event, whatever way it takes. The app remembers the ids it has handled, and does nothing the second time. If the app is closed, the system may show a push without asking it. So a repeated push carries the same collapse id (a tag on Android), and the second replaces the first.

On the server I wait a little before I push: if a connected phone confirms the event within a few seconds, no push is needed. That isn't exact, because a phone can look connected and be in a tunnel. So I'd rather send one too many than one too few. Several devices are the harder part. When I read the message on the laptop, the phone's notification should go away, so "read" is also an event that goes to all my devices.

### Q7. How many servers do you need to keep a million connections open?

I'd plan with 20,000 connections for each process, so about 50 processes. That is an assumption, and I'd measure it, because it depends on memory for each connection and on how much is sent.

More important than the number: connections are state. A phone is connected to one process, and a message for it can start anywhere. So something shared has to know who is where, or every process hears every message and passes on its own part. And I need spare room. If one of 50 fails, the other 49 must take its phones. I'd run them at about two thirds of what they can hold.

### Q8. When would you send the full data over the live path, and when only a hint?

A hint, such as "order 77 changed", is my default. It's small and holds nothing private. It can't be wrong, because the app then asks for the current state. If five changes come quickly, one question answers them all.

I send the full data when the extra round trip hurts. In a chat or on a live map, 200 milliseconds matter. Another reason is load: if a million people watch one match, a hint would make a million requests in the same second. So I send the score itself, and the app keeps the newest number it has seen. In both cases the catch-up call stays.

### Q9. How do you handle login on a connection that stays open for hours?

I check the token when the connection opens, and remember when it ends. A connection must not live longer than the right to have it. When the token runs out, the phone sends a new one over the open line. Or the server closes the line with a clear reason, and the phone comes back with a fresh token.

The other direction matters more. If somebody signs out on all devices, or is blocked, the server has to close open lines too. Many systems forget this: every normal call is refused, and the old socket still delivers messages. So "end this session" is an event that the gateways also hear.

### Q10. What does real-time cost the user, and how do you keep that low?

Battery and data. Each small message can wake the radio, and it stays awake for some seconds after it. So one message every two seconds means that it never sleeps.

I connect only while a screen needs it, not for the whole app. I collect events and send them in groups. A car on a map needs one position every few seconds, not ten a second. I drop what nobody will see: if five positions wait, only the last one counts. And I close the line when the app goes to the background, before the system does it. Then I compare battery use between app versions, because this is a bug that nobody reports as a bug.

### Q11. Which numbers tell you that the live path is healthy?

From the server I watch open connections, reconnects per minute, and the time from saving an event to sending it. A sudden step down in connections shows a broken gateway before users do.

The best number comes from the app: when it catches up, did it find something that the live path should have brought? If that share is small and steady, all is well. If it grows, events are being lost, and nobody would know, because the catch-up repairs it quietly. That is the danger of a good safety net. For push, I compare what was sent with what the app says it received, for each platform and each phone maker.

## Recap

- A live path carries speed. The truth comes from a call that can be repeated.
- Two questions: is anybody looking, and how long may it take?
- Polling, SSE, WebSocket, in this order. Go down only for a reason.
- A closed app hears only push, and a push is a hint without private text.
- Connect first, then catch up. Doubles are harmless, gaps aren't.
- A heartbeat finds dead lines, and carries the newest cursor.
- iOS keeps one push for an offline phone. Android drops all when there are more than 100.
- Send the push token at every start, remove it at sign-out, delete it when it's dead.
- If my network changed, reconnect at once. If the server went away, wait a random time.
- Watch how often a catch-up finds something that the live path has missed.
