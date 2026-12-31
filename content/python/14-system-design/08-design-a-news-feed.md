---
title: Design a News Feed
summary: "The home timeline of a social app: when to prepare feeds at write time, when to build them at read time, how to page and rank them, and what a celebrity with 5 million followers breaks."
level: senior
tags: [system-design, feed, fan-out, redis, sqlalchemy, ranking]
checked: 2026-12-23
---

## Overview

> "Design the home feed of a social app. People follow each other and post text and photos. When I open the app, I see posts from the people I follow, and I can scroll without end."

The simple version is one query: posts by the people I follow, newest first. It is correct, and for a small app it is also the right answer. The interview begins when you ask what happens at 7,000 feed requests a second.

The central question is **when** to do the work:

- **At read time.** Build the feed when somebody opens it. Writing is cheap, reading is expensive.
- **At write time.** When somebody posts, put the post into the feed of each follower. Reading is cheap, writing is expensive.

This second way is called **fan-out**, because one post spreads to many feeds. Real systems mix both, and the reason is a small number of people with millions of followers.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you have built the other half: a lazy list, a paging library, a local cache and pull to refresh. The rule you need from the server is the one this topic keeps: a cursor that never repeats or skips an item while new posts arrive on top.

## Requirements and estimates

### Questions I would ask first

| Question | Assumption here |
| --- | --- |
| Follow (one way) or friends (both ways)? | Follow, so audiences can be huge |
| Newest first, or ranked? | Newest first, then I add ranking |
| How fresh? | A new post is visible within 10 seconds |
| Photos and video? | Yes, but the feed only carries URLs |
| Must it be perfect? | A late post is fine, a deleted post is not |

**Functional:** post, delete, follow and unfollow, read the feed page by page, like, show like counts.

**Non-functional:** p95 of a feed page under 200 ms. The feed should still open when ranking or counters are broken. A post from a person I blocked must never appear.

**Out of scope:** search, stories, ads, direct messages, and storing the photos, which is the Design a Media Upload and Processing Pipeline topic.

### Numbers

Assume 50 million registered users and 10 million daily.

| Item | Calculation | Result |
| --- | --- | --- |
| Feed pages | 10M x 20 a day | 200M a day, about 2,300 a second |
| Feed peak | 3 x the average | about 7,000 a second |
| New posts | 1M a day | about 12 a second |
| Feed entries to write | 1M x 200 followers | 200M a day, about 2,300 a second |
| One celebrity post | 5M followers | 5M entries |

Conclusions:

1. **Reads win by far**: 200 pages are read for each post. It pays to prepare the feed.
2. **The average hides the danger.** 2,300 entries a second is easy for Redis. One post with 5 million followers is not: at 50,000 entries a second it takes 100 seconds, and everybody else's posts wait behind it.
3. The posts themselves are small: 1M a day x 1 KB is 1 GB a day. The text of a post is stored **once**. Feeds hold only ids.

## API

| Endpoint | Notes |
| --- | --- |
| `GET /v1/feed?cursor=&limit=20` | One page and `next_cursor` |
| `POST /v1/posts` | With an idempotency key, returns the post |
| `DELETE /v1/posts/{id}` | Soft delete |
| `PUT /v1/users/{id}/follow` | `PUT`, so a retry is harmless |
| `PUT /v1/posts/{id}/like` | Same reason |

```json
{
  "items": [
    {
      "id": "904",
      "author": {"id": "7", "name": "Sara", "avatar": "https://cdn.example.com/7.webp"},
      "text": "First bread of the winter",
      "media": [
        {"url": "https://cdn.example.com/31_720.webp", "width": 720, "height": 540}
      ],
      "counts": {"likes": 128, "comments": 9},
      "viewer": {"liked": true}
    }
  ],
  "next_cursor": "eyJiIjogOTA0fQ"
}
```

Three details that a mobile engineer notices:

- **Everything for the first paint is inside.** Author, sizes and counts come with the post, so the app doesn't make 20 more calls.
- **Width and height are included**, so the list doesn't jump when images load.
- `viewer` depends on who asks. The rest of the post is the same for everybody and can be cached for everybody.

## Data model

```python
import os
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, create_engine, func, select, true
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    follower_count: Mapped[int] = mapped_column(default=0)
```

```python
class Follow(Base):
    __tablename__ = "follows"
    follower_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    followee_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    __table_args__ = (Index("ix_followers", "followee_id", "follower_id"),)


class Post(Base):
    __tablename__ = "posts"
    id: Mapped[int] = mapped_column(primary_key=True)
    author_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    text: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    deleted_at: Mapped[datetime | None]
    __table_args__ = (Index("ix_author_posts", "author_id", "id"),)
```

`follows` is read in two directions, so it needs two indexes. The primary key answers "whom do I follow?". `ix_followers` answers "who follows me?", which fan-out needs.

The post id grows with time, so sorting by id is sorting by time. With one database, an identity column is enough. With several, use an id that starts with a timestamp, such as UUIDv7.

Likes are a table with the primary key `(user_id, post_id)`, so one person can like a post only once. The number of likes is kept separately, as we will see.

## High-level architecture

```mermaid
flowchart TD
  App["Mobile app"] --> API["Feed and post API"]
  API --> PG["Postgres: posts, follows"]
  PG -->|outbox| W["Fan-out workers"]
  W --> R["Redis: timelines of ids"]
  API -->|read ids| R
  API --> C["Redis: post cache"]
  API --> RK["Ranking"]
```

**Writing.** The API saves the post and an outbox row in one transaction, then answers `201`. The author sees the post at once, because the app adds it locally. A fan-out worker pushes the post id into the timelines of the followers.

**Reading.** The API takes a list of ids from Redis, adds posts of celebrities, loads the posts, removes what this viewer may not see, and returns a page.

A **timeline** is just a list of post ids per user. It is a cache: every timeline can be rebuilt from Postgres. This one decision makes failures much easier.

## Deep dive 1: fan-out, on write, on read, or both

### The read-time query

The pull version is worth writing well. It is the first version of the product, the way to rebuild a lost timeline, and the fallback.

The simple `WHERE author_id IN (...) ORDER BY id DESC LIMIT 20` can make Postgres read all posts of all 300 people and sort them. A **lateral join** asks a better question: for each person I follow, give me only the latest few. The index answers that directly.

```python
def pull(session, user_id: int, limit: int, before: int | None = None) -> list[int]:
    latest = (
        select(Post.id)
        .where(Post.author_id == Follow.followee_id, Post.deleted_at.is_(None))
        .order_by(Post.id.desc())
        .limit(limit)
    )
    if before is not None:
        latest = latest.where(Post.id < before)
    recent = latest.correlate(Follow).lateral("recent")
    query = (
        select(recent.c.id)
        .select_from(Follow)
        .join(recent, true())
        .where(Follow.follower_id == user_id)
        .order_by(recent.c.id.desc())
        .limit(limit)
    )
    return list(session.scalars(query))
```

With 300 followed people and a page of 20, Postgres reads at most 6,000 index entries instead of every post they ever wrote.

Now some data: user 1 follows Sara (2), Omar (3) and a celebrity (4).

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Session = sessionmaker(engine)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

with Session.begin() as session:
    session.add_all([
        User(id=1, name="Me", follower_count=0),
        User(id=2, name="Sara", follower_count=1),
        User(id=3, name="Omar", follower_count=1),
        User(id=4, name="Star", follower_count=5_000_000),
    ])
    session.flush()
    session.add_all([Follow(follower_id=1, followee_id=n) for n in (2, 3, 4)])
    session.add_all([Post(id=100 + n, author_id=2 + n % 3, text=f"post {n}")
                     for n in range(1, 10)])

with Session() as session:
    print(pull(session, user_id=1, limit=4))              # -> [109, 108, 107, 106]
    print(pull(session, user_id=1, limit=4, before=106))  # -> [105, 104, 103, 102]
```

### The two ways compared

| | Build at read | Build at write |
| --- | --- | --- |
| Cost of a post | One row | One entry per follower |
| Cost of a page | A query over 300 people | One Redis read |
| Freshness | Immediate | After the workers finish |
| Inactive users | Cost nothing | Cost as much as active ones |
| Follow, unfollow, delete | Correct by itself | Needs extra care |
| Weak point | People who read a lot | Authors with many followers |

### The hybrid

Use each one where it is cheap:

- **Normal authors** (below a limit, for example 10,000 followers): fan out at write time.
- **Celebrities**: no fan-out. Their latest posts are merged in when somebody reads.

It works because the two problems are opposite. Few authors are celebrities, so each reader follows only some of them. And because millions read the same celebrity, their recent post ids are perfect for a cache.

The limit is a setting, not a law. Too low, and each read merges many authors. Too high, and one post fills the queue.

### Skip people who are not there

40 of our 50 million users don't open the app today. Writing their feeds is wasted work and memory. So we keep timelines only for users who came back in the last days, and build the others on demand.

This has a trap. If a worker pushes one post into the timeline of an absent user, a timeline with **one** entry now exists. The next read finds it, thinks it is complete, and shows a feed with one post.

Redis has the exact command: `LPUSHX` pushes only if the list **already exists**.

```python
import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
CELEBRITY = 10_000   # followers
KEEP = 500           # ids per timeline
THREE_DAYS = 3 * 86_400


def fan_out(session, post_id: int, batch: int = 1_000) -> int:
    author = session.get_one(User, session.get_one(Post, post_id).author_id)
    if author.follower_count >= CELEBRITY:
        return 0
    last, reached = 0, 0
    followers = select(Follow.follower_id).where(Follow.followee_id == author.id)
    followers = followers.order_by(Follow.follower_id).limit(batch)
    while ids := session.scalars(followers.where(Follow.follower_id > last)).all():
        with r.pipeline(transaction=False) as pipe:
            for user_id in ids:
                pipe.lpushx(f"timeline:{user_id}", post_id)
                pipe.ltrim(f"timeline:{user_id}", 0, KEEP - 1)
            reached += sum(1 for size in pipe.execute()[::2] if size)
        last = ids[-1]
    return reached
```

A **pipeline** sends 2,000 commands in one network trip. Without it, this loop would spend nearly all its time waiting.

For an author with 9,000 followers, split the followers into jobs of 1,000, so several workers share them and a crash repeats only one part.

### List or sorted set?

Many designs use a Redis sorted set, with the time as score. It has no duplicates and is always sorted. But look at the memory for 500 ids of 64 bits:

```python
import os

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"])
r.delete("demo:list", "demo:zset")
ids = [7_000_000_000_000_000 + n * 4096 for n in range(500)]
r.lpush("demo:list", *ids)
r.zadd("demo:zset", {i: i for i in ids})
as_list = r.memory_usage("demo:list", samples=0)
as_zset = r.memory_usage("demo:zset", samples=0)
print(round(as_list / 1000), "KB")  # -> 5 KB
print(as_zset > 10 * as_list)       # -> True
r.delete("demo:list", "demo:zset")
```

The sorted set needed about 60 KB on a local Redis 7. For 10 million timelines that is 50 GB against 600 GB. A sorted set above 128 entries changes to a structure that is fast to search but large.

So we store a plain list and treat it as a **bag of ids**. The reader removes duplicates and sorts 500 numbers in Python, which takes microseconds. Duplicates happen when a job runs twice, so we need that step anyway.

> [!TRAP]
> A sorted-set score is a double, which is exact only up to 2 to the power of 53. Ids with 64 bits that contain a timestamp are often larger, so two different ids can get the same score. Use the milliseconds as the score, or don't use the score for ids at all.

## Deep dive 2: reading a page

### Collect the ids

```python
def home_ids(session, user_id: int) -> list[int]:
    key = f"timeline:{user_id}"
    ids = [int(i) for i in r.lrange(key, 0, -1)]
    if not ids:  # new user, long absence, or Redis lost the key
        ids = pull(session, user_id, KEEP)
        if ids:
            r.rpush(key, *ids)
    r.expire(key, THREE_DAYS)  # each visit keeps it alive
    return ids


def celebrity_ids(session, user_id: int, before: int | None = None) -> list[int]:
    stars = (
        select(Follow.followee_id)
        .join(User, User.id == Follow.followee_id)
        .where(Follow.follower_id == user_id, User.follower_count >= CELEBRITY)
    )
    recent = select(Post.id).where(Post.author_id.in_(stars))
    if before is not None:  # page two needs the 100 posts below the cursor
        recent = recent.where(Post.id < before)
    return list(session.scalars(recent.order_by(Post.id.desc()).limit(100)))
```

One small race remains in `home_ids`. A post that is fanned out between `pull` and `rpush` is missed, because the list doesn't exist yet. A second short `pull` after the write closes the gap. Two parallel rebuilds only create duplicates, which the reader removes.

In production, `celebrity_ids` reads the recent ids of each celebrity from a cache that all users share. The query here is what fills it.

### Load the posts and filter

The step from ids to full posts is called **hydration**. It is also the last gate for privacy.

```python
def hydrate(session, user_id: int, ids: list[int]) -> list[Post]:
    query = (
        select(Post)
        .join(Follow, (Follow.followee_id == Post.author_id)
              & (Follow.follower_id == user_id))
        .where(Post.id.in_(ids), Post.deleted_at.is_(None))
    )
    found = {post.id: post for post in session.scalars(query)}
    return [found[i] for i in ids if i in found]
```

`IN` returns rows in any order, so we put them back in the order of `ids`. The join removes posts of people I unfollowed a minute ago. Blocks and private accounts are checked in the same place.

This is a deliberate choice. After a delete or an unfollow, we do **not** search millions of timelines for old ids. The id can stay. The check at read time makes it invisible, and `LTRIM` removes it some day.

### Build a full page

If 3 of 20 posts are filtered out, a page with 17 is acceptable. But if a chatty person is unfollowed, whole pages can be empty, and some apps stop scrolling at an empty page. So we continue until the page is full:

```python
def feed_page(session, user_id: int, cursor: int | None, limit: int = 20):
    stars = celebrity_ids(session, user_id, before=cursor)
    ids = set(home_ids(session, user_id)) | set(stars)
    ordered = sorted((i for i in ids if cursor is None or i < cursor), reverse=True)
    page: list[Post] = []
    for start in range(0, len(ordered), limit):
        page += hydrate(session, user_id, ordered[start:start + limit])
        if len(page) >= limit:
            break
    page = page[:limit]
    next_cursor = page[-1].id if len(page) == limit else None
    return page, next_cursor
```

Let's use it. We read a page, then a new post arrives and an old one is deleted, and we continue with the cursor:

```python
r.delete("timeline:1")

with Session.begin() as session:
    page, cursor = feed_page(session, 1, None, limit=3)
    print([p.id for p in page], cursor)

with Session.begin() as session:
    session.add(Post(id=110, author_id=2, text="new"))
    session.flush()
    print("reached", fan_out(session, 110), "and again", fan_out(session, 110))
    session.get_one(Post, 105).deleted_at = datetime.now().astimezone()

with Session.begin() as session:
    page, _ = feed_page(session, 1, cursor, limit=3)
    print([p.id for p in page])
    page, _ = feed_page(session, 1, None, limit=3)
    print([p.id for p in page])
r.delete("timeline:1")
```

```text
[109, 108, 107] 107
reached 1 and again 1
[106, 104, 103]
[110, 109, 108]
```

The second page has no repeated post, although a new one arrived on top. The deleted 105 is gone. The double fan-out left a duplicate in Redis that nobody sees.

### After the 500th post

Very few people scroll that far. When the timeline is finished, the API continues with `pull(..., before=cursor)`. From a full timeline, also ignore celebrity posts that are older than its last id. Otherwise the page shows only celebrities there, and the cursor jumps over the normal posts in between. It is slower, but it is rare and always correct. The cursor for the app is an opaque string, so the server can change its content later.

### Hydration is where the reads go

7,000 pages a second x 20 posts are 140,000 posts a second. Popular posts repeat constantly, so a cache works very well. Load them with one `MGET` for the page, take the missing ones from Postgres with one query, and store them for some minutes.

Cache the shared part of a post. The part that depends on the viewer (`liked`, blocks) is loaded separately, one query for the page.

## Deep dive 3: ranking

"Newest first" has a problem: one person who posts 30 times a day hides everybody else. Ranking solves it in stages, each with fewer posts and more expensive work:

1. **Candidates**: about 500 recent ids, from the steps above.
2. **Features**: age, how often I react to this author, likes so far, type of media.
3. **Score**: a formula at first, later a model that predicts "will this person react?".
4. **Rules**: not two posts in a row from one author, nothing already seen.

```python
from dataclasses import dataclass


@dataclass(frozen=True)
class Candidate:
    id: int
    author: str
    age_hours: float
    affinity: float   # 0 to 1: how often I react to this author
    likes: int


def score(c: Candidate) -> float:
    freshness = 0.5 ** (c.age_hours / 6)       # half the value every 6 hours
    popularity = min(c.likes, 1_000) / 1_000
    return freshness * (1 + 2 * c.affinity + popularity)
```

The rule about authors is applied after the score:

```python
def rank(candidates: list[Candidate]) -> list[int]:
    waiting = sorted(candidates, key=score, reverse=True)
    result, last_author = [], None
    while waiting:
        pick = next((c for c in waiting if c.author != last_author), waiting[0])
        waiting.remove(pick)
        result.append(pick.id)
        last_author = pick.author
    return result


posts = [
    Candidate(1, "shop", 1, 0.0, 40),
    Candidate(2, "shop", 2, 0.0, 30),
    Candidate(3, "sister", 5, 0.9, 3),
    Candidate(4, "friend", 20, 0.5, 900),
]
print([(c.id, round(score(c), 2)) for c in posts])
print(rank(posts))
```

```text
[(1, 0.93), (2, 0.82), (3, 1.57), (4, 0.29)]
[3, 1, 4, 2]
```

The sister's post wins although it is older. Post 4 moves ahead of post 2, because the rule doesn't allow two posts from the shop in a row.

### Paging over a ranked list

A score changes every minute, so "scores below 0.93" is a bad cursor: posts would repeat or disappear. Instead, take a **snapshot**. The first request ranks the candidates, stores the ordered ids in Redis under a random session id for 30 minutes, and returns page one. The cursor contains the session id and a position.

Pull to refresh starts a new session. If the snapshot has expired, the server makes a new one and leaves out posts that the app reports as seen.

> [!SENIOR]
> Ranking must be allowed to fail. Give it a time budget, for example 50 ms, and return the newest-first order when it is late. Say this without being asked. It shows that you know which part of the product is essential (posts) and which is an improvement (their order).

## Likes and other counters

A popular post gets thousands of likes a minute. If each like updates `posts.like_count`, all of them wait for the same row lock.

- Insert one row into `likes`. The primary key stops double likes.
- An event goes to a worker. It counts for a few seconds and then adds the sum with one `UPDATE`.
- Feeds read the count from the cache. A number that is 5 seconds late is fine.
- A nightly job compares the counter with the real number of rows and repairs it.

The app shows the user's own like immediately, without waiting for the server.

## Failure modes

| Failure | Effect | Answer |
| --- | --- | --- |
| Redis loses timelines | Slow first page | Rebuild with `pull`, limit parallel rebuilds |
| Fan-out workers are behind | New posts come late | Alert on lag, add workers |
| Ranking is down | Newest first | Time budget and fallback |
| Counters are down | Old numbers | Show the cached number |
| Postgres primary is down | No posting | Replicas and the cache still serve feeds |

The first line is the dangerous one. If a full Redis node is lost, 7,000 rebuilds a second hit Postgres. Protect it: a replica for Redis, a limit on parallel rebuilds, and an old page from the app's own cache while the user waits.

## Scaling

- **Redis**: spread timelines over shards by user id. Keep post cache and timelines in separate clusters, since they have different sizes and different risks.
- **Postgres**: read replicas for hydration. Posts of the last seconds may not be there yet, so a missing id is skipped and not cached as "deleted".
- **Later**: shard posts by author. A page then asks several shards, which is acceptable because the cache answers most of it.
- **Regions**: keep timelines near the user and copy posts between regions. A delay of a few seconds is fine.

## Security, observability and rollout

**Privacy.** The check for blocks, private accounts and deleted posts happens at read time, on the server, for each page. A cache entry never decides who may see a post. Photo URLs of private accounts are signed and short-lived.

**Metrics:**

- fan-out delay: from `created_at` to the last timeline, p50 and p99
- p95 of a page, split into ids, hydration, ranking
- share of pages that needed a rebuild, and cache hit rate
- posts per page after filtering, and empty pages

For ranking, watch the product: sessions, hides, reports. More taps with more "hide this" is not a success.

**Rollout.** Start with `pull` only. Then write timelines without reading them, and compare both results for a sample of users. When they match, move readers with a flag: 1%, 10%, 100%. `pull` stays as the fallback, so turning the flag off is always safe.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with Kafka, Redis and sharding.** With 20,000 users, the lateral query with a good index is enough for years. Give this first version, say at which number it breaks, and then add fan-out.

> [!TRAP]
> **Copying the whole post into each timeline.** An edit or delete must then change 200 or 5 million copies. Store ids, and load the post when reading.

> [!TRAP]
> **Offset pagination.** New posts push everything down, so page two repeats items from page one. Use the last id, or a snapshot for ranked lists.

> [!TRAP]
> **Treating Redis as the only copy.** A timeline must be possible to rebuild from Postgres. If it is not, a lost Redis node is lost user data.

## Interview questions

### Q1. Fan-out on write or on read: which do you choose?

Both. For normal authors I write the post id into the followers' timelines, because we read 200 pages for each post. A page is then one Redis read plus loading the posts.

For authors above a limit, say 10,000 followers, I don't. Their recent posts come from a shared cache and are merged when somebody reads.

I also write only for users who were active lately. The others get a timeline when they return.

But I would start with read time only. It is one query, it is always correct, and it stays in the system as the fallback. I add fan-out when the p95 of the feed or the load on the database says so.

### Q2. A person with 5 million followers posts. Walk me through it.

The API saves the post and the outbox event and answers in some milliseconds. The worker sees that the author is above the limit and stops. So there are no 5 million writes.

The id goes into the author's recent list in the cache. Within seconds, all readers who follow this person merge it in.

The new problem is reading: millions load the same post in a few minutes. It is one hot key. One Redis shard may not be enough, so each API process keeps the hottest posts in its own memory for a few seconds. The photo comes from the CDN.

If they also trigger a push notification to everybody, that is a campaign with its own lane and speed limit, as in the notification service.

### Q3. How do you make sure that scrolling doesn't repeat or skip posts?

The cursor is a position in the data, not a count. For newest first, it is the id of the last post on the page, and the next page asks for smaller ids. New posts have larger ids, so they don't move anything.

For a ranked feed the order itself changes, so I freeze it. The first request stores the ordered ids for this session, and the cursor is the session id plus a position.

Filtering happens after paging, so I load more until the page is full.

The app should still remove duplicates by id. A refresh while an old page is loading can mix two sessions, and that is cheap to fix on the client.

### Q4. What is wrong with this endpoint?

```python
@app.get("/feed")
def feed(user: CurrentUser, session: SessionDep, page: int = 0) -> list[PostOut]:
    ids = [f.followee_id for f in user.following]
    posts = session.scalars(
        select(Post).where(Post.author_id.in_(ids))
        .order_by(Post.created_at.desc())
        .offset(page * 20).limit(20)
    ).all()
    return [PostOut(text=p.text, author=p.author.name, likes=len(p.likes))
            for p in posts]
```

Several things. `p.author` and `p.likes` are lazy, so there are up to 40 extra queries. And `len(p.likes)` loads every like of a post only to count it. I would load authors with `selectinload` or a join, and use a stored count.

`offset` repeats posts when new ones arrive and gets slower on each page. I would use a keyset cursor with `created_at` and `id`.

Deleted posts and blocked users are not filtered. That is a privacy bug and I would fix it first.

Loading all follows into Python is also unnecessary, since a subquery or a lateral join does it in the database.

### Q5. A user follows somebody new. What happens to the timeline?

They expect to see posts from this person immediately. So on follow, I take the last 20 or so ids of the new author and add them to the timeline. The reader sorts, so the order is right.

The simple alternative is to delete the timeline. The next read rebuilds it from Postgres with the new author included. It is a bit slower once, and it is very hard to get wrong. I would start with that.

For unfollow I do nothing in Redis. The join in hydration checks the current follow and removes the posts.

If the new author is a celebrity, both cases need no work, because these posts are merged when reading.

### Q6. A user deletes a post, and it is in 200 timelines. How do you remove it?

I don't remove the ids. I mark the row as deleted and delete the cached post. When a timeline contains the id, hydration finds a deleted post and skips it.

The order matters: first commit in Postgres, then remove the cache entry. A reader in between can put the old version back, so the entries also have a short lifetime. For legal removals I add a small "never show" set, which each page checks.

The photo needs its own step: delete the object and purge the CDN, otherwise the old URL still works.

Phones have a local cache too. The app removes a post when it is missing in the next refresh of that range.

### Q7. How large is the timeline cache, and how do you reduce it?

500 ids in a Redis list take about 5 KB. For 10 million active users that is 50 GB, and about 100 GB with a replica. That fits in a small cluster.

The first saving is to keep only active users. The second is the structure: a sorted set with 500 entries needs about ten times more. The third is fewer ids. If only 2% of people scroll beyond 200 posts, I keep 200 and use the database after that.

I would measure how deep people scroll before choosing the number, because memory grows directly with it.

### Q8. The fan-out queue is 20 minutes behind. What do you do?

Users see old feeds, but nothing is lost. First I look at the cause: more posts, slower work, or one very large author.

Fast help: lower the celebrity limit with the setting. The largest authors leave the queue at once, and readers pay a little more. Then I add workers, if Redis has room for them.

If the queue holds old jobs, the order is also a question. A post from 20 minutes ago matters less than one from now, so I could handle new jobs first.

Afterwards I would put large and small authors in separate queues, so that one post with 9,000 followers never delays a post with 50. And I would alert on the delay, not on the queue length.

### Q9. How would you test this system?

The pure parts are easy: ranking, merging and cursors are functions. A property-based test is a good fit: for any set of posts, reading all pages gives each visible post exactly once.

For the rest, I use a real Postgres and a real Redis. The key test compares two answers: the feed from timelines must equal the feed from `pull` after random follows, posts and deletes.

In production, the same comparison runs for a small sample of users, and I graph the differences. It finds the errors that I didn't imagine.

For load, I replay realistic data. With equal numbers of followers for everybody, the test would never find the celebrity problem.

### Q10. Where does the machine-learning model fit, and what do you need before you have one?

It replaces the score function, nothing else. The stages stay: candidates, features, score, rules. So a team can begin with a formula and change it later without touching the feed.

What I need first is data. For each impression I log which post was shown, at which position, with which features, and what the user did. Without the position, a model learns that posts at the top are good because they were at the top.

It runs with a time budget and scores all candidates in one batch call. If it is late, the formula answers.

And each change is an experiment with a control group. A newest-first option for users is also a good safety net.

### Q11. Would you use a graph database for follows?

No. The two questions here are "whom do I follow" and "who follows me". Both are one step in the graph, and each is a single index range in Postgres.

A graph database helps with deeper questions, such as "friends of friends who like climbing". For suggestions like that, I would calculate the results in a batch job at night and store them, since they don't need to be fresh.

One more database means backups, upgrades and knowledge for the team. I need a stronger reason than "the data looks like a graph".

At a very large size, companies build special stores for this, but mostly a cache in front of a relational database. That is a step I can also take later.

### Q12. How does the feed behave on a bad mobile network?

I plan it with the app. The app stores the last page and shows it at once, then refreshes. So the user never waits for an empty screen.

The page is small: 20 items of about 1 KB, compressed. Images have several sizes, and the app chooses by width. The next page is requested before the user reaches the end.

A retry is safe because the same cursor gives the same page. Posting uses an idempotency key, so a lost answer doesn't create two posts.

On the server I allow old data: if the refresh fails, I answer with what is in the cache. For a feed, an older page is better than an error.

### Q13. You are asked to move from newest-first to ranked. How do you lead that?

First I ask what should improve, and I agree on a few numbers: people who return after a week, hides, reports. "More time in the app" alone can be reached with bad content.

Then small steps. First log impressions and actions with the current order. Then ship the rule against many posts from one author, because it is cheap and solves the loudest complaint. Then the formula for 5% of users against a control group.

I keep a switch to newest-first, for users and for incidents.

I also involve support and trust teams early, since they will get the question "why don't I see my friend's posts?". An internal page that shows the score and its parts for one feed pays for itself in the first week.

## Recap

- The question is when to work: at read time, at write time, or both.
- Normal authors: push the id to followers. Celebrities: merge at read time. Absent users: build on return.
- Timelines hold ids only, and each one can be rebuilt from Postgres.
- `LPUSHX` avoids half-built timelines. A list needs a tenth of the memory of a large sorted set.
- Check deletes, blocks and follows when reading, not by cleaning millions of lists.
- Cursor: last id for newest first, snapshot plus position for ranked feeds.
- Ranking works in stages: candidates, features, score, rules. It has a time budget and a fallback.
- Count likes in groups, and accept a number that is a few seconds old.
- Start with the pull query, compare in shadow, then move readers with a flag.
