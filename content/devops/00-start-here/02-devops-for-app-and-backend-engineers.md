---
title: DevOps for App and Backend Engineers
summary: "One changed line on its way from a laptop to a user: every stage, who owns it, what you already know from app and backend work, what is new, and four habits that run through all of it."
level: core
tags: [devops, delivery, mobile, backend, concept-map]
checked: 2026-12-27
---

## Overview

A swimming pool closes earlier on holidays, and its app shows the wrong time. The fix is one line. It takes ten minutes to write.

```text
10:02  commit "Show 18:00 as closing time on holidays"
10:09  reviewed and merged
10:16  image built and published
10:41  running in staging, checked
11:05  on 1 of 12 servers
11:20  on all 12 servers
11:50  the last phone shows 18:00
```

At 11:20 the release is finished and every graph is green. At 11:25 a visitor stands in front of a closed door, with a phone that says 21:00. Is there a bug? No. The API sends `cache-control: max-age=1800`, "you may keep this answer for 30 minutes". Somebody added it two years ago to save traffic. The app obeys.

Seven lines, and only the first is programming. **DevOps is about the other six**: how a change is checked, packed, placed, released and seen, and how it comes back out.

If you've built apps or APIs, you know more of this than you think. This page follows such a change through all its stages. For each one it says what happens, what can go wrong, and which part of the track explains it.

Interviewers ask for this trip directly: "You change one line. What happens until a customer sees it?" They let you talk, then stop you at the stage where your words get vague.

## The life of one change

```mermaid
flowchart TD
  A["1. Commit and review"] --> B["2. Checks"]
  B --> C["3. Package: an image"]
  C --> D["4. A place to run"]
  D --> E["5. Release, step by step"]
  E --> F["6. The way to the user"]
  F --> G["7. Watching"]
  G -->|"next change"| A
  G -->|"something is wrong"| E
```

### 1 and 2: Commit, review, checks

The change enters the main branch in small steps. A person reads it, and a machine tests it. The machine is a **pipeline**: a program that runs on a clean computer after each push.

The clean computer is the point. It has no forgotten file, no old package, no setting from last year. If the change works there, it doesn't depend on your laptop.

- **Goes wrong:** the tests are green because they don't run, or two good changes break each other.
- **Read:** Git Workflows and Releases, How a Pipeline Works, GitHub Actions in Depth, or GitLab CI and Jenkins.

### 3: One package for everywhere

The pipeline makes one package, usually a container **image**: your program with the files it needs. It goes to a **registry**, a server that stores images. Staging and production get exactly the same one.

You know the idea from apps. You don't rebuild for the store after testing. You promote the build that was tested.

- **Goes wrong:** each environment builds its own version, or the same name points to different content.
- **Read:** What a Container Is, Images and Dockerfiles, Registries and Image Security.

### 4: A place that already exists

The package needs a computer, a network, a database, permissions and settings. None of that should be made by hand during a release. It's described in files, and a tool such as **Terraform** creates it.

It has its own changes, reviews and pipeline. They're slower and more dangerous than yours: a bad line in the app shows a wrong time, a bad line here deletes a database.

- **Goes wrong:** somebody changes something in the console, and no file knows about it.
- **Read:** How Terraform Thinks, then IAM and VPC. For passwords and settings: Secrets and Configuration.

### 5: Release, step by step

Now the new version replaces the old one, a part at a time. In our case it went to 1 of 12 servers first. Until the last one was replaced, 15 minutes later, both versions answered real users. **Kubernetes** or a service like it does the swapping: start a new copy, ask if it's ready, send traffic, stop an old copy.

- **Goes wrong:** the new version can't start, or it starts and answers nonsense. Or both versions run together and don't understand each other's data.
- **Read:** Deployment Strategies and Rollback, How Kubernetes Works, Pods and Their Lifecycle.

### 6: The way to the user

Between the server and the phone stand a DNS name, a certificate, a load balancer, often a CDN, and the cache in the app itself. Each can hold an old answer or give its own. That's where our missing half hour was.

- **Goes wrong:** the server is right and the user still sees something else.
- **Read:** From URL to Response, DNS and Certificates in Operation, Load Balancers, Proxies and CDNs.

### 7: Watching, and going back

A release isn't finished when the command ends. It's finished when numbers say that users are fine. **Metrics** count, **logs** explain, **traces** follow one request. An alert calls a person only if users suffer or soon will.

- **Goes wrong:** the average looks fine while one group fails completely.
- **Read:** Logs, Metrics and Traces, SLOs and Error Budgets, How Systems Fail, Incidents and Postmortems.

> [!SENIOR]
> Learn your own numbers for this trip: minutes from merge to users, how much of it is waiting, and minutes to get back. "About 75 minutes, 40 of them waiting for approval and bake time, and two minutes back" is an answer that only somebody who has looked can give.

## What you already know

Much of this work has a twin in app or backend development. The last column is where the comparison stops:

| You know | Here it is | The difference |
| --- | --- | --- |
| Staged rollout in a store | Canary release | You can go back in minutes |
| Crash-free rate | Availability target (SLO) | It decides what the team does next |
| Old app versions in use | Old and new pods side by side | Minutes, not years, but in every release |
| Build flavours, `.xcconfig` | Settings for each environment | Same package, settings from outside |
| Signing keys and profiles | Roles, certificates, secrets | They should expire within hours or days |
| The system kills a greedy app | OOM (out of memory) kill at the limit | Exit code 137, and it restarts |
| `applicationWillTerminate` | `SIGTERM` before the stop | 30 seconds by default in Kubernetes, if you listen |
| Fastlane, CI for apps | The pipeline | It also changes infrastructure |
| Migrating a local database | Expand and contract | Two versions use one database at once |

> [!NOTE]
> **Coming from mobile or backend:** you also bring something that many operations people lack. You know what a slow answer, a retry or a wrong cache feels like in the hand of a user. That's the view an SRE is supposed to defend.

### What is really new

**The machine is yours now.** On a phone, the operating system looks after your process. On a server, somebody decided how it restarts, where its logs go, and what happens when the disk is full. If nobody decided, you find out at night.

**Going back is the first reaction.** In apps you learn to fix forward, because a version in the store can't be pulled back from phones. Here the old version is usually one command away. So you return first and search later. The exception is data, which doesn't go back.

**Permissions are daily work.** An app asks the user for the camera once. In the cloud, every call from every program is checked against a policy. A good part of your first months is reading "access denied".

**Mistakes have a radius.** A bug in one screen hurts one screen. A wrong rule in a shared network hurts forty teams. So people here ask "what else uses this?" before "does it work?".

**Everything has a price per hour.** An idle test server costs the same as a busy one.

## Four habits that run through everything

The tools change. These four stay, and each has a question that you can ask about any system:

### Declare

Write down the result you want, in a file, and let a tool make it true. "Three copies of this version" instead of "start two more". The file can be reviewed, repeated and compared with reality.

*Ask:* if this disappeared tonight, could we build it again from what is in Git?

### Automate

What is done twice by hand is done differently the second time. A script also records how it's done, so the knowledge doesn't sit in one head.

*Ask:* could a new colleague release on the second day?

### Observe

Silence from a system proves nothing. Decide before the release which number would tell you that it's bad, and look at it.

*Ask:* who finds out first when this breaks, we or our users?

### Make it reversible

Small changes, one at a time, each with a way back. If there's no way back, as with deleted data, slow down and get a second pair of eyes.

*Ask:* how do we undo this, how long does it take, and have we ever tried?

## In practice: the whole trip in one script

A real pipeline has more parts. But the skeleton fits on one screen, and you can run it on a laptop with Docker and a local Kubernetes cluster made by kind. The service is a small Python file with two paths, and a Deployment with two copies and a readiness check is already running.

```bash
#!/usr/bin/env bash
set -euo pipefail

python3 test_app.py                                    # check
version=$(git rev-parse --short HEAD)
docker build -q --build-arg VERSION="$version" \
  -t "pool:$version" .                                 # package
docker save "pool:$version" -o image.tar               # publish
kind load image-archive image.tar

kubectl set image deploy/pool pool="pool:$version"     # release
if ! kubectl rollout status deploy/pool --timeout=30s; then
  kubectl rollout undo deploy/pool                     # way back
  kubectl rollout status deploy/pool --timeout=30s
  echo "release $version failed, old version is back"
  exit 1
fi
kubectl exec deploy/pool -- printenv VERSION           # look
```

The name of the image is the commit, so you can always say which code is running. A good release:

```text
$ ./release.sh
tests ok
deployment.apps/pool image updated
Waiting for deployment "pool" rollout to finish: 1 out of 2 new replicas ...
deployment "pool" successfully rolled out
27aa721
```

### A green test and a red release

The next change moves the holidays into a file of their own, `holidays.py`. The tests pass. Then:

```text
$ ./release.sh
tests ok
deployment.apps/pool image updated
Waiting for deployment "pool" rollout to finish: 1 out of 2 new replicas ...
error: timed out waiting for the condition
deployment.apps/pool rolled back
deployment "pool" successfully rolled out
release e777451 failed, old version is back
```

Users noticed nothing. The two old copies stayed until a new one was ready, and none ever was. The log of the new container has the reason:

```text
  File "/app/app.py", line 2, in <module>
    import holidays
ModuleNotFoundError: No module named 'holidays'
```

The Dockerfile says `COPY app.py .`, so the new file never got into the image. The tests couldn't see that, because they ran **next to** the package and not **in** it. One more line after the build finds it in a second:

```bash
docker run --rm "pool:$version" python -c "import app"
```

That's a small picture of the whole field. The mistake was ordinary. The readiness check, the timeout and the way back turned it from an outage into a red line in a log. And the lesson became a check, so it can't happen again in this form.

### What a real one adds

| The script | A real pipeline |
| --- | --- |
| Runs on your laptop, with your rights | A clean machine with short-lived, narrow rights |
| Loads the image into one local cluster | A registry, and the digest instead of a tag |
| Changes the cluster directly | Often writes to Git, and Argo CD applies it |
| Asks "is it ready?" | Compares errors and speed with the old version |
| Undoes the version only | Plans database changes so that undo works |

One gap remains here too. After the undo, Git still contains the broken version. The next release would bring it back, unless you fix or revert it.

## Pitfalls and interview traps

> [!TRAP]
> **"The deploy is done, so users have it."** Caches in the CDN and in the app, long connections and old app versions keep the past alive. Know the longest of them before you promise a time.

> [!TRAP]
> **"It works on my machine, so the container works."** Tests beside the image say nothing about the image. Start the package once in the pipeline before you publish it.

> [!TRAP]
> **Fixing forward by reflex.** App developers are trained for it, because the store leaves them no choice. On a server, go back first. Users don't care about your root cause.

> [!TRAP]
> **"That's infrastructure, I don't touch it."** Your timeout, your memory use, your number of database connections and your shutdown are infrastructure questions with answers in your code.

> [!TRAP]
> **Changing things by hand "just this once".** It works, nobody writes it down, and the next automatic run removes it or trips over it. If an emergency forces you, put it into the files the same day.

## Interview questions

### Q1. You change one line of code. What happens until a customer sees it?

I go stage by stage. I push a branch, a colleague reviews it, and a pipeline tests it on a clean machine. After the merge, the pipeline builds one image, names it by commit and puts it into a registry. That same image goes to staging, then to production.

In production it replaces the old version in steps. A few copies first, with a check that they're ready, while we compare errors and response times. Then the rest. If the numbers get worse, we go back to the previous image.

After that comes the part people forget: the CDN and the app may have cached the old answer, so a user can see it for some more minutes. An app change itself takes longer still, because it goes through a store and people update when they like.

Then I'd say how long it takes in my team, and where most of that time is waiting.

### Q2. You come from mobile. What carries over to DevOps work?

A lot. Staged rollouts, feature flags and watching the first hours of a release are normal for me. I'm used to old versions that stay in use, so I think about compatibility without being asked. I've debugged on devices that I can't touch, only with logs and traces, which is close to production work on servers.

Three things are new. I can roll back in minutes, so I do that before I search for the cause. The machine is my responsibility: restarts, disks, network. And permissions and cost are part of each design.

I'd give one example of the bridge: "On mobile, a rollout at 1% taught me to compare crash rates between versions and not to look at the total. A canary on servers is the same idea, only I can take it back."

### Q3. What does "it works on my machine" really mean, and how do you end it?

It means that the program needs something that only this machine has: a file, a version, a setting, a running database, a permission. Nobody knows what, because nothing complained.

I end it in two steps. The environment becomes part of the package, so an image with fixed versions, built from what is in Git and nothing else. And the proof happens elsewhere: the pipeline builds and starts it on a clean machine.

A typical case: a new source file exists on the laptop and in Git, but the Dockerfile copies files by name and misses it. All tests are green, because they run beside the image. The container dies at the first import. Starting the image once in the pipeline finds that in a second.

What remains is the difference between environments, such as data size and real traffic. A container doesn't solve that.

### Q4. Who is responsible when a deployed service fails at night?

The team that builds it, with help. If developers never feel a bad night, they don't build in the timeout, the clear log line or the quick way back. People who run somebody else's code can only restart it.

That needs conditions. The team must be able to deploy and roll back alone, alerts must be few and useful, and on-call must be paid or balanced with free time. A platform or SRE team carries the shared parts, such as the cluster and the network, and helps in large incidents.

It doesn't fit everywhere. A team of two can't be on call all the time. Then I'd make the service simpler, agree on office hours for low-value parts, or share the rota between related teams.

### Q5. How do you deploy a change that needs both a new API and a new app version?

The API goes first, and it must serve the old app too. I add the new field or path and leave the old one untouched. That can be released and rolled back alone.

Then the app follows. It has to accept that the new field may be missing, because the API could be rolled back, and because during its rollout old and new servers answer in turn.

The old path stays until almost nobody uses it. For apps that means months. I measure it with the app version in the request logs, and I have a forced-update screen for the very old ones.

I'd put the feature behind a flag that the server controls. Then "deployed" and "visible" are two decisions, and I can switch it off for users whose app I can't take back.

### Q6. What is wrong with this release script?

```bash
#!/bin/bash
npm test
docker build -t registry.example.com/clinic:latest .
docker push registry.example.com/clinic:latest
ssh web1 "docker pull registry.example.com/clinic:latest && docker restart clinic"
echo "released"
```

First, it never stops. Without `set -e`, failed tests are followed by a build and a release.

Second, the restart doesn't help. `docker restart` starts the **existing** container again, and that was made from the old image. The new one is downloaded and unused, and the script says "released". You have to replace the container.

Third, `latest` has no memory. I can't say what is running, and there's no old name to go back to. I'd use the commit as the tag.

Fourth, there's a gap for users during the restart, no check that the new version is healthy, and no way back.

I'd fix the first two today, since one releases broken code and the other releases nothing. Then the names, the health check and a second copy.

### Q7. Why do people prefer describing the wanted state to writing steps?

Because steps depend on where you start. "Add two servers" gives a different result if somebody already added one. "There shall be five" gives five each time, also on the second run and after a crash in the middle.

A described state can also be compared with reality. That's how Terraform shows a plan and how Kubernetes repairs a lost pod by itself. And a reviewer reads a result more easily than a procedure.

It has a price. The tool decides how to get there, and sometimes its way is "delete and create again". So I read the plan. And some things really are steps, such as a data migration or a failover. For those a script or a runbook is the honest form.

### Q8. When would you not automate something?

When it's rare, changes each time, or needs judgement that I can't write down yet. If a task takes ten minutes twice a year, a clear checklist is cheaper than a tool that nobody maintains and that fails the day we need it.

I also wait until I understand the task. I do it by hand a few times and write the steps down. That document is often enough, and otherwise it's the design of the script.

And I'm careful with automation that's powerful and rarely used, such as an automatic failover to another region. It can start for the wrong reason. There I'd automate each step and leave the decision to a person.

I do automate early whatever happens in each release and whatever is dangerous when tired: deploys, rollbacks, backups with a restore test.

### Q9. It takes your team three days to get a merged change to users. How do you bring that down?

I look at the time first. I take ten recent changes and write down when each was merged, built, approved and live. Usually the machines need less than an hour, and the rest is waiting: for a release day, for a manual test, for one person who is allowed to press the button.

Then I ask why each wait exists. The release day often comes from a bad incident years ago. So I offer something that covers the same fear: releases to a small share of users with a comparison of errors, and a rollback that we've practised.

I'd start with one low-risk service and a team that wants it. Smaller and more frequent releases make each one easier to understand, so the fear gets smaller too.

I'd measure lead time together with the share of releases that cause trouble. Being faster while breaking more is no improvement. The slowest approval goes last, when the numbers can argue for me.

### Q10. Developers say "operations is blocking us", operations says "developers break everything". You lead both. What do you do?

Both are right from where they stand. One group is measured by features, the other by quiet nights. As long as that stays, talking about culture changes nothing.

So I'd give them one shared goal with a number: a reliability target for each important service, agreed with the product side. While the target is met, developers release when they want. When it isn't, the next work is reliability, for everybody.

Then I'd move people closer. A developer joins the on-call shift for a month. An operations engineer joins the planning of one team. The most common tickets, such as "please deploy" or "please create a database", become self-service with limits built in.

I'd choose one painful thing and fix it together in the first weeks. Trust comes from a deploy that used to take two days and now takes an hour, not from a workshop.

### Q11. An API release is finished, all graphs are green, and support reports that some users still see the old behaviour. How do you go through it?

First I want one concrete user: what exactly do they see, on which app version, since when? "Some users" has several possible causes, and one example rules most of them out.

Then I follow the answer from inside to outside. Do all copies run the new version? I ask each for its version, because one old server behind the balancer gives exactly this picture. Then the CDN: is the response a cache hit, and how old is it? The `age` header tells me, and on many CDNs `x-cache`. Then the app: does it keep answers locally, and for how long did we allow that in `cache-control`? And is the feature flag on for this user?

If it's a cache, I calculate when it ends and tell support that time. If it's harmful, for example a wrong price, I clear the CDN. The cache in the app I can't clear, so next time the lifetime has to be shorter for data that matters.

Afterwards I'd add "longest cache" to our release notes.

### Q12. Which part of this would you learn first, next to a full-time job?

The part that touches my own service. I'd take something I've built and move it one stage further than it is today. If it has no pipeline, I build one. If it has one, I add a health check and a rollback, and I break it on purpose to see if the rollback works.

I'd do Linux and networking at the same time, in small pieces, because every other tool stands on them. When a container doesn't start, the reason is a process, a file, a port or a permission.

Kubernetes and a large cloud setup come after that. They're easier once I know which problem each part solves. And I'd keep notes of each failure: symptom, first idea, real cause. After three months, that notebook is better interview material than a certificate.

## Problem solving

### Problem 1: Where is the hour?

A team measures one change:

```text
09:00 merged       09:22 pipeline starts   09:31 image ready
10:15 approved     10:16 on staging        10:40 smoke test done by hand
10:42 production, first copies             10:57 production, all copies
```

How long is the trip, how much is work by machines, and what would you change first?

#### Solution

The trip takes 117 minutes, from 09:00 to 10:57.

| Part | Minutes | Kind |
| --- | --- | --- |
| Waiting for a runner | 22 | Waiting |
| Build and test | 9 | Machine |
| Waiting for approval | 44 | Waiting |
| To staging | 1 | Machine |
| Manual smoke test | 24 | Person |
| Between test and release | 2 | Waiting |
| Rollout in steps | 15 | Machine, on purpose |

Machines need 25 minutes, and 68 are pure waiting. Making the tests twice as fast would save perhaps four.

The first change is the approval. What does the person check? If it's the diff, the review already did it. If it's a feeling of safety, a staged release with automatic comparison gives more of it. The second is the smoke test: ten requests that a script can send. The third is the queue for the runner, which is a matter of money and usually cheap.

The 15 minutes of the rollout stay. They're the time in which you'd notice a mistake.

### Problem 2: Sort the change

For each change, say how you'd release it and how you'd get back:

1. A new text on a button in a web page
2. A new, required column in a table with 40 million rows
3. A lower memory limit for a service
4. A rule that closes a network port that "nobody uses"

#### Solution

1. **Normal release.** Back is the previous version. Remember the CDN: old pages may still ask for old files, so keep both for a while.
2. **In several releases.** Add the column as optional, write it in new code, fill old rows in small batches, and make it required at the end. Until the last step, the old code still works. There's no quick way back from a half-filled table, so each step must be safe alone.
3. **A few copies first, over a full day.** Memory follows traffic, and the peak may be in the evening. Look at the peak use before you change it. Back is the old number, and the copies restart.
4. **Look before you close.** Turn on flow logs and see who uses the port, for longer than a month if there are monthly jobs. Announce a time, close it, and have the old rule ready. It's one line, and it's the most dangerous of the four, because you don't know who will notice.

The size of a diff says little about its risk. Ask what it can reach and whether it can come back.

## Recap

- A change passes seven stages: review, checks, package, place, release, the way to the user, watching. Programming is only the start.
- Build one package, test that package, and promote it. Tests beside the image don't test the image.
- A finished release isn't what users see. Caches in the CDN and the app hold the old answer.
- You already know staged rollouts, flags, old versions and signing. New are machines, permissions, shared damage and cost by the hour.
- On a server, go back first and search later. Data is the exception.
- Declare, automate, observe, make it reversible. Ask the four questions about any system.
- Readiness check, timeout and rollback turn an ordinary mistake into a line in a log.
- Know your own numbers: from merge to users, how much of it is waiting, and how long the way back takes.
