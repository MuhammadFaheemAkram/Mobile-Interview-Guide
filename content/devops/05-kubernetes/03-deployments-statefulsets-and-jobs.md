---
title: Deployments, StatefulSets and Jobs
summary: "What each controller promises and what it doesn't: the arithmetic of a rolling update, rollback, fixed identities, retries that repeat side effects, cron traps and disruption budgets."
level: core
tags: [kubernetes, deployments, statefulsets, jobs, cronjobs, rollout]
checked: 2026-12-27
---

## Overview

A school sends 1,100 parents a text message: "The school is closed tomorrow." Ten minutes later, every parent has received it seven times.

```text
$ kubectl get pods -l job-name=closure-notice
NAME                   READY   STATUS   RESTARTS   AGE
closure-notice-llxkg   0/1     Error    0          12m
closure-notice-rr97n   0/1     Error    0          12m
...                                                       (7 in total)
$ kubectl logs closure-notice-llxkg
sent 1100 messages
report: disk is read-only
```

The sending worked each time. The last line of the script, which writes a small report file, failed, and the script ended with exit code 1. To Kubernetes that means "not done". A Job tries six more times by default, always from the beginning.

The Job kept its promise exactly: run this until it succeeds. The author had expected a different one: run this once. **Each controller makes one precise promise, and most surprises come from assuming a bigger one.**

| Object | Its promise |
| --- | --- |
| Deployment | N equal copies, and a gradual change of version |
| StatefulSet | N copies with fixed names, each with its own disk |
| DaemonSet | One copy on every matching node |
| Job | Runs until enough pods have succeeded, or gives up |
| CronJob | Creates a Job on a schedule |

Interviewers start with "Deployment or StatefulSet?" and move on to numbers: how many pods exist in the middle of a rollout, what a rollback does not undo, why a node can't be drained. This page gives you those numbers.

## How it works under the hood

### A Deployment manages ReplicaSets

You rarely create pods or ReplicaSets yourself. A **ReplicaSet** keeps N copies of one exact pod template. A **Deployment** owns several ReplicaSets, one per version, and moves copies from the old one to the new. In the middle of a rollout it looks like this:

```mermaid
flowchart TD
  D["Deployment"] --> N["v2, 7 pods"]
  D --> O["v1, 5 pods"]
  D --> Z["v0, 0 pods"]
```

Only a change inside `spec.template` starts a rollout: a new image, a variable, a label on the pods. Changing `replicas` doesn't. The template is hashed, and the hash becomes part of the ReplicaSet's name and a label on its pods (`pod-template-hash`), so the two versions never mix up their pods.

Old ReplicaSets stay with zero pods, 10 of them by default. They are the memory for a rollback.

### The numbers of a rolling update

Two settings control the speed. `maxSurge` says how many pods may exist above the wanted number. `maxUnavailable` says how many may be missing. Both default to 25%, but they round in different directions: **surge rounds up, unavailable rounds down.**

| Replicas | Surge | Unavailable | At least available |
| --- | --- | --- | --- |
| 1 | 1 | 0 | 1 |
| 3 | 1 | 0 | 3 |
| 4 | 1 | 1 | 3 |
| 10 | 3 | 2 | 8 |

A new pod counts when it is **available**: it was ready for `minReadySeconds`, 0 by default. Without a readiness probe a pod is "ready" when its process starts, and the rollout runs ahead of the truth. With `minReadySeconds: 20`, a version that crashes after 10 seconds stops the rollout at the first few pods.

There is one more number that few people know. This is a real rollout with 10 replicas, watched at five moments:

| New: wanted, ready | Old: wanted | Stopping |
| --- | --- | --- |
| 5, 0 | 8 | 2 |
| 7, 3 | 5 | 3 |
| 9, 4 | 4 | 4 |
| 10, 7 | 2 | 3 |
| 10, 10 | 0 | 5 |

In the third row, 9 + 4 is 13, the limit that you calculate. But 4 more pods are still stopping, so **17 processes exist**. Terminating pods don't count against the surge. If each pod holds 10 database connections, the peak is 170 and not 130, and with a long grace period it stays there for a while.

### When the new version is broken

Suppose the image name has a typing error. The rollout goes as far as it may, and stops:

```text
NAME                       DESIRED   CURRENT   READY   AGE
shop-57ddc6c4fb (old)      8         8         8       29s
shop-6f785979c7 (new)      5         5         0       25s
```

Eight old pods carry all the traffic. Users notice nothing, or a little slowness. This is the safety that a readiness probe buys.

After `progressDeadlineSeconds`, 600 by default, the Deployment gets the condition `Progressing: False`. That's a note, not an action. **It never rolls back by itself.** Your pipeline has to read it and decide.

### StatefulSet: a name that stays

Pods of a StatefulSet are called `db-0`, `db-1`, `db-2`. If `db-1` dies, the new pod is again `db-1`, with the same volume and the same DNS name. The IP address changes, so always use the name.

The DNS name comes from a **headless Service** (`clusterIP: None`), which gives every pod its own record instead of one shared address: `db-1.db.shop.svc.cluster.local`.

Three rules follow from the identity:

- **Order.** By default `db-0` must be ready before `db-1` starts. Updates go in reverse order, from the highest number down.
- **Disks stay.** Scaling from 3 to 1 leaves the volumes of `db-1` and `db-2` in place, and you keep paying for them. Scale up, and they return with their old data.
- **No doubles.** If a node disappears, Kubernetes can't tell if `db-1` is dead or only unreachable. Two of them on one disk would destroy data. So it doesn't start a second one until the old one is confirmed gone.

What it doesn't do is replicate data. It gives a database the stable names and disks that it needs, and copying, elections and backups remain the job of the database or its operator.

### DaemonSet: one per node

Use it for agents that serve the node: log collection, metrics, networking. New node, new pod, without any scheduling on your side.

Nodes can carry a **taint**, a mark that keeps pods away. Control plane nodes usually have one, so a plain DaemonSet on a three-node cluster may show only two pods. That isn't a bug: the pod needs a **toleration** for that taint.

The cost multiplies. An agent that requests 200 MB on 300 nodes reserves 60 GB. Updates go one node at a time by default, so 300 nodes at 40 seconds each take more than three hours. `maxUnavailable: 10%` makes it ten waves.

### Job: at least once

A Job creates pods until enough of them have succeeded. The waits between tries double, starting at 10 seconds. In the opening, the seven pods started at:

```text
0 s, 10 s, 30 s, 71 s, 151 s, 311 s, 631 s
```

- `backoffLimit` (default 6) is the number of **retries**, so there are up to seven attempts.
- `completions` and `parallelism` run a list of work with several pods at once. With `completionMode: Indexed`, each pod gets its number in `JOB_COMPLETION_INDEX`.
- `activeDeadlineSeconds` limits the whole Job.
- `ttlSecondsAfterFinished` removes it later. Without it, finished Jobs stay until somebody deletes them.

`restartPolicy: Never` makes a new pod for each try and keeps the failed ones, so you can read every log. `OnFailure` restarts the container inside the same pod, which is cheaper and leaves less to read.

Even with one completion and no retries, a pod can run twice: a node may lose contact after the work was done and before the result was saved. So **the promise is at least once**, and the code must tolerate a repeat.

## In practice

### A rollout, and back

```bash
kubectl rollout status deployment/shop --timeout=120s   # exits 1 on timeout
kubectl rollout history deployment/shop
kubectl rollout undo deployment/shop                    # previous version
kubectl rollout restart deployment/shop                 # same version, new pods
```

`undo` doesn't create anything new. It takes the template of the old ReplicaSet and scales that one up, so the image is often still on the node. In the history, revision 2 becomes revision 4:

```text
REVISION  CHANGE-CAUSE
1         <none>
3         <none>
4         <none>
```

An undo is for the first minutes only. Your file in Git still contains the broken version, and the next `apply` brings it back. Newer kubectl versions print a warning about exactly this. So after the undo, revert the commit.

It also restores only the pod template. A changed ConfigMap, a database migration and a message in a new format stay changed.

### The rollback that does nothing

A StatefulSet got a bad image. You undo it, and the template is right again:

```text
$ kubectl rollout undo statefulset/db
statefulset.apps/db rolled back
$ kubectl get pods -l app=db
NAME   READY   STATUS         RESTARTS   AGE
db-0   1/1     Running        0          51s
db-1   1/1     Running        0          38s
db-2   0/1     ErrImagePull   0          31s
```

`db-2` stays broken for ever. The controller waits until `db-2` is ready before it goes on, and `db-2` can never be ready. Delete the pod, and it comes back with the good template:

```bash
kubectl delete pod db-2
```

This was still so in version 1.37. A Deployment doesn't have the problem: it never waits for a version that it no longer wants.

To limit such damage, update one pod first. `partition: 2` means "only pods with number 2 or higher get the new version". Look at `db-2` for an hour, then lower the number to 0.

### A Job that may run twice

First the settings around it. They limit the damage, and separate "try again" from "give up":

```yaml
apiVersion: batch/v1
kind: CronJob
metadata: { name: closure-notice }
spec:
  schedule: "0 7 * * 1-5"
  timeZone: Europe/Lisbon
  concurrencyPolicy: Forbid        # skip if the last run still works
  startingDeadlineSeconds: 600     # over 10 minutes late: skip it
  jobTemplate:
    spec:
      backoffLimit: 2
      activeDeadlineSeconds: 1800
      ttlSecondsAfterFinished: 86400
      podFailurePolicy:
        rules:
          - action: FailJob        # 42: our code for "do not retry"
            onExitCodes: { operator: In, values: [42] }
          - action: Ignore         # node drained: not the job's fault
            onPodConditions: [{ type: DisruptionTarget }]
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: send
              image: registry.example.com/notices:4be19d0
```

A job that exits with 42 stops after one pod, and the reason is readable:

```text
Failed PodFailurePolicy Container a for pod shop/bad-config-mjfm2 failed
  with exit code 42 matching FailJob rule at index 0
```

But no setting makes the work safe to repeat. That is code: record "notice 58, parent 311: sent" with a unique key, and skip the parents who are already in the table.

### Four cron traps

- **Time zone.** Without `timeZone`, the schedule uses the zone of the control plane, almost always UTC. "3 at night" is then somewhere in the working day of another continent.
- **Overlap.** `concurrencyPolicy` is `Allow` by default. A job that runs each minute and takes 200 seconds soon has three or four copies at work.
- **Clock changes.** On two days a year, a job with a local time between 01:00 and 03:00 may run twice or not at all. Use UTC for it, or another hour.
- **Silence.** A CronJob that stopped running sends no error. For a daily job, alert on "last success older than 26 hours", not only on failures.

To test one now, start it by hand: `kubectl create job try-1 --from=cronjob/closure-notice`. That is a real run: this one would send real messages, so do it in a test environment.

### Disruption budgets

A **PodDisruptionBudget** (PDB) says how many pods of a group may be missing because of planned work, such as a node upgrade:

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: orders }
spec:
  maxUnavailable: 1
  selector: { matchLabels: { app: orders } }
  unhealthyPodEvictionPolicy: AlwaysAllow
```

`kubectl drain` asks the API to **evict** each pod. If the budget is used up, the API refuses, and drain tries again:

```text
Error from server (TooManyRequests): Cannot evict pod as it would violate
the pod's disruption budget.
```

A budget only answers eviction requests. It doesn't stop `kubectl delete pod`, a rollout, a crash or a node that lost power. With `maxUnavailable: 1` in place, deleting four pods in one command works without a word.

The last line of the file matters as well. Without it, pods that are already broken can block the drain. With `AlwaysAllow`, they may go.

## Pitfalls and interview traps

> [!TRAP]
> **"A Job runs once."** It runs at least once. Any failure after the side effect repeats the side effect. Make the work idempotent, which means that a second run changes nothing.

> [!TRAP]
> **"Kubernetes rolls back a bad release."** It stops the rollout and reports it after 10 minutes. Going back is your pipeline's decision, or that of a tool on top.

> [!TRAP]
> **`minAvailable: 1` with one replica.** The allowed number of disruptions is zero, so the node can never be drained. The upgrade hangs at night, and somebody else has to find out why. Run two replicas, or accept a short gap.

> [!TRAP]
> **"A StatefulSet makes my database highly available."** It gives stable names and disks. Replication and failover come from the database software.

> [!TRAP]
> **Changing the selector.** `spec.selector` of a Deployment is immutable. The API answers "field is immutable", and you need a new Deployment next to the old one. Choose simple labels at the start, and leave the version out of them.

## Interview questions

### Q1. What is the relationship between a Deployment, a ReplicaSet and a pod?

A ReplicaSet keeps a number of identical pods alive. It knows one template and one number, and it has no idea of versions.

A Deployment sits above it and handles change. For each new pod template it creates a new ReplicaSet, scales that one up and the old one down, within limits that I set. Old ReplicaSets stay with zero pods, so that I can go back.

I only write the Deployment. If I scale a ReplicaSet or edit a pod by hand, the owner above puts it back.

During a rollout, `kubectl get replicasets` shows both versions with their numbers. That's the quickest picture of where a release is stuck.

### Q2. A Deployment has 10 replicas and the default strategy. How many pods run during a rollout?

Both settings are 25%. Surge rounds up to 3, unavailable rounds down to 2. So at least 8 pods are available at any time, and old plus new are at most 13.

But pods that are shutting down don't count in the 13. With a slow shutdown there can be several more processes, for example 17. That matters for anything that is limited: database connections, memory on the nodes, licences.

For a service with little spare capacity I set unavailable to 0, so that I never go below 10. The price is that I need room for the extra pods, and it's slower.

"Available" means that the readiness probe passed, and stayed so for `minReadySeconds`. Without a probe, all these numbers are only about processes that have started.

### Q3. How does `kubectl rollout undo` work, and what does it not bring back?

The Deployment keeps old ReplicaSets, ten by default. Undo copies the pod template of the previous one into the Deployment. Its hash is the same as before, so the old ReplicaSet scales up again. It is a normal rolling update, only backwards, and it usually takes a minute or two.

It restores only the pod template: image, variables, probes, resources. It doesn't restore a ConfigMap that has the same name but new content, a database schema, or data that the bad version has written.

It also doesn't change Git. The next pipeline run would deploy the broken version again. So I undo to help the users now, and directly afterwards I revert the commit.

If the release included a migration, I check first that the old code works with the new schema.

### Q4. A rollout hangs: some new pods are in `ImagePullBackOff`. What do users see, and what do you do?

With a correct strategy, users see almost nothing. The new pods never become ready, so the Deployment keeps enough old ones. With 10 replicas and defaults, 8 old ones carry the traffic. If the service was close to its limit, it's slower.

First I check that the old pods are fine, so there's no hurry. Then I describe a new pod. The usual reasons are a wrong tag, a build that never pushed the image, or missing rights on a private registry.

I run `rollout undo` to get back to full capacity, and then repair the pipeline.

What I want to prevent is that a person finds this by chance. Kubernetes reports it after ten minutes but does nothing. The deploy job should wait for the rollout with a timeout, fail, and tell the author.

### Q5. When do you use a StatefulSet instead of a Deployment?

When the copies aren't interchangeable. A StatefulSet gives each pod a fixed name, a DNS record and its own volume, and all three survive a restart. Databases, message brokers and search clusters need that, because the members know each other by name.

For a web service that keeps its data elsewhere, a Deployment is right. It rolls faster, in parallel, and it doesn't care which copy dies.

The case in between is an app with one copy and one disk. A Deployment starts the new pod before the old one has released the disk, so the rollout can hang. There I use a StatefulSet, or a Deployment with the `Recreate` strategy.

I also say what it doesn't do. It doesn't copy data between members, and it doesn't promote a new leader. That is the work of the database or its operator.

### Q6. You roll back a StatefulSet after a bad image, but one pod stays broken. Why?

By default a StatefulSet updates one pod at a time, and waits until it is ready before it continues. The pod with the bad image never becomes ready. When I correct the template, the controller still waits for that pod, so nothing moves.

I delete the broken pod. The controller creates it again under the same name, now from the correct template, and the rollout is done.

To make it less painful, I use a partition. Only the last pod gets the new version first. If it's bad, the others were never at risk. For a database I also check that the broken member wasn't the leader, and that the rest still have a majority.

### Q7. A Job fails and retries. What controls that, and how do you choose the settings?

`backoffLimit` is the number of retries, 6 by default, with waits that double from 10 seconds. `activeDeadlineSeconds` limits the total time and wins over the retries. A pod failure policy can look at the exit code: give up at once for a bad configuration, or not count a pod that was lost because a node was drained.

`restartPolicy: Never` creates a new pod for every try, so I keep all logs. `OnFailure` restarts in the same pod.

I choose by asking what a second run does. If the work is a pure calculation, six tries are fine. If it sends or pays something, I first make it idempotent, and use few retries until that is true.

In every case I set a time to live for finished Jobs, so they don't pile up, and an alert on failed ones.

### Q8. What is wrong with this CronJob?

```yaml
apiVersion: batch/v1
kind: CronJob
metadata: { name: daily-invoices }
spec:
  schedule: "30 2 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: invoices
              image: registry.example.com/invoices:latest
```

It has no `timeZone`, so 02:30 means UTC on almost every cluster. And if somebody adds a local zone, 02:30 is the hour that disappears or happens twice when the clocks change.

`concurrencyPolicy` is missing, and the default allows overlap. If one night takes 25 hours, two runs create invoices at the same time. I set `Forbid`.

There is no time limit, so a hanging run stays for ever, and with `Forbid` it would then block all later ones. Both settings belong together.

It retries up to six times, and a retry may create invoices again. The code needs a unique key per customer and month.

The `latest` tag means that I can't say which code ran last night. I pin the version. And I add an alert when there was no success for a day.

### Q9. What is a PodDisruptionBudget, and what does it not protect you from?

It's a limit for planned interruptions. I say, for example, that at most one pod of this group may be missing. When someone drains a node for an upgrade, the eviction API checks the budget and refuses if it would be broken. The drain waits until a replacement is ready elsewhere.

It doesn't protect from unplanned loss: a crash, a power failure, the kubelet that evicts under memory pressure. It also doesn't control rollouts. Those have their own `maxUnavailable`. And somebody who deletes pods directly goes around it.

So I still need several replicas, spread over nodes and zones.

I prefer `maxUnavailable: 1` over `minAvailable`, because it stays correct when the number of replicas changes. And I never write a budget that allows zero, because then the cluster can't be maintained.

### Q10. A node upgrade has been stuck for an hour at "draining". What do you check?

A drain waits for evictions, so I list the budgets with `kubectl get pdb -A` and look for "allowed disruptions: 0".

There are three usual reasons. A budget that can never be satisfied, such as `minAvailable: 1` with one replica. A group where some pods are already unhealthy, so there is nothing left to spend. Or a replacement that can't start, because the other nodes are full.

If no budget is involved, a pod may be using a very long grace period, or a finalizer keeps it alive.

I fix the cause: scale to two, repair the unhealthy pods, or add a node. If I must continue, I agree with the owner of the service and delete that one pod by hand, since a delete doesn't ask the budget.

> [!SENIOR]
> Then make it a rule for everybody: an admission policy that refuses budgets with zero allowed disruptions, and `unhealthyPodEvictionPolicy: AlwaysAllow` as the default. One team's file shouldn't block an upgrade for all teams.

### Q11. At every deploy, Postgres reports "too many connections" for a minute. In normal operation there is enough room. Why, and what do you do?

During a rollout, old and new pods run together. With 20 replicas and 25% surge there are 25 pods, and the ones that are shutting down come on top, because Kubernetes doesn't count them. With a grace period of 60 seconds, that may be another 10. If each has a pool of 10, I need 350 connections where I planned 200.

Today I reduce the overlap: a smaller `maxSurge`, for example 2. The app should also close idle connections first when it gets `SIGTERM`, not at the very end.

Then I do the arithmetic properly: pool size, times replicas plus surge plus stopping pods, plus other clients, must stay under the limit. That gives the pool size.

If the number of replicas keeps growing, I put a connection pooler such as PgBouncer in between. Many clients then share few database connections.

> [!SENIOR]
> The same sum applies to the autoscaler's maximum. Do it once for the worst moment: maximum replicas, in the middle of a rollout. Write it next to the setting.

### Q12. Finance asks for a monthly run that charges every customer exactly once. How do you build it on Kubernetes?

I say first that no scheduler can promise "exactly once". A pod can die after the payment and before it records it. So I build "at least once" plus work that can be repeated safely.

A small CronJob, or a person, only creates the list: one row per customer and month, with a unique constraint. Running it twice adds nothing. Workers take rows and charge the card with an idempotency key made of customer and month, so the payment provider also recognises a repeat. The result goes into the row.

The CronJob has `Forbid`, a deadline and a time zone. I don't use the night of a clock change.

Then I check the outcome, not the process: number of customers, number of charges, and the sum, compared before anyone gets an email. An alert fires if the run hasn't finished by a fixed hour.

## Problem solving

### Problem 1: How long, and how many?

A service has 40 replicas. A new pod needs 40 seconds until it's ready, and `minReadySeconds` is 10. Old pods need 30 seconds to stop. Compare `maxSurge: 10%` with `maxSurge: 25%`, both with `maxUnavailable: 0`. Estimate the time and the largest number of processes.

#### Solution

A wave takes about 40 + 10 = 50 seconds: start the extra pods, wait until they are available, then remove as many old ones.

| | 10% | 25% |
| --- | --- | --- |
| Pods per wave | 4 | 10 |
| Waves | 10 | 4 |
| Time | about 8 minutes | about 3.5 minutes |
| New plus old, at most | 44 | 50 |
| Plus stopping | 48 | 60 |

The stopping pods of one wave are still there while the next wave starts, since 30 seconds is less than 50 but not zero.

So the faster setting needs room for 20 extra processes in the nodes and in the database. Real rollouts are less regular than this, because pods become ready at different moments, but it's good enough to choose. The time also counts for a rollback.

### Problem 2: The school message, done right

Repair the Job from the start of this page. What do you change in the code, and what in the manifest? The report file is still allowed to fail.

#### Solution

In the code, in this order of importance:

1. Before sending, insert a row (notice, parent) with a unique constraint, and send only if the insert worked. Update it to "sent" afterwards.
2. A row that is "started" but not "sent" is the uncertain case. Ask the message provider, with the row's id as the reference, or leave it for a person. Don't send blindly.
3. Catch the error of the report, log a warning, and exit with 0. The main work is done.
4. Use one fixed exit code, for example 42, for errors that a retry can't fix.

In the manifest: `backoffLimit: 2`, a failure policy that gives up at 42, a deadline, and an alert on failure.

The order matters. With `backoffLimit: 0` alone, parents would have received one message this time. But if the pod had died after 600 messages, 500 parents would have received none, and nobody could have started it again safely. The table makes a repeat safe, and then retries are useful.

## Recap

- A Deployment keeps equal copies and moves between ReplicaSets, one per pod template.
- Surge rounds up, unavailable rounds down. Pods that are stopping come on top of both, so calculate connections for that peak.
- A broken release stops by itself but doesn't go back by itself. The pipeline waits with a timeout and decides.
- `rollout undo` restores the pod template only. Revert Git straight afterwards.
- A StatefulSet gives fixed names and disks. It doesn't replicate data, and after a bad update you may have to delete the broken pod yourself.
- A DaemonSet runs one pod per node, so every megabyte is multiplied.
- A Job runs at least once: up to seven attempts by default. Make the work safe to repeat.
- For a CronJob, set the time zone, the overlap policy, a deadline, and an alert on "no recent success".
- A disruption budget only answers evictions. One that allows zero disruptions blocks every upgrade.
