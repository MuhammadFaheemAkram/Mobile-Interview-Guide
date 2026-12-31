---
title: Video Streaming
summary: "The first picture in a second and a half, and no stop in a tunnel. The server offers every quality in small pieces, and the phone chooses the next piece."
level: senior
tags: [system-design, video, streaming, cdn, offline]
question: "Design a video app: creators upload from their phone, subscribers watch on any device and any network, and they can download for a flight."
joins:
  ios: system-design/design-video-streaming-app
  android: system-design/design-video-streaming-app
  react-native: system-design/design-video-streaming-app
  python: system-design/design-a-media-upload-and-processing-pipeline
checked: 2026-12-23
---

## Overview

> "Design a video app: creators upload from their phone, subscribers watch on any device and any network, and they can download for a flight."

Every long film stops shortly after two hours, with "This video can't be played". The testers never saw it, with their clips of three minutes. The server had signed the film's address for two hours, as if one check at the start were enough. The phone keeps asking for the next few seconds, until one request gets a 403.

There is no video stream. There are many small files.

The server cuts each film into pieces of a few seconds, in several qualities, and writes a list of them. **The server only offers. The phone chooses**, piece by piece, because only the phone knows its network, its screen and how much it has saved up.

The interviewer is testing whether you know who does what. A CDN sends the files, and your API only says who may watch. Many candidates draw a "streaming server" that has nothing to do.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Live, or only finished videos? | Finished videos | Everything can be prepared once and cached |
| How large is an upload? | Up to 2 GB, from a phone | Upload in parts, and continue after a break |
| Is the content paid? | Yes, by subscription | Someone must say "you may", and copies need a lock |
| Downloads? | Yes, 25 per account, for 30 days | A permission that works without a network |
| Continue on another device? | Yes, within a minute | One position per profile, on the server |

**What it does:** upload with progress, process into several qualities, play, seek, continue on another device, download.

**How well:** the first picture appears within 1.5 seconds for half of all starts, and within 4 seconds for 95%. Waiting in the middle is under 0.5% of the time watched. An upload that the app calls finished is never lost.

**Out of scope:** live video, ads, recommendations, comments, casting to a TV.

## Step 2: Estimates

Assume 2 million viewers a day, 45 minutes each, at 3 Mbit/s on average. One in five watches at the busiest moment.

| Number | How | What it decides |
| --- | --- | --- |
| 1.2 Tbit/s at the peak | 400,000 people at once x 3 Mbit/s | Only a CDN can send this. Our API never touches a video byte |
| About $40,000 a day | 2 million x 1 GB x $0.02 (assumed price) | Traffic is the largest bill. Smaller files beat clever servers |
| 6,700 position updates a second | 400,000 people, one a minute | Fine. One a second would be 400,000 |
| 350 processor cores all day | 5,000 uploads x 20 minutes, 5 core-minutes per minute (a guess) | A queue with workers that grow and shrink |
| 2 GB takes 13 minutes to upload | 20 Mbit/s from the phone | Nobody keeps the app open so long. The system must upload |

One more for the phone: a 45-minute episode is about 1 GB, so 25 downloads are 25 GB. The download screen needs sizes and a delete button in the first version.

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `POST /v1/uploads` | "I have a file of 1.4 GB." Returns the size and number of parts |
| `GET /v1/uploads/{id}`, `POST .../complete` | Which parts have arrived, and signed addresses for the next ones. Then "I'm done" |
| `POST /v1/playback/grants` | May I watch, where is the list, where did I stop? |
| `POST /v1/playback/sessions/{id}/heartbeat` | Once a minute: where I am. The answer can say "stop" |
| `PUT /v1/progress` | Positions from offline watching |
| `POST /v1/downloads` | Take one of 25 places. The same title on the same phone never takes two |

The film itself comes from plain `GET` calls to the CDN, made by the player.

```http
POST /v1/playback/grants
{"title_id": "81", "drm": "widevine", "level": "L3", "network": "mobile"}

200 OK
{"session_id": "s_5",
 "list": "https://cdn.example.com/1798110000.9f2c1b/81/sd.m3u8",
 "licence_url": "https://api.example.com/v1/licences/widevine",
 "resume_at": 1312, "max_height": 540}
```

**The phone tells what it can do, and the server answers with a list that fits.** An old phone never sees a quality that it can't play. The app may go lower than `max_height`, never higher. The server checks that again with the licence, because HD pieces have their own key.

**Who makes what.** The phone makes the id of an upload, before the first try. The server makes the storage path, the session and the lists. The phone reports the position together with its age.

**Errors.** 409 "too many devices" shows a choice, not a retry. 5xx and timeouts are tried again. A 403 from the CDN in the middle of a film means that the address has expired: get a new grant and continue at the same second. If the new address fails too, show an error and stop asking.

**Change over time.** A new, smaller video format goes only to apps that say they can play it.

> [!NOTE]
> There are two kinds of list: HLS and DASH. Apple's player needs HLS. The Android page of this guide uses DASH. The Python page uses only HLS, which Android's ExoPlayer plays as well. I start with HLS for all. Both lists can point to the same pieces, and the grant decides which list a phone gets.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Screens"] --> PL["Player"]
    UI --> POS["App data"]
    UI --> UP["Uploader"]
  end
  subgraph SRV["Server"]
    CDN["CDN"] --> ST["Storage"]
    API["API"] --> PG["Postgres"]
    WK["Workers"] --> ST
    API -->|queue| WK
  end
  PL -->|1| CDN
  PL -->|2| API
  POS -->|3| API
  UP -->|4| API
  UP -->|5| ST
```

The arrows that cross:

1. **Lists and pieces**, chosen by the player.
2. **The licence**: the key that opens the pieces, only for this device.
3. **Grants and positions**: small JSON, about once a minute.
4. **The upload plan**, and "I'm done".
5. **The parts of the file**, straight to storage with signed addresses.

**Trace one video.** Mia picks a 1.4 GB file and taps Upload. The app saves a row and asks for a plan. The system [uploads the parts](/python/system-design/design-a-media-upload-and-processing-pipeline), also when the app is closed. The app calls "done", and the server doesn't believe it: it asks the storage for the size. If "done" never comes, an hourly job finds the finished file.

Workers check the file, then make a still picture and the qualities. The still and 360p are finished first, and then the video can already be watched. 1080p joins the list later. The list is written last each time, so nobody sees a list with missing pieces.

Ben opens the page, and his app asks for a grant while he reads. He taps Play. The player already has the list, loads one small piece, and the picture appears.

## Step 5: Deep dives

### The phone chooses the next piece

Each quality is cut at the same seconds, so piece 14 in 360p can follow piece 13 in 1080p. This is **adaptive bitrate**. Apple recommends pieces of 6 seconds.

You won't write this code, because the players have it inside. But you should be able to explain it:

```typescript
const ladder = [0.3, 1, 3, 6]; // Mbit/s: 240p, 360p, 720p, 1080p
const PIECE = 6; // seconds

// Safe while little is saved up, braver when the buffer is full.
function choose(speed: number, buffer: number, cap = Infinity) {
  const share = buffer < 12 ? 0.6 : 0.9;
  const fits = ladder.filter((rate) => rate <= speed * share && rate <= cap);
  return fits.at(-1) ?? ladder[0];
}

type Pick = (speed: number, buffer: number) => number;

function watch(network: number[], pick: Pick) {
  let buffer = 0, waited = 0, last = 1.5; // first guess: a slow network
  const rates = network.map((speed) => {
    const rate = pick(last, buffer);
    const seconds = (rate * PIECE) / speed; // time to load this piece
    waited += Math.max(0, seconds - buffer);
    buffer = Math.max(0, buffer - seconds) + PIECE;
    last = speed; // what we just measured
    return rate;
  });
  return `${rates.join(" ")} waited ${waited.toFixed(1)} s`;
}

const train = [8, 8, 8, 8, 8, 8, 2, 2, 2, 8]; // a weak stretch, then good again
console.log(watch(train, choose));
// -> 0.3 3 3 6 6 6 6 1 1 1 waited 0.2 s
console.log(watch(train, () => 6));
// -> 6 6 6 6 6 6 6 6 6 6 waited 33.0 s
```

The numbers are the qualities, piece by piece. A fixed 1080p stops for 33 seconds. The choosing player waits only at the start. It loads the first weak piece still in 1080p, because it can learn only by measuring. The seconds that it had saved up pay for that.

Three decisions are left for you:

- **Start small.** The player doesn't know the network yet. On Android, the app can set the first guess for each kind of network. On iOS, the system player chooses the first quality itself since iOS 13. The app can ask it to start with the first one in the list instead.
- **Set a ceiling.** On mobile data, in data saver mode or on a hot phone, the app gives the player a maximum. It never picks a piece itself.
- **Save round trips.** Starting is a chain: grant, list, licence, first piece. Get the grant on the details page, and give the player the resume position before it starts. Otherwise it loads the beginning and throws it away.

### Three locks, and the one that opens in the air

"How do you stop people from copying the link?" The answer has three parts, and each one stops something else.

| Lock | Stops | Lives for |
| --- | --- | --- |
| Grant: is this person a subscriber, on how many devices? | Watching without paying | One session |
| Signed address: the CDN lets only this link in | Sharing the link | A few hours |
| Licence (DRM): the pieces are encrypted, and only the phone's DRM system gets the key | Saving the files | Hours, or 30 days for a download |

**A signature must cover the whole film.** A list names its pieces with short relative addresses. If the signature stands after a `?`, it's lost when the player builds the next address. So put it in the path, or in a cookie:

```python
import hashlib
import hmac
from urllib.parse import urljoin

SECRET = b"known to the api and the cdn"


def sign(folder: str, until: int) -> str:
    text = f"{until}/{folder}".encode()
    return hmac.new(SECRET, text, hashlib.sha256).hexdigest()[:32]


def cdn_lets_in(address: str, now: int) -> bool:
    ticket, folder = address.split("/")[3:5]
    until, signature = ticket.split(".")
    good = hmac.compare_digest(signature, sign(folder, int(until)))
    return good and now < int(until)


CDN = "https://cdn.example.com"
in_query = f"{CDN}/81/main.m3u8?sig=9f2c"
print(urljoin(in_query, "720p/0014.m4s"))
# -> https://cdn.example.com/81/720p/0014.m4s

in_path = f"{CDN}/5000.{sign('81', 5000)}/81/main.m3u8"
piece = urljoin(in_path, "720p/0014.m4s")
print(cdn_lets_in(piece, now=4999))  # -> True
print(cdn_lets_in(piece, now=5000))  # -> False
print(cdn_lets_in(piece.replace("/81/", "/82/"), now=4999))  # -> False
```

The CDN must leave this ticket out of its cache key. Otherwise each viewer has a private copy of the film, and the cache is worth nothing.

The ticket will also expire while somebody watches: a long film, a long pause, a download that waits for Wi-Fi. That is the 403 from step 3.

**On a plane, only the third lock works.** There's no server to ask. So a download needs its own licence, stored on the device, with the rule inside: 30 days to start, 48 hours after the first play. Ask for the place and the licence first, then load the bytes. Nobody wants a refusal after 1 GB.

### Where did I stop?

Ben watches on the plane until 15:00 and his phone is offline. At home he continues on TV until 40:00. Then his phone finds a network and sends "15:00". The newest **viewing** must win, not the newest **message**.

The phone's clock can't be trusted. But the phone knows how long ago it happened, even when its clock is a year wrong. So it sends the age, calculated at the moment of sending, and the server does the rest:

```sql
CREATE TABLE progress (
  profile_id bigint, title_id bigint,
  seconds    int NOT NULL,
  watched_at timestamptz NOT NULL,
  PRIMARY KEY (profile_id, title_id)
);

PREPARE save_position AS  -- profile, title, position, age in seconds
INSERT INTO progress AS old VALUES
  ($1, $2, $3, now() - greatest($4, 0) * interval '1 second')
ON CONFLICT (profile_id, title_id) DO UPDATE
  SET seconds = excluded.seconds, watched_at = excluded.watched_at
  WHERE old.watched_at <= excluded.watched_at
RETURNING seconds;

EXECUTE save_position(7, 81, 2400, 0);      -- the TV, now
-- -> 2400
EXECUTE save_position(7, 81, 900, 14400);   -- the plane, 4 hours ago
SELECT seconds FROM progress WHERE profile_id = 7 AND title_id = 81;
-- -> 2400
```

"The furthest position wins" sounds simpler and is wrong. Somebody who starts the film again would be thrown back to the end.

The phone saves the position locally every 10 seconds, and sends it once a minute and on pause. If the app is killed, only seconds are lost.

## Step 6: Wrap-up

| What goes wrong | What the user sees | What saves it |
| --- | --- | --- |
| A short tunnel | Nothing, then a lower quality | Pieces that were loaded ahead |
| The address expires in the middle | A second of waiting | New grant, same position |
| The API is down | Running films go on, new ones don't start | The bytes come from the CDN |
| The upload breaks at 80% | Progress stops, then continues | The storage knows which parts arrived |

**Ship it** in this order: play with 360p and 720p, then more qualities, then downloads. Downloads bring licences, storage and expiry with them, and they are half of the work.

**Watch** four numbers from the phone: time to first picture, starts that people gave up on, waiting time in the middle, and errors. The server sees almost none of this. Send them with the phone model and the CDN.

**What I gave up.** Preparing all qualities costs work for videos that nobody watches. I'd change my mind if most uploads have under ten viewers: then only 360p at first, and the rest when people come.

## What differs per platform

- **iOS:** the system player takes HLS and FairPlay licences, and the app only sets ceilings. Uploads and downloads run in the system and go on while the app is closed, but they are cancelled when the user swipes the app away.
- **Android:** Widevine has levels. L1 phones decrypt inside protected hardware, L3 phones in software, and studios often allow L3 only low quality. So the app reports its level for the grant. From Android 15, downloads in a `dataSync` service get 6 hours in 24, so they must stop and continue cleanly.
- **Flutter:** the official `video_player` uses the system player on iOS and ExoPlayer on Android, so HLS works on both. It has no settings for DRM and no downloads. Paid content needs native code or another plugin, and that is a question for step 1.
- **React Native:** keys and downloads stay in native code. JavaScript knows what the user wanted, native code knows what is on the disk, and the two lists are compared at each start.

## What each level covers

### Mid-level

- **Requirements:** Asks about live video, upload size, downloads and paid content.
- **Estimates:** Finds that the traffic is far too large for our own servers.
- **Contract:** Separates "may I watch?" from the calls that load the film.
- **Drawing:** Sends the file straight to storage, and the film from a CDN.
- **Deep dives:** Explains pieces, qualities and the list that names them.
- **Wrap-up:** Continues an interrupted upload instead of starting again.

### Senior

- **Requirements:** Sets a target for the first picture and for waiting in the middle.
- **Contract:** Lets the phone report what it can play, and the server answer with a fitting list.
- **Contract:** Treats a 403 from the CDN as "get a new grant", and keeps the position.
- **Drawing:** Makes a video playable with a low quality while the others are still in work.
- **Deep dives:** Limits the player with a ceiling, and leaves the choice of pieces to it.
- **Deep dives:** Signs the path or a cookie, so the signature also covers each piece.
- **Deep dives:** Sends a position with its age, so the newest viewing wins.
- **Wrap-up:** Measures start time and waiting on the phone, with model and CDN.

### Staff

- **Estimates:** Names traffic as the largest cost, and says what makes it smaller.
- **Contract:** Adds a new video format without touching old apps.
- **Deep dives:** Says what each of the three locks stops, and which one works offline.
- **Wrap-up:** Prepares fewer qualities for videos that few people watch.

## Pitfalls and interview traps

> [!TRAP]
> **"The server measures the connection and sends the right quality."** The server doesn't know how much the phone has saved up, or that it just entered a tunnel.

> [!TRAP]
> **Uploading through the API.** 2 GB from a train keeps one connection busy for a quarter of an hour, and each deploy breaks it. The API gives out signed addresses, and the parts go to storage.

> [!TRAP]
> **One player for each preview in a list.** Phones have only a few hardware decoders. Play one at a time, without sound, after the scrolling stops, and show still pictures for the rest.

## Interview questions

### Q1. Who decides the quality of a video, the app or the server?

The phone, for each piece of a few seconds. Its player measures how fast the last piece arrived and how many seconds it has saved up. Then it asks for the next piece in a quality that fits.

The server decides what is on offer: which qualities exist, and which of them this device and this plan may see. My own app code sits in between and sets a ceiling, for example on mobile data or when the phone is hot. I don't write the choosing myself.

### Q2. People say that videos start slowly. How do you find the reason and make it faster?

First I split the time from tap to picture into its steps: grant, list, licence, first piece. The phone measures each one, because the server sees only its own part. I also count people who leave before the picture appears.

Then I remove waiting, mostly round trips. The grant is loaded while the user is on the details page. The player starts with a low quality and climbs after a few seconds. It gets the resume position before it starts, so it doesn't load the beginning for nothing. On mobile data I load no pieces ahead, because many people never press Play.

### Q3. Somebody pauses a film, comes back after five hours and presses Play. What happens?

The pieces that were loaded play at once. Then the player asks for the next one, and the CDN says 403, because the signed address has expired.

The app treats this as normal. It asks for a new grant, gives the player the new address with the same position, and the user sees a short wait. The new grant is also a new check: maybe the subscription ended, or other devices are playing now. I test this with addresses that live for one minute.

### Q4. A creator uploads 2 GB from a train. Which part does the app do, and which part the server?

The app saves an upload with its own id, asks for a plan, and hands the parts to the system. The system can continue while the app is closed. The parts go directly to storage.

After a break, the app doesn't trust its own notes, because an answer may have been lost. It asks the server which parts have arrived and sends the rest. At the end it calls "done", perhaps twice, and the server checks the real size before it starts any work. With parts of 8 MB, a lost connection costs a few seconds.

### Q5. How does a download play on a plane, and how does it stop after 30 days?

The app stores two things: the pieces in one quality, and a licence for offline use. The pieces are encrypted. The licence holds the key and the rules, and the phone's DRM system checks them. So it needs no server.

The app also shows "4 days left", but that is only information. If I checked the date in my own code, changing the phone's clock would be enough. When the phone is online, the app renews licences that end soon. A delete gives the place back to the account, and that call waits in the outbox if there is no network.

### Q6. Your traffic bill doubled. What do you look at first?

Bytes for each minute watched, by app version and by country. If that number grew, something sends more than people see.

Common causes sit in the app: previews that play in lists, too much loading ahead, or no ceiling on a small screen. I can change those with a remote setting. On the server I check how much the CDN answers from its cache. If the signature became a part of the cache key, that number falls to almost nothing. The long-term answer is a better format for popular videos, which costs processor time once and saves traffic on every play.

### Q7. How do you stop one account from playing on ten devices at the same time?

Each grant opens a session, and the app sends a heartbeat once a minute while it plays. The server counts **devices** with a recent heartbeat. One too many, and the grant answers 409 with a list of them, so the user can stop one. The stopped device learns it with its next heartbeat. I count devices and not sessions, because one phone often gets a second grant, after a crash or an expired address. It must not block itself.

A device without a heartbeat is free again after two minutes. Downloads don't count here, because an offline phone can't report. Their limit is the number of places.

### Q8. The phone and the TV disagree about where I stopped. Which one is right?

The one where I watched last. Not the furthest, because I may have started again. And not the last message to arrive, because a phone can be offline for days.

The phone sends the position with its age, such as "900 seconds, four hours ago". The server subtracts the age from its own clock and keeps the newer viewing, so a wrong date on the phone does no harm. If the user corrects the clock in between, the age is wrong. For a film I accept that. Near the end, I count the film as finished and offer the next episode.

### Q9. How would the design change for live video?

The pieces stay, and time becomes the problem. The list now grows every few seconds, so it can only be cached very briefly, while the pieces are still cached as before. The phone can't save up much, because the future doesn't exist yet.

There's also a crowd. Everybody asks for the same new piece in the same second, so the CDN must send one request to our storage and let the others wait. The delay becomes a product question: a talk can be 20 seconds late, a football match can't, because the neighbours cheer first.

### Q10. Would you use the same design for 15-second clips in a social feed?

Only partly. A clip is over before the choosing of qualities helps. So I'd often send one small file, with a still picture first.

What matters there is what comes next. The app prepares the next clip while this one plays, on Wi-Fi more than on mobile data. One or two players are used again and again, because phones have few decoders. I'd go back to pieces and lists when clips get longer than about a minute.

## Recap

- A video is many small files and a list. The server offers, the phone chooses the next piece. My code only sets a ceiling.
- The API answers "may I, and where?". The bytes come from the CDN and go straight to storage.
- Start with a low quality, get the grant early, and give the position before the start.
- Three locks: the grant for the person, the signature for the address, the licence for the files.
- Sign the path or a cookie, and keep the signature out of the cache key.
- A 403 in the middle is normal: new grant, same second.
- A download needs its own licence. Ask for it before the bytes.
- Send a position with its age. The newest viewing wins.
