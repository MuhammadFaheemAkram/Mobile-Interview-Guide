---
title: Storage
summary: "Where each kind of data lives on the phone and on the server, and which copy is the real one. How to choose a split key, move big files, and delete something everywhere."
level: senior
tags: [system-design, storage, postgres, sqlite, files]
checked: 2026-12-23
---

## Overview

Overnight, a phone runs out of space. In the morning, its insurance app opens normally, and every claim is there. But six photos of a broken ceiling are grey boxes, marked "Waiting for upload". To make room, the system had emptied the app's cache folder. The other photos are safe on the server. These six existed nowhere else, and the ceiling is already repaired.

A design has at least eight places to put data: four on the phone, four on the server. Candidates name products. A senior answer names **owners**.

The idea: **for every fact, one place is right, and all others are copies.** Once you know which one is right, the rest follows: which copies may be thrown away, who wins when two disagree, and where a delete has to start.

On the phone this has a twist. Most of what it holds is a copy of the server. But for a photo that isn't uploaded yet, or an edit in the outbox, the phone is the owner, and it must be treated like one.

## Where things live

On the phone, four kinds of storage answer almost everything:

| Store | For | Never for |
| --- | --- | --- |
| Key-value settings | Theme, last open tab, flags | Tokens, long lists |
| Secure storage (Keychain, Keystore) | Refresh token, encryption keys | Large values |
| SQLite | Everything you list, filter or edit offline | Photos and videos |
| Files | Photos, videos, downloads | The only record of what the file is |

The rule between the first and the third: a key-value store is for small things that you read **whole**. When you sort, filter, or change two things together, you want a database.

Files have two kinds of folders. The system may empty **cache** folders when the phone is full. **Data** folders stay. A downloaded photo belongs in the first. A photo that waits for upload belongs in the second. This one choice decides whether a user can lose a picture.

On the server:

| Store | For | Is it the owner? |
| --- | --- | --- |
| Postgres | Users, orders, messages, permissions | Yes. Start here |
| Object storage (such as S3) | Photos, videos, exports | Yes, for the bytes |
| Key-value (such as Redis) | Hot copies, counters, who is online | No |
| Search index | Finding by words | No, built from Postgres |

One Postgres goes further than most candidates think. Each more store is one more thing to run, to back up, and to keep in step. So add one only when you can say what Postgres does badly for you, with a number.

Details are on [storing secrets](/compare/store-secrets) for the phone, and [scaling Postgres](/python/databases-and-sqlalchemy/scaling-postgres) for the server.

## One owner, many copies

A simple test for any store in your drawing: **"What if I delete it now?"** If the answer is "it gets slow, and then it fills again", it's a copy. If it's "we lose something", it's an owner. An owner needs backups. A copy needs a way to be rebuilt.

Three rules follow:

- **Writes go to the owner first.** Then the change travels to the copies: Redis, the search index, the phones. A queue carries it, as in [Queues](/system-design/building-blocks/queues). If you write to Postgres and the index in one request, one of the two will fail one day, and they will disagree quietly.
- **A copy never decides.** The search index may say that a flat is free. The booking itself is checked and written in Postgres, in one transaction.
- **A copy says how old it is.** Keep the version of the owner in it. Then an old update that arrives late can be ignored.

On the phone, the same rules look like this. The screen reads the local database, and network code only writes into it. The server owns what is confirmed. The outbox owns what isn't sent yet. When the disk is full, or the database has to be built again, the first group can go and the second can't.

> [!TIP]
> Use one database file and one folder for each signed-in account. Sign-out then deletes one file and one folder. Look into the outbox first: send what waits, or ask the user before it's lost. If accounts share tables, every query needs the right filter, and the one that forgets it shows Ana's chats to Ben.

## Choosing a split key

Someday one server isn't enough, and you put rows on several. The **split key** says which row goes where. You choose it now, even if you split in three years, because it shapes your ids, your indexes and your API.

A good key passes three tests:

1. **Almost every query knows it.** Otherwise each question goes to all servers.
2. **The pieces are similar in size.** One huge customer on one server is a problem that no more servers can fix.
3. **It never changes for a row.** Otherwise rows have to move.

| App | Key | What gets harder |
| --- | --- | --- |
| Chat | Conversation | "All my chats" needs its own list per user |
| Notes, files | Owner | Things shared with others |
| Shop orders | Customer | The seller's list of orders |
| Wallet | Wallet | A transfer between two of them |

The third column is the honest part. A key makes one question cheap and another one expensive. You solve the second with a copy: the order is stored under the customer, and a job writes a short line into the seller's list. Now the seller's list may be some seconds late, and you should say so.

**The key belongs in the contract.** `GET /conversations/42/messages/9` tells the server where to look. `GET /messages/9` doesn't. Phones keep old versions for months, so put it into the path from the start, even with one database.

For the split itself, don't use `hash(id) % servers`. With one server more, most rows move. Use many small buckets and a table that says which server has which bucket.

## Big files take another road

```mermaid
flowchart TB
  subgraph APP["App"]
    DB["Local database"] <--> UP["Uploader"]
  end
  subgraph SRV["Server"]
    API["API"] --> PG["Postgres"]
    ST["Object storage"] --> CDN["CDN"]
  end
  UP -->|"1, 3"| API
  UP -->|2| ST
```

1. "I want to upload a photo." The API checks the user and answers with a **signed URL**.
2. The phone sends the bytes straight to object storage.
3. "It's there." The API checks the object, and only now marks the photo as ready.

The API never touches the bytes, so 100 slow uploads don't block 100 normal requests. The phone gets a path that can continue after a break, if large files go up in parts.

A signed URL sounds like magic. It's a permission slip with a stamp that can't be copied onto another slip:

```python
import hashlib
import hmac

SECRET = b"only the server and the storage know this"


def sign(method, key, expires):
    text = f"{method} {key} {expires}"
    return hmac.new(SECRET, text.encode(), hashlib.sha256).hexdigest()


def make_url(method, key, now, seconds=300):
    expires = now + seconds
    stamp = sign(method, key, expires)
    return f"/{key}?expires={expires}&signature={stamp}"


def allowed(method, url, now):
    """The storage runs this. It needs no database and no user."""
    path, query = url.split("?")
    values = dict(part.split("=") for part in query.split("&"))
    good = sign(method, path[1:], values["expires"])
    same = hmac.compare_digest(good, values["signature"])
    return same and now <= int(values["expires"])


url = make_url("GET", "photos/81.jpg", now=1000)
print(allowed("GET", url, now=1200))                       # -> True
other = url.replace("photos/81", "photos/82")
print(allowed("GET", other, now=1200))                     # -> False
print(allowed("PUT", url, now=1200))                       # -> False
print(allowed("GET", url, now=1301))                       # -> False
```

Another file, another action, or too late: no entry. Real storage signs more fields, but the idea is the same. Notice also what is **not** checked: who is asking. Whoever has the link can use it until it ends. So keep it short, and out of your logs. For private photos, the CDN must check the signature too, before it answers from its cache. Otherwise a dead link still opens the photo.

**Two traps sit between the app and the storage.**

- **The link changes, the photo doesn't.** Each answer of the API holds a new signed URL. An image cache on the phone that uses the full URL as its key never finds anything, and loads every photo again. Use the object's own key, such as `photos/81.jpg`, inside the folder of the account.
- **The upload starts later than you think.** With a background upload, the system may start when the phone is on Wi-Fi, an hour from now. A link for five minutes is dead by then. Give uploads more time, and when the storage refuses, ask the API for a new link. It isn't an error to show.

## Keeping and deleting

A file and its database row can't be written in one transaction. So one of them comes first, and a crash in between leaves you with half. Choose which half:

- **Create: file first, row last.** If the row exists earlier, as "waiting", then its "ready" mark comes last. After a crash there is a file that nobody knows. It costs a little money, and a nightly job removes it. That job takes only files that are some days old. A younger one may belong to a phone that hasn't said "it's there" yet.
- **Delete: row first, file last.** Again, the worst case is a file that nobody knows.

The other order gives you a row that points to nothing, and a user who sees a broken picture. The rule is the same on the phone, between SQLite and its folder.

Deleting is harder than it looks, because the data is in all those copies:

| Place | How it goes away | When |
| --- | --- | --- |
| Postgres | An empty tombstone, then no row | At once, then after about 90 days |
| Object storage | A job deletes the object | Minutes |
| CDN | A purge. Its own time may be a year | Minutes |
| Search, Redis | The same event as every change | Seconds |
| Other phones | The tombstone in [Sync](/system-design/building-blocks/sync) | When they come back |
| Backups | They run out | After weeks |

Say the last two lines aloud. When a user asks "is my photo gone?", the true answer is "from our service now, from your old tablet when it connects, from our backups within a month". Agree on that sentence with the legal team before you promise something else on a button.

**On the phone, decide what stays.** Text is small, so keep it. Photos and videos need a limit, for example 500 MB, and the ones that weren't opened for the longest go first. Things that the user downloaded on purpose don't count. Never delete what isn't uploaded.

## In a design round

> "Postgres owns the facts, and object storage owns the files. Redis and the search index are copies that I can rebuild. On the phone, SQLite is what the screen reads, tokens are in secure storage, and photos are files. The one thing that only the phone has is the outbox, so it's never in a cache folder. Files go straight to storage with a signed URL, and the row is marked ready last. I put the owner id in every key and path, so we can split later."

Where it comes back:

- [Social Feed](/system-design/app-and-server-cases/social-feed): photos in object storage, posts in Postgres, feeds as copies.
- [Video Streaming](/system-design/app-and-server-cases/video-streaming): downloads on the phone, with a limit and an end date.
- [File Sync](/system-design/more-cases/file-sync): the list of files and the bytes travel on two roads.
- [Payments and Wallet](/system-design/app-and-server-cases/payments-and-wallet): one owner, and no copy may decide.

## Pitfalls and interview traps

> [!TRAP]
> **"Images go into the database."** Then every backup, every replica and every restore carries them. Postgres keeps the key of the file, its size and its owner. The bytes live in object storage.

> [!TRAP]
> **Unsent work in a cache folder.** The user takes 40 photos in a cellar without network. The phone gets full, the system empties the cache folders, and the photos are gone. Nobody else had them.

> [!TRAP]
> **A full path in the local database.** On iOS, the path of the app's folder can change with an update. After it, every saved photo looks lost. Store the part inside the folder, and build the full path when you need it.

> [!TRAP]
> **Five kinds of database on day one.** Each one needs somebody who can repair it at night. The interviewer will ask what happens when two of them disagree. With one Postgres, that question doesn't exist.

## Interview questions

### Q1. How do you decide where a piece of data lives on the phone?

I ask three things. Is it secret? Then it goes to the Keychain, or is encrypted with a Keystore key. Is it large, like a photo? Then it's a file, and the database only holds its name. Do I search, sort or change it together with other things? Then SQLite. If it's none of these, and small, a key-value store is fine.

Then one more question that people forget: can I get it back? If the server has it, a cache folder is fine, and the system may delete it. If it's only here, such as an unsent photo, it must be in a folder that the system doesn't clean. That question matters more than the first three, because a wrong answer loses the user's work.

### Q2. Why not simply store everything in one Postgres?

For a long time I would. One database gives me transactions, joins and one backup, and it handles far more than most products need.

Three things leave early. Files go to object storage, because they make backups and memory heavy and gain nothing from a table. Hot, short-lived values, such as who is online, go to Redis, because losing them doesn't matter. And search by words moves out when Postgres' own text search isn't good enough for the ranking we want. Each step needs a reason that I can measure. I pay for a second store on the day when the two say different things.

### Q3. What makes a good split key, and how do you find it?

I write down the five most frequent queries and look for the value that is in almost all of them. In a chat it's the conversation. In a notes app it's the owner.

Then I check the largest piece. If one customer has 30 percent of all rows, that customer alone fills a server, and I need a finer key for such cases. And the value must never change for a row. After that I say what gets worse. With orders under the customer, the seller's list needs a copy that is a little late. If the interviewer accepts that delay, the key is right. If not, I look again.

### Q4. Walk me through an upload of a large video from a phone.

The app asks the API for permission. The API checks the user and the size, makes a row with "waiting", and returns signed links. The phone sends the video in parts straight to object storage, through the system's own upload service, so it can go on when the app is in the background.

If the connection breaks, only one part is lost, and the phone asks which parts have arrived. At the end it tells the API. The API looks at the real object, not at what the phone says, and moves the row on to processing. Others see the video only when the row says "ready". So a half upload is never visible, and a file without an owner is cleaned up later.

### Q5. A signed URL leaks. How bad is it, and how do you limit the damage?

Whoever has it can do that one thing with that one file until it ends. They can't list other files, and a download link can't be used to upload. So with a five-minute link for one photo, the damage is small.

It gets bad when links live for days, or when a link allows writing to a place that others read from. So I keep downloads short, use a fresh random name for each upload, and never write full links into logs or analytics. If a file is truly sensitive, I'd send the request through the API instead, where I can check the user each time, and accept that my servers carry the bytes.

### Q6. The search index and the database disagree. Who is right, and how did it happen?

The database is right, always. The index is a copy.

It happens when a request writes to both. One write succeeds, the other times out, and nobody notices. So I write only to Postgres, and save "product 7 changed" in the same transaction. A worker reads that and updates the index, and tries again until it works. It also compares the version, so a late old update doesn't replace a newer one. As a safety net, I can rebuild the whole index from Postgres. If I can't do that in some hours, the index has secretly become an owner.

### Q7. A user deletes their account. Where is their data, and how do you get rid of it?

I start with the owner. The account is marked as deleted in Postgres, and from that moment nobody can sign in or see anything. One event goes out, and each part removes its own: files, search, caches, the lists of other users.

Each step can be repeated, and a table records which ones are done, because one of them will fail. The user's own phones clear themselves when they next connect. Backups keep the data until they run out, so I'd tell the user that time honestly. If we restore a backup in those weeks, the deletions must run again. For that I keep a list of deleted ids outside the backup, with nothing else in it. Inside, it would go back in time too.

### Q8. The phone's disk is full. What does your app do?

First, it doesn't break. A write can fail at any time, so the app catches that and still opens. It must not crash at each start.

Then it makes room in a fixed order: images that can be loaded again, then old pages of lists, then videos that were watched. Downloads that the user made on purpose I'd ask about. Unsent work never goes. I'd rather refuse a new photo with a clear message than delete an old unsent one quietly. I also keep the cache under a limit from the start, because an app that shows 6 GB in the settings is the first one to be deleted.

### Q9. How do you change the local database when old versions of the app are still out there?

Each phone goes from its own old version to the new one, and may skip five releases. So I write one step per version, run them in order, and test each path with files from real old versions.

I only add columns or tables where I can. The risky moment is data that exists only on the phone. A failed change of a copy isn't a tragedy: delete it and load it again. A failed change of the outbox loses work. So the outbox stays simple, holds its own format number, and I try to send it before a big change. The server's side is easier: it still accepts the old format for some months.

### Q10. When would you choose something other than SQLite for data on the phone?

When there is almost nothing to store: five settings don't need tables. When the content is a file by nature, like a photo or a document. And when several people edit one document at once, I'd store the state of the library that merges the edits, as one value per document.

For the rest, SQLite is my default, directly or through the platform's own layer. It has transactions, and that is the point: the edit and its outbox row are saved together or not at all. A key-value store that is ten times faster doesn't help if it can't promise that.

## Recap

- For every fact, one place is right. All others are copies that can be rebuilt.
- Ask "what if I delete it now?" of every store in the drawing.
- What isn't uploaded exists only on the phone. Never keep it in a cache folder.
- Key-value for small things read whole, SQLite for lists and edits, files for bytes, secure storage for tokens.
- Write to the owner, and let an event carry the change to the copies.
- A split key is in almost every query, gives similar pieces, and never changes.
- Put the split key into paths and ids now, even with one database.
- Big files go straight to storage with a signed URL. On the phone, cache them by the object's key.
- Create: file first, row (or its "ready" mark) last. Delete: row first, file last.
- A delete isn't finished until old phones and backups have forgotten it.
