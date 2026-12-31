---
title: Secrets and Configuration
summary: "Where secrets live, how they reach a process without a first password, how to rotate them with nobody noticing, and what to do in the hours after a key leaks."
level: senior
tags: [secrets, vault, secrets-manager, rotation, configuration]
checked: 2026-12-27
---

## Overview

The first automatic password rotation runs at night and is reported as a success. The orders service stays green. In the morning, traffic grows, and the errors start:

```text
02:00:04  rotation   prod/orders/db finished, version 8 is current
09:41:17  orders     FATAL: password authentication failed for user "app_a"
09:41:17  orders     FATAL: password authentication failed for user "app_a"
```

More than seven hours lie between the cause and the first symptom. Postgres checks a password only when a connection **opens**. The connections from yesterday kept working. At 09:41 the pool needed more of them, and it used the password that the process had read at start.

A **secret** is a value that gives access: a password, an API key, a private key. **Configuration** is every other value that differs between environments, such as an address or a pool size. Storing a secret well is the easy part. The work is in its life: how it gets to the process, who can see it on the way, how it changes, and how it dies.

Interviewers ask where you'd keep secrets, how an app logs in to the secret store itself, how you rotate without downtime, and what you do when a key leaks. The Configuration and Secrets topic in the Python track covers the application side. This page is about the platform around it.

## How it works under the hood

### Four stages in the life of a secret

| Stage | The question | A bad answer |
| --- | --- | --- |
| Store | Who can read it, and is that logged? | A shared document |
| Deliver | How does the process get it? | Baked into the image |
| Rotate | How does it change while in use? | "We'd need a maintenance window" |
| Revoke | How fast can we make it useless? | "We'd have to find out who uses it" |

If you can't answer the last one, you don't control the secret. So each one needs an owner, a list of its users, and a tested way to replace it.

### Where secrets live

| Tool | What it is | Choose it when |
| --- | --- | --- |
| Cloud secret manager | A managed store with cloud permissions, versions and an access log | You live in one cloud |
| Vault or OpenBao | A server you run that stores secrets and also **creates** them on request | Several clouds, short-lived logins, own encryption service |
| SOPS | Files in Git with encrypted values, opened with a cloud key or `age` | A small team, GitOps, few changes |
| Kubernetes Secret | The last step of delivery inside a cluster | Always as a copy, never as the source |

Most stores use **envelope encryption**. A data key encrypts the value, and a master key in a key service (such as AWS KMS) encrypts the data key. The master key never leaves that service. If you bring your own master key, reading a secret needs two rights: one on the secret and one on the key. If someone "has access and still gets access denied", the second one is usually missing.

OpenBao is a community fork of Vault under the Linux Foundation. Vault's own licence is no longer open source.

### The first secret

If the password is in a vault, what's the password for the vault? A stored one only moves the problem. The way out is **workload identity**: the platform vouches for the process.

```mermaid
sequenceDiagram
  participant P as Platform
  participant A as App
  participant S as Secret store
  P->>A: Signed token
  A->>S: Token, orders/db
  S->>S: Check policy
  S-->>A: The value
```

On AWS it's an IAM role for the machine, task or pod. In Kubernetes it's the token of the service account, which other systems can verify. In a CI job it's an OIDC token. The token is short-lived and made at run time, so there's nothing to store and nothing to put in Git.

The best result is that the secret disappears. A database that accepts cloud logins, or a queue behind a role, needs no password at all. Before you build a rotation, ask whether the secret has to exist.

### Static, rotated, dynamic

- **Static:** set once, valid for ever. It's in backups, old laptops and chat messages.
- **Rotated:** replaced on a schedule. A stolen copy works until the next change.
- **Dynamic:** made for one client on request, valid for an hour, then deleted.

Dynamic secrets also answer "who did this?". Each pod has its own database user, so the database log names the pod, and you can switch off one client and leave the rest alone.

They cost something: the store becomes part of every start. If it's down, running processes continue until their login ends, and new ones can't start. And thousands of short-lived users are work for a database.

### How old can a value be?

A rotated secret travels through copies, and every copy has its own delay:

```mermaid
flowchart TD
  A["Secret manager: new at once"] -->|refresh interval, up to 1 h| B["Kubernetes Secret"]
  B -->|about 1 to 2 minutes| C["Mounted file"]
  B -->|only at start| D["Environment variable"]
  C -->|when the app reads it again| E["Connection pool"]
  D --> E
```

On a test cluster, a changed Secret reached the mounted file after 73 seconds. The environment variable in the same container still had the old value, and it always will, until the container restarts.

Add up the delays, and you know how long the **old** value must stay valid. With a one-hour refresh, two minutes for the file and five minutes of cache in the app, a new connection may use the old password for 67 minutes. Rotating "in one step" can't work, however quick the step is.

### Configuration drift

Ordinary configuration fails in a quieter way. Production has a value that nobody remembers setting, staging has another, and the file in Git has a third. That is **drift**.

The cure has three parts:

1. **One source, in Git.** A shared base and a small file for each environment. The difference between two environments is then one `diff`.
2. **No changes by hand,** or changes that a tool finds and reports.
3. **A new configuration is a new release.** It gets a review, a rollout and a way back, like code. Many outages are a one-line configuration change that went everywhere at once.

## In practice

### Rotation with two users

One database user with one password always has a dangerous moment. Two users don't. Both belong to the same role, and the role owns the rights:

```sql
CREATE ROLE clinic_rw NOLOGIN;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO clinic_rw;
CREATE ROLE app_a LOGIN PASSWORD '...' IN ROLE clinic_rw;
CREATE ROLE app_b LOGIN PASSWORD '...' IN ROLE clinic_rw;
```

`ON ALL TABLES` covers only the tables that exist today. For tables that a migration adds later, use `ALTER DEFAULT PRIVILEGES` for the role that creates them. Otherwise both users get `permission denied` on the new table.

The app uses `app_a`. The rotation gives `app_b` a new password and stores `app_b` as the current secret. Processes move over one by one, whenever they read the secret again. In the meantime both work:

```sql
SELECT usename, application_name, count(*),
       min(backend_start)::timestamp(0) AS oldest
FROM pg_stat_activity
WHERE usename LIKE 'app_%'
GROUP BY 1, 2 ORDER BY 1;
```

```text
 usename | application_name | count |       oldest
---------+------------------+-------+---------------------
 app_a   | orders           |     1 | 2026-12-27 06:04:11
 app_b   | orders           |     1 | 2026-12-27 06:04:13
```

This query is the proof that you may continue. While `app_a` has a **new** connection, somebody still uses the old value, and `application_name` tells you who. The next rotation changes `app_a`, so the old password dies then. If you want it dead sooner, change it as soon as the first row is gone.

AWS Secrets Manager calls this **alternating users**. Its rotation function does four things: create a new version, set it in the database, test it, and only then mark it as current. The labels `AWSPENDING`, `AWSCURRENT` and `AWSPREVIOUS` show where a version is. The single-user strategy is simpler and has a short gap between "set" and "current", so clients must read the secret again and retry after a failed login.

### A login that exists for one minute

This is OpenBao against a real Postgres. Vault has the same commands with `vault` in place of `bao`. First, an administrator describes how to create a user:

```bash
bao secrets enable database

bao write database/config/clinic \
  plugin_name=postgresql-database-plugin allowed_roles=report \
  connection_url='postgresql://{{username}}:{{password}}@db.example.com/clinic' \
  username=bao_admin password="$ADMIN_PASSWORD"

bao write database/roles/report db_name=clinic \
  default_ttl=60s max_ttl=10m \
  creation_statements="CREATE ROLE \"{{name}}\" LOGIN PASSWORD '{{password}}'
    VALID UNTIL '{{expiration}}' IN ROLE clinic_rw;" \
  revocation_statements="DROP ROLE IF EXISTS \"{{name}}\";"
```

`bao_admin` needs `CREATEROLE` and the right to grant `clinic_rw`. Don't leave out the last line. The built-in clean-up tries to revoke rights on every table. In the test it failed on one table that `bao_admin` couldn't touch, and the "revoked" users stayed in the database.

Then a client asks, and gets a user that didn't exist a second ago:

```text
$ bao read database/creds/report
lease_id           database/creds/report/Id6XDZsFEXeTuTSKvKGjOpmv
lease_duration     1m
lease_renewable    true
password           -Tp00gvh...
username           v-token-report-Exay7vKEOw2517BXSIK7-1798351400
```

The **lease** is the important word. The client must renew it or ask for a new login before it ends. When it ends, or after `bao lease revoke`, the user is dropped from the database. In the test, the user was gone two seconds after the revoke. A connection that was still open stayed open, but its next query got `permission denied`. A failed revoke shows up only in the server's log, so put an alert on it.

One minute is for the demonstration. For a service, an hour with renewal is more usual.

### From the manager into Kubernetes

The **External Secrets Operator** copies values from a manager into Kubernetes Secrets. Git holds only the name:

```yaml
apiVersion: external-secrets.io/v1
kind: SecretStore
metadata: { name: aws, namespace: orders }
spec:
  provider:
    aws:
      service: SecretsManager
      region: eu-central-1
      auth:
        jwt: { serviceAccountRef: { name: orders-secrets } }
---
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata: { name: orders-db, namespace: orders }
spec:
  refreshInterval: 15m
  secretStoreRef: { name: aws, kind: SecretStore }
  target: { name: orders-db }
  data:
    - secretKey: password
      remoteRef: { key: prod/orders/db, property: password }
```

The store uses a service account of this namespace, with a role that may read only `prod/orders/*`. If you give the operator itself one big role for all teams, then everyone who can create an `ExternalSecret` can read everybody's secrets.

Version 3.0 of the operator, from December 2026, no longer accepts the old `v1beta1` manifests.

After a change, pods that use environment variables need a restart. Either a small controller restarts them when the Secret changes, or the app reads the mounted file again.

### Encrypted files in Git

With SOPS the names stay readable, and only the values are encrypted:

```yaml
db:
  user: app_a
  password: ENC[AES256_GCM,data:9mXk...,iv:...,tag:...,type:str]
```

A review shows **which** secret changed. Access follows the KMS key. The weak point is revoking: old commits stay encrypted with the old data key, and a person who could read the file last year may have a copy. When someone leaves, change the values too.

### What it costs

AWS Secrets Manager took $0.40 per secret a month and $0.05 per 10,000 calls in December 2026. For 200 secrets that's $80. The calls decide the rest. A service with 500 requests a second that reads its secret on each request makes 1.3 billion calls, about $6,480. The same service on 40 pods, with a cache of 5 minutes, makes 345,600 calls: $1.73.

### A leaked key, hour by hour

A cloud key was pushed to a public repository. Scanners find such keys within minutes, so assume it's in use.

**First ten minutes: make it useless.**

```bash
aws iam update-access-key --user-name report-export \
  --access-key-id AKIAIOSFODNN7EXAMPLE --status Inactive
```

Inactive, not deleted: you can still see its name and turn it on again if you broke payroll. Then block the user with a deny-all policy, because temporary sessions that were made with the key outlive it, for up to 36 hours. If the user could assume roles, revoke the active sessions of those roles too: a policy on the user doesn't reach them.

**First hour: what did it do?**

```bash
aws cloudtrail lookup-events --lookup-attributes \
  AttributeKey=AccessKeyId,AttributeValue=AKIAIOSFODNN7EXAMPLE
```

Temporary sessions have their own key IDs, so search by user name as well and follow each `AssumeRole`. Look for new users, new keys, changed policies and new machines. Run it in every region, since an attacker likes the ones you never open. IAM calls appear in `us-east-1`. This history covers management calls for 90 days. Reading objects from S3 isn't in it, unless you had switched on data events before.

**Same hour: tell people.** Your lead, security, and whoever owns the data. Say what you know, what you don't, and when the next update comes.

**First day: close the ways back in.** Remove everything the key created. Replace every other secret that the key could read, because the attacker could read them too.

**First week: remove the cause.** The key becomes a role. Push protection stops the next one at `git push`. The review asks why a permanent key was the easiest way to do the job.

> [!SENIOR]
> Say which step you'd take without asking. "I switch off a leaked production key at once and explain the short outage afterwards" shows judgement. Then add the exception: if the key signs payments, you need the replacement ready within minutes, so you must have practised.

## Pitfalls and interview traps

> [!TRAP]
> **"The rotation was successful."** It was successful in the manager and in the database. The clients find out at their next new connection. A rotation is finished when the last user of the old value is gone, so measure that.

> [!TRAP]
> **Secrets in Terraform state.** A password that Terraform creates or reads can be stored in the state file as plain text. Let the manager create the value, or use Terraform's write-only arguments, which stay out of the state.

> [!TRAP]
> **Permission to create pods is permission to read secrets.** In Kubernetes, a person who can start a pod in a namespace can mount any Secret there. Role rules on Secrets alone don't stop it.

> [!TRAP]
> **One shared secret for staging and production.** The weaker system is now the door to the stronger one. The same holds for one key that five services share: you can't replace it without all five.

## Interview questions

### Q1. Where should an application's secrets live, and how do they reach it?

They live in one store that controls who may read each value, keeps versions and logs every read. In one cloud I use its secret manager. I'd choose Vault or OpenBao if we have several clouds or want short-lived database logins.

The application proves who it is with an identity from the platform: a role for the container or a service account token. So there's no first password to hide.

Delivery is the last step. The platform can fill an environment variable or mount a file, or the app can fetch the value and cache it for some minutes. A variable is simplest, but it's fixed at start. A file can change while the process runs.

They never go into the image, the repository or a build argument. And before all this I ask if the secret is needed. A role that opens the database directly is better than a well-kept password.

### Q2. What is the "secret zero" problem?

If all secrets are in a vault, the application needs something to open the vault. If that's a stored token, I've only moved the problem to a new place. That first credential is secret zero.

The answer is an identity that the platform creates at run time. A cloud can say which role a machine or task has. Kubernetes gives each pod a signed token for its service account, and the vault or the cloud checks the signature. A CI job gets an OIDC token that names the repository and the environment.

These tokens are short-lived, they're never stored in Git, and they say who is asking and not only that somebody knows a password.

What remains is trust in the platform. Whoever can start a workload with that identity gets its secrets, so the right to deploy needs protection too.

### Q3. How do you rotate a database password without downtime?

I make sure that two logins are valid at the same time. The simplest way is two database users with the same rights through a common role.

The app runs as user A. The rotation sets a new password for user B, tests it, and stores B as the current secret. Processes pick it up when they next read the secret, and new connections use B while old ones continue as A. When the database shows no more connections from A, I can change A's password too.

How long that takes depends on the slowest copy: the sync interval, a cached value, an environment variable that needs a restart, and the maximum age of a connection.

I also want clients that react to a failed login by reading the secret once more and trying again. And I run the rotation often. A monthly one that nobody notices is safer than a yearly one that everybody fears.

### Q4. What are dynamic secrets, and when are they worth it?

The store creates a login when a client asks for it, and deletes it after a short time. For Postgres it runs `CREATE ROLE` with a random name, gives it to the client with a lease of, say, an hour, and drops it at the end.

I get three things. A stolen login is worth little after an hour. Each client has its own name in the database log. And I can cut off one client without touching the others.

The cost is a dependency. If the store is down, new processes can't start, and long ones fail when their lease can't be renewed. It must be highly available, and I have to run and upgrade it.

I find it worth it for people and jobs that need access to production data for a short time, and for sensitive databases. For one small service in one cloud, a managed database login through a role gives most of the benefit without a new server.

### Q5. What is wrong with this manifest?

```yaml
apiVersion: v1
kind: Secret
metadata: { name: orders-db, namespace: orders }
data:
  password: c3VtbWVyLTIwMjY=
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: orders, namespace: orders }
spec:
  template:
    spec:
      containers:
        - name: api
          env:
            - name: DB_PASSWORD
              valueFrom: { secretKeyRef: { name: orders-db, key: password } }
```

If this file is in Git, the password is public to everyone who can read the repository. The value is only base64, and one command shows `summer-2026`. It also looks like a password that a person made up, so it can be guessed. I'd treat it as leaked and replace it, because deleting the line doesn't remove it from history.

The delivery has a second problem. An environment variable is set at start. When the password changes, running pods keep the old one until they restart, and nothing here starts that restart.

I'd keep only a reference in Git, for example an ExternalSecret, and let an operator create the Secret from the manager. Then I'd either mount it as a file that the app reads again, or restart the pods when it changes.

### Q6. The secret manager is down. What happens to your services?

Running services should notice nothing. They have the value in memory or in a file, and they don't ask for it on each request. If my cache expires during the outage, I keep using the old value and write an error to the log. An old password that works is better than none.

What stops is change. New pods that fetch the value at start will fail, so autoscaling and deploys are blocked, and a node failure becomes serious. With a synced copy in Kubernetes, even new pods start, because they read the copy.

With dynamic secrets the limit is the lease. If logins last an hour, I have less than an hour. So for those I choose a longer time than the longest outage I want to survive.

### Q7. A developer pushed a cloud key to a public repository and deleted the commit two minutes later. What now?

It's leaked. Bots read new public commits all the time, and the commit can still be reached in forks, caches and clones. So deleting it changes nothing.

I deactivate the key at once. If something breaks, that's a short outage that I can explain. I also deny everything for that user and revoke the sessions of roles it could assume, because temporary sessions made with the key stay valid.

Then I read the audit log for that key in all regions since the push: new users, new keys, new machines, changed policies. A copy of data may not show up if data events weren't logged, and I say so honestly.

I tell security and my lead in the first minutes, not after the investigation.

Afterwards I replace the key with a role, switch on push protection, and look for other permanent keys. I'd thank the developer for telling us quickly.

### Q8. Environment variable or mounted file for a secret?

Both are fine if I know their weak points.

An environment variable works with every language and every image. But it never changes while the process runs, child processes inherit it, and crash reporters or debug pages like to print the whole environment.

A mounted file can be updated under a running process, it has file permissions, and it doesn't end up in a crash report. The app has to do something for that: read it again on a timer, or after a failed login. If it reads the file once at start, I've gained very little.

On Kubernetes there's a small trap. A file mounted with `subPath` isn't updated when the Secret changes.

For most services I use the variable and restart the pods when the secret changes. For certificates and for logins that change often, I use files.

### Q9. The configuration of production and staging has drifted apart over three years. How do you bring it under control?

First I collect facts. I export the real values from both environments by name, without the secrets, and compare them. Usually there are three groups: differences that are meant, like addresses and sizes; differences that nobody can explain; and values that no code reads any more.

I delete the third group first. It's the easiest, and it makes the rest readable. Then I put a shared base and one small file per environment in Git, and the differences that are meant go into those files with a reason.

For the unexplained ones I go one at a time. I ask who owns it, try the production value in staging, and then decide.

Then I keep it that way. Changes go through a pull request, hand-made changes are found by a tool and reported, and services print a safe summary of their settings at start.

### Q10. You have 300 static secrets in 40 services. Where do you start?

I start with risk, because I can't do 300 at once. For each secret I want three facts: what it can do, where copies are, and who owns it. The ones with wide rights and many copies come first: cloud admin keys, payment keys, the shared database superuser.

Then I ask for each group if it can disappear. Cloud keys become roles, CI keys become OIDC. A removed secret needs no rotation.

For the rest I build one good path: store, delivery, two-user rotation, a dashboard with the age of each secret. I move one service completely with its team, including a rotation in daylight. Then the others follow the same guide.

I'd report two numbers: how many long-lived secrets exist, and how old the oldest is.

I'd also say what I won't do. I won't switch on automatic rotation for a service whose clients can't handle it.

> [!SENIOR]
> The trade-off to name is effort against risk. A low-value API key with one user and a spending limit can stay static for now, with an owner and a date in the list. Accepting a small risk in writing is better than a plan for all 300 that stops at 20.

### Q11. A configuration change took down all regions in two minutes, although every code change goes through a canary. What do you change?

The configuration must take the same road as the code. A flag, a limit or a routing rule can break as much as a bad build, and here it reached everybody at once.

I'd give it three guards. Before it ships, a schema check and a start of the real program with that configuration, because a valid YAML file can still hold a nonsense value. Then a staged rollout: one instance, one zone, one region, with the same health check as a deploy. And a fast way back, which means that the last good version is stored and one command restores it.

The program can help too. If a new configuration can't be parsed, it should keep the last good one and raise an alert, not exit.

Some changes must be fast, for example blocking an attack. For those I'd keep an emergency path for a short list of safe settings, written before the emergency.

## Problem solving

### Problem 1: How long must the old password live?

A service gets its database password in this way: Secrets Manager, External Secrets with a refresh of 30 minutes, a mounted file, and code that reads the file every 5 minutes. Connections are closed after 20 minutes at the latest. The security team wants the old password disabled "10 minutes after the rotation". What do you answer?

#### Solution

Add the slowest case of each step:

| Step | At most |
| --- | --- |
| Sync from the manager | 30 min |
| Update of the mounted file | about 2 min |
| The app reads the file again | 5 min |
| Total until every **new** connection uses the new value | 37 min |

Existing connections don't need the password again, so their 20 minutes only matter if you drop the old user or want to see zero sessions. Then it's 57 minutes.

So 10 minutes would cause errors. Offer two things: disable it after an hour, automatically, when the database shows no session of the old user. Or shorten the refresh to 5 minutes, which makes it 12 minutes for new connections and 32 in total. For a real leak, trigger the sync at once and restart the pods, and accept some errors.

### Problem 2: The rotation that must not run

You inherit a rotation that runs each Sunday at 03:00. It has failed for five weeks, and nobody noticed, because the old password still works. Today somebody fixes the permissions of the rotation function. What can happen next Sunday, and what do you do before it?

#### Solution

Next Sunday it succeeds for the first time in five weeks, on a quiet day without staff, and every client that can't handle a change breaks. The fix is right, but it arms a machine that nobody has tested.

1. **Find the clients.** `pg_stat_activity` shows the user, the application name and the address. Look for a week, or at least include the monthly job.
2. **Check how each one gets the value.** An environment variable from two months ago is a certain failure.
3. **Run the rotation by hand on a weekday morning,** in staging first, then in production, with the owners present.
4. **Add two alerts:** the rotation failed, and "the current version is older than the plan says". The second one catches silence.
5. **Move the schedule** to working hours. A rotation is a change, and changes belong where people are awake.

## Recap

- A secret has a life: store, deliver, rotate, revoke. If you can't revoke it quickly, you don't control it.
- Workload identity solves the first secret. The best secret is one that no longer exists.
- Postgres checks passwords only for new connections, so a bad rotation shows up hours later.
- Rotate with two valid users. It's finished when the old one has no sessions.
- Add up the delays: manager, sync, file, app cache. That's how long the old value must live.
- Dynamic secrets give each client its own short login, and make the store part of every start.
- Never read the manager on each request. Cache, and keep the old value when it's down.
- Configuration changes need a review, a staged rollout and a way back, like code.
- After a leak: switch off, look at the log in all regions, tell people, close the ways back, remove the cause.
