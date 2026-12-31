---
title: Cloud Logging and Detection
summary: "What the cloud writes down by itself and what it doesn't, how to keep the log away from an intruder, what to alert on first, and one stolen key followed through the log query by query."
level: core
tags: [cloud, cloudtrail, detection, guardduty, logging]
checked: 2026-12-30
---

## Overview

An access key was stolen, and the team has switched it off. Now the lawyer has one question: which customer files did the thief read? An engineer writes the query and gets an answer at once:

```text
SELECT ts::TIME AS time, request->>'$.key' AS object
FROM trail
WHERE call = 'GetObject' AND source = '203.0.113.24';

      0 rows
```

"None," says the engineer, relieved. That's wrong. **Reading a file was never written down.** The log holds the calls that change or list things. For single files you must switch on a second kind of event, it costs money, and nobody had done it.

So the honest answer is: we can't tell. In law and in the letter to the customers, that often means "assume all of them".

Each call to the API has a caller, a time, an address and a result. But this record has gaps that you should know before you need it: what isn't recorded, how long it's kept, who can stop it, and how late it arrives.

Interviewers ask "what would you alert on first in AWS?" and "someone's key was leaked, walk me through the log". This page answers both. The examples use CloudTrail, the control log of AWS, and the ideas are the same in the other clouds.

## How it works under the hood

### One call, one record

**CloudTrail** writes a JSON record for each API call. It doesn't matter if a person clicked in the console, Terraform ran or a server asked. Shortened, one looks like this:

```json
{ "eventTime": "2026-12-29T02:14:18Z",
  "eventSource": "sts.amazonaws.com", "eventName": "AssumeRole",
  "userIdentity": { "type": "IAMUser", "userName": "photo-upload",
                    "accessKeyId": "AKIAIOSFODNN7EXAMPLE" },
  "sourceIPAddress": "203.0.113.24", "userAgent": "aws-cli/2.37.8 ...",
  "requestParameters": {
    "roleArn": "arn:aws:iam::123456789012:role/backup" },
  "responseElements": { "credentials": {
    "accessKeyId": "ASIAEXAMPLEBACKUP021" } },
  "readOnly": true, "eventCategory": "Management" }
```

Read it as: who, from where, did what, to what, and did it work. If it failed, there's also an `errorCode`.

Three details save time later:

- `accessKeyId` is the thread you can pull. `AKIA` is a permanent key, `ASIA` a session. When a role is assumed, the **response** contains the new session's id. That's how you get from one identity to the next.
- `sourceIPAddress` is sometimes a name such as `ecs-tasks.amazonaws.com`. Then a service made the call for you.
- `userAgent` is chosen by the caller. It's a hint and never a proof.

### What is on, and what is off

| Record | By default | Cost |
| --- | --- | --- |
| Management events: create, change, list | Event history, 90 days | Free |
| The same, kept in your bucket | Off until you make a **trail** | First copy free, storage extra |
| Data events: read a file, run a function | **Off** | $0.10 per 100,000 |
| Network activity events (VPC endpoints) | Off | $0.10 per 100,000 |

The event history is for looking up one thing in one Region of one account. It's no archive: on day 91 the oldest day is gone. A break-in that you discover after four months has lost its beginning. So the first step in any company is a trail for the whole organisation, for all Regions.

Data events are a question of money, so choose. Suppose a bucket with images is read 200 million times a month. That's 2,000 units of 100,000, so $200 a month, plus storage and whatever your search tool charges for the volume. For the images, no. For the bucket with contracts, read 300,000 times a month, it's 30 cents. Switch on the buckets that you'd have to report about.

(Prices for Virginia, December 2026.)

### The log must survive the intruder

An attacker with administrator rights in production will try to stop the log or delete it. ATT&CK has a technique for exactly that, disabling cloud logs (T1685.002). So the log must live where production has no rights:

```mermaid
flowchart TD
  A["All accounts"] -->|organisation trail| B["Bucket in the log account"]
  B --> C["Lock: nobody deletes for a year"]
  B --> D["Queries"]
  A -->|events within minutes| E["Alert rules"]
```

1. **An organisation trail.** Member accounts can see it, and they can't stop or change it.
2. **A bucket in its own account**, where hardly anybody can log in.
3. **Object Lock** on the bucket, in compliance mode, so that nobody can delete a version before its time.
4. **An organisation rule** that denies stopping or deleting trails, for your own mistakes as well.
5. **Integrity validation.** CloudTrail writes a signed list of file hashes each hour. With `aws cloudtrail validate-logs` you can later show that nothing was removed.

And check that it arrives. An alert for "no new log file for an hour" is more useful than ten clever rules on a log that ended in March.

### How late is late?

Files usually reach the bucket within about five minutes. It's fine for an investigation and slow for an alarm.

For alerts, send the events to **EventBridge**, the event bus of AWS, and match there. It needs a trail that is on. One trap waits: by default a rule doesn't match **read-only** management events. `ListBuckets` is one, and AWS counts `AssumeRole` as one too. You get them only if the rule's state is `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS`.

### Detectors that you rent

**GuardDuty** watches the control log, network flows and DNS for you, compares them with known bad addresses and with what each identity normally does, and reports findings. Defender for Cloud in Azure and Security Command Center in Google Cloud are the counterparts.

It's the best first hour of work in an old account. There's nothing to install, and it sees things that you can't, such as a key that Amazon knows to be stolen. It also joins weak signals over 24 hours into one critical "attack sequence".

Know its limits:

- It works **per Region**. Enable it in all, from a central account, also in those you never use.
- It knows "unusual". It doesn't know that in your company nobody may ever create an access key.
- Its severity isn't your severity. A stopped trail is rated **low**, because it happens in normal work. If you alert only on high, you won't hear about it.
- More plans (buckets, Kubernetes, processes on servers) cost extra, and the detector sees only what you give it. Management events cost $4 per million in Virginia in December 2026.

### What to alert on first

Your own rules cover what is **never right in your company**. Start with ten or so:

| Behaviour | Events | Normal cause |
| --- | --- | --- |
| Someone blinds you | `StopLogging`, `DeleteTrail`, `UpdateTrail`, `DeleteDetector` | Almost none |
| Root is used | `userIdentity.type` is `Root` | A few yearly tasks |
| A new permanent key or password | `CreateAccessKey`, `CreateLoginProfile` | Old tools |
| Rights grow | `AttachRolePolicy`, `PutUserPolicy`, `UpdateAssumeRolePolicy` | Your pipeline |
| Data leaves as a copy | `ModifySnapshotAttribute`, `ModifyDBSnapshotAttribute`, `PutBucketPolicy` | Migrations |
| An unused Region wakes up | Any create call there | Almost none |
| Someone feels along the wall | Many refusals for one key in minutes | A broken deploy |

The third column is the real work. If your pipeline attaches policies all day, the rule must know the pipeline: its role **and** where it runs. An exception for the role alone is what a thief of that role would wish for.

A failed attempt counts too. `StopLogging` with `AccessDenied` means that the guardrail held, and that somebody is standing in front of it.

> [!NOTE]
> **Coming from mobile or backend:** treat these rules like tests for behaviour that must not exist. Each has a name, an owner, a sample event that must fire it and one that must not. The topic Writing Detections in this track shows how to run them in a pipeline.

### The other clouds, in one table

| | Azure | Google Cloud |
| --- | --- | --- |
| Control log | Activity log, 90 days | Admin Activity, 400 days, always on |
| Reads of data | Resource logs, off until you route them | Data Access logs, off except BigQuery |
| Logins | Entra ID sign-in logs, 7 to 30 days | Workspace and Cloud Identity logs |

The gap from the first paragraph exists in all three: **with few exceptions, reading data isn't logged unless you asked for it.**

## In practice

The next queries run on a small sample: 63 made-up events of one day in CloudTrail's format, in `.json.gz` files as they lie in the bucket. DuckDB, a small database that runs inside one process, can read them where they are. In a company you'd ask Athena or your SIEM the same questions.

### Make the files readable

```sql
CREATE VIEW trail AS
WITH files AS (
  SELECT unnest(Records) AS e
  FROM read_json('trail/*.json.gz', columns = {Records: 'JSON[]'})
)
SELECT (e->>'$.eventTime')::TIMESTAMP          AS ts,
       e->>'$.eventName'                       AS call,
       e->>'$.userIdentity.accessKeyId'        AS key_id,
       e->>'$.userIdentity.arn'                AS who,
       e->>'$.sourceIPAddress'                 AS source,
       e->>'$.errorCode'                       AS error,
       e->'$.requestParameters'                AS request,
       e->'$.responseElements'                 AS response
FROM files;
```

Request and response stay JSON on purpose. Every call has other fields in them, and a fixed table for all of them would never fit.

### Question 1: who uses this key?

A colleague found the key of `photo-upload` in a public repository. Split its use by address:

```sql
SELECT source, min(ts)::TIME AS first, max(ts)::TIME AS last,
       count(*) AS calls, count(error) AS failed
FROM trail WHERE key_id = 'AKIAIOSFODNN7EXAMPLE'
GROUP BY source ORDER BY first;
```

```text
source         first      last       calls  failed
198.51.100.7   00:05:10   23:05:13      24       0
203.0.113.24   02:11:07   02:14:18       7       4
```

The first line is the photo server: one check an hour, no errors. Its uploads are data events, so they aren't here. The second is somebody else. Seven calls in three minutes, more than half of them refused. That's a person who tries what the key can do.

It also stops at 02:14. A beginner would say: "three minutes, then they gave up."

### Question 2: where did they go?

They didn't give up. The last call was `AssumeRole`, and from then on they used another key id. So follow the chain. Each new key comes from a response:

```sql
WITH RECURSIVE keys AS (
  SELECT 'AKIAIOSFODNN7EXAMPLE' AS key_id
  UNION
  SELECT coalesce(t.response->>'$.credentials.accessKeyId',
                  t.response->>'$.accessKey.accessKeyId')
  FROM trail t JOIN keys k USING (key_id)
  WHERE t.call IN ('AssumeRole', 'CreateAccessKey') AND t.error IS NULL
)
SELECT ts::TIME AS time, left(key_id, 4) || '..' || right(key_id, 10) AS key,
       call, error
FROM trail JOIN keys USING (key_id)
WHERE source = '203.0.113.24' ORDER BY ts;
```

```text
02:11:07  AKIA..NN7EXAMPLE  GetCallerIdentity
02:11:31  AKIA..NN7EXAMPLE  ListBuckets
02:12:02  AKIA..NN7EXAMPLE  ListUsers          AccessDenied
...
02:12:40  AKIA..NN7EXAMPLE  DescribeInstances  Client.UnauthorizedOperation
02:14:18  AKIA..NN7EXAMPLE  AssumeRole
02:15:02  ASIA..EBACKUP021  DescribeSnapshots
02:17:46  ASIA..EBACKUP021  ModifySnapshotAttribute
02:19:10  ASIA..EBACKUP021  CreateAccessKey
02:20:33  ASIA..EBACKUP021  StopLogging        AccessDenied
02:31:55  AKIA..DHBEXAMPLE  DescribeRegions
```

(Empty values left out.) Now it's a story. They asked who they are, looked around, borrowed the role `backup`, shared a disk copy, made themselves a new key and tried to stop the log. The guardrail held.

Look at the last line. It's a **third** key, created for another user. A team that switches off the first key and closes the ticket leaves this one alive.

The filter on the address keeps the photo server out of the list. Run the query once **without** it too: an intruder can change address at any time.

### Question 3: what did they change?

`ModifySnapshotAttribute` shared the snapshot `snap-0a1b2c3d4e5f67890` with the account `210987654321`. That's the data loss, in one call, with no large transfer in any network log. Removing the share stops new copies. A copy that they've made stays theirs.

So the answer for the lawyer has two parts. The disk behind that snapshot must be treated as taken. For the buckets we can't exclude it, since reads weren't recorded.

### Contain it

In this order, and the incident response section explains the why:

1. All three credentials: both permanent keys inactive, and all sessions of `backup` issued before now denied. The photo server gets a new credential. A deny on the user doesn't reach a running role session.
2. Undo the share. Note its time and the foreign account number first.
3. Look for more: other Regions, new users, changed trust policies.
4. Close the path: why could a photo uploader assume `backup`?

### Turn it into a rule

The strongest signal of this night deserves a rule. In Sigma, a format for rules that isn't tied to a product:

```yaml
title: Disk snapshot shared with another account or the public
status: experimental
logsource:
  product: aws
  service: cloudtrail
detection:
  selection:
    eventSource: ec2.amazonaws.com
    eventName: ModifySnapshotAttribute
    requestParameters.createVolumePermission.add.items|exists: true
  condition: selection
falsepositives:
  - Copies for a new account of our own
level: high
tags: [attack.exfiltration, attack.t1537]
```

On the 63 events it fires once, at 02:17:46. It asks for `add`, because removing a share uses the same call and is good news. It needs a sister for database snapshots. Better than both is a guardrail that denies the sharing calls to everybody except one backup role. The block on public snapshots wouldn't have helped here, because this share named a single account.

> [!SENIOR]
> Say what you'd do with the answer "we can't tell". Before an incident, write down for each important store: are reads logged, for how long, who can query them, and has anybody tried? It's one page. In the incident it decides whether you write to 40 customers or to 40,000, and that's an argument for $30 of data events that a finance director understands.

## Pitfalls and interview traps

> [!TRAP]
> **"No events, so nothing happened."** Ask first if this kind of event is recorded at all, in this Region, for this time. An empty result from a log that was off looks exactly like good news.

> [!TRAP]
> **Searching only for `AccessDenied`.** EC2 answers `Client.UnauthorizedOperation`. A rule that counts refusals and knows one spelling misses a part of them.

> [!TRAP]
> **"Console login without MFA" as an alert, with company login.** CloudTrail says `MFAUsed: No` for people who come through single sign-on. The identity provider checked the second factor, and AWS writes `Yes` only for IAM users and root. Limit the rule to IAM users and root, and watch the rest in the sign-in log.

> [!TRAP]
> **A trail for one Region.** Calls to global services such as IAM are recorded in `us-east-1`. An intruder can also work in Regions you never open. Make the trail multi-Region.

> [!TRAP]
> **Following the address instead of the key.** Addresses change and are shared. The chain of key ids, from response to response, is the line that holds.

## Interview questions

### Q1. What does CloudTrail record by default, and what not?

By default every account has an event history: management events of the last 90 days, free. That's creating, changing and listing things. It can be searched for one account and Region at a time.

Not recorded by default are data events, such as reading an object from S3 or invoking a function, and network activity events. And nothing is stored longer than 90 days until I create a trail that writes to a bucket.

So I'd set up one trail for the whole organisation and all Regions, into a separate account. The first copy of the management events is free. Then I choose data events for the few buckets with sensitive content, because they cost money per event.

The consequence matters in an incident: without data events, nobody can say which files were read. I'd rather find that out in a review than from a lawyer.

### Q2. What would you alert on first in a new AWS organisation?

First, GuardDuty in all Regions, with findings going to a place where somebody reads them. It's an hour of work.

Then about ten rules of my own for things that are never right here. Someone stops or changes the audit trail or the detector. Root is used. A new permanent access key or console password is created. Admin rights are attached or a trust policy is changed by anyone except the pipeline. A snapshot or bucket is shared outside. Something is created in a Region that we don't use. One key gets many refusals in a few minutes.

For each I write what a normal cause looks like and who to ask.

I start with few, because each false alarm costs trust. After a month I look at which rule fired, why, and which attack step has no rule at all. Failed attempts count as well: a denied `StopLogging` is one of the best signals there is.

### Q3. An access key was found in a public repository. Walk me through the log.

First I make the key inactive, or if something important depends on it, I replace it within minutes. Then I read.

I list all calls of that key, grouped by source address, with first time, last time and errors. The normal server shows up as a steady line, and strangers stand out.

For the strange address I look for calls that create new identities: `AssumeRole`, `CreateAccessKey`, `CreateUser`, `CreateLoginProfile`. The response contains the new key id, so I search for that id and repeat. Otherwise I'd see the first three minutes and miss the rest.

Then I ask what they changed and what they could have read. Changes are in the management events. Reads of files are only there if data events were on.

I end with a list: identities used, things changed, data touched or not excluded. And I disable all of those identities, not only the first.

### Q4. How do you protect the audit log from an attacker who is administrator in production?

By keeping it where production's administrators have no rights. An organisation trail sends the events of all accounts to a bucket in a separate log account. Member accounts can't stop or change that trail. Very few people can log in to the log account, and the bucket has Object Lock in compliance mode, so even they can't delete before the time is up.

On top, a service control policy denies the calls that stop or delete trails. The attempt still gets logged, and I alert on it.

CloudTrail's integrity files let me prove later that no file is missing or changed.

What remains is the management account, which stands above all this. It stays empty and has strong logins. And I test the chain: an alert fires if no new log files arrive for an hour, because a log can also end through a mistake of ours.

### Q5. What is wrong with this query, meant to find stolen keys?

```sql
SELECT key_id, count(*) AS refused
FROM trail
WHERE error = 'AccessDenied'
GROUP BY key_id
HAVING count(*) > 50;
```

It has no time window. Fifty refusals in one minute and fifty in a year look the same, and a broken nightly job will always be on top. I'd count per key and per ten minutes.

It knows one error text. EC2 answers `Client.UnauthorizedOperation`, so probing of servers and disks is missed.

It counts repeats. A broken deploy gets the same refusal fifty times. Someone who tries things out gets refusals for **many different** calls. So I'd count distinct calls, perhaps more than eight in ten minutes.

And it only finds clumsy intruders. A thief who knows what the key can do gets no refusals. I'd add a second signal: the key is used from a network that it has never used before.

### Q6. How do you decide which data events to pay for?

I start from the question we'd have to answer after a break-in: which records were read? So the buckets with personal data, contracts, health or payment files get data events, reads included. Public images and build caches don't.

Then I calculate. It's ten cents per 100,000 events, so a bucket with a million reads a day is about thirty dollars a month, plus storage and the search tool. The search tool is often the bigger part. So I'd keep these events in cheap storage and query them when needed, and send only a few kinds to the SIEM.

I can also filter: only a certain prefix, or only writes and deletes where reads are too many.

And I'd write down the decision for those I leave out. "We can't say who read this bucket" is acceptable for some data, as long as the owner of the data has agreed to it.

### Q7. GuardDuty is on. Why would you still write your own rules?

Because it doesn't know my company. It finds known bad addresses, stolen server credentials, unusual behaviour. It can't know that nobody here creates access keys, that we work in two Regions only, or that all rights are changed by one pipeline. Those rules are simple, and they're strong because the normal case is so narrow.

Its severity is general, too. A stopped trail is a low finding there. In my company it's a call at night.

The other way round, I wouldn't rebuild what it does. Lists of bad addresses and baselines per identity are a lot of work, and the provider sees many customers.

So: rent the general part, write the specific part. And I test both. AWS can create sample findings, which shows whether they reach a person. A finding that lands in a console nobody opens is worth nothing.

### Q8. A finding says: "Credentials of a server were used from outside AWS." What do you do?

It says that the temporary credentials of a server's role were used from an address that isn't in AWS. Someone who can run commands or trick an app on the server may have copied them.

I check two harmless causes in five minutes: do our servers reach the internet through the company's own line, so that the address is ours? Did a colleague copy the credentials to debug something?

If not, I treat the server as taken. I deny the sessions of that role that were issued before now. The app on it loses its access too, and I accept that. New credentials would go to the same server, so I also isolate it in the network, after a disk snapshot for the investigation.

Then I look at what the credentials did from the strange address, and whether they led to other roles.

At the end comes the cause: the hole in the app, the old metadata version, the role with too many rights. Closing only the session leaves the door open.

### Q9. The central search tool costs 40,000 a month, and cloud logs are half of it. What do you do?

I'd look at what the volume is before I cut anything. Often a few kinds of events make most of it: reads by our own services, key decryptions, health checks.

Then I separate two purposes. For alerts I need few events quickly. For investigations I need nearly everything, rarely, and a slow answer is fine. So the full log goes to cheap storage with a query engine on top, for a year or more. Only the events that a rule uses go into the expensive tool.

Before removing something from the tool, I check which rules and dashboards read it, and I run the rules against the smaller set.

I wouldn't cut sign-in events, changes of rights or the network records of the exit points.

I'd tell management what the saving costs: some questions take minutes instead of seconds. And I'd practise one investigation on the cheap store before the contract is reduced, so we know that it works.

### Q10. How do you see that data was copied out of the cloud, when no large transfer appears in your network logs?

Because the copy never crossed your network. In the cloud, a disk or database snapshot can be shared with another account. The provider copies it on its own side. The same goes for a bucket policy that lets a stranger read, replication to a foreign bucket, or a shared machine image.

So I look at the control log and not at the traffic: calls that change sharing, with an account number that isn't ours. I keep a list of our account numbers, and everything else is a finding.

For files I need data events on the sensitive buckets, and I watch the amount per identity. A role that reads 200 objects on normal days and 90,000 tonight is worth a call.

Better is to prevent it: deny the sharing calls to all but one role, encrypt with our own keys, and set an organisation rule that our data is used by our identities only.

### Q11. You join a company with 80 AWS accounts and no central logging. What do you do in the first month?

In the first days I turn on what costs little and can't be done for the past: an organisation trail into a new log account, all Regions, with a lock on the bucket. From then on we have a record. GuardDuty goes on everywhere, with a central view.

In the second week I make sure that somebody receives it. One channel, one named person per day, and the five strongest rules.

In the third week I ask the owners of the data which stores matter, and switch on data events there. I check retention against what law and contracts ask.

In the fourth I test it. A colleague creates a key and shares an empty test snapshot. Did we see it, how fast, and did the person know what to do?

I wouldn't buy a large tool in this month. I'd first learn how many events and alerts we have. And I'd write down what we still can't see, for the person who carries the risk.

## Problem solving

### Problem 1: Read four events

You see these in the log of a Monday, shortened. The deploy role is normally used by the pipeline from `198.51.100.90`.

```text
09:14:02 AssumeRoleWithWebIdentity deploy-shop  198.51.100.90
09:14:40 UpdateService             deploy-shop  198.51.100.90
09:31:15 GetCallerIdentity         deploy-shop  203.0.113.71
09:31:52 CreateFunction20150331    deploy-shop  203.0.113.71  AccessDenied
```

What do you think happened? What do you check, and which rule would have told you?

#### Solution

At 09:14 the pipeline took its role and deployed, as usual. At 09:31 the same role is used from another address, first to ask "who am I?" and then for something the pipeline never does. So the session's credentials have probably left the build machine: printed in a log, or stolen by a step in the build, such as a changed third-party action.

**Check:** is the key id in the last two events the same as in the first two? If yes, that session was copied. If no, look for another `AssumeRoleWithWebIdentity` before 09:31, and read which repository and branch the token named.

**Do:** deny all sessions of `deploy-shop` issued before now, stop the pipeline, read the log of the last run and compare its third-party steps with the week before. Then list every call from `203.0.113.71`, for all identities.

**The rule:** "the deploy role is used from an address outside the build network". It's short and nearly silent, because the normal case is narrow. With hosted build machines whose addresses change, use the behaviour: the role makes a call that it hasn't made in the last 90 days.

And a small role helped here. The attempt at 09:31:52 failed because nobody had given the pipeline more than it needs.

## Recap

- CloudTrail records each API call: who, from where, what, and the result.
- The free history has 90 days of management events. For more, make an organisation trail for all Regions.
- Reading data is off by default. Without data events, nobody can say which files were read.
- Keep the log in its own account, locked, with an alert if it stops.
- EventBridge leaves out read-only events by default, `AssumeRole` among them.
- Use GuardDuty or its counterpart for the general part, and your own rules for what is never right in your company.
- Follow key ids from response to response. The first key is rarely the last.
- Data can leave as a shared snapshot, without any network traffic of yours.
- A refused attempt is a signal.
- An empty result proves nothing until you know that the event would have been recorded.
