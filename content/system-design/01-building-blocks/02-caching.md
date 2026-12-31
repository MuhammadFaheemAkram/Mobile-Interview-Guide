---
title: Caching
summary: "Every copy between the database and the screen: phone memory, phone disk, CDN and Redis. Who may see an old value, for how long, and who can end it."
level: senior
tags: [system-design, caching, http, cdn, redis]
checked: 2026-12-23
---

## Overview

For ten minutes around noon, a clinic's app showed the wrong emergency number. The team corrected the database, deleted the key in Redis and purged the CDN. A freshly installed app showed the right number. The next morning, patients still called the wrong one. Their phones had received it with this line:

```http
Cache-Control: max-age=86400
```

For one day, the phone doesn't have to ask.

Between a price in the database and the same price on a screen, there are often four copies: in Redis, in a CDN (servers near the user that keep public files), on the phone's disk, and in the phone's memory. Each makes the app faster, and each can be wrong.

One idea orders them all: **the closer a copy is to the screen, the faster it is, and the less you can correct it.** The server can delete a key in Redis at once. It can ask a CDN to forget something. It can't reach into a phone.

So a cache is a promise about being wrong. For each copy, a senior answer says how old it may be, who may see the old value, and who can end it. "We add Redis" says none of that.

## The copies on the way

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Screen"] --> MEM["Memory"]
    MEM --> DISK["Disk"]
  end
  subgraph SRV["Server"]
    CDN["CDN"] --> API["API"]
    API --> RED["Redis"]
    API --> PG["Postgres"]
  end
  DISK -->|1| CDN
```

A read walks down until somebody has the answer. Arrow 1 is the only one that crosses the network of a phone, so it's the slow one, and the only one that costs battery.

| Copy | Who sees it | Who can remove it |
| --- | --- | --- |
| Phone memory | One person, until the app stops | The app |
| Phone disk | One person, for weeks | The app, after somebody tells it |
| CDN | Everybody in a region | The server, by asking for a purge |
| Redis | Everybody | The server, at once |

**The ages add up.** Redis keeps a product for 30 seconds. The response says `max-age=60`. The app then keeps its own copy for 5 minutes. In the worst case, a user sees a price that is six and a half minutes old, and each team swears that its cache is short.

HTTP helps with one part of this. A CDN sends an `Age` header that says how long it has held the response, and the phone's HTTP cache subtracts it from `max-age`. Redis and your own table on the phone don't do that. You have to add them yourself.

> [!NOTE]
> An offline database isn't a cache, even if it holds copies. It also holds edits that nobody else has yet. A cache can be deleted at any moment and nothing is lost. If you can't say that about a store, treat it as in [Sync](/system-design/building-blocks/sync).

## Who may be stale, and for how long

Ask it per value, not per screen. One product page has four answers:

| Value | How old may it be? | How |
| --- | --- | --- |
| Photo | It never changes | A new photo gets a new address |
| Description | 5 minutes | CDN and phone, time only |
| Price in the list | 1 minute | Short time, then ask again |
| Price at payment | Never old | Read Postgres |

The last line is the one to say aloud. A price on a screen is always a little old, because the user can stare at it for an hour. So the server doesn't trust it. The app sends the price it showed, and the server compares:

```http
POST /v1/orders
Idempotency-Key: 0193f1c2-7a10-7c3e-9b1d-5f0c2a8e4411
{"product": "p_7", "price_seen": "4.50"}

409 Conflict
{"code": "price_changed", "price": "4.90"}
```

The app shows the new price and asks again. A yes is a new order with a new key, because its content changed. Now every cache before the payment may be a bit wrong, and nobody pays a surprising amount.

**The person who made the change is special.** I can live with your old name for a minute. I can't live with my own old name one second after I changed it. So the `PATCH` returns the new object, and the app writes it into its own copy. It doesn't ask again through a chain of caches that haven't heard about it.

But a slower read may still be on its way with the old name, and would write it over the new one. So the object carries its version, and the app never replaces a copy with an older one.

## Asking "has it changed?"

Two headers are the whole contract between a server and an HTTP cache in the app.

| The server says | The phone does |
| --- | --- |
| `max-age=60` | For 60 seconds, doesn't ask at all |
| `no-cache` | Keeps it, but asks before each use |
| `no-store` | Doesn't keep it |
| `private` | Keeps it. A CDN must not |
| `ETag: "v5"` | Later asks "is it still v5?" |

If it's still v5, the answer is `304 Not Modified` with no body. That saves bytes, not the trip. It saves work on the server only if the tag is cheap, so use a version column, and don't build the whole response just to hash it.

Don't assume that the app has an HTTP cache. On iOS, `URLSession` has one. On Android, OkHttp has one after you give it a folder and a size. Dart's `HttpClient` has none, so in Flutter you add one. The [Android page on API design](/android/networking-data/api-layer-design-errors-and-caching) shows where an HTTP cache ends and your own tables begin.

Here is the app side with its three jobs: show the copy at once, ask behind it, and ask only once for many callers.

```typescript
type Answer = { status: 200 | 304; body?: string; etag: string };
type Load = (url: string, etag?: string) => Promise<Answer>;
type Copy = { body: string; etag: string; freshUntil: number };

class ApiCache {
  private copies = new Map<string, Copy>();
  private running = new Map<string, Promise<string>>();
  private load: Load;
  private now: () => number;

  constructor(load: Load, now: () => number) {
    this.load = load;
    this.now = now;
  }

  // Returns what we have at once. A stale copy is checked behind it.
  read(url: string, onNewer: (body: string) => void) {
    const copy = this.copies.get(url);
    if (!copy || copy.freshUntil <= this.now()) {
      this.ask(url).then(
        (body) => body !== copy?.body && onNewer(body),
        () => {}, // offline: the old copy stays on the screen
      );
    }
    return copy?.body;
  }
```

`read` never waits. The next part does the network work, and `running` is what turns ten callers into one request:

```typescript
  private ask(url: string) {
    let request = this.running.get(url); // many callers, one request
    if (!request) {
      request = this.check(url).finally(() => this.running.delete(url));
      this.running.set(url, request);
    }
    return request;
  }

  private async check(url: string) {
    const old = this.copies.get(url);
    const { status, body, etag } = await this.load(url, old?.etag);
    const current = this.copies.get(url);
    if (current && current !== old) return current.body; // put() was faster
    const newest = status === 304 ? old!.body : body!;
    const freshUntil = this.now() + 60_000;
    this.copies.set(url, { body: newest, etag, freshUntil });
    return newest;
  }

  // For the answer to a PATCH: my own change goes in directly.
  put(url: string, body: string, etag: string) {
    const freshUntil = this.now() + 60_000;
    this.copies.set(url, { body, etag, freshUntil });
  }
}
```

Ten rows of a list want the same product, and a minute later one of them asks again. Then a change of my own overtakes a check that is still running:

```typescript
let clock = 0;
let sent = "";
const cache = new ApiCache(async (url, etag) => {
  sent += etag ? "[check]" : "[load]";
  if (etag === '"v5"') return { status: 304, etag };
  return { status: 200, body: "Tea, 4.50", etag: '"v5"' };
}, () => clock);
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

for (let row = 0; row < 10; row++) cache.read("/products/7", () => {});
await pause();
console.log(sent); // -> [load]

clock = 61_000; // the copy is stale now, and still shown at once
console.log(cache.read("/products/7", () => {})); // -> Tea, 4.50
await pause();
console.log(sent); // -> [load][check]

clock = 122_000;
cache.read("/products/7", () => {}); // starts a check
cache.put("/products/7", "Green tea, 4.50", '"v6"'); // my PATCH is faster
await pause();
console.log(cache.read("/products/7", () => {})); // -> Green tea, 4.50
```

The keys here are only addresses. So make one `ApiCache` for each signed-in account, and throw it away at sign-out. An answer that arrives late then lands in an object that nobody reads.

## Making an old copy go away

There are four ways, and they reach different distances.

| Way | Reaches | Price |
| --- | --- | --- |
| Wait until its time ends | Every copy | Old until then |
| Delete the key | Redis, and a CDN by purge | You must know every key |
| Give it a new address | Every copy | Only for things that are linked from somewhere |
| Tell the app | Phones that are listening | The message can be lost |

**A new address is the best one.** `/photos/81-v2.jpg` can be kept for a year, because it never changes. The product record points to it, and only that small record has to be fresh. One exception: a photo that must disappear still needs a purge.

**Order matters when you combine them.** Commit in Postgres, then delete in Redis, then purge the CDN, and only then tell the phones. If you tell the phones first, they hurry back, get the old value from the CDN, and keep it for another minute. The message made things worse.

**One gap stays on the server.** A slow request finds nothing in Redis and reads the old price from Postgres. Then you commit the new price and delete the key. Now the slow request writes the old price into Redis, after your delete. It's rare, and the end time limits it. If that isn't enough, don't delete. Write the new value with its version, and let a small script in Redis refuse a lower one. The [Redis page](/python/caching-queues-and-integration/redis-and-caching) draws this race step by step.

It's safer to send the version with the message: "product 7 is now at version 12". If the app gets version 11 back, it knows that this copy is old, and asks again a little later.

> [!SENIOR]
> Time is the only way that always works, because it needs no message and no list of keys. So give every copy an end time, even if you also delete it. The deleting makes it fresh. The time makes your mistakes end.

## When everybody misses at once

A popular copy ends. In the same moment 500 requests find nothing, and all 500 run the same slow query. This is a **stampede**, and it has two sides.

On the server, let one request load and the others wait for it:

```python
import asyncio

queries = 0


async def from_database(key):
    global queries
    queries += 1
    await asyncio.sleep(0.02)  # a slow query
    return f"value of {key}"


class Cache:
    def __init__(self):
        self.values = {}
        self.locks = {}

    async def simple(self, key):
        if key not in self.values:
            self.values[key] = await from_database(key)
        return self.values[key]

    async def one_loader(self, key):
        if key in self.values:
            return self.values[key]
        # With many servers, this lock is one short key in Redis.
        async with self.locks.setdefault(key, asyncio.Lock()):
            return await self.simple(key)  # looks again first
```

```python
async def crowd(method):
    global queries
    queries = 0
    get = getattr(Cache(), method)
    await asyncio.gather(*(get("home") for _ in range(500)))
    return queries


print(asyncio.run(crowd("simple")))      # -> 500
print(asyncio.run(crowd("one_loader")))  # -> 1
```

On the phones, the stampede is made by us. A push to a million people says "The sale has started", and they all open the same screen. Or every app refreshes its settings at midnight, because somebody wrote "once a day". So:

- **Fill the cache before the push goes out**, and send the push over a few minutes.
- **Add a random part** to every refresh time in the app. "Once a day" means "24 hours plus up to 2".
- **Keep the common part of the screen the same for everybody.** If the response holds "Hello Ana", a CDN can't share it. Load the greeting in a second, small call.

The same Redis page has the lock across servers, and what to do when Redis itself is down.

## In a design round

> "I'll have four copies: Redis, a CDN, and disk and memory on the phone. Photos get a new address when they change, so they can stay for a year. The list may be a minute old, and the app shows its copy at once and checks behind it with an ETag. At payment I read Postgres and compare it with the price that the app showed. Every copy has an end time. For hot items, one request fills the cache and the others wait."

Where it comes back:

- [Social Feed](/system-design/app-and-server-cases/social-feed): the first page of the feed opens from the phone, and the server keeps ready-made lists.
- [Video Streaming](/system-design/app-and-server-cases/video-streaming): the CDN carries almost all the traffic.
- [Autocomplete Search](/system-design/more-cases/autocomplete-search): the same few prefixes are asked again and again.
- [Feature Flags and Experiments](/system-design/more-cases/feature-flags-and-experiments): the app must open with the flags it saved last time.

## Pitfalls and interview traps

> [!TRAP]
> **"We clear the cache when the data changes."** Which one? You can clear Redis. The copy on a phone stays until its time ends or the app hears about it. An answer with one cache in it has forgotten the other three.

> [!TRAP]
> **`max-age` of a day on something that can be wrong.** You find the mistake after ten minutes, fix it, and people see it until tomorrow. There is no call that takes it back. Start short, or put a version in the address.

> [!TRAP]
> **One user's data for another.** On the server, a key without the user id shows Ana's profile to Ben. A CDN that keeps `/me` shows it to everybody, so personal answers say `private` or `no-store`. On the phone, Ben signs in after Ana and sees her cached list. Put the user in every key, and delete the user's copies at sign-out.

> [!TRAP]
> **Waiting for the check before showing anything.** The app has yesterday's list, shows a spinner for three seconds, and gets `304`. The user waited to hear that nothing changed.

## Interview questions

### Q1. Where would you put caches between an app and its database, and what does each one give you?

I go from the screen down. Memory on the phone makes scrolling smooth. Disk on the phone makes the next start fast, also offline. A CDN keeps public things near the user, so my servers never see most of the traffic. Redis saves the database from the same query a thousand times a second.

They aren't equal. The nearer to the screen, the faster, but the harder to correct. So I keep things for a long time on the phone only if they can't change, such as a photo with its version in the address. For everything else I start with one cache, measure, and add the next one when a number asks for it.

### Q2. How do you choose how long a value may stay in a cache?

I ask what happens if it's wrong. An old product description harms nobody, so five minutes is fine. A sold-out flag that is old sends people into an error at payment, so I want seconds there, and a check at the end.

Then I add the times of all copies on the way, because the user sees the sum. If the product team says "one minute", that is the budget for Redis, CDN and app together. I choose the time from the harm, not from the load. If the time becomes too short to help the database, I need a different idea, such as deleting on change.

### Q3. What does an ETag save, and what doesn't it save?

It saves the body. The phone says "I have v5", and the server answers `304` with nothing in it. For a list of 200 KB on a bad network, that's a big win.

It doesn't save the round trip, so it doesn't make a cold screen faster. The app should show its copy first and check behind it. It also doesn't save server work by itself. If I build the full response and then hash it, I did everything except sending it. I'd rather take the tag from a version or an updated number that I can read with one cheap query.

### Q4. A user changes their name, goes back, and sees the old one. Where do you look?

At every copy that the second read passed through. The write went to the primary database. The read may have come from a replica that is behind, from Redis, or from a CDN. Or it never left the phone, because the app's HTTP cache was told that the profile is good for a minute.

I wouldn't make all of these fresher. I'd fix it for the one person who notices. The `PATCH` returns the new profile, the app writes it into its local copy, and the screen shows that. Other people may see the old name for a minute. That is a product decision, and usually a fine one.

### Q5. A wrong price was live for ten minutes. You fixed it in the database. Who still sees it, and what can you do?

Redis and the CDN I can clean now: delete the key, then ask for a purge. Phones that hold it keep showing it until its time ends. If that's a minute, I wait. If it's a day, I have a problem that I can't fix from the server, except by telling the apps to reload.

What protects me is the payment step. The server reads the real price and compares it with the one that the app showed. If they differ, the app asks the user again. So the worst case is a surprised user, not a wrong charge. After that I'd shorten the time in the header.

### Q6. Marketing sends a push to a million people at eight o'clock. What happens to your caches?

If 10 percent open the app within a minute, that's about 1,700 opens a second, all for the same screen. If that screen isn't cached yet, the first second is a stampede.

I prepare three things. A job loads the screen into the cache before the push. The CDN serves the part that is the same for everybody, and the personal part is a second call that may fail without breaking the screen. And the sending is spread over some minutes. If marketing needs one exact minute, I test the peak before, because then we are down without the cache.

### Q7. Redis is down. What should the user notice?

Ideally, a slower app. The API uses short timeouts for Redis and treats an error as a miss, so it reads Postgres.

But I have to know whether Postgres can take that. If the cache answers 95 percent of the reads, losing it means twenty times the load, and the database falls next. So I protect it: a limit on how many queries run at once, and "try later" for the rest. The phones help here. They have their own copies, so a failed refresh leaves yesterday's list on the screen, with no error in the way.

### Q8. When is adding a cache the wrong answer?

When the query is slow because an index is missing. A cache hides that, and the first miss is still slow. I fix the query first.

Also when people rarely ask for the same thing twice. If every request is personal and different, the hit rate is low, and I pay for a second store and a new kind of bug. And when a decision depends on the value: a balance, the last seat, a permission. There I read the source of truth. A cache may say what to show. It may not say what is allowed.

### Q9. How do you keep a cached response on the phone from reaching the wrong user?

I treat the signed-in user as part of the address of every copy. The simplest way is a separate folder and database for each account, so that sign-out deletes one place and can't forget anything. The HTTP cache is the part that people miss, because it's keyed by address. If `/me` can be stored there, the next user gets it. So personal endpoints send `no-store`, or I clear that cache at sign-out.

One more case: a request that started before sign-out and ends after it. I cancel the running requests first, then delete. A cancel can come too late, so each answer is also written to the account that asked for it, never to "the current user".

### Q10. How do you know that a cache is worth keeping?

I measure three numbers. The hit rate, for each layer and not as one average. The load on the database with and without it, because that is why it exists. And the age of what people really see: the app can report how old a list was when it showed it.

The third number is the one that few teams have, and it finds real mistakes. I'd expect most openings to show something under a minute old. If one platform shows hours, its refresh is broken, and no server graph will tell me. If the hit rate of a layer stays low, I remove the layer.

## Recap

- The closer a copy is to the screen, the faster it is, and the less you can correct it.
- For each value, say how old it may be, who may see it, and who can end it.
- The ages of all copies add up. The user sees the sum.
- The price on the screen may be old. The price at payment is read from the database and compared.
- `max-age` means "don't ask". An `ETag` means "ask, but send no body if nothing changed".
- Show the copy at once, and check behind it.
- Things that change get a new address, and the old one can stay for a year.
- Commit, delete in Redis, purge the CDN, then tell the phones. In that order.
- Against a stampede: one loader on the server, and random refresh times on the phones.
- A cache may decide what to show. It may not decide what is allowed.
