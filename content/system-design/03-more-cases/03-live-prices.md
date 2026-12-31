---
title: Live Prices
summary: "A watchlist whose prices change many times a second. The newest price is the only one that matters, so the server drops the rest on purpose. The user's order is the one thing that nobody may drop."
level: senior
tags: [system-design, realtime, websocket, backpressure, trading]
question: "Design a watchlist for stocks and crypto with live prices, where people can also place an order."
checked: 2026-12-23
---

## Overview

> "Design a watchlist for stocks and crypto with live prices, where people can also place an order."

In most live systems, losing data is the enemy. Here it's the plan. A price from half a second ago is worth nothing once a newer one exists. So the server may skip values, and a slow phone gets **fewer** prices, not **older** ones.

That freedom ends at one button. The order that the user places is money. It must arrive once, be answered, and never be mixed into the stream that drops things.

The interviewer wants to see both rules in one app, and the place where they touch. The price on the screen is not a promise about the price of the trade.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| How long is a watchlist? | Up to 100, about 10 on the screen | Subscribe to the visible rows only |
| How fresh must a price be? | Under a second while I look | A live connection, but not every change |
| Does anyone need every change? | No, not in this app | We may drop values. A charting product may not |
| Can people trade here? | Buy and sell, simple orders | A second path that never drops anything |
| What if we lose the exchange? | Never show an old price as live | Every price needs a "still true?" state |

**What it does:** shows a watchlist with live prices, places an order, shows what became of it.

**How well:** a first price within a second of opening. After that, at most half a second behind our server. An old price looks old within 5 seconds. An order is executed once or not at all, and the app always finds out which.

**Out of scope:** matching buyers and sellers, long price history, tax reports, price alerts (a server job that sends a push).

## Step 2: Estimates

| Number | How | What it decides |
| --- | --- | --- |
| 100,000 changes a second come in | 5,000 symbols x 20 at a busy moment | One service can hold the newest values in memory |
| 200 messages a second for one phone | 10 visible rows x 20 changes | Nobody can read that. Send 4 frames a second at most |
| 43 MB an hour, or 6.5 MB | 200 x 60 bytes a second, against 4 frames x 450 bytes | Merging saves 85% of the mobile data |
| 800,000 frames a second go out | 200,000 open apps x 4 | This is the real load: 40 gateways, 5,000 phones each |

The busiest minute for prices is also the busiest minute for people. When the market falls, everybody opens the app.

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `WS /prices` | The app says what it watches. The server sends frames |
| `POST /orders` | Buy or sell. Can be repeated safely |
| `GET /orders/{id}` | "What became of my order?" |
| `POST /orders/{id}/cancel` | Also for an id that the server never saw: it is refused if it comes later |
| `GET /order-events?after=77` | Everything about my orders that I missed |

On the price socket there are four small messages:

```text
app     {"op": "watch", "symbols": ["BTC-USD", "ACME"]}
server  {"prices": {"BTC-USD": {"seq": 90412, "price": "64210.55"},
                    "ACME":    {"seq": 311,   "price": "18.20"}}}
app     {"op": "ack"}
server  {"prices": {}}
```

- **`watch` is the full list**, not "add this, remove that". If one message is lost with an old connection, the next one repairs everything.
- **The first frame is the snapshot.** It has the newest price of each symbol. All later frames have the same shape, with only what changed.
- **`ack`** says "I have drawn this, send the next".
- **An empty frame every 2 seconds** says "nothing changed, and I'm still here". It needs no `ack`, and it's never sent while a price waits.

`seq` comes from the server, per symbol. It only grows, also when the feed restarts. The phone uses it for one question: is this newer than what I have? A jump from 311 to 340 is normal here. In a [chat](/system-design/app-and-server-cases/chat-app), a jump means a lost message. Here it means that the server did its job.

Prices travel as text, not as floating point numbers. A price in binary can turn 0.1 + 0.2 into 0.30000000000000004, and that is a bad look next to a Buy button.

**Errors.** Losing the socket is not an error, only a new `watch`. For an order, no answer, 408, 429 or 5xx means "unknown". The app asks about that order id, or repeats it with the same id. A clear refusal, such as "not enough money", is final, and a new attempt gets a new id.

**Change over time.** Frames are objects with names, so new fields such as `change_today` don't break an old app. A `market` state that it doesn't know is shown as "not live". That is the safe side.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    ROWS["Visible rows"] --> SOCK["Price store"]
    FORM["Order form"] --> OUT["Order sender"]
  end
  subgraph SRV["Server"]
    GW["Gateways"] --> LAST["Latest prices"]
    LAST --> FEED["Exchange feed"]
    ORD["Order service"] --> PG["Orders"]
  end
  SOCK <-->|1| GW
  OUT -->|2| ORD
  OUT <-->|3| ORD
```

1. **Prices.** The app sends what is visible. The server sends merged frames. Anything here may be dropped, except the newest.
2. **The order**, with an id that the phone made, over a normal request.
3. **News about my orders**, numbered, on a separate channel. Nothing here may be dropped, and `GET /order-events` closes any gap.

**Trace one price.** BTC changes 20 times in a second. The feed writes each change over the last one in memory. Each gateway hears about it once, and puts it in the box of every phone that watches BTC, again over the old value. Every 250 ms it sends each box and empties it. Of the 20 values, the phone sees four, and the last one is always among them.

**Trace one order.** Omar taps Buy. The app saves the order with a new id, then sends it. The order service reserves the money, saves the order with a job for the exchange in one commit, and answers "accepted". The job sends the same id, so a repeat there buys nothing twice. When the exchange fills it, event 78 tells the phone the real price.

## Step 5: Deep dives

### Keep the newest, drop the rest

The word for this is **conflation**: many updates of one thing become one. The mechanism is a small box per phone with at most one price per symbol. A new price replaces the old one. So a slow phone can never build up a queue.

```python
class Outbox:
    """One per connected phone. At most one price per symbol."""

    def __init__(self):
        self.watched, self.waiting, self.unread = set(), {}, 0

    def watch(self, symbols, latest):
        self.watched = set(symbols)
        # the snapshot is simply the first frame
        self.waiting = {s: latest[s] for s in symbols if s in latest}

    def on_price(self, symbol, seq, price):
        old_seq, _ = self.waiting.get(symbol, (0, None))
        if symbol in self.watched and seq > old_seq:
            self.waiting[symbol] = (seq, price)  # replaces, never queues

    def next_frame(self):  # called every 250 ms
        if self.unread >= 2 or not self.waiting:
            return None
        frame, self.waiting = self.waiting, {}
        self.unread += 1
        return frame

    def on_ack(self):
        self.unread -= 1
```

Now a phone that stops answering:

```python
latest = {"BTC": (100, "64200.00"), "ACME": (7, "18.20")}
phone = Outbox()
phone.watch(["BTC", "ACME"], latest)
print(phone.next_frame())
# -> {'BTC': (100, '64200.00'), 'ACME': (7, '18.20')}

for step in range(1, 81):  # 4 seconds, no ack comes back
    phone.on_price("BTC", 100 + step, f"{64200 + step}.00")
    if step % 5 == 0 and (frame := phone.next_frame()):
        print(frame)
# -> {'BTC': (105, '64205.00')}
print(len(phone.waiting))
# -> 1
phone.on_ack()
print(phone.next_frame())
# -> {'BTC': (180, '64280.00')}
```

The phone was stuck for four seconds and missed 74 prices. When it wakes, it reads the two frames on the way, and then the newest price. It never sees a film of the past.

**Why the `ack`?** Because writing to a socket succeeds long before the phone reads it. The data waits in buffers of the operating system. If 64 KB fit in there and a frame has 450 bytes, that is 145 frames, or 36 seconds of old prices. The server sees no problem, and the user trades on a price from half a minute ago. So I allow two frames on the way, and no more.

> [!WARNING]
> This works because each frame holds whole values. If you send differences, such as "add 200 to this level of the order book", every message matters again. Then you need numbers without holes, and a new snapshot after each gap.

### A price must know if it is still true

A share that nobody trades keeps its price for minutes. A phone in a lift also keeps its price for minutes. On the screen the two look the same, and only one is safe to act on.

The phone can't tell from the price. It can tell from the connection. A row is live if two things hold: **this** connection has confirmed it, and we heard anything from the server in the last 5 seconds. After 5 silent seconds the app also closes the socket and opens a new one. So a frame that was stuck in the old line can't turn a row live again.

```typescript
type Price = { seq: number; price: string };

class PriceStore {
  private prices = new Map<string, Price>();
  private confirmed = new Set<string>();
  private lastHeard = -Infinity;
  private now: () => number; // a clock that never jumps, in ms

  constructor(now: () => number) { this.now = now; }

  // After a reconnect nothing is confirmed. After a scroll, only
  // the rows that we kept watching.
  startWatch(stillWatched: string[] = []) {
    const kept = stillWatched.filter((s) => this.confirmed.has(s));
    this.confirmed = new Set(kept);
  }

  onFrame(frame: Record<string, Price>) { // an empty frame counts too
    this.lastHeard = this.now();
    for (const [symbol, next] of Object.entries(frame)) {
      const old = this.prices.get(symbol);
      if (old && next.seq < old.seq) continue;
      this.prices.set(symbol, next);
      this.confirmed.add(symbol);
    }
  }

  show(symbol: string) {
    const known = this.prices.get(symbol);
    if (!known) return "...";
    const quiet = this.now() - this.lastHeard > 5000;
    const live = this.confirmed.has(symbol) && !quiet;
    return live ? known.price : `${known.price} (old)`;
  }
}
```

The same price, four moments:

```typescript
let ms = 0;
const store = new PriceStore(() => ms);
store.startWatch();
store.onFrame({ ACME: { seq: 7, price: "18.20" } });
ms = 4000;
store.onFrame({}); // nobody traded, the line is fine
ms = 8000;
console.log(store.show("ACME")); // -> 18.20
ms = 60000; // a tunnel
console.log(store.show("ACME")); // -> 18.20 (old)
store.startWatch(); // reconnected
store.onFrame({}); // alive, but ACME isn't confirmed yet
console.log(store.show("ACME")); // -> 18.20 (old)
store.onFrame({ ACME: { seq: 7, price: "18.20" } });
console.log(store.show("ACME")); // -> 18.20
```

The server has the same problem one step up. If the exchange feed goes silent, the gateways are healthy and the prices are dead. So a frame also carries the state of the market: open, closed or delayed. "Old" is grey with a time beside it.

### The price on the screen is not the price of the trade

Between the tap and the exchange there are perhaps 300 ms, and the market moves. If the app sends only "buy 2 BTC", the user agrees to any price. If it promises the price on the screen, the company pays for every slow phone.

So the order carries the user's limit, and the server decides:

```http
POST /v1/orders
Idempotency-Key: 0193f1c2-7a10-7c3e-9b1d-5f0c2a8e4411
{"symbol": "BTC-USD", "side": "buy", "quantity": "2",
 "limit_price": "64300.00", "seen": {"price": "64210.55", "seq": 90412}}

201 Created
{"id": "0193f1c2-7a10-7c3e-9b1d-5f0c2a8e4411", "state": "accepted"}
```

The form says it in words: "at most 64,300.00 each". `seen` changes nothing in the trade. It answers the support question three weeks later: what did the user look at?

If no answer comes, the order may exist. The app shows "checking", never "failed", and asks `GET /orders/{id}`. Here an order differs from a chat message: **it must not wait in an outbox and go out by itself an hour later**. After a restart the app first asks about an open order. If the server doesn't know it, the app cancels that id, so that a late copy is refused too. The Buy button stays closed until the cancel is answered, because the answer can be "too late, it was filled". Only after a clear "cancelled" does the user decide again, with a new price and a new id. The [payments page](/system-design/app-and-server-cases/payments-and-wallet) goes deeper into the id and the states.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why it is safe |
| --- | --- | --- |
| The phone is slow | Fewer updates, always the newest | One slot per symbol, two frames on the way |
| The socket dies | Grey prices with a time | Reconnect, `watch` again, a fresh first frame |
| A gateway restarts | A few seconds of grey | Nothing is stored there |
| The exchange feed stops | "Delayed" on every row | The market state is part of the frame |
| The answer to an order is lost | "Checking your order" | Same id, one order |

**When everybody comes at once**, the server has a dial. It goes from 4 frames a second to 1, for all watchlists. That cuts the frames to a quarter, and people hardly notice. The order path has its own servers, so prices can't slow it down.

**Ship it** with the plain call first: a watchlist that loads newest prices every few seconds. Then the socket behind a flag, with the first version as its fallback. **Watch** the age of a price when it is drawn, the share of rows shown as old, and orders that stay unknown for over a minute.

**What I gave up.** The phone doesn't see every change, so it can't draw an exact chart from this stream. The chart asks for finished minutes by a normal call. I'd change my mind for professional traders who pay for every tick, and they would get a different product on a different channel.

## On the phone

- **Subscribe to what is visible**, plus a few rows around it. Wait about 200 ms while the user scrolls fast, or each row becomes a message.
- **Redraw one row, not the list.** Update at most once per frame, and use digits of equal width so that numbers don't jump. On [iOS](/ios/swiftui/lists-animations-and-performance) and [Android](/android/jetpack-compose/compose-performance-and-debugging) this decides whether scrolling stays smooth.
- **Leave quietly.** In the background, close the socket after a few seconds. The system may freeze the app soon anyway.
- **Return honestly.** Show the last prices as old at once, connect, and let the first frame turn them live.
- **Colour is not enough.** Red and green need an arrow or a sign too. A screen reader should read a price when asked, not at every change.

## What each level covers

### Mid-level

- **Requirements:** Asks how fresh a price must be and whether every change matters.
- **Estimates:** Sees that the phone can't use 200 messages a second.
- **Contract:** Has a live connection for prices and a normal call for orders.
- **Contract:** Gives each order an id made on the phone, so a retry can't buy twice.
- **Drawing:** Keeps the newest price of each symbol in memory on the server.
- **Drawing:** Sends a first frame with all visible prices, then only changes.
- **Wrap-up:** Closes the socket in the background and reconnects on return.

### Senior

- **Requirements:** Says which data may be dropped and which may not.
- **Estimates:** Finds that sending out is the real load, not receiving.
- **Contract:** Subscribes to visible rows only, with a full list each time.
- **Contract:** Uses the sequence number to refuse older prices, and accepts jumps.
- **Deep dives:** Merges updates per phone, one slot per symbol, a few frames a second.
- **Deep dives:** Shows an old price as old, and knows a quiet share from a dead line.
- **Deep dives:** Sends a limit with the order, because the price moves.
- **Wrap-up:** Never sends a saved order by itself after an hour.

### Staff

- **Estimates:** Links the load peak to market crashes, and sends fewer frames then.
- **Contract:** Limits unread frames with an answer from the phone, because buffers hide delay.
- **Drawing:** Separates the servers for orders from the servers for prices.
- **Wrap-up:** Measures the age of a price on the screen, not only server speed.

## Pitfalls and interview traps

> [!TRAP]
> **A queue of updates per phone.** It feels careful, and it is the bug. The slow phone falls behind, the queue grows, and the user sees prices from a minute ago that look live. Replace, don't queue.

> [!TRAP]
> **"I throttle on the phone."** Then all 200 messages a second still cross the network and wake the radio. Merging belongs on the server. The phone only makes sure it draws once per frame.

> [!TRAP]
> **Orders over the price socket.** That channel is built to drop things and to be cut at any time. An order needs an answer, an id and a retry rule. Use a normal request.

## Interview questions

### Q1. A price changes 20 times a second. What do you send to the phone?

The newest value, about four times a second. A person can't read more, and every older value is already wrong.

The server keeps one slot per symbol for each connected phone. A new price replaces the one in the slot. Every 250 ms it sends all filled slots as one frame. So the cost depends on the number of visible rows and not on how wild the market is. The last value always gets through, because it stays in its slot until it's sent. What I lose is the path between two frames, and a watchlist doesn't need it.

### Q2. How is this different from a chat, where the socket also sends events?

In a chat every event matters. The numbers have no holes, a hole means "ask the server", and an outbox keeps what I wrote.

Here only the state matters: what is the price now? If I miss three updates, the fourth one repairs me. So I need no catch-up call for prices. A new connection simply starts with a full first frame. The sequence number has a smaller job, which is to refuse a value that is older than mine. My orders are the chat-like part of this app. They have events with numbers and a catch-up call.

### Q3. How does the user know that a price is no longer live?

The row turns grey and shows a time. The phone decides this from the connection, not from the price itself. A quiet share can keep its price for ten minutes and still be right.

The server sends an empty frame every two seconds when nothing changes. If the phone hears nothing for five seconds, all rows are old. After a reconnect, each row stays grey until the new connection has confirmed it. And the server adds the state of the market, for the case where our line is fine but the exchange went silent.

### Q4. The user tapped Buy at 64,210 and the trade happened at 64,260. Is that a bug?

No, if we told them. The number on the screen was true when the server sent it. By the time the order reaches the market, others have traded.

What I must guarantee is a limit. The order says "at most 64,300", the form shows that sentence, and the server or the exchange refuses anything above it. Then the user gets 64,260 or no trade, but never a surprise. I also save the price they saw with the order. So support can explain the difference.

### Q5. The app sends an order and gets no answer. What do you do?

I treat it as unknown. The order was saved with its id before the first send, so I ask the server about that id. If it's there, I show its state. If my question fails too, the screen says "checking", and I keep asking.

What I don't do is send a new order, or let the old one leave an outbox an hour later. A price limit from an hour ago isn't what the user wants now. If the server never saw the order, I cancel the id, so a late copy is refused. When that cancel is confirmed, the user can decide again.

### Q6. One coin goes viral, and 100,000 phones watch it. What breaks?

Less than people fear, if the gateways share the work. Each of the 40 gateways listens to that symbol once, whatever the number of phones. The feed sends 40 copies, not 100,000.

Inside a gateway, I turn the new price into bytes once and put the same bytes into every frame. The number of frames doesn't change, because each phone still gets at most four a second. What does change is how many people open the app at that moment. So I'd watch new connections, and I'd lower the frame rate for everybody before I refuse anyone.

### Q7. WebSocket, server-sent events or polling: which one and why?

Prices flow one way, so server-sent events would nearly do. But the app also changes what it watches while the user scrolls, and it answers each frame to show that it keeps up. With a WebSocket both travel on one connection.

I'd start with polling every few seconds, because it needs nothing new and stays useful as a fallback on networks that block sockets. I'd stay with polling if a price every five seconds were good enough.

### Q8. The phone comes back after two hours in the background. What happens, step by step?

First the screen draws from memory or disk, with all prices grey and their time. That takes no network. Then the app opens a socket, sends the list of visible symbols, and gets a full first frame. The rows turn live one by one.

In parallel, it asks for order events after its last number. This part has a memory: if two orders were filled, I need both events. For prices I need nothing from those two hours. If the chart is open, it loads the missing minutes with a normal call.

### Q9. How do you test that the design holds on a slow phone?

I take a real socket and a client that reads very slowly, and send thousands of prices. Then I check two things: the server's memory for this client doesn't grow, and after the pause at most two old frames arrive before the newest value.

On the phone I test the store alone with a fake clock: a quiet symbol, a dead line, a reconnect without confirmation, an older number. In production I measure age. Each frame carries the server's time, and the phone reports how old the drawn price was, corrected for its clock error.

### Q10. The business wants prices delayed by 15 minutes for free users. Where do you put that?

On the server, and early. A second service reads the feed, holds it for 15 minutes and writes to its own set of latest prices. Gateways connect a user to one of the two, depending on the account.

It must never be the phone that hides a live price. Anyone can look at the traffic of their own phone, and then we've broken our contract with the exchange. The frame says that the market state is "delayed", so the app shows it on every row. An order from such a user still goes to the live market, so the form has to say that clearly.

## Recap

- Prices are state: the newest replaces the rest. Orders are facts: nothing may be lost.
- The server keeps one slot per symbol and phone, and sends a few frames a second.
- A slow phone gets fewer prices, never older ones.
- Buffers hide delay. Allow two frames without an answer, then wait.
- The app watches what is visible and always sends the full list.
- The first frame is the snapshot. A reconnect needs no catch-up for prices.
- `seq` only refuses older values. Jumps are normal here.
- A row is live if this connection confirmed it and the line isn't silent.
- An order carries a limit and an id, and never leaves an outbox by itself later.
- When the market falls, everybody comes. Lower the frame rate, not the order path.
