---
title: S3 and Storage
summary: "What S3 promises and what it doesn't, why deleted files stay on the bill, how to share one file safely, when cheap storage costs more, and which disk belongs under a server."
level: core
tags: [aws, s3, ebs, efs, storage, lifecycle]
checked: 2026-12-27
---

## Overview

A travel company keeps raw videos of its tours in S3. Nobody needs last year's, so a script deletes 4 TB. The list is empty afterwards. A month later, the storage line of the bill is exactly as high as before.

This is what the bucket really holds. It's a small copy of the case, with three files, one of them uploaded twice:

```text
objects in the list     0
stored versions         4    5000 bytes
delete markers          3
```

Versioning was on. With it, a delete removes nothing. It puts a **delete marker** on top, a note that says "treat this as gone". Every byte is still there, and still costs money. The good side: if the script had deleted the wrong folder, removing the markers would bring it all back.

**S3** (Simple Storage Service) keeps files as **objects** in **buckets**. You put and get them with HTTP. There's no server and no disk that fills up. It sits under almost every system on AWS: uploads, backups, logs, websites, data lakes.

Interviewers ask about its guarantees, about keeping it private, about sharing one file with a phone, and about cost. Then they ask the other storage question: this server needs a disk, so which one?

## How it works under the hood

### A bucket is a map, not a file system

A bucket maps a **key** (a string) to an object (up to 50 TB of bytes, plus some metadata). `tours/2026/rome.mov` is one string. The slashes mean nothing to S3. The console draws folders because it's friendly.

That explains some behaviour that surprises people:

- "Renaming a folder" means copying each object and deleting the old one. With a million objects, that's a million copies.
- You can't change a part of an object. You replace it.
- Listing is by prefix, up to 1,000 keys per answer.

### What S3 promises

**Durability** of eleven nines means that S3 almost never loses an object: the normal classes keep the data across at least three zones. That's not the same as **availability**, the chance that it answers right now, 99.99 percent for the standard class. And neither protects you from your own delete.

**Consistency** is strong. After a successful write, every read and every list sees the new version. Older articles say otherwise.

If two writers send the same key, the last one wins, silently. Since 2024, S3 can check a condition. `If-None-Match: *` means "only if this key doesn't exist":

```text
first PUT    200
second PUT   PreconditionFailed: At least one of the pre-conditions
             you specified did not hold
```

With `If-Match` and the ETag (the object's fingerprint) that you read before, you can also say "only if nobody changed it since". That's enough for a simple lock, or for a small state file.

### Request rates and keys

S3 supports at least 3,500 writes and 11,000 reads per second for each **partitioned prefix**. For most systems it's simply enough. (For years the number for reads was 5,500. It doubled in November 2026, and most articles still have the old one.)

A prefix is just the start of the key. S3 divides a busy bucket by itself, but gradually. If a new job suddenly sends 20,000 requests a second to keys that all begin with `2026-12-27/`, you get `503 Slow Down` for a while.

What helps: retries with growing pauses, a ramp instead of a jump, and keys that spread. Put the tenant or a short hash before the date, not after it.

### Storage classes: cheaper to keep, dearer to touch

| Class | Get it back | Minimum |
| --- | --- | --- |
| Standard | At once | None |
| Standard-IA | At once, fee per GB | 30 days, 128 KB |
| Glacier Instant Retrieval | At once, higher fee | 90 days, 128 KB |
| Glacier Flexible Retrieval | Minutes to 12 hours | 90 days |
| Glacier Deep Archive | 12 to 48 hours | 180 days |

(IA means infrequent access.) All of them have the same eleven nines. The minimum means: delete it earlier and you still pay for the whole time. A smaller object is billed as 128 KB.

**Intelligent-Tiering** moves objects by itself after 30 and 90 days without a read, for a small fee per object. It's a good answer when nobody knows how the files are used.

A **lifecycle rule** does the moving and the cleaning: "after 60 days to Glacier Instant", "delete old versions after 30 days".

### Four locks on the door

A request to S3 passes several checks. From the coarse to the fine:

1. **Block Public Access.** A switch on the bucket and on the whole account. When it's on, nobody can make things public by accident. New buckets have it on.
2. **Bucket policy.** Who may do what in this bucket, including other accounts.
3. **IAM policy** of the caller.
4. **Encryption key.** All new objects are encrypted. With S3's own key (SSE-S3) you notice nothing. With a KMS key, the reader needs permission for the key as well, and CloudTrail logs the use of the key.

The old **ACLs**, rights per object, are switched off for new buckets. Leave them off.

For a public website you still don't open the bucket. Put CloudFront in front, and allow only CloudFront to read.

### Presigned URLs: lend one file

The bucket is private, but a phone must upload a photo. Your API signs a URL with its own credentials: this method, this key, until this time. The phone uses it without an AWS account.

```mermaid
sequenceDiagram
  participant P as Phone
  participant A as API
  participant S as S3
  P->>A: may I upload?
  A->>A: check the user, sign
  A-->>P: URL, valid 5 min
  P->>S: PUT the photo
  S-->>P: 200
```

Three things to know:

- It works for **everybody** who has it, until it ends. It's a key, so keep it out of logs.
- It can do what the signer can do, and no more. If the role loses the right, the URL stops working.
- It dies with the credentials of the signer. A role session of one hour can't make a link for a week, even if you ask for it. The absolute maximum is seven days.

How to build large uploads in parts, and how to continue them after a lost connection, is in the topic Design a Media Upload and Processing Pipeline in the Python track.

### Disks and shared folders

S3 isn't a disk. For a server or a database you have three others:

| | EBS | EFS | Instance store |
| --- | --- | --- | --- |
| What | A network disk | A shared folder | A disk in the machine |
| Who can use it | One server, normally | Many, in all zones | One server |
| Lives in | One zone | The Region | That server |
| After a stop | Stays | Stays | **Gone** |
| Good for | Databases, system disk | Old apps that share files | Cache, temporary data |

**EBS** is the normal choice. The type `gp3` gives 3,000 operations and 125 MiB per second for any size, and you can buy more without a bigger disk. Because the volume lives in one zone, a server in another zone can't attach it. Move it with a **snapshot**, a copy that is stored for the Region. Snapshots after the first contain only what changed.

In November 2026 AWS added Multi-AZ volumes, which keep a second copy in another zone, for about twice the price. You start the switch yourself.

**EFS** grows by itself and many servers can write at once, but each small file operation crosses the network to several zones. A project folder with 100,000 small files feels slow there.

Since April 2026, **S3 Files** can also mount a bucket as a shared folder. That helps programs that only understand paths. It doesn't turn S3 into a disk for a database.

> [!NOTE]
> **Coming from mobile or backend:** the app sandbox knows the same split. Documents must survive, caches may disappear at any time. Instance store is the caches folder of a server. People learn it when they stop the machine to resize it.

## In practice

### Look under the marker

```bash
aws s3api list-object-versions --bucket tours --prefix raw/ \
  --query '[length(Versions), length(DeleteMarkers)]'
```

To bring one file back, delete its **marker**. That means a delete with the marker's version id. In Python, tested against a local stand-in:

```python
import boto3

s3 = boto3.client("s3")
found = s3.list_object_versions(Bucket="tours", Prefix="raw/tour-1.mov")
marker = next(m for m in found["DeleteMarkers"] if m["IsLatest"])
s3.delete_object(Bucket="tours", Key=marker["Key"],
                 VersionId=marker["VersionId"])
```

The same call with the id of a **real** version deletes that version for ever. Check twice which one you hold.

### A bucket that cleans itself

Versioning without a lifecycle rule is a bill that only grows. These two belong together:

```hcl
resource "aws_s3_bucket_versioning" "photos" {
  bucket = aws_s3_bucket.photos.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "photos" {
  bucket     = aws_s3_bucket.photos.id
  depends_on = [aws_s3_bucket_versioning.photos]

  rule {
    id     = "clean-up"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
    expiration {
      expired_object_delete_marker = true
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}
```

The rule removes three kinds of invisible waste:

- old versions, 30 days after they were replaced or deleted,
- markers that have nothing under them any more,
- parts of uploads that never finished. They're in no normal list, and they cost the full price.

So you have 30 days to notice a mistake. Choose that number on purpose.

### A photo upload that can't be abused

```python
import boto3
from botocore.config import Config

s3 = boto3.client("s3", config=Config(signature_version="s3v4"))
url = s3.generate_presigned_url(
    "put_object",
    Params={"Bucket": "school-photos", "Key": "incoming/7/a41.jpg",
            "ContentType": "image/jpeg", "ContentLength": 482_113},
    ExpiresIn=300,
)
```

The server chooses the key, never the phone. Otherwise a user could overwrite another user's file. The size and type are part of the signature:

```text
X-Amz-Expires=300
X-Amz-SignedHeaders=content-length;content-type;host
```

If the phone sends another type or a longer body, the signature doesn't fit and S3 refuses. The type is still only a claim. Check the real content afterwards, before anybody else can see the file.

### Say no to plain HTTP

```hcl
data "aws_iam_policy_document" "tls" {
  statement {
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.photos.arn, "${aws_s3_bucket.photos.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}
```

`Principal *` looks frightening here, but the effect is `Deny`. It says: nobody may do anything without TLS. Read the effect first when you review a policy.

> [!SENIOR]
> A backup in the same account isn't safe from an attacker who controls the account. Copy important data to a bucket in another account, with **Object Lock**: a time during which nobody can delete a version, in the strict mode not even the root user. Decide the time carefully, because you'll pay for a mistake until it ends.

## Pitfalls and interview traps

> [!TRAP]
> **"S3 has eleven nines, so we need no backup."** That's protection from broken hardware. A bug, a wrong lifecycle rule or a stolen key deletes data just as reliably. Versioning is the first answer, a copy in another account the second.

> [!TRAP]
> **Moving everything to Glacier to save money.** Small objects are billed as 128 KB or get 40 KB of overhead, each move costs a request, and reading costs per gigabyte. Compute it for your own object sizes first.

> [!TRAP]
> **"Replication is a backup."** It copies new objects, including the bad ones. It starts only with objects that are written after you turn it on. And it's asynchronous, so the last seconds can be missing after a disaster.

> [!TRAP]
> **Reading 403 as "no permission" only.** If the caller may not list the bucket, S3 answers 403 for a file that doesn't exist. Check the key before you widen the policy.

> [!TRAP]
> **A database on EFS, or data on an instance store.** Databases want a fast disk of their own, so EBS. Whatever is on the instance store is lost when the machine stops or its hardware fails.

## Interview questions

### Q1. What is the difference between S3, EBS and EFS?

S3 stores objects over HTTP. There's no size limit for the bucket, it's kept in several zones, and anything with permission can read it from anywhere. You replace whole objects, you don't edit them.

EBS is a disk for one server. It's fast, supports a normal file system and random writes, and it lives in one zone. That's where a database belongs.

EFS is a shared network folder. Many servers in several zones mount it at the same time. It's slower for each operation and costs more per gigabyte.

My default for files of users is S3, because servers then hold no state. EBS I use when software needs a real disk. EFS I use mainly for older software that expects a common folder and can't be changed.

### Q2. Is S3 consistent? What happens if two processes write the same key?

Yes, strongly. After a successful write or delete, every later read and list shows it. That's been so since 2020, and code that waits or polls for it can go.

With two writers, the last write wins, and nobody gets an error. If both read the object, changed it and wrote it back, one change is lost.

For that S3 has conditional writes. `If-None-Match: *` creates an object only if the key is free. `If-Match` with the ETag replaces it only if it hasn't changed since I read it. The loser gets a 412, or a 409 if both arrive together, reads again and repeats.

I'd use it for small things, such as a lock file or a state document. If many writers change the same data all day, it belongs in a database.

### Q3. How does a mobile app upload a file to S3 without AWS keys in the app?

The app asks my API. The API checks who the user is and what they may upload, chooses the key, and signs a URL for exactly this `PUT`, valid for some minutes. The app sends the bytes directly to S3, so my servers don't carry them.

I sign the content type and the length too, so the URL can't be used for something else. For a size range instead of an exact size, a presigned `POST` has a rule for it.

For large files I use a multipart upload with one URL per part, so that a lost connection costs one part and not the whole file.

Afterwards I treat the file as untrusted: a separate folder, a check of the real content, and only then it becomes visible. A lifecycle rule removes uploads that never finished.

### Q4. A bucket must never become public. How do you make sure?

I turn on Block Public Access for the whole account, not only for this bucket. It overrides policies and access lists, so a mistake in one of them has no effect. In an organisation, I also forbid switching it off, with a service control policy.

Then access goes through roles with exact permissions. If the content must reach the public, CloudFront reads the private bucket and serves it.

Access Analyzer reports buckets that can be reached from outside the account, and I'd alert on that.

For sensitive data I add a KMS key of our own. Then even a wrong bucket policy isn't enough, because a reader also needs the key.

And I'd look at the quieter leaks: presigned URLs in logs with long lifetimes, and copies of the data in a test account with weaker rules.

### Q5. What is wrong with this lifecycle plan?

```text
bucket: product-thumbnails, 50 million objects, about 20 KB each
rule:   after 30 days, move everything to Glacier Instant Retrieval
goal:   storage costs a fifth of Standard, so we save 80 percent
```

The size of the objects breaks the calculation. Glacier Instant Retrieval bills at least 128 KB per object. So 20 KB are paid as 128, more than six times as much, and the saving is gone.

Each move also costs a request. With 50 million objects, that's a large one-time bill, probably more than years of storage in Standard.

And thumbnails are read all the time, so each read would now cost a fee per gigabyte.

By default S3 today doesn't move objects under 128 KB with a lifecycle rule, so the plan would do nothing at all. Someone would have to force it with a size filter.

I'd leave them in Standard. If the total really hurts, I'd look for thumbnails of deleted products, or create rare sizes on demand.

### Q6. Your S3 bill grows, but the visible amount of data doesn't. Where do you look?

At what the normal list doesn't show. First old versions and delete markers, if versioning is on. Then parts of multipart uploads that were never completed.

S3 Storage Lens or a daily inventory shows both per bucket, so I don't have to count by hand. The fix is a lifecycle rule for each.

If the storage isn't the reason, I look at the other lines: requests, data out to the internet, and retrieval fees from cold classes. A job that lists millions of keys every minute, or a CDN with a bad cache, shows up there.

Then I ask who writes. Logs without an expiry date are the usual suspect.

At the end, every bucket gets an owner and a default rule set in our Terraform module: abort uploads after seven days, remove old versions after thirty.

### Q7. How would you choose between Standard, Intelligent-Tiering and the Glacier classes?

By how often the data is read, how fast it's needed, and how large the objects are.

Data in daily use stays in Standard. If objects are large and I know that they're rarely read, I move them by age: Standard-IA for about once a month, Glacier Instant for about once a quarter, and still with millisecond access.

Deep Archive is for things that I hope never to read, for example records that the law wants for ten years. A restore takes up to 12 hours, or 48 in the cheapest mode, so I'd never use it for the backup that must bring the shop back today.

If the pattern is unknown, Intelligent-Tiering decides per object. It costs a small fee for watching, and has no retrieval fee.

I'd check with one month of access data. People guess "nobody reads it", and then a monthly report reads everything.

### Q8. A server's disk is slow. It's gp3, 200 GB. What do you check?

First whether it's the disk. High `iowait` and a long queue in `iostat` point there. If the CPU is at its limit, a faster disk changes nothing.

Then I compare with what we pay for. gp3 starts with 3,000 operations and 125 MiB a second, for any size. A database with many small reads hits the first number, a backup hits the second. The volume's metrics in CloudWatch show which one.

Both can be raised while the volume is in use, without making it bigger. But the instance has its own limit for EBS traffic, and small instances can't use a fast volume. That's the step people miss.

A volume made from a snapshot is also slow at the first read of each block, because the data is loaded from S3 behind the scenes.

And I'd ask why the database reads so much. A missing index is cheaper than any disk.

### Q9. How do you protect important data in S3 from deletion, by mistake or by an attacker?

For mistakes, versioning plus a rule that keeps old versions for, say, 30 days. A delete is then only a marker, and restoring is quick. Applications don't get the right to delete **versions**, `s3:DeleteObjectVersion`. That's a separate permission, and almost no app needs it.

For an attacker inside the account, versioning isn't enough, because an administrator can remove versions or change the rule. So a second copy goes to a bucket in another account, where our production roles can write but not delete. Object Lock makes these versions impossible to delete for a fixed time.

Then I test the return. How long does it take to copy 20 TB back, and who may start it?

The cost is the second copy, maybe in a cheaper class. I'd do it for data that the company couldn't create again, not for every log.

### Q10. You must move 200 TB from a data centre to S3. How?

I calculate the line first. A connection of 1 Gbit/s, used at 80 percent, moves about 8.6 TB a day, so 200 TB take around 23 days. If that's acceptable and the line is free at night, the network is the simplest way.

I'd use AWS DataSync, or a tool that copies in parallel, checks each file and continues after an error. The first run copies everything, later runs only the changes. The last run needs a short stop of writing.

If the line is too slow, a dedicated connection may be worth it, or a physical transfer. AWS has reduced its shipping devices in recent years, so I'd check what's offered today instead of promising a truck.

Then the details that decide success: checksums on both sides, file names that are legal keys, millions of tiny files packed into archives, and permissions, which don't come along.

### Q11. Would you replicate a bucket to a second Region? What does it give, and what does it cost?

It gives a copy that survives the loss of a Region, and shorter distances for readers there.

It's asynchronous. Most objects arrive in seconds to minutes, so after a disaster the last ones may be missing. If I need a promise, S3 has a paid option with a target of 15 minutes and metrics for it.

The costs are the second storage, the transfer between Regions and the requests. For the copy I can choose a colder class.

There are traps. Only new objects are copied. For the existing ones I start a batch job once. With a KMS key, the other Region needs its own. And the application must know how to use the other bucket: a copy that nobody can read in an emergency is only a cost.

So I'd ask for the goal first. If it's protection from deletion, another account matters more than another Region.

> [!SENIOR]
> Say what happens on the way back. After a failover, users write to the second Region. Returning means that these objects must come home, without overwriting newer ones. Two-way replication or a clear "one side writes" rule has to be decided before, not in the night of the outage.

### Q12. Why shouldn't an application store uploads on its server's disk, and how do you move away from it?

Because the disk ties the user's data to one machine. With a second server, half of the requests don't find the file. If the server is replaced, the files are gone. And the disk fills up at night.

S3 removes all three problems, and the servers can come and go.

I'd move in steps, without a stop. First the application writes new files to both places. Then a job copies the old ones and compares size and checksum. Then reading switches to S3, with the old disk as a fallback, and I count how often the fallback is used. When it's zero for some weeks, I remove it.

In the database I store the key, never a full address, so that a CDN or another bucket can come later.

The hidden work is in the code that expects a local path, for example an image library. It gets a temporary copy.

## Problem solving

### Problem 1: Will the cold class save money?

A school platform has two buckets. **A**: 50 million thumbnails of 20 KB. **B**: 8,000 lesson videos of 1.5 GB, each read about once in half a year. Suppose Standard costs $0.023 per GB and month, Glacier Instant Retrieval $0.004, with $0.03 per GB read and $0.02 per 1,000 moves. Compute both.

#### Solution

```text
A  real size      50M x 20 KB              =    954 GB
   Standard       954 x 0.023              =     22 dollars a month
   billed size    50M x 128 KB             =  6,104 GB
   Glacier IR     6,104 x 0.004            =     24 dollars a month
   the move       50M / 1,000 x 0.02       =  1,000 dollars, once
```

Bucket A gets **more expensive**, and the move costs more than three years of storage.

```text
B  size           8,000 x 1.5 GB           = 12,000 GB
   Standard       12,000 x 0.023           =    276 dollars a month
   Glacier IR     12,000 x 0.004           =     48
   reading        12,000 / 6 x 0.03        =     60
   together                                =    108 dollars a month
```

Bucket B saves 168 dollars a month, and the move costs 16 cents.

The lesson for the interview: the size of the objects and the number of reads decide, not the price per gigabyte. And check the time of exams. If all videos are read in one week in June, that month costs 48 + 360 dollars, still fine over the year.

### Problem 2: The link that died too early

An API runs on ECS and sends parents a link to a report. The code asks for `ExpiresIn=604800`, seven days. Parents complain that the link stops working on the same day, some after one hour, some after five. What's the reason? What do you change?

#### Solution

The URL is signed with the credentials of the task role. These are temporary. The URL dies when they die, whatever number it contains. The time differs because each link was signed at another moment in the life of the current session: just after a renewal it lives long, just before the end it lives briefly.

The tempting repair is an IAM user with a permanent key, only for signing. It works, and you've got the kind of key back that you removed everywhere else.

Better: don't send S3 links by mail at all. Send a link to your own API, for example `https://school.example.com/reports/81`. When a parent opens it, the API checks the login and answers with a redirect to a fresh URL that is valid for one minute.

That's also safer. A forwarded mail no longer gives strangers a child's report for a week.

## Recap

- A bucket maps keys to objects. Folders are only a drawing.
- Durability protects from broken disks, not from your own delete.
- Reads after writes are consistent. Two writers: the last one wins, unless you send a condition.
- With versioning, delete adds a marker. Without a lifecycle rule, you pay for everything for ever.
- Clean up old versions, lone markers and unfinished uploads by rule.
- Block Public Access on the whole account. Public content goes through CloudFront.
- A presigned URL is a key for one action. It ends with the signer's credentials, whatever you asked for.
- Cold classes punish small objects, early deletes and frequent reads.
- EBS is a disk in one zone, EFS a shared folder, instance store disappears with the machine.
- The copy that saves you is in another account.
