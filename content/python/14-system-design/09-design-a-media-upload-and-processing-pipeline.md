---
title: Design a Media Upload and Processing Pipeline
summary: "Photos and videos from phones on bad networks: direct and resumable uploads to object storage, a worker pipeline that survives crashes, and the CDN bill that decides most choices."
level: senior
tags: [system-design, media, s3, workers, cdn, sqlalchemy]
checked: 2026-12-23
---

## Overview

> "Users post photos and videos from the mobile app. Videos can be up to 2 GB. After the upload, everybody can watch them on any device. Design the backend from the upload button to the playing video."

Three problems hide in this sentence:

1. **Getting the file in.** A 2 GB upload on a train will be interrupted. It must continue, not start again.
2. **Changing the file.** A raw phone video is too large and doesn't play everywhere. We must make smaller versions, and that takes minutes of heavy CPU work.
3. **Getting the file out.** Millions of views cost far more than one upload.

One idea carries the design: **the API never touches the bytes.** Python services handle small JSON messages and states. Object storage (such as S3), worker machines and a CDN handle the files.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you know the client side: a background `URLSession` uploads only from a file on disk, and Android wants WorkManager for this. The server must fit that: an upload in parts, URLs that are still valid when the system wakes the app, and an endpoint that answers "which parts do you already have?"

## Requirements and estimates

### Questions I would ask first

| Question | Assumption here |
| --- | --- |
| How large and how long? | Photo up to 25 MB, video up to 2 GB |
| How fast must it be visible? | Photo in 5 seconds, 1-minute video in 1 minute |
| Public or private? | Both |
| Do we keep the original? | Yes, for later formats |
| Is there moderation? | Yes, before others can see it |

**Functional:** upload with resume, progress, cancel, processing status, several sizes and qualities, delete.

**Non-functional:** an upload that the app calls finished is never lost. A broken file can't stop the pipeline. A viewer waits less than 2 seconds for a video to start.

**Out of scope:** live streaming, video editing, recommendations.

### Numbers

Assume 10 million daily users, 1 million photos a day (3 MB each) and 50,000 videos a day (1 minute, 100 MB each).

| Item | Calculation | Result |
| --- | --- | --- |
| Upload volume | 3 TB + 5 TB | 8 TB a day, about 740 Mbit/s |
| Uploads | 1.05M a day | about 12 a second, 36 at peak |
| Stored with variants | 8 TB + about 3.5 TB | about 4 PB a year |
| Video CPU | 50,000 x 5 core-minutes | about 175 cores, 500 at peak |
| Delivery | 10M users x 60 MB | 600 TB a day |

(The CPU figure, 5 core-minutes for one minute of video in all qualities, is a guess. I would measure it first, because it depends on codec and settings.)

Conclusions:

1. **The API is tiny.** 36 uploads a second is nothing, if the bytes don't pass through it.
2. **Processing is a queue problem.** The number of cores follows the length of the queue.
3. **Delivery is 75 times larger than upload.** The CDN bill will be the largest cost, so smaller files save more than any clever server.

## API

| Endpoint | Does |
| --- | --- |
| `POST /v1/uploads` | Creates the media row, returns the plan |
| `POST /v1/uploads/{id}/urls` | Signed URLs for the part numbers in the body |
| `GET /v1/uploads/{id}` | Which parts have arrived |
| `POST /v1/uploads/{id}/complete` | Finish, start processing |
| `GET /v1/media/{id}` | Status and variants |
| `DELETE /v1/media/{id}` | Cancel or delete |

The app sends kind, size and content type. The answer is a plan:

```json
{
  "media_id": "81",
  "part_size": 8388608,
  "part_count": 12,
  "expires_at": "2026-12-24T10:00:00Z"
}
```

Later, `GET /v1/media/81` returns `processing`, or `ready` with a poster image and a playlist URL. The app can poll every few seconds with increasing delay, or wait for a push for long videos. A post can already be created with this `media_id`. It becomes public when the media is ready.

## Data model

```python
import os
from collections import defaultdict
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, create_engine
from sqlalchemy import func, select, text, update
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Media(Base):
    __tablename__ = "media"
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int]
    kind: Mapped[str]  # "photo" or "video"
    status: Mapped[str] = mapped_column(default="waiting")
    original_key: Mapped[str] = mapped_column(unique=True)
    upload_id: Mapped[str | None]
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    steps_left: Mapped[int] = mapped_column(default=0)
    error: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    __table_args__ = (
        Index("ix_media_open", "created_at",
              postgresql_where=text(
                  "status IN ('waiting', 'uploaded', 'processing')")),
    )
```

Processing is a set of **steps**, and each finished step produces a **variant**, for example the 720p version:

```python
class Step(Base):
    __tablename__ = "steps"
    media_id: Mapped[int] = mapped_column(ForeignKey("media.id"), primary_key=True)
    name: Mapped[str] = mapped_column(primary_key=True)
    status: Mapped[str] = mapped_column(default="pending")
    attempts: Mapped[int] = mapped_column(default=0)
    lease_until: Mapped[datetime | None]


class Variant(Base):
    __tablename__ = "variants"
    media_id: Mapped[int] = mapped_column(ForeignKey("media.id"), primary_key=True)
    name: Mapped[str] = mapped_column(primary_key=True)  # "720p", "poster"
    key: Mapped[str]
    content_type: Mapped[str]
    width: Mapped[int | None]
    height: Mapped[int | None]
    size_bytes: Mapped[int] = mapped_column(BigInteger)
```

The database holds **keys** (paths in the bucket), never full URLs. The CDN domain can change, and private files need a new signed URL each time.

`size_bytes` must be a `BigInteger`. A normal Postgres integer ends at about 2.1 billion, which is just around our 2 GB limit.

### The states

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> uploaded
  waiting --> expired
  waiting --> rejected
  uploaded --> rejected
  uploaded --> processing
  processing --> ready
  processing --> failed
```

Each change is one conditional `UPDATE`: "move from `waiting` to `uploaded`, only if it is still `waiting`". When two requests try the same move, exactly one gets a row back:

```python
def move(session, media_id: int, old: str, new: str) -> bool:
    moved = session.scalar(
        update(Media)
        .where(Media.id == media_id, Media.status == old)
        .values(status=new)
        .returning(Media.id)
    )
    return moved is not None
```

## High-level architecture

```mermaid
flowchart TD
  App["Mobile app"] -->|JSON| API["Media API"]
  App -->|bytes| S3["Storage: originals, private"]
  API --> PG["Postgres"]
  PG -->|outbox| Q["Queues: photo, video"]
  Q --> W["Workers with ffmpeg"]
  S3 --> W
  W --> V["Storage: variants"]
  V --> CDN["CDN"]
  CDN --> P["Viewers"]
```

1. The app asks for an upload. The API checks limits, creates the row and returns the plan.
2. The app sends the parts **directly to storage** with signed URLs.
3. The app calls `complete`. The API checks the object, changes the state and queues the work.
4. Workers check the file, then create the variants in parallel.
5. The last step marks the media as `ready`. Viewers get the files from the CDN.

There are two buckets because they have opposite rules. Originals are private, large, rarely read and can move to cheap storage. Variants are small, read often and served by the CDN.

## Deep dive 1: an upload that survives a train ride

### One request or many parts

| | Presigned `POST` | Multipart upload |
| --- | --- | --- |
| Requests | One | One per part |
| After a lost connection | Start again | Send the missing parts |
| Speed | One stream | Several parts together |
| Size limit | Enforced by the storage | We check afterwards |
| Use for | Photos | Videos |

A **presigned URL** lets one client do one action on one object for a short time. The Streaming, WebSockets, Files and Background Work topic shows the `POST` form. Here is the multipart plan.

S3 has fixed limits: at most 10,000 parts, and each part from 5 MiB to 5 GiB, except the last, which can be smaller. A part is also what we lose when the connection breaks, so small parts are better on mobile.

```python
MIB = 1024 * 1024
MAX_PARTS = 1_000  # one page of the ListParts answer


def plan(size: int) -> tuple[int, int]:
    """Return (part size, number of parts)."""
    smallest = -(-size // MAX_PARTS)          # division, rounded up
    part = max(8 * MIB, -(-smallest // MIB) * MIB)
    return part, -(-size // part)


for size in (100_000_000, 2_000_000_000, 20_000_000_000):
    part, count = plan(size)
    print(part // MIB, "MiB x", count)
```

```text
8 MiB x 12
8 MiB x 239
20 MiB x 954
```

Signing needs no network call, so the API can sign 20 URLs in a few milliseconds:

```python
import boto3
from botocore.config import Config

s3 = boto3.client(
    "s3", region_name="eu-west-1", config=Config(signature_version="s3v4"),
    aws_access_key_id="example", aws_secret_access_key="example",
)


def part_url(key: str, upload_id: str, number: int) -> str:
    return s3.generate_presigned_url(
        "upload_part",
        Params={"Bucket": "originals", "Key": key,
                "UploadId": upload_id, "PartNumber": number},
        ExpiresIn=3600,
    )


url = part_url("7/81.mp4", "abc", 3)
print("partNumber=3" in url, "X-Amz-Expires=3600" in url)  # -> True True
```

The app asks for URLs in groups, not for all 239 at once. Otherwise the last ones expire before the phone needs them.

> [!TRAP]
> A presigned URL also dies when the credentials that signed it die. If the server uses a role with temporary keys, a URL "valid for 24 hours" can stop working after one hour. Keep URLs short and let the app ask for new ones.

### Resume

The phone's own notes can be wrong: it sent part 5, but the answer was lost. So the storage is the truth. `GET /v1/uploads/{id}` calls `ListParts` and returns what has really arrived. The app sends the rest.

To run the flow here, a small fake replaces S3:

```python
class FakeStorage:
    def __init__(self) -> None:
        self.parts: dict[str, dict[int, int]] = defaultdict(dict)
        self.objects: dict[str, int] = {}

    def put_part(self, upload_id: str, number: int, size: int) -> None:
        self.parts[upload_id][number] = size  # the same part again: replaced

    def list_parts(self, upload_id: str) -> dict[int, int]:
        return self.parts.get(upload_id, {})

    def complete(self, upload_id: str, key: str) -> None:
        self.objects[key] = sum(self.parts.pop(upload_id).values())


def missing_parts(storage: FakeStorage, media: Media) -> list[int]:
    _, count = plan(media.size_bytes)
    arrived = storage.list_parts(media.upload_id)
    return [n for n in range(1, count + 1) if n not in arrived]
```

### Complete, safely twice

`complete` is the request that will be retried, because the phone may lose the answer. It can also race with a storage event that says "object created". So it must be safe to call many times.

```python
class NotFinished(Exception):
    pass


def complete(session, storage: FakeStorage, media_id: int) -> str:
    media = session.get_one(Media, media_id)
    if media.status != "waiting":
        return media.status  # a retry
    if media.original_key not in storage.objects:
        if missing := missing_parts(storage, media):
            raise NotFinished(missing)
        storage.complete(media.upload_id, media.original_key)
    if storage.objects[media.original_key] != media.size_bytes:
        move(session, media_id, "waiting", "rejected")
        return "rejected"
    if not move(session, media_id, "waiting", "uploaded"):
        session.refresh(media)  # another call, or the clean-up job, was faster
        return media.status
    session.add(Step(media_id=media_id, name="check"))  # plus an outbox row
    return "uploaded"
```

Look at the order. If the process dies after `storage.complete` and before the commit, the retry finds the object and goes on. If two calls reach S3 together, the second gets "no such upload". The adapter then simply looks for the object. The size comes from the storage, never from the app's word.

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Session = sessionmaker(engine)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
storage = FakeStorage()

with Session.begin() as session:
    session.add(Media(id=81, owner_id=7, kind="video", original_key="7/81.mp4",
                      upload_id="abc", size_bytes=20 * MIB))

for number, size in ((1, 8), (3, 4)):  # part 2 was lost in a tunnel
    storage.put_part("abc", number, size * MIB)

with Session() as session:
    try:
        complete(session, storage, 81)
    except NotFinished as error:
        print("missing", error)      # -> missing [2]

storage.put_part("abc", 2, 8 * MIB)
for _ in range(2):  # the answer was lost, so the app calls again
    with Session.begin() as session:
        print(complete(session, storage, 81))
# -> uploaded
# -> uploaded
```

Uploads that never finish still cost money, because S3 keeps the parts until you complete or abort. A lifecycle rule on the bucket aborts them after a few days, and a small job moves old `waiting` rows to `expired`.

## Deep dive 2: the processing pipeline

### Check before anything else

The first step reads the start of the file and its metadata. It answers: is this really a video? Is it too long? Does it have 100 million pixels?

The name and the content type come from the client, so they prove nothing. The first bytes of a file say more:

```python
def sniff(head: bytes) -> str | None:
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head[4:8] == b"ftyp":  # MP4 family, also HEIC photos
        brand = head[8:12]
        return "image/heic" if brand in (b"heic", b"heix", b"mif1") else "video/mp4"
    return None


print(sniff(b"\x00\x00\x00\x18ftypisom\x00\x00"))  # -> video/mp4
print(sniff(b"<script>alert(1)</script>"))         # -> None
```

This is only the first filter. The real check is to decode the file with limits. If it fails, the media is `rejected` and the user sees a clear message.

### Many steps, one finish

After a good check, the variants can be made in parallel. A poster is ready in seconds, while 1080p takes a minute.

```python
PARALLEL = {"photo": ("small", "large"),
            "video": ("poster", "360p", "720p", "1080p")}


def start_variants(session, media_id: int) -> None:
    if not move(session, media_id, "uploaded", "processing"):
        return  # a repeated job
    media = session.get_one(Media, media_id)
    names = PARALLEL[media.kind]
    media.steps_left = len(names)
    session.add_all([Step(media_id=media_id, name=name) for name in names])
```

Then somebody must notice that **all** are done. This is called **fan-in**, and the obvious code is wrong.

"Mark my step as done. Count the open steps. If there are none, mark the media as ready." Watch two workers finish at the same moment:

```python
def open_steps(session) -> int:
    query = select(func.count()).where(Step.media_id == 90, Step.status != "done")
    return session.scalar(query)


with Session.begin() as session:
    session.add(Media(id=90, owner_id=7, kind="photo", original_key="7/90.jpg",
                      size_bytes=1, status="uploaded"))
    session.flush()
    start_variants(session, 90)

with Session() as a, Session() as b:
    a.get_one(Step, (90, "small")).status = "done"
    b.get_one(Step, (90, "large")).status = "done"
    print("A sees", open_steps(a), "open, B sees", open_steps(b), "open")
    a.rollback()  # in real life both would commit
    b.rollback()
# -> A sees 1 open, B sees 1 open
```

Each transaction can't see the other's uncommitted change. Both decide "not yet", both commit, and the photo stays in `processing` for ever.

The fix is a counter on one row, which both must update. The second update waits for the first commit and then sees the new value:

```python
def finish_step(session, media_id: int, name: str, variant: dict) -> str:
    first_time = session.scalar(
        update(Step)
        .where(Step.media_id == media_id, Step.name == name, Step.status != "done")
        .values(status="done", lease_until=None)
        .returning(Step.name)
    )
    if first_time is None:
        return "repeated"
    session.add(Variant(media_id=media_id, name=name, **variant))
    left = session.scalar(
        update(Media)
        .where(Media.id == media_id)
        .values(steps_left=Media.steps_left - 1)
        .returning(Media.steps_left)
    )
    if left == 0 and move(session, media_id, "processing", "ready"):
        return "ready"  # plus an outbox row: MediaReady
    return f"{left} left"


for name in ("small", "small", "large"):
    file = {"key": f"90/{name}.webp", "content_type": "image/webp", "size_bytes": 9}
    with Session.begin() as session:
        print(name, finish_step(session, 90, name, file))
```

```text
small 1 left
small repeated
large ready
```

The first `UPDATE` is what makes a repeated job harmless. Without it, a job that runs twice would reduce the counter twice, and the media would be `ready` with a file missing.

### Jobs that take minutes

Long jobs break the usual queue settings. If a queue gives a message to another worker after 30 seconds without an ack, a job of 3 minutes runs six times.

- **Lease and heartbeat.** The worker claims the step for 60 seconds and extends the lease every 20 seconds while ffmpeg runs. If the machine dies, the step is free after one minute.
- **Fixed output names.** `81/720p/` is the same on each try. A second run overwrites the files and leaves no rubbish.
- **Save after each step.** If 1080p fails, 360p isn't done again.
- **Cut long videos.** Split a one-hour video into pieces of about a minute, convert them on many machines, and join them. A crash then costs one piece.

The real work is done by **ffmpeg**, a separate program. Python only starts it, watches it and kills it when it takes too long:

```python
import asyncio
import sys


async def run_tool(*command: str, limit: float) -> int:
    process = await asyncio.create_subprocess_exec(*command)
    try:
        async with asyncio.timeout(limit):
            return await process.wait()
    finally:
        if process.returncode is None:  # timeout or cancelled
            process.kill()
            await process.wait()


async def main() -> None:
    good = [sys.executable, "-c", "pass"]
    stuck = [sys.executable, "-c", "import time; time.sleep(60)"]
    print("exit code", await run_tool(*good, limit=10))
    try:
        await run_tool(*stuck, limit=0.5)
    except TimeoutError:
        print("killed")


asyncio.run(main())
```

```text
exit code 0
killed
```

The command is a list of arguments, never one string for a shell, so a strange file name can't become a command. The `finally` also covers a deploy: when the worker is cancelled, ffmpeg doesn't stay behind.

A temporary problem, such as a full disk or a network error, is retried. A file that ffmpeg can't read three times is broken, so it goes to `failed`, and a person can look at it.

### Queues and machines

Photos and videos get separate queues. A photo needs one second, and it must not wait behind an hour of video. Very long videos get a third queue.

Workers scale with the **age of the oldest job**. Because each step can be repeated, they can run on **spot machines**. These cost much less, and the cloud can take them away with a short warning. For this kind of work that is only a retry.

> [!SENIOR]
> Ask whether to build this at all. A managed service such as AWS Elemental MediaConvert converts video for a price per minute. For 50 videos a day, it is cheaper than one engineer's week. At 50,000 a day, own workers on spot machines can win. The states, steps and API stay the same, so you can begin with the service and change one box later.

## Deep dive 3: delivery and cost

### Why video is sent in small pieces

One 1080p file is bad for viewers. On a weak network it stops, and a viewer who leaves after 3 seconds has perhaps already downloaded 20 MB.

With **HLS** (HTTP Live Streaming), each quality is cut into pieces of a few seconds, plus a **playlist**, a text file that lists them. The player measures the network and chooses the quality for each next piece. This is called **adaptive bitrate**. All pieces are normal files, so a CDN caches them like images.

### The CDN and the URLs

A CDN keeps copies near the viewers. To make it work well:

- **Never change a file.** A new version gets a new name, so `Cache-Control: public, max-age=31536000, immutable` is safe, and you rarely need to purge.
- **Private media** needs signed URLs or signed cookies. For HLS, cookies or a signed path are easier, since one video has hundreds of pieces.
- **Block direct access** to the bucket. Only the CDN may read it.

### Where the money goes

Prices differ by provider and region, so treat these as rough list prices, and check before you decide:

```python
def monthly(gb: float, price_per_gb: float) -> str:
    return f"${gb * price_per_gb:,.0f}"


DELIVERED = 600_000 * 30          # GB a month: 600 TB a day
STORED = 4_000_000                # GB after one year
print("delivery ", monthly(DELIVERED, 0.02))      # a large-volume price
print("storage  ", monthly(STORED, 0.023))        # standard class
print("cold     ", monthly(STORED * 0.7, 0.004))  # originals moved to archive
```

```text
delivery  $360,000
storage   $92,000
cold      $11,200
```

So the levers, in order of effect:

1. **Send fewer bytes.** A newer codec (AV1 or HEVC next to H.264) saves perhaps a third, and it costs more CPU once. So use it only for videos that many people watch.
2. **Don't send what isn't watched.** Load the first seconds, not the whole file. Autoplay in lower quality.
3. **Move originals** to archive storage after 30 days. Read the price for getting data back first.
4. **Make rare sizes on demand**, and only popular ones in advance.

For photos, on-demand resizing at the CDN edge is a good option: one original, and each size is created at the first request. Allow only fixed widths. Otherwise anyone can request 5,000 sizes and send you the bill.

## Failure modes

| Failure | Effect | Answer |
| --- | --- | --- |
| App dies during upload | Nothing lost | Resume from `ListParts` |
| `complete` never arrives | Object without processing | Storage event or hourly job calls `complete` |
| Worker machine dies | One step late | Lease ends, step runs again |
| Broken or hostile file | One media fails | Limits, timeout, `failed` state |
| Queue lost a message | Media stuck | Job finds old unfinished rows |
| Storage region down | No new uploads | App keeps the file and tries later |

The job that looks for stuck rows uses the partial index `ix_media_open`. It is dull code, and it saves most support tickets.

## Security, observability and rollout

**Security.** Files from strangers are dangerous input.

- Decoders have bugs, so workers run in containers without network access to internal systems, without database admin rights, and with limits for CPU, memory and disk.
- A small file can become huge in memory (a **decompression bomb**), so check width and height before decoding.
- Photos contain the GPS position. Remove this metadata from all variants.
- Serve user files from a separate domain, so a hidden script can't read cookies of your site.
- The API picks the storage key. If the client sends it, one user can overwrite another's file.
- Limit the number and total size of uploads per user and day.
- Nothing is public before the automatic moderation has passed.

**Metrics:**

- share of started uploads that finish, by app version, country and network type
- time from `complete` to `ready`, p50 and p95, per kind
- age of the oldest job in each queue, and failures per step
- start time and interruptions of the video player, measured by the app
- cost per 1,000 views

**Rollout.** Start with photos and presigned `POST`, then add multipart for videos. Old app versions keep using the old endpoint for months, so both must create the same `Media` row. For a new codec, convert 1% of new videos and compare player errors by device model before going further.

## Pitfalls and interview traps

> [!TRAP]
> **Sending the file through the API.** 500 phones with slow networks then hold 500 connections for minutes, and each deploy breaks their uploads. Sign a URL and stay out of the way.

> [!TRAP]
> **Trusting `complete`.** The app can call it without uploading, or upload something else. Ask the storage for the size, and look at the bytes.

> [!TRAP]
> **"Count the open steps to see if we are finished."** Two workers that finish together both see one open step. Use one counter row, or lock the media row before counting.

## Interview questions

### Q1. Why presigned URLs? What are the downsides?

Because the bytes go directly from the phone to storage. My API only signs, so it stays small, and a deploy doesn't interrupt any upload. The storage also has much more bandwidth than my servers.

The downsides: I don't see the bytes when they arrive, so every check happens after the upload. A URL is a secret, and who has it can use it until it expires, so I keep it short and limit it to one key.

There are also more states, since the client can disappear between any two steps. I need clean-up for uploads that never finish.

For small files such as an avatar inside a private admin tool, I would accept a normal upload through the API. It is simpler, and the volume is nothing.

### Q2. How does a resumable upload work?

The file is cut into numbered parts, for example 8 MB each. Each part is its own request. When the connection breaks, the app asks the server which parts have arrived, and it sends the missing ones. At the end, the storage joins them.

The storage is the truth, not the app's memory, because an answer can be lost after the part was saved.

With S3 I use its multipart upload. Alternatives are the open `tus` protocol, and the IETF is working on a standard for resumable uploads in HTTP itself, which is still a draft at the end of 2026.

I also send a checksum with each part. A part that was damaged on the way is then refused immediately, not found after an hour of processing.

### Q3. How do you choose the part size?

It is a balance. A small part loses less when the network breaks, and it gives a smoother progress bar. A large part means fewer requests and less overhead.

S3 sets the borders: at least 5 MiB, except for the last part, and at most 10,000 parts.

I start with 8 MB. On a connection with 5 Mbit/s, that is about 13 seconds, so a break costs little. For very large files I increase it, so that the number of parts stays below 1,000 and one `ListParts` call shows all of them.

The server decides the size and tells the app. Then I can change it later without an app release. On a phone I would send 2 to 4 parts at the same time, not 20, because of memory and battery.

### Q4. What is wrong with this endpoint?

```python
@app.post("/videos")
async def upload(file: UploadFile, tasks: BackgroundTasks) -> dict:
    data = await file.read()
    path = f"/data/{file.filename}"
    with open(path, "wb") as f:
        f.write(data)
    tasks.add_task(subprocess.run, f"ffmpeg -i {path} out.mp4", shell=True)
    return {"status": "ok"}
```

The worst is security. The file name comes from the client and goes into a shell string, so a name such as `a.mp4; rm -rf /data` runs a command. With `../` it can also write outside the folder.

`file.read()` loads up to 2 GB into memory. The write blocks the event loop, so all other requests wait.

`BackgroundTasks` has no retry and is lost on a restart. ffmpeg takes all the CPU of the API server. The output is always `out.mp4`, so two users overwrite each other. The file is on a local disk, and a second server can't see it.

I would use a presigned upload, a generated key, a queue and a separate worker that starts ffmpeg with a list of arguments.

### Q5. A user says: my video has been processing for two hours. How do you find out why?

I look at the row and its steps. That is why each step has a status, an attempt count and a lease.

If a step is `pending`, the job was never started: a lost message or a long queue. I check the age of the oldest job. If it is running and its lease is still extended, it is only slow, maybe a very long video. If all steps are `done` but the media isn't `ready`, it is a fan-in bug.

If the attempts are at the limit, the file is the problem. I download it and try ffmpeg by hand.

Then I ask why the user told me and not an alert. A job should find rows older than 30 minutes, queue them again once, and then mark them as failed, so that the app shows a clear message.

### Q6. How do you make the processing steps safe to repeat?

Three rules. The output has a fixed name built from the media id and the step, so a second run overwrites the first. The result is saved with a conditional update, "done only if not done yet", so counters change once. And the input never changes, because originals are never overwritten.

The remaining risk is two workers with the same step at the same time, when a lease ended too early. They produce the same files, so it only costs CPU.

One detail: I write the playlist last. It is the file that makes the others visible, so a viewer never sees a playlist with missing pieces.

### Q7. Should the poster and the low quality be available before the rest?

Yes. That is the largest gain in how fast it feels. The poster takes a second and 360p some seconds, while 1080p can take a minute.

So I change the rule for `ready`: poster plus 360p are required, and the others are added later. In the data model, required steps count in `steps_left`, and optional ones don't. When another quality is finished, the main playlist is written again with one more line. This playlist is the one file that isn't immutable, so it gets a short cache time.

For photos, the app can show the local file to its owner at once. And a tiny blurred preview, about 30 bytes in the JSON, fills the space for everyone else.

### Q8. How do you handle moderation?

I put it between `uploaded` and public. Automatic checks run on the photo, or on some frames of the video. The result is one of three: fine, bad, unsure.

Fine goes on, bad is rejected with a reason, and unsure waits for a person. The owner can see the media all the time, marked as "in review".

If the check service is down, the question is what we prefer. For a public app with minors, I hold the media. For a private work tool, I would let it pass and check later. That is a product and legal decision, so I ask.

I also need the way back: a report button, a fast removal that includes the CDN, and a log of who decided what. Known illegal material has its own legal process, and I would bring in the legal team before launch.

### Q9. How do you delete a video completely?

The row is marked as deleted first, so the API stops showing it in the same second. A job then removes the variants, the original and the running steps, and purges the CDN paths.

The job is repeatable. It lists everything below the prefix `81/` and deletes it, and a missing file isn't an error. When it is finished, it notes the time, because for privacy requests I must be able to prove it.

Two things are easy to forget. If the bucket has versioning, a delete only hides the object, and old versions need a lifecycle rule. And if identical files are stored once for several users, I must count references, or one user's delete removes another's photo. For that reason I would not share files between users at first.

### Q10. The bill doubled this month, but the number of users didn't. Where do you look?

I split the bill into delivery, storage, requests and compute. The largest change shows the direction.

Delivery: did an app release start to preload whole videos, or autoplay in 1080p? I look at bytes per view by app version. A falling CDN hit rate is another cause, for example a random query parameter in the URL. And another site may be using our links.

Storage: unfinished multipart uploads, old versions, or a lifecycle rule that stopped.

Compute: a job in an endless retry, or a new format for all old videos.

Then I add what was missing: a daily cost per 1,000 views, with an alert. Cost is a metric like latency, and one month is a late alarm.

### Q11. Would you process media with Lambda functions?

For photos, yes, it is a good fit. Each job is short, traffic goes up and down, and there is nothing to run when it is quiet. A storage event starts the function.

For video, mostly not. A normal Lambda function is stopped after 30 minutes at most (15 before November 2026), has limited disk and memory, and its CPU time costs more than on a normal machine. It works if I cut the video into short pieces, but then I have built the difficult part of a video system.

So: functions for photos, and containers on spot machines or a managed service for video. The API and the states are the same, since "who runs the step" is a detail behind the queue.

At a steady high volume I would calculate photos again too, because machines that are always busy are cheaper.

### Q12. How do you add a new codec for 100 million old videos?

First I wouldn't do all of them. Usually a small part of the videos gets most of the views. I sort by views in the last 30 days and convert from the top until the saved delivery is smaller than the CPU cost.

New videos start with the old codec, and get the new one when they pass a number of views.

The backfill runs in its own low-priority queue with spot machines, so it never delays new uploads. It has a cursor, a speed limit and a stop switch.

The player chooses: the playlist offers both, and old devices ignore what they can't play. So nothing breaks if I stop halfway.

I keep the originals for exactly this case. Converting from an already compressed version loses quality each time.

### Q13. What changes for users in many countries?

Delivery is already global with the CDN. Upload is the open part: a phone in Karachi that sends to a bucket in Ireland has a long way for each part, and more losses.

The first step is simple: the storage provider's accelerated upload, which enters its network at the nearest edge. It costs extra, so I measure the finish rate per country before and after.

The next step is a bucket per region. The API picks the region and saves it in the media row. Workers run where the original is, because moving 100 MB between regions costs money and time.

Some countries have rules about where data may stay. So the region belongs to the user's account, and I would add that column early, even with one region today.

## Recap

- The API handles states and signatures. The bytes go from phone to storage, and from the CDN to viewers.
- Use presigned `POST` for photos and multipart for videos, with parts of about 8 MB.
- Resume from what the storage has, not from what the app remembers.
- `complete` is called more than once. Check size and content yourself.
- Each state change is one conditional update, so repeated calls and events are harmless.
- Fan-in needs one counter row. Counting open steps fails when two workers finish together.
- Long jobs need a lease with a heartbeat, a timeout, fixed output names and small pieces.
- HLS with immutable names makes video cheap to cache and smooth to watch.
- Delivery is the largest cost, so reduce bytes per view first.
- Treat every file as hostile, and look for stuck rows with a regular job.
