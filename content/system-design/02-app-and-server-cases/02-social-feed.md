---
title: Social Feed
summary: "A list that opens at once, never moves under your thumb, and shows a like only once. The server decides the order and holds it still, the phone decides when to change it."
level: senior
tags: [system-design, feed, pagination, fan-out, images]
question: "Design the home feed of a social app: people follow each other, post photos and text, and scroll without end. It should open at once, also without a network."
joins:
  ios: system-design/design-photo-feed-app
  android: system-design/design-news-feed-app
  flutter: system-design/design-news-feed
  react-native: system-design/design-social-feed-app
  python: system-design/design-a-news-feed
checked: 2026-12-23
---

## Overview

> "Design the home feed of a social app: people follow each other, post photos and text, and scroll without end. It should open at once, also without a network."

A feed changes all the time. A person reading it wants it to stand still. This case is about who holds it still.

The answer is shared. The **server** ranks once, saves that order, and hands it out page by page. The **phone** keeps what it has shown, and never swaps it under a thumb. New things wait behind a small "New posts" button.

The interviewer tests two things. Do you know why one post from a famous person can block everybody else? And can you explain why page two has no repeats, although 500 new posts arrived since page one?

Most candidates spend ten minutes on fan-out and then page with `?page=2`. That one parameter breaks the feed.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| How many followers can one person have? | 5 million | Copying each post to everybody stops working |
| Newest first, or ranked? | Ranked by the server | "Older than this" can't be the cursor |
| How fresh must it be? | 10 seconds is fine | No live connection for the feed |
| What works offline? | Reading the last feed, liking, writing a post | A saved first page and an outbox |
| Photos and video? | Photos, short clips later | Bytes and memory on the phone decide a lot |

**What it does:** show a ranked feed without end, post text and photos, like and unlike, follow, and tell the reader about new posts.

**How well:** the saved feed is on the screen in under a second. The server answers a page in under 200 ms for 95% of requests. A new post is in its followers' lists in about 10 seconds. No repeats while scrolling. My own like is always right, and the total may be a few seconds old.

**Out of scope:** comments, stories, ads, search, and how the ranking model is trained.

## Step 2: Estimates

| Number | How | What it decides |
| --- | --- | --- |
| 7,000 pages a second at the peak | 10 million people x 20 pages a day, peak 3 times the average | With 1 million posts a day, that is 200 pages read per post. Prepare feeds early |
| 100 seconds for one famous post | 5 million followers, 50,000 list entries a second | Never copy the posts of famous people |
| 16 GB for saved orders | 4 million alive at the peak (assumed) x 500 ids x 8 bytes | Cheap enough to hold everybody's order still for 30 minutes |
| 30 MB of photos in one visit | 200 posts x 150 KB | The phone asks for the size it shows, not for the original |
| 5.8 MB in memory for one photo | 1080 x 1350 pixels x 4 bytes | Only a handful of decoded photos at once |

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `GET /v1/feed?limit=20` | Rank now, save the order, return the top |
| `GET /v1/feed?cursor=eyJz...` | The next page of that same order |
| `GET /v1/feed/head?session=fs_88` | "Is there something new?" Answers with a count |
| `PUT` and `DELETE /v1/posts/{id}/like` | Set, never "toggle". Answers with `liked`, `likes`, `version` |
| `POST /v1/posts` | Publish, after the photos are uploaded |
| `POST /v1/events/batch` | What I have really seen, in groups |

```json
{
  "session": "fs_88",
  "items": [{
    "type": "post", "id": "904", "version": 4,
    "author": {"id": "7", "name": "Sara"},
    "text": "First bread of the winter",
    "media": [{
      "url": "https://img.example.com/m_31/{w}.webp",
      "w": 1080, "h": 1350, "blurhash": "LKO2?U%2Tw=w..."
    }],
    "likes": 128, "liked": false
  }],
  "next": "eyJzIjoiZnNfODgiLCJhdCI6MjB9"
}
```

**Who makes what.** The server makes the session, the cursor and the version. The phone makes one id: the id of a new post, saved before the first upload and sent as the idempotency key. My own posts come back in the feed with that id as `client_id`.

**Photos are half of this contract.** The phone knows how wide the photo will be, so it fills in `{w}`. The server allows only five widths: 320, 480, 720, 1080 and 1440. The phone rounds up to the next one and [shrinks while decoding](/android/networking-data/images-and-media-loading). With free choice, the CDN would find almost nothing in its cache. `w` and `h` give the row its height before the photo arrives. Private accounts need signed addresses that end, so the phone caches by photo id and width, not by address.

**A page is personal, but its address isn't.** So it says `no-store`, and the app saves pages in its own store, per account.

**Errors.** No answer, 408, 429 or 5xx: try again, and a like is simply the same `PUT`. `410 session_expired`: keep what is on the screen, and offer a fresh feed at the end of the list. A 404 on a like means the post is gone, so take it away. After any other clear no, the heart goes back.

**Change over time.** An old app will get a `type` it doesn't know, such as a poll. It skips that item and draws the rest.

> [!NOTE]
> Two choices differ between the pages of this guide. For an expired cursor, the Python page builds a new order. I send an error, so the app decides when the list changes. For a like without an answer, the iOS page takes the heart back. I keep trying, because liking must work offline here.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Feed screen"] --> DB["Local store"]
    DB <--> SYNC["Sync, outbox"]
    UI --> IMG["Photo loader"]
  end
  subgraph SRV["Server"]
    API["Feed API"] --> TL["Lists of ids"]
    API --> PG["Posts, likes"]
    PG -->|outbox| FAN["Fan-out"]
    FAN --> TL
    CDN["Photo CDN"]
  end
  SYNC -->|1| API
  SYNC -->|2| API
  SYNC -->|3| API
  IMG -->|4| CDN
```

The arrows that cross:

1. **Pages**: the cursor goes down, 20 posts come back.
2. **Actions**: likes and new posts, repeated until there is an answer.
3. **"Anything new?"**: a count, when the app opens and every few minutes.
4. **Photos**: one of five widths, straight from the CDN.

**Trace one post.** Sara taps Share. Her app saves the post with its own id and shows it on top of her feed at once. The photos upload, then `POST /v1/posts` goes out. The server saves the post and an outbox row in one transaction and answers. Then a worker adds the id 904, never the post itself, to the lists of her 300 followers.

Ben's app asks "anything new?" and gets "3". He taps the button. The server takes the ids from his list, adds posts of the famous people he follows, ranks, saves the order, loads the posts and sends the first 20. Ben's app writes them to the local store, and the screen draws from there.

## Step 5: Deep dives

### One post, five million lists

Copy each post to every follower's list when it is written, and reading is one quick lookup. This is **fan-out on write**. It suits Sara and her 300 followers.

For a singer with 5 million followers it means 100 seconds of work, and Sara's post waits behind it. So famous authors, for example above 10,000 followers, are not copied at all. Their newest ids are kept once, in a [cache](/system-design/building-blocks/caching), and mixed in when somebody reads. This is **fan-out on read**.

It works because few people are famous, so each reader has only some of them to mix in. And millions read the same few lists, which suits a cache. The [Python news feed page](/python/system-design/design-a-news-feed) has the code.

**Fan-out may take 10 seconds only because Sara doesn't notice.** Her app shows her own post from the local store. When the server's copy arrives, `client_id` shows that both are one post, even if the answer to `POST` was lost. Without the local copy, Sara posts, refreshes, sees nothing, and posts again.

### The page that must not move

Ranking gives every post a score, and scores change every minute. "Posts with a score below 0.93" would repeat some and lose others.

So the server ranks once, keeps the list of ids for 30 minutes, and the cursor is only a place in that list.

```python
import base64
import json
import secrets


class Feed:
    def __init__(self, posts):
        self.posts = posts   # best first
        self.deleted = set()
        self.orders = {}     # in real life: Redis, per user, 30 minutes

    def page(self, cursor=None, limit=3):
        if cursor is None:
            session, at = "fs_" + secrets.token_hex(16), 0
            self.orders[session] = list(self.posts)
        else:
            session, at = json.loads(base64.urlsafe_b64decode(cursor))
        order = self.orders.get(session)
        if order is None:
            return [], "session_expired"
        ids = []
        while at < len(order) and len(ids) < limit:
            if order[at] not in self.deleted:  # checked on every read
                ids.append(order[at])
            at += 1
        place = json.dumps([session, at]).encode()
        more = at < len(order)
        return ids, base64.urlsafe_b64encode(place) if more else None
```

Between page one and page two, a post arrives and another one is deleted:

```python
feed = Feed([109, 108, 107, 106, 105, 104])
ids, cursor = feed.page()
print(ids)  # -> [109, 108, 107]

feed.posts.insert(0, 110)
feed.deleted.add(106)
print(feed.page(cursor)[0])  # -> [105, 104]
print(feed.page()[0])  # -> [110, 109, 108]

feed.orders.clear()  # 30 minutes later
print(feed.page(cursor))  # -> ([], 'session_expired')
```

The saved order holds ids and nothing else, and only its owner can use it. The text of a post may come from a shared cache. `liked` and "may I see this?" are asked for each reader, on every page, so a delete or a block works at once. After the 500th post, the server goes on with older ones.

The phone keeps its half of the deal with one rule: **only the reader changes the top of the list.** If they are at the top and haven't scrolled, swap quietly. Otherwise show the button and wait. The phone also drops a post id that it already has. And after a refresh, it throws away a late page of the old order, or two orders mix.

### A like that counts once

The heart fills at the tap. In the end it must show what the user tapped last, even after three quick taps and a lost answer. So the phone keeps two facts: what the server said last, and what I want.

```typescript
type Like = { liked: boolean; likes: number };
class Refused extends Error {} // a clear no: 403, 404

class LikeButton {
  wanted: boolean | null = null;
  private busy = false;
  private unsure = false; // a request went out, no answer came back
  private server: Like;
  private send: (liked: boolean) => Promise<Like>;

  constructor(server: Like, send: (liked: boolean) => Promise<Like>) {
    this.server = server;
    this.send = send;
  }

  get shown(): Like {
    const liked = this.wanted ?? this.server.liked;
    const mine = Number(liked) - Number(this.server.liked);
    return { liked, likes: this.server.likes + mine };
  }

  tap() {
    this.wanted = !this.shown.liked; // the heart changes now
    return this.flush();
  }

  async flush() { // also called when the network is back
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.wanted !== null &&
             (this.unsure || this.wanted !== this.server.liked)) {
        this.unsure = true;
        this.server = await this.send(this.wanted);
        this.unsure = false;
      }
      this.wanted = null;
    } catch (error) { // no answer: keep the wish, try again later
      if (error instanceof Refused) this.wanted = null;
    }
    this.busy = false;
  }
}
```

Three quick taps, then an unlike whose answer gets lost, followed by a change of mind:

```typescript
const calls: string[] = [];
let lose = false;
const button = new LikeButton({ liked: false, likes: 128 }, async (liked) => {
  calls.push(liked ? "PUT" : "DELETE");
  if (lose) throw new Error("timeout");
  return { liked, likes: liked ? 129 : 128 };
});

await Promise.all([button.tap(), button.tap(), button.tap()]);
console.log(calls.join(" "), button.shown.likes); // -> PUT 129

lose = true;
await button.tap(); // DELETE arrives or not, nobody knows
lose = false;
await button.tap(); // so the wish is sent, although nothing seems to differ
console.log(calls.join(" "), button.shown.likes); // -> PUT DELETE PUT 129
```

`unsure` is the detail that most answers miss. After a lost answer, "the server already has what I want" is only a guess. Save `wanted` and `unsure` in the local store before sending, or a killed app forgets both.

**Two old answers can still undo a like.** A page that was asked for before the like was answered may say `liked: false`, so it can't change that heart. And the lost request may arrive late. If that matters, each wish carries a rising number per phone, and the server ignores a lower one. Then an unlike must keep its row, marked as off, because the number lives there.

The server's half is a primary key. A repeat adds no row, and without a new row nothing is counted:

```sql
CREATE TABLE likes (
  post_id bigint, user_id bigint, PRIMARY KEY (post_id, user_id)
);
CREATE TABLE like_changes (post_id bigint, change int);

PREPARE add_like AS
WITH added AS (
  INSERT INTO likes VALUES ($1, $2)
  ON CONFLICT DO NOTHING RETURNING post_id
)
INSERT INTO like_changes SELECT post_id, 1 FROM added;

EXECUTE add_like(904, 7);
EXECUTE add_like(904, 7);  -- the retry
SELECT sum(change) FROM like_changes WHERE post_id = 904;
-- -> 1
```

An unlike does the same with a deleted row and -1. Every few seconds, a worker deletes the waiting changes and adds them to the total, in one transaction. So a crash can't count them twice. If each like updated the post's row, thousands would wait for it. The answer to a like is the total plus the waiting changes, so it includes mine.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why it is fine |
| --- | --- | --- |
| No network at the start | The last feed, with its age | First pages and their photos are saved |
| Ranking is slow or down | Newest first | It has 50 ms, then the server goes on without it |
| The lists in Redis are lost | A slower first page | Each list can be built again from the database |
| The answer to a like is lost | A full heart | The same `PUT` goes out again |
| The order has expired | "See new posts" at the end | Nothing on the screen moves |
| Ben signs in after Ana | Only his own feed | Pages, photos and waiting likes are stored per account |

**Ship it** without fan-out first. One good query is enough for a small app, and it stays as the fallback. Then fill the lists without using them, compare both results, and move 1% of readers. No app release is needed, because the cursor is only a string to the app.

**Watch** the time to the first post, the delay of fan-out, repeated posts and memory kills.

**What I gave up.** A saved order is up to 30 minutes old. I'd change my mind for a feed of live sport or news, with newest first and a plain id as the cursor.

## What differs per platform

- **iOS:** a full-width photo on a recent iPhone is about 7 MB decoded, and the system ends an app that uses too much memory, without a crash report. So shrink photos while decoding, and limit that cache in bytes.
- **Android:** the list is read from Room, and a new order replaces the old one in one transaction. With two, the screen is empty for a moment and jumps to the top.
- **Flutter:** `NetworkImage` sends no `Accept` header, so the CDN can't guess the best photo format. Put the format in the address. The default cache of 100 MB holds only about 17 full-width photos.
- **React Native:** pull to refresh with TanStack Query loads all pages again with their old cursors. For a saved order, cut the list back to one page and start a new session.

## What each level covers

### Mid-level

- **Requirements:** Asks whether the feed is ranked or newest first, and what works offline.
- **Contract:** Pages with a cursor, and explains why page numbers repeat posts.
- **Contract:** Sends width and height with each photo, so rows don't jump.
- **Drawing:** Shows the saved feed first, then asks the network.
- **Drawing:** Writes a post once and copies only its id to followers.
- **Deep dives:** Shows my own like at the tap, before the server answers.
- **Wrap-up:** Stores the feed and the waiting likes separately for each account.

### Senior

- **Estimates:** Finds that reads win by far, and that one famous author breaks the average.
- **Estimates:** Compares the size of a photo on the network with its size in memory.
- **Contract:** Uses set and unset for likes, never a toggle.
- **Drawing:** Lets the phone show the author's own post while fan-out is still running.
- **Deep dives:** Mixes both kinds of fan-out, with a follower limit between them.
- **Deep dives:** Saves the ranked order for a session, and checks deletes and blocks on every page.
- **Deep dives:** Keeps the last wish on the phone, and sends it again after a lost answer.
- **Wrap-up:** Gives ranking a time limit and falls back to newest first.

### Staff

- **Requirements:** Says which numbers may be a little wrong and which must be exact.
- **Contract:** Limits photo widths to a short list, because of the CDN's cache.
- **Wrap-up:** Starts with one query, compares fan-out in the shadow, then moves readers slowly.
- **Wrap-up:** Changes how feeds are built without asking for an app release.

## Pitfalls and interview traps

> [!TRAP]
> **"Page two is `?page=2`."** Three new posts arrive, everything moves down by three, and page two starts with the last three posts of page one. With ranking, posts also swap places.

> [!TRAP]
> **Copying the whole post into each list.** An edit or a delete must then change thousands of copies. Copy the id, and load and check the post when somebody reads.

> [!TRAP]
> **"New posts appear at the top automatically."** The text moves while somebody reads it, and they tap the wrong photo. Show a button, and let them decide.

> [!TRAP]
> **A toggle call for likes.** The answer is lost, the phone repeats the call, and the like is gone. Send the state that you want, not the change.

## Interview questions

### Q1. You scroll to page three while hundreds of new posts arrive. Why do you see no repeats?

Because I'm not paging through the live feed. The server ranked once when I opened it, saved the ids in that order, and my cursor is a place in that saved list. New posts go into the next session, not into mine.

The phone never puts anything above what I'm reading. The price is that my feed can be up to 30 minutes old.

### Q2. A singer with five million followers posts. What happens on the server and on the phones?

On the server, almost nothing. The post is saved once, and its id goes to the top of the singer's own cached list. Copying it to five million lists would take over a minute and block everybody else.

On the phones, also nothing at first. When a follower refreshes, the server mixes the singer's newest ids into that person's own list and ranks both together. The real load comes after that: many phones ask for the same photo. It exists in a few fixed widths, so the CDN answers nearly all of them from its cache.

### Q3. Sara shares a post, pulls to refresh, and it isn't there. What went wrong, and how do you prevent it?

Copying the post to the lists takes some seconds, and her refresh was faster. To her the post is lost, and she'll post it again.

I prevent it on the phone. The new post is in the local store from the tap, with an id that the phone made. It stays on top until the feed contains the server's copy, which carries the same id. The server can help too, by always mixing in the author's own latest posts. If the request is repeated, the same id makes the second one harmless.

### Q4. The app opens in a tunnel. What exactly does the user see, and what can they do?

They see the first pages from the last visit, with the saved photos, and a line that says how old it is.

They can like, and the heart fills, because the wish is saved and goes out later. They can write a post, and it waits with a clock. The list ends with "You're offline", not with a spinner. When the network is back, the app sends the waiting actions first and then asks for something new.

### Q5. The phone shows 129 likes, then 128, then 129. What is happening?

Two honest numbers meet. The phone added one for my like. Then a page arrived with a total that was counted before it. Then the count caught up.

I treat the two values differently. `liked` must be exact, so my wish wins until it's confirmed. The total is approximate, and I only stop it from jumping. The answer to my like includes my own like and the post's version. The version rises with each update of the total, so the phone keeps its number until a higher version arrives.

### Q6. A post is deleted because it shows somebody's address. How fast is it gone everywhere?

On the server, at once. Each page is checked when it's read, so the id may stay in thousands of lists and never come out. The photo must also be purged from the CDN, in every width.

Phones that already loaded it are the hard part. When the app returns to the foreground, it asks for the posts on the screen again and removes those that are gone. An offline phone keeps it until it connects.

### Q7. How does the server know what I have really seen, and why does it matter?

Only the phone knows, because a page has 20 posts and I may stop at the third. So the phone reports a post when at least half of it was visible for about a second.

It sends these events in groups, each with its own id, so a repeated group isn't counted twice. The server uses them to leave out seen posts next time, and to train the ranking. If the app counts every row that was prepared in the background, the ranking learns from noise.

### Q8. How do you choose the number of followers where copying stops?

I measure it. If the limit is too low, each read mixes many authors, and pages get slower. If it's too high, one post fills the queue, and everybody's posts come late.

I start at 10,000 and watch both. When somebody crosses the limit, their old posts are in lists and their new ones aren't. The reader mixes both and removes doubles. The way down is harder, because the posts from the famous time are in nobody's list. So I keep mixing that author in for some weeks.

### Q9. The product team wants video in the feed next month. What changes in this design?

The feed hardly changes. A post gets a new kind of media. If each has a still picture from day one, old apps show that.

The phone changes a lot. One video plays at a time, without sound, and only after the scrolling stops. Each player holds memory and a decoder. Traffic grows too: a 15-second clip at 1.5 Mbit/s is about 3 MB, as much as 20 photos. So I'd ask for a limit on length first.

## Recap

- The server ranks once and holds the order still. The phone decides when to change it.
- The cursor is a place in a saved list, never a page number and never a score.
- Copy ids to normal followers. Mix in famous authors when somebody reads.
- Lists hold ids only. Deletes and blocks are checked on every page.
- A photo is 150 KB on the network and almost 6 MB in memory. The phone picks one of a few widths.
- A like is a wish that is sent until it is answered. A primary key makes it count once.
- My own like is exact. The total may be a few seconds old.
