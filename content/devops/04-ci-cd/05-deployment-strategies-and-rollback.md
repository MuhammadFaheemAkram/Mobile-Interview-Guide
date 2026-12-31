---
title: Deployment Strategies and Rollback
summary: "Rolling, blue-green, canary and shadow: what each protects you from, how a machine decides to go back, and why data is the part that never rolls back."
level: senior
tags: [ci-cd, deployment, canary, blue-green, rollback]
checked: 2026-12-27
---

## Overview

A shop adds a new payment status, `split`, for orders paid with two cards. An hour after the release, something unrelated looks slow, and the team decides to go back. The rollback takes 24 seconds and every pod is healthy. Then the errors begin:

```text
$ kubectl rollout undo deploy/shop
deployment.apps/shop rolled back

ValueError: 'split' is not a valid PaymentStatus
ValueError: 'split' is not a valid PaymentStatus
```

In a small rebuild of this case with 299 orders, all of them could be read before the rollback. After it, 24 returned 500. The new version had already written `split` into the database, and the old version had never heard of it.

A **deployment strategy** is the order in which servers and users move from the old version to the new one. A **rollback** is the way home. The strategy decides how many people meet a bug, and for how long. The data decides whether you can go home at all.

Interviewers often start with "rolling, blue-green or canary?" That is the easy half. The follow-ups are where the level shows: who decides that a canary is bad, what happens to the database, what about phones that still run last year's app, and which changes can't be undone.

## How it works under the hood

### Two versions always run together

Whatever the strategy is called, there is a time when old and new code serve users at once. In a rolling deploy it lasts minutes. In a canary it can last a day. With mobile apps it lasts years.

So every release needs two promises:

- **New code can read what old code wrote.** Everybody remembers this one.
- **Old code can read what new code writes.** This one makes rollback possible, and it's the one the shop forgot.

A useful rule is **one version back**: at any moment, the version before the current one must be able to run on today's data. If you keep it, rollback is boring. If you break it, you should know it before the deploy, and say so in the pull request.

### Rolling: replace a few at a time

Copies are replaced in small steps. A new one starts, passes its readiness check, takes traffic, and then an old one stops.

It costs almost nothing extra. On Kubernetes with `maxSurge: 1` and `maxUnavailable: 0`, four copies need room for a fifth. That's all.

Watch it with four pods:

```play
rolling-update
```

The weak point is what "healthy" means. The readiness check asks "can this pod answer?" It doesn't ask "are the prices right?" A bug that passes the check reaches everybody as fast as pods can start. Going back is another rolling deploy, so it takes about as long as the way in.

### Blue-green: two full sets and one switch

You run the complete old set (blue) and the complete new set (green). You test green with no users on it. Then the load balancer sends all traffic to green. If it's bad, you switch back.

```mermaid
flowchart TD
  U["Users"] --> S{"Switch"}
  S -->|before| B["Blue: old, 100%"]
  S -->|after| G["Green: new, 100%"]
  B --> D["One database"]
  G --> D
```

The switch is fast both ways, and that's the reason to pay for double capacity for an hour or two. Three things surprise people:

- **Everybody meets the bug at the same second.** Blue-green shortens the pain. It doesn't limit how many people feel it.
- **The database is shared.** Green's writes stay after you switch back.
- **Green is cold.** Empty caches, empty connection pools, no warm code. Full load in one second can knock over a healthy version. Send it some traffic first.

### Canary: a small share first

A **canary** is a small part of real traffic on the new version. You compare it with the old version, and then you increase the share or stop.

It's the only strategy here that limits **how many** users are hurt. If 5% of traffic goes to the canary for ten minutes and the new version fails for one request in ten, then 0.5% of requests fail in those ten minutes.

It has two requirements. You need metrics split by version, or the canary's errors disappear in the average. And you need enough traffic to see a difference. The common rule for comparing two rates is:

`requests per version = 16 x p x (1 - p) / difference²`

To see an error rate move from 0.5% to 1.5%, with `p` near 1%, that's 16 x 0.0099 / 0.0001, or about 1,600 requests. At 40 requests a second, a 5% canary gets 2 a second, so it needs 13 minutes. At 2 requests a second in total, it needs more than four hours, and a canary is the wrong tool.

### Shadow traffic and flags

**Shadow** (or mirrored) traffic copies real requests to the new version and throws its answers away. Users see nothing. It's good for a rewrite: you compare answers and speed under real load.

It's dangerous for anything that writes. A copied "pay" request pays twice. Mirror only reads, or give the shadow its own database and fake versions of e-mail, payment and push.

A **feature flag** works at another level. The new code is deployed everywhere, switched off. You turn it on for a percentage of users, and off again in seconds, with no deploy. Flags protect against a bad feature. They don't protect against a bad library upgrade, a memory leak or a changed start-up, because everybody runs that code. Use both: a canary for the build, a flag for the feature.

### Which one, and what it costs

| Strategy | Who meets a bug | Way back | Price |
| --- | --- | --- | --- |
| Recreate (stop, start) | Everybody, plus downtime | Same again | Nothing |
| Rolling | Everybody, within minutes | Minutes | One spare copy |
| Blue-green | Everybody, at once | Seconds | Double for hours |
| Canary | 1 to 10% | Seconds | Metrics, a router, patience |
| Shadow | Nobody | Nothing to undo | Extra copies, care with writes |

"Recreate" sounds old, but it's right for a nightly worker, or when two versions must never run together.

## In practice

### What a failed rolling deploy looks like

This Deployment has four copies, and the new version never becomes ready. `progressDeadlineSeconds` was lowered to 30 for the test (the default is 600):

```text
$ kubectl rollout status deploy/shop
Waiting for deployment "shop" rollout to finish:
  1 out of 4 new replicas have been updated...
error: deployment "shop" exceeded its progress deadline

$ kubectl get pods -l app=shop
NAME                    READY   STATUS    RESTARTS   AGE
shop-6f866cb7d7-4t7kf   1/1     Running   0          55s
...
shop-8494447b4-p4kdg    0/1     Running   0          31s
```

The four old pods never stopped, so users noticed nothing. But look at the fifth pod. Kubernetes marks the rollout as failed and then **leaves it there**. It doesn't go back by itself. Somebody has to, and it should be the pipeline.

### A deploy script that goes back

```bash
#!/usr/bin/env bash
# usage: deploy.sh NAMESPACE DEPLOYMENT CONTAINER IMAGE
set -euo pipefail
ns=$1 app=$2 container=$3 image=$4

before=$(kubectl -n "$ns" get deploy "$app" \
  -o jsonpath="{.spec.template.spec.containers[?(@.name=='$container')].image}")
echo "running now: $before"

kubectl -n "$ns" set image "deploy/$app" "$container=$image"
if kubectl -n "$ns" rollout status "deploy/$app" --timeout=120s; then
  echo "rolled out: $image"
  exit 0
fi

echo "rollout failed, going back to $before" >&2
kubectl -n "$ns" get pods -l "app=$app" >&2
kubectl -n "$ns" set image "deploy/$app" "$container=$before"
kubectl -n "$ns" rollout status "deploy/$app" --timeout=120s
exit 1                          # the pipeline must still be red
```

It ends with `exit 1` even after a successful rollback, because the change did not ship. Here it is with an image that doesn't exist:

```text
running now: python:3.14-slim
error: deployment "shop" exceeded its progress deadline
rollout failed, going back to python:3.14-slim
shop-85b5bcfb89-9fm4v   0/1     ErrImagePull   0          32s
deployment "shop" successfully rolled out
```

It restores only the image. If the same release also changed settings in the Deployment, use `kubectl rollout undo`, which brings back the whole pod template.

This script fits a pipeline that pushes changes to the cluster. If a GitOps tool owns the Deployment, a change by script is drift, and going back means a change in Git.

### Blue-green with one label

On Kubernetes, the smallest blue-green is two Deployments and a Service whose selector you change:

```bash
kubectl patch service shop -p '{"spec":{"selector":{"colour":"green"}}}'
```

A client that sent about 45 requests a second during a switch and a switch back saw this:

```text
  0.0s v1
  4.0s v2
  9.0s v1
requests 649 errors 0
```

That looks perfect, and it hides a trap. This client opened a new connection for each request. A second client kept one connection open:

```text
kept connection: v1  new connection: v1
service/shop patched
kept connection: v1  new connection: v2
kept connection: v1  new connection: v2
```

A Kubernetes Service chooses a pod per **connection**. An open connection stays with the old pod until one side closes it, and keep-alive, gRPC and WebSockets keep them open for long. An HTTP load balancer chooses per request, so there only WebSockets and long requests stay behind. Either way, wait until blue is really unused before you delete it.

### A judge for the canary

Somebody has to say "bad", and at 3 am it shouldn't be a person who compares two graphs. The logic is small:

```python
def judge(old: tuple[int, int], new: tuple[int, int],
          least: int = 1000, factor: float = 2.0, slack: float = 0.002) -> str:
    """Compare (requests, errors) of the old and the new version."""
    old_total, old_errors = old
    new_total, new_errors = new
    if new_total < least:
        # few requests: only a disaster is a clear answer
        return "abort" if new_errors >= 20 else "wait"
    old_rate = old_errors / old_total
    new_rate = new_errors / new_total
    return "abort" if new_rate > old_rate * factor + slack else "continue"


print(judge(old=(38_000, 76), new=(210, 1)))      # -> wait
print(judge(old=(38_000, 76), new=(210, 23)))     # -> abort
print(judge(old=(76_000, 152), new=(4_000, 9)))   # -> continue
print(judge(old=(76_000, 152), new=(4_000, 31)))  # -> abort
```

- It compares with the **old version at the same time**, not with a fixed number. If the payment provider is down, both versions fail, and the canary isn't guilty.
- "Wait" is an answer. With 210 requests, one error means nothing.
- The slack stops an alarm when the old rate is almost zero.

Argo Rollouts and Flagger do this with queries to your metrics. Give them what this toy lacks: latency, and one business number, such as completed orders. A checkout button that vanished gives you a perfect error rate.

### The database: expand, then contract

The Migrations with Alembic topic in the Python track shows the SQL. Here is the release plan for a renamed column, and what matters for rollback:

| Release | What it does | Safe to go back one? |
| --- | --- | --- |
| 1. Expand | Add `full_name`, old code ignores it | Yes |
| 2. Write both | Write old and new, still read old | Yes |
| 3. Switch reads | Read new, still write both | Yes |
| 4. Stop writing old | Only `full_name` is written | Yes, 3 reads the new one |
| 5. Contract | Drop the old column | Yes, but never to 3 |

Between 2 and 3 you also fill the new column for existing rows. If the old column is `NOT NULL`, remove that rule before step 4, or every insert without it fails. The same order works for a **new value**, which is what the shop needed. First ship a version that can read `split` and never writes it. When that version is everywhere, ship the one that writes it.

> [!SENIOR]
> Point out that release 5 closes the door. Until then you can step back; afterwards version 3 would write to a column that is gone. So the contract step gets its own pull request, some days later, after a check that nothing reads the column, and never travels with a feature.

### Clients that you can't redeploy

> [!NOTE]
> **Coming from mobile or backend:** a phased release in a store looks like a canary, but it has no way back. You can pause it. On the App Store that stops only the automatic updates, and people can still update by hand. The phones that already updated keep the bad version until you ship a higher one.

For the server, every old app version is one more "old version that runs at the same time". So the API follows expand and contract too, with a contract step that may wait a year. Never remove a field because "the new app doesn't use it". Measure which app versions still call it, then decide.

Two things must be built **before** you need them: a minimum version check that can ask old apps to update, and flags that the server can turn off for a broken app version.

### What doesn't roll back

Go through this list before a risky release. If one applies, plan to fix forward:

- **Rows the new version wrote** in a form the old one can't read.
- **Things already sent:** e-mails, push messages, payments, events that other teams already consumed.
- **Deleted data.** The only way back is a restore.
- **Caches you don't own:** a browser or CDN with `max-age` of a day keeps the bad file.
- **App versions on phones.**
- **Security fixes.** Going back opens the hole again.

## Pitfalls and interview traps

> [!TRAP]
> **"Blue-green gives us instant rollback."** For code, yes. The new version's writes are still in the database after the switch. Say this before the interviewer does.

> [!TRAP]
> **A canary with averaged metrics.** The canary has 5% of the traffic and fails half of it. The total error rate moves by 2.5 points, and with a slow alert nobody sees it. Every metric needs a version label.

> [!TRAP]
> **"Kubernetes rolls back a failed deployment."** It doesn't. It stops the rollout and reports it as failed after ten minutes by default. The old pods keep working, and the half-finished rollout stays until somebody acts.

> [!TRAP]
> **Rebuilding for the rollback.** "Check out last week's commit and run the pipeline" takes 15 minutes and may produce a different image, because base images and packages moved. Deploy the old image by its digest.

## Interview questions

### Q1. What is the difference between a rolling, a blue-green and a canary deployment?

A rolling deployment replaces the copies a few at a time. It needs almost no extra capacity, and in a few minutes everybody has the new version.

Blue-green runs a complete second set, tests it without users, and moves all traffic in one switch. Going back is the same switch, so it takes seconds. It costs double while both sets run.

A canary sends a small share of real traffic to the new version, compares it with the old one, and grows step by step. It limits how many users meet a bug, but it needs metrics per version and enough traffic.

I'd use rolling as the default, and a canary for the few services where a bad hour is expensive. In all three, two versions use one database at the same time, so the schema has to work with both.

### Q2. What is the difference between a deploy and a release?

A deploy puts new code on the servers. A release lets users see the new behaviour. They can be the same moment, but they don't have to be.

A feature flag separates them. I deploy the code switched off on Tuesday, and nothing changes. On Wednesday I turn it on for our own staff, then for 1% of users, then for all. If it's bad, I turn it off, and no server is touched.

This makes deploys small and boring, and it lets a product manager choose the day of the release. It also has a price. A flag is an extra path through the code that needs tests, an owner and a date when it's deleted.

A flag doesn't cover changes that everybody runs, like a new runtime version. For those I still want a canary.

### Q3. A rolling deploy finished, all pods are ready, and customers report wrong totals. Why didn't the health checks stop it?

Because a readiness check answers a narrow question: can this process take a request right now? A wrong total is a fast, valid 200.

I wouldn't make the health check smarter. If it calls other services, it fails for reasons outside this pod, and good pods lose their traffic.

The answer belongs in other places. A smoke test after the deploy buys something with a known price and checks the sum. A canary compares business numbers, such as the average order value or completed orders, between versions. And a contract or unit test should catch this exact mistake next time.

First, though, I'd go back to the previous image, and then list the orders that were stored with a wrong total. The rollback doesn't repair them.

### Q4. How do you decide automatically that a canary is bad?

I compare the canary with the old version in the same minutes, never with a fixed number. If a shared dependency is slow, both suffer, and that isn't the canary's fault.

I look at three or four signals: error rate, latency at the 95th or 99th percentile, restarts or memory, and one business number. I set the limits before the deploy starts, for example "more than twice the old error rate".

I also define when there is too little data. With 200 requests, one failure proves nothing, so the answer is "wait". A disaster is the exception: 20 failures out of 200 is enough.

If the check says bad, the tool sets the canary's traffic to zero and tells the team. A person can stop it earlier. Nobody should be able to skip it silently.

### Q5. What is wrong with this release plan?

```text
Monday 10:00
1. Run migration: rename column customers.name to full_name
2. Rolling deploy of version 5.2, which reads full_name
3. If something is wrong: kubectl rollout undo
```

The rename breaks the version that is running. From the second the migration commits until the last old pod is gone, old pods ask for `name`, which no longer exists, and every such request fails.

The rollback is broken too. `undo` brings back code that reads `name`, on a database that has only `full_name`. So the plan has no way home.

I'd split it. Add `full_name` as an extra column and write both. Copy the old rows. Then read the new column. Then stop writing the old one. Days later, drop it in its own change. Every step works with the version before it.

I'd also ask if the better name is worth five releases. Often it's enough to rename it in the code and leave the column alone.

### Q6. Roll back or fix forward?

Roll back, unless I have a reason not to. The old version is known, it's already built, and going back needs no thinking at the worst moment. A quick fix written under stress is an untested change on top of a broken one.

I fix forward in a few cases. The new version wrote data that the old one can't read. The release contained a security fix. The old version depends on something that is gone, like a dropped column. Or the bug is one wrong setting that I can correct faster than a rollback.

The important part is that I know this before the deploy. A line in the pull request, "safe to roll back: yes or no, and why", takes a minute to write.

During the incident I set a limit. If going back is safe and the cause isn't clear in a few minutes, we go back and think later.

### Q7. You switched from blue to green, and an hour later some clients still talk to blue. Why?

They hold open connections. A switch at connection level, like a Kubernetes Service, only changes where new connections go. A client with keep-alive, a gRPC channel or a WebSocket stays on the connection it has, and that ends at a blue pod. Behind an HTTP load balancer the choice is made per request, so mainly WebSockets remain.

If the switch was made in DNS, there is a second reason. Resolvers and clients cache the old address for the time to live of the record, and some clients keep it for as long as the process runs.

To finish the move, blue must close its connections in a friendly way: `Connection: close` on responses in HTTP/1.1, a GOAWAY frame in HTTP/2 and gRPC. Then clients reconnect and reach green. A maximum connection age on the server makes this happen all the time, not only in deploys.

I'd keep blue until its request count is really zero. I'd check that number, not the clock.

### Q8. A release must change how 40 million rows are stored. How do you plan it so that you can still go back?

I separate the code, the data and the clean-up, and I give each its own release.

First I add the new form next to the old one. The code writes both and reads the old one. From here on, new rows are complete in both forms. Then a background job fills in the old rows in small batches, with pauses, and it can stop and continue. I watch replication lag and lock waits while it runs.

When the job is done, I compare: counts, and a sample or a checksum of old against new. Only then I switch reads, behind a flag, for a small share first. If something is wrong, I switch the reads back, and nothing is lost, because we still write both.

After some quiet days, I stop writing the old form, and later I remove it. That last step needs a backup and a decision, because after it there is no way back.

> [!SENIOR]
> Say what it costs: double writes make each write slower and storage bigger for weeks, and somebody must own the clean-up. Teams that skip the last step live with two sources of truth for years.

### Q9. The mobile app's new version crashes on start for some users. What can you do that a backend team would do with a rollback?

Less, and I have to say it plainly. I can pause the phased release, so that far fewer new phones get it. On the App Store, people can still update by hand while it's paused. The phones that already have it keep it.

Then I look for a switch on our side. If the crash comes from a feature behind a remote flag, I turn it off for that version. If it comes from an API answer that this version can't parse, the server can send the old shape to that app version. That's often the fastest fix, and it needs no store.

At the same time I prepare a new version with a higher number and ask for an expedited review.

Afterwards I'd check that the flag is read before the code that can crash, and that it works from a saved copy. A kill switch that loads after the crash is useless. A slower phased release with a crash-rate limit is the other lesson.

### Q10. How would you introduce canary releases in a company with 60 services?

Not in 60 places. I'd start with two or three services that have traffic, clear metrics and a team that had a painful release.

The hard part isn't the tool. Each service needs the same metrics with a version label, and a definition of "bad". So the first work is a shared library or sidecar that gives request count, errors and latency in one format. Without it, a canary tool has nothing to judge.

Then I'd build one template: 5%, wait, 25%, wait, 100%, with default limits that a team can change. For low-traffic services the same template falls back to a rolling deploy with a smoke test. I'd let teams choose the canary, and make it the default for new services.

I'd measure how many bad releases stopped before 100%, and how many false alarms we had. If people learn to press "skip", the limits are wrong.

### Q11. Deploys are safe but take three hours, because the canary has six steps. The team starts to batch changes. What do you do?

Batching is the real danger. Ten changes in one deploy are harder to judge and harder to undo than one, so the slow safe process has made releases riskier.

I'd look at what each step finds. Usually, almost all bad versions fail in the first few minutes, at the first real traffic. Long waits later catch slow problems such as memory leaks. So I'd make the early steps short and let the number of requests decide when a step ends, not a clock. A busy service may need two minutes per step.

I'd also allow the next change to start while the last one sits at 100% and is only being watched. And I'd use risk levels: a text change doesn't need the same path as a new payment flow.

I'd agree a target with the team, such as 30 minutes from merge to all users, and look at the change fail rate each month to see that we didn't pay for the speed.

## Problem solving

### Problem 1: Choose a strategy

For each case, name a strategy and the check that decides whether it worked.

1. An API with 900 requests a second gets a new JSON library.
2. A nightly job that creates invoices gets a new tax rule.
3. A search service is rewritten in Go. It only reads.
4. The home screen gets a new layout. Product wants to see its effect on sales.

#### Solution

1. **Canary.** Everybody runs this code, so a flag doesn't help. 1% is 9 requests a second, so 1,600 requests take three minutes. Compare errors, latency and response size per version.
2. **No traffic strategy fits.** Run the new version next to the old one for a few nights, write its results to a separate table, and compare every invoice. Then switch. This is a shadow run for a batch job.
3. **Shadow, then canary.** Mirror the searches, compare the first ten results and the time. When they agree, move 1%, then more.
4. **Flag with an experiment.** The question is about people, not about errors. A stable hash decides who sees it, and the group size must be calculated first.

### Problem 2: The rollback that made it worse

Version 7 adds the order status `split`. It has run for an hour and wrote 2,100 such orders. Version 6 fails on them. Now version 7 has a serious bug in another place. What do you do, in order?

#### Solution

1. **Don't roll back to 6.** It would turn one bug into two.
2. **Reduce the damage.** If the bug in version 7 is behind a flag, switch it off. If not, can the affected endpoint be disabled at the proxy with a clear answer?
3. **Build 6.1:** version 6 plus one small change, so that it reads `split` and shows it as `paid`. It's a tiny, testable patch on known code. Deploy it, and the data is safe again.
4. **Then fix 7** with a clear head.
5. **Afterwards:** a test in the pipeline that runs the previous version against data written by the new one. For enums that come from storage, unknown values should map to `unknown` and be logged, not raise an error.

A tempting shortcut is to change the 2,100 rows to `paid`. It loses real information about how people paid, and refunds would go wrong later.

## Recap

- The strategy decides how many users meet a bug and for how long. The data decides whether you can go back.
- Old and new versions always run together. Old code must be able to read what new code writes.
- Rolling is the cheap default. Blue-green goes back in seconds. Canary limits how many people are hurt.
- A canary needs metrics per version and about 1,600 requests to see one percentage point near a 1% error rate.
- Compare the canary with the old version in the same minutes, and allow "not enough data" as an answer.
- A failed Kubernetes rollout stops, but it doesn't go back. The pipeline does that, with the old image digest.
- Open connections stay on the old version after a switch. Wait for them before you delete it.
- Change schemas by expand and contract. The contract step is a separate release and closes the way back.
- Messages sent, data deleted, caches you don't own and installed apps never roll back.
