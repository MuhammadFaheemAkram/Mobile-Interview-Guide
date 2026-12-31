---
title: Ride-Hailing
summary: "One trip, two phones and a server that has the last word. The trip is protected like money, and the car's position is allowed to get lost."
level: senior
tags: [system-design, ride-hailing, realtime, location, state-machine]
question: "Design a ride-hailing service like Uber: a rider asks for a ride, a nearby driver takes it, and the rider watches the car arrive on a map."
joins:
  ios: system-design/design-ride-hailing-live-tracking-app
  android: system-design/design-ride-hailing-live-tracking-app
  flutter: system-design/design-ride-hailing-app
  react-native: system-design/design-ride-hailing-live-tracking-app
  python: system-design/design-a-ride-hailing-backend
checked: 2026-12-23
---

## Overview

> "Design a ride-hailing service like Uber: a rider asks for a ride, a nearby driver takes it, and the rider watches the car arrive on a map."

A rider cancels, because a bus has come. She is sitting in it when her phone says "Your driver is here". The driver had tapped Arrived in an underground car park, just before she cancelled, and the tap went out half a minute later. The driver's app had sent the new status, and the server had simply saved it.

Two kinds of data cross the line between the phones and the server, and they need opposite rules.

The **trip** is rare and precious. Two cars for one tap, or two riders for one driver, is a real problem on a real street. The server owns the trip, and both phones only show a copy.

The **position** is constant and cheap. The next one comes in four seconds, so losing one costs nothing.

Say this split in the first minutes. The interviewer then tests the edges: a timeout after the tap on Request, an offer that ends while the driver taps, a phone in a tunnel.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Fixed price or bidding? | Fixed, shown before the request | A quote with an id and an end |
| One driver asked, or many? | You decide | One at a time, 15 seconds each |
| How fresh must the car be? | Under 5 seconds | A live connection while the map is open |
| Does the driver keep our app open? | No, often a navigation app | Location must run in the background |
| Can a rider have two rides? | No, one at a time | The server can enforce it |

**What it does:** request a ride at a known price, find a driver, follow the car, arrive, start, end, cancel.

**How well:** one tap never makes two trips. A driver never has two trips. The first offer goes out within 3 seconds. The car on the map is less than 5 seconds old. After a tunnel, both phones show the right state within seconds.

**Out of scope:** maps and routing (we buy them), surge prices, shared rides, and paying. Paying is [a case of its own](/system-design/app-and-server-cases/payments-and-wallet).

## Step 2: Estimates

| Number | How | What it decides |
| --- | --- | --- |
| 50 trips a second | 1 million a day, peak 4 times the average | One Postgres is enough. Strict rules are cheap here |
| 60,000 open trips | 50 a second x 20 minutes | With the drivers, up to 160,000 live connections |
| 25,000 positions a second | 100,000 drivers, one every 4 seconds | Keep them in memory, away from the trips |
| 9,000 points in a shift | 10 hours, one every 4 seconds, 100 bytes | Under 1 MB. Battery is the limit, so send less when parked |

The first and third lines are the split in numbers: 500 positions for each new trip. A driver who waits at the airport can send a point every 20 seconds, and nobody loses anything.

## Step 3: The contract

| Call | Who | What it is for |
| --- | --- | --- |
| `POST /trips` | Rider | Ask for a ride. Can be repeated safely |
| `POST /offers/{id}/accept`, `decline` | Driver | Take it, or learn that it's gone |
| `POST /trips/{id}/arrive`, `start`, `complete`, `cancel` | Both | "I want this to happen" |
| `GET /trips/active`, `GET /trips/{id}` | Both | The whole trip, as it is now |
| `POST /positions` | Driver | A batch of points, when the socket is down |
| `WS /live` | Both | Points go up. Trips, offers and the car come down |

Before this, `POST /quotes` gave the rider a price with an id. The request points to that id, so the rider pays what they saw.

```http
POST /v1/trips
Idempotency-Key: 0193f5a2-6c1e-7d40-8f2b-1a9c3e5d7b60
{"quote_id": "q_81", "payment_method_id": "pm_3"}

201 Created
{"id": "t_7", "version": 1, "status": "searching"}
```

| Name | Made by | Answers the question |
| --- | --- | --- |
| Request key | The rider's phone, at the tap | "Is this the same request again?" |
| `version` | The server, per trip | "Is this news newer than what I show?" |
| Position `seq` | The server, per trip | "Is this point newer than the car on my map?" |

**Phones send wishes, never states.** The driver's app says "I have arrived". It doesn't say "set the status to arrived". The server checks if that is allowed, and answers with the trip.

**Errors.** No answer, 408, 429 or 5xx means "unknown": repeat with the same key. A `409` means "too late", and it carries the current trip, so the app can show the truth at once. "Quote expired" is a clear no: get a new price and ask the rider again. So the server looks for the key first and checks the quote second. Otherwise a late retry hears "expired" while a car is already coming.

**Change over time.** One day the server sends a status that an old app doesn't know. The app shows "Updating your trip" and keeps asking for the active trip.

> [!NOTE]
> The mobile pages say "ride" and the Python page says "trip". The Flutter page also shows offers that go to several drivers, where the first valid accept wins. The Python page asks one driver at a time. The contract fits both. I start with one at a time: no driver loses a race.

## Step 4: The drawing

Both apps have the same shape. Only the driver's app fills the points buffer.

```mermaid
flowchart TB
  subgraph APP["Rider app and driver app"]
    UI["Screen and map"] <--> COPY["Trip copy"]
    GPS["Location"] --> BUF["Points buffer"]
  end
  subgraph SRV["Server"]
    API["Trip service"] --> PG["Trips, offers"]
    GW["Gateways"] <--> POS["Positions"]
    DISP["Dispatcher"] --> PG
    DISP --> POS
  end
  COPY -->|1| API
  COPY <-->|2| GW
  BUF -->|3| GW
```

1. **Wishes and the whole trip**, over HTTP: request, accept, arrive, cancel, "what is my active trip?".
2. **Live news** towards the apps: the trip after each change, offers, and the car. When the app is closed, a push says the same things except the position.
3. **Points** from the driver. If the socket is down, they wait in the buffer and go in a batch.

**Trace one ride.** Ana taps Request. Her app saves the key and sends it. The trip service writes the trip, `searching`, version 1, and answers.

The dispatcher sees a trip without an offer. It asks the positions for drivers nearby, locks the trip, and writes an offer for Ben with 15 seconds to answer. A gateway shows it on his phone. He taps Accept, and the trip becomes `assigned`, version 2.

That change is saved together with an event for both phones (an [outbox](/system-design/building-blocks/queues)). Ana's app gets version 2 and stores it. From now on, Ben's points flow through the gateway to her map.

## Step 5: Deep dives

### One trip in three places

Three copies drift apart unless one of them is in charge. That one is the server.

```mermaid
stateDiagram-v2
  [*] --> searching
  searching --> assigned
  assigned --> searching: driver cancels
  assigned --> arrived
  arrived --> on_trip
  on_trip --> completed
  searching --> no_drivers
  searching --> cancelled
  assigned --> cancelled
  arrived --> cancelled
```

Every change goes through one place on the server. It locks the trip, checks the move against this picture, adds one to `version`, and saves the event.

On the phones, there is one rule: **replace my copy if the new version is higher, else ignore it.** (Versions belong to one trip. Between two trips, the one requested later wins, by the server's time. So late news about yesterday's trip changes nothing.) Each message carries the whole trip, so a missed one doesn't matter. Answers, live events and pushes all go through this rule. After every reconnect: connect first, then ask for the active trip.

The answer may be "none" while the phone still shows a trip. Then the trip ended in the tunnel, and the phone reads it by its id to learn how. Without this step, Ana waits for a car that was cancelled.

**The button pressed twice.** Ana is in a lobby with bad Wi-Fi. She taps, nothing happens, she taps again. The second tap joins the request that is already running. The key was saved before the first send, so every retry carries it, even after a restart of the app.

If there is still no answer after about 45 seconds, the app says "Checking your request". It reads the active trip and sends again, with the same key, only if there is none.

The server has a second lock on the same door: one open trip per rider, a unique index too. If a different key arrives, it answers with the trip that already exists.

### One driver, one ride

The dispatcher runs in several copies. Two of them can pick Ben in the same millisecond. Positions in memory say "Ben is free", but that is only a hint. The database decides, with two rules that no bug can walk around:

```sql
CREATE TABLE trips (
  id        bigint PRIMARY KEY,
  driver_id bigint,
  status    text NOT NULL,
  version   int  NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX one_open_trip ON trips (driver_id)
  WHERE status IN ('assigned', 'arrived', 'on_trip');

CREATE TABLE offers (
  id         bigint PRIMARY KEY,
  trip_id    bigint NOT NULL REFERENCES trips,
  driver_id  bigint NOT NULL,
  status     text NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX one_pending_offer ON offers (driver_id)
  WHERE status = 'pending';
```

A dispatcher locks its trip before it writes an offer, so a trip has one open offer. Here two trips search, and both dispatchers want driver 9. Only the first offer is written:

```sql
INSERT INTO trips (id, status) VALUES (7, 'searching'), (8, 'searching');

INSERT INTO offers VALUES (51, 7, 9, 'pending', now() + interval '15 s')
  ON CONFLICT DO NOTHING RETURNING id;
-- -> 51
INSERT INTO offers VALUES (52, 8, 9, 'pending', now() + interval '15 s')
  ON CONFLICT DO NOTHING RETURNING id; -- no row: ask another driver

-- Driver 9 taps Accept. Lock the trip first, then decide.
BEGIN;
SELECT status FROM trips WHERE id = 7 FOR UPDATE;
-- -> searching
UPDATE offers SET status = 'accepted'
  WHERE id = 51 AND driver_id = 9
    AND status = 'pending' AND expires_at > now() RETURNING id;
-- -> 51
UPDATE trips SET status = 'assigned', driver_id = 9, version = version + 1
  WHERE id = 7 AND status = 'searching' RETURNING status, version;
-- -> assigned|2
COMMIT;
```

If either `UPDATE` finds no row, the server rolls back and looks at why. Already accepted by this driver, and the trip is still theirs? It's the same tap sent twice, so return the trip. Anything else is a `409`: "This ride is no longer available." So is a clash with the index `one_open_trip`.

**The end of an offer belongs to the server.** The phone draws a countdown, but its clock may be wrong. So the app measures how far its clock is from the server's and counts with that. At zero it only stops taking taps. If Ben taps in the last second and the request arrives late, he gets the `409`. A worker marks old offers as `expired` every second. Only then can the trip, and Ben, get the next offer.

### The car that moves smoothly

The rider gets a point every 3 to 5 seconds. Put it on the map as it comes, and the car hops.

The fix is to be a little late on purpose. When a new point arrives, let the car glide from where it is now to the new place, for as long as the time between the two points:

```typescript
// x and y in metres, `at` in ms from the driver's phone, seq from the server
type Point = { seq: number; at: number; x: number; y: number; heading: number };

function nextMove(shown: Point, next: Point) {
  if (next.seq <= shown.seq) return "ignore";
  const gap = next.at - shown.at;
  const metres = Math.hypot(next.x - shown.x, next.y - shown.y);
  if (gap > 15_000 || metres > 500) return "jump";
  const ms = Math.min(6_000, Math.max(500, gap));
  const turn = ((next.heading - shown.heading + 540) % 360) - 180;
  return `glide ${ms} ms, turn ${turn}`;
}

const car: Point = { seq: 40, at: 100_000, x: 0, y: 0, heading: 350 };
console.log(nextMove(car, { seq: 41, at: 104_000, x: 38, y: 9, heading: 10 }));
// -> glide 4000 ms, turn 20
console.log(nextMove(car, { seq: 39, at: 96_000, x: -30, y: 0, heading: 350 }));
// -> ignore
console.log(nextMove(car, { seq: 42, at: 190_000, x: 900, y: 40, heading: 5 }));
// -> jump
```

The turn takes the short way: from 350 to 10 degrees is 20, not 340. After a long gap the car jumps, because a glide would drive it through houses.

**After a tunnel**, the driver's buffer holds two minutes of points. The app sends the newest one first, so everybody sees the true place. The older ones follow for the distance and the receipt. The gateway compares the times from Ben's phone and gives a `seq` only to a newer point. So Ana's map never replays the tunnel.

## Step 6: Wrap-up

| What goes wrong | What people see | What puts it right |
| --- | --- | --- |
| The answer to Request is lost | "Checking your request" | Same key, or the active trip |
| An offer never reaches Ben | He sees nothing, Ana waits 15 seconds | The offer ends, the dispatcher asks the next driver |
| The live connection drops | The car stops, with "20 seconds ago" | Connect, read the active trip, go on |
| Positions are lost on the server | New searches find nobody for seconds | Every driver sends again. Trips are safe in Postgres |
| Ben ends the trip without signal | He can leave | The app keeps its wishes, with key and time, and sends them later in order |

The dispatcher asks the database again and again: "which trips search and have no open offer?" So no lost message leaves a rider waiting for ever.

**Ship it** with `GET /trips/active` every 5 seconds first. Then turn on the live connection, city by city, with a flag. **Watch** how many trips search for more than 3 minutes. This one number notices almost every fault.

**What I gave up.** One offer at a time is slow when drivers ignore them: three silent drivers cost 45 seconds. I'd change my mind if few offers are accepted, or in dense areas, where matching many riders and drivers together every few seconds gives shorter waits.

## What differs per platform

The difference is how a phone keeps working when nobody looks at the app.

- **iOS:** the driver's updates start at the "Go online" tap and continue in the background with the location background mode, under the "While Using" permission. The rider's app gets no background time, so a Live Activity on the Lock Screen is updated by push.
- **Android:** the driver's app runs a foreground service of type `location`, started from the tap. If the system kills it, a restart from the background gets no location. So the server notices the silence and invites the driver back.
- **Flutter:** collecting and sending points is native code, and Dart decides how often. Each move of a marker crosses into the native map, so 10 to 15 small steps a second are enough.
- **React Native:** JavaScript gives the native map one target per point, and native code moves the car. The driver's upload is native too, with its own short-lived token, because JavaScript may not be running.

## What each level covers

### Mid-level

- **Requirements:** Asks how fresh the car must be and whether the price is fixed.
- **Estimates:** Finds that positions are hundreds of times more frequent than trips.
- **Contract:** Has calls to request, accept, change the trip and read the active trip.
- **Contract:** Sends a request key that the phone made at the tap.
- **Drawing:** Keeps positions in memory and trips in a database.
- **Deep dives:** Moves the car smoothly between points.

### Senior

- **Requirements:** Says that trips must never be lost and positions may be.
- **Contract:** Lets phones send wishes, and the server decide the state.
- **Contract:** Puts a version on every trip message, so old news is ignored.
- **Drawing:** Saves a trip change and its event in one transaction.
- **Deep dives:** Protects "one driver, one ride" with a rule in the database.
- **Deep dives:** Treats a timeout on Request as unknown, and checks the active trip.
- **Deep dives:** Lets the server decide when an offer has ended.
- **Wrap-up:** Explains how the driver's phone reports with the screen off.

### Staff

- **Estimates:** Slows down the points of parked drivers to save battery.
- **Drawing:** Makes the dispatcher a loop over the database, so lost messages heal.
- **Wrap-up:** Starts with asking for the trip every 5 seconds, then adds the live connection.
- **Wrap-up:** Names the number that would move matching to batches.

## Pitfalls and interview traps

> [!TRAP]
> **"Request failed, please try again."** After a timeout, the app doesn't know that. The trip may exist, and a driver may be on the way. A new try with a new key asks for a second car.

> [!TRAP]
> **The driver's app sets the status.** Then a delayed "arrived" can overwrite "cancelled". Send a wish, and let the server check the move.

> [!TRAP]
> **Every point must arrive.** Candidates add retries and queues for positions, and the rider watches where the car was a minute ago. For the map, only the newest point counts. The full track is a second, slower job.

## Interview questions

### Q1. How do you keep the rider's phone, the driver's phone and the server in agreement?

I don't try to make three equal copies agree. The server owns the trip, and the phones show the newest version they know.

Each change gets a version number and is sent as a whole trip. A phone replaces its copy only when the number is higher. So repeated, late and missing messages do no harm. After a gap, the phone reads the active trip once and is right again.

The price is that a phone can't change anything alone. A tap on "Arrived" shows as in progress until the server answers.

### Q2. A rider's request times out, and the rider starts the app again. What must have been prepared for this?

The phone saved the request key and the quote before it sent anything. The server stored the key with the trip. And there is a call that returns the active trip.

On the next start, the app finds the saved request. It asks for the active trip. If there is one, it shows it. If there is none and the quote is still valid, it sends again with the same key. Should the first request arrive late, the server recognises it.

If the rider wants to cancel instead, the app cancels by the key, because it never learned the trip's id. The server remembers that key, even if it's new, and refuses a request that comes later with it.

### Q3. Can one driver end up with two riders? Show me where you stop it.

In the database, with a unique index on the driver that covers only open trips. Even if two servers have the same bug at the same moment, the second write fails.

Before that, a second index allows only one waiting offer per driver, so the clash is rare.

So memory is a hint, a lock makes races orderly, and the unique index is the guarantee. A lock with a timeout in Redis isn't enough. It can end while its owner is still working.

### Q4. A driver swears that they tapped Accept in time, but lost the ride. What happened, and what do you change?

Probably the tap was in time and the request wasn't. The server compares the arrival of the request with the end of the offer, and one second of bad network is enough.

I'd check the logs for the time between tap and arrival. Then I'd end the phone's countdown about a second before the server's. The driver sees 14 seconds, the server allows 15.

I wouldn't trust the phone's own time of the tap. Clocks are wrong, and some people would use that.

### Q5. The rider cancels in the same second as the driver starts the trip. Who wins?

Whoever locks the trip first. Both requests want the same row, so one of them waits a few milliseconds and then sees the new state.

If the cancel is first, "start" is refused, because a cancelled trip can't start. If the start is first, the cancel is refused, because the rider is in the car. The loser gets a `409` with the current trip, and the app shows it.

### Q6. The car on the rider's map hasn't moved for 40 seconds. What do you show, and how do you find the reason?

The app lets the car roll on for one interval at most. Then it stops and shows the age: "Updated 40 seconds ago". A frozen car without a word looks like a driver who isn't coming.

There are three possible reasons. The rider's connection is dead: a missing heartbeat shows that, and the app reconnects. The driver has no network: the server sees no points and no heartbeat. Or the driver's phone stopped our app: heartbeats end while the phone is moving through a good area.

I'd measure the last one by phone model, because some makers stop background work early.

### Q7. How does a rider with the phone in a pocket learn that the driver is there?

By push, because there is no live connection in the background. The server sends one for each important change: driver found, driver arrived, trip cancelled. On a modern phone, it also updates the status on the lock screen.

The position isn't sent this way, because the systems limit pushes. The lock screen shows minutes, and counts them down by itself.

A push can be lost, so it is never the only copy. When the app opens, it reads the active trip. For "driver arrived", I'd add a text message if the app doesn't confirm the push.

### Q8. The driver's phone dies in the middle of a ride. Walk me through it.

The trip isn't on that phone, so nothing is lost. The server still has it as `on_trip`, and the rider's app says that the driver's position is old.

The driver charges the phone or borrows one, signs in, and the app asks for the active trip. They can go on and end it. Points from the dead time are missing, so the distance needs a rule. With a fixed price, I charge the fixed price.

If nobody comes back, support ends the trip. I wouldn't do it automatically, because the rider may still be in the car.

### Q9. What changes if riders suggest a price and drivers answer with their own?

The searching screen becomes a live list. Each answer from a driver is an offer with an id, a price and an end, and the rider picks one.

Most of the contract survives. The roles turn around: now the rider accepts. The rules in the database change a little. A driver may have several open bids, so I drop the "one waiting offer" rule. "One open trip per driver" stays, and it's now the only guard. Two riders can pick the same driver, and the second gets "no longer available".

The list isn't a log. Offers disappear, so the app always shows the newest full set.

### Q10. Why not send every command over the socket that is already open?

Because a command needs an answer, and HTTP gives me that for free: a status code, a timeout, a clear "too late". Over a socket, I'd have to build my own way to match answers to questions, and to know what to repeat after a reconnect.

It also means that everything important still works on networks that block sockets.

The socket is for things that flow and may be lost, like points and hints.

## Recap

- Split the data first: trips are few and strict, positions are many and may be lost.
- The server owns the trip. Phones send wishes and show the newest version.
- Every trip message carries the whole trip and a version. Higher replaces, else ignore.
- The request key is saved before the first send. A timeout is "unknown", so check the active trip.
- Two unique indexes: one open trip per driver, one waiting offer per driver.
- The server decides when an offer has ended, not the countdown on the phone.
- Commands use HTTP. The socket carries what may be lost.
- The car glides over the time between two points, turns the short way, and jumps after a long gap.
- The driver's location runs in the background by the rules of each system, and the server watches for silence.
