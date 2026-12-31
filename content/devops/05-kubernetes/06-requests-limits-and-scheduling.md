---
title: Requests, Limits and Scheduling
summary: "Two numbers per container decide where it runs, how fast it is and who dies first. How the scheduler counts, why a half-idle pod is slow, and how to pick numbers from data."
level: core
tags: [kubernetes, scheduling, resources, cpu, memory, cost]
checked: 2026-12-27
---

## Overview

The CPU graph of a pricing service is calm: it uses a third of its limit. So nobody looks there when customers call it slow. Then someone runs the same work twice, once with the limit of half a core and once without:

```text
limit 500m                        no limit
cpu used      162m on average     cpu used      163m on average
median time   104 ms              median time   65 ms
periods       150, throttled 50   periods       0, throttled 0
```

The same work, the same CPU use, and a request takes 60% longer with the limit. All 50 requests in the test were stopped in the middle and had to wait. An average over a minute can't show a pause of 40 milliseconds. The line `throttled 50` can.

Every container has two numbers for CPU and two for memory, and they answer different questions:

- The **request** is a reservation. The **scheduler**, which chooses a node for each new pod, counts only this.
- The **limit** is a ceiling. The Linux kernel on the node enforces it while the container runs.

`500m` means 500 thousandths of a core, so half a core. `256Mi` is 256 mebibytes of memory.

These numbers look like details. Yet they decide the speed, the stability and the bill of a cluster at the same time. Interviewers ask what happens above each limit, whether to set CPU limits at all, how the scheduler picks a node, and how you'd find the right values for fifty services. The last one separates people who have run a cluster from people who have read about it.

## How it works under the hood

### The scheduler counts reservations, not use

For every new pod, the scheduler goes through three steps:

```mermaid
flowchart TD
  A["New pod without a node"] --> B["Filter: which nodes are possible?"]
  B --> C{"Any left?"}
  C -->|no| D["Pending, try again later"]
  C -->|yes| E["Score: which one is best?"]
  E --> F["Bind: write the node into the pod"]
```

**Filter** removes nodes that can't take the pod: too little free space, a wrong label, a taint, a disk in another zone. "Free" means the node's capacity minus the **requests** of all pods on it. What they really use plays no role.

So both of these are normal:

- A node at 15% real CPU use is full, because its pods reserved everything.
- A node at 95% is open for more, because its pods reserved too little.

**Score** ranks the rest. By default it prefers emptier nodes, a good spread and nodes that already have the image. **Bind** writes the decision, and the kubelet on that node starts the containers.

The decision is final. Kubernetes never moves a running pod to make things more even. After an outage of one node, its pods sit on the others, and they stay there when the node returns, until something replaces them.

### CPU: a slow road, not a wall

CPU can be shared in time, so a shortage makes things slow and kills nothing.

The **request** becomes a weight. When a node is busy, containers get CPU in proportion to their requests. When it isn't, everyone may take more. So a request also protects you from your neighbours.

The **limit** becomes a quota. The kernel works in periods of 100 ms. A limit of `500m` gives 50 ms of CPU time in each period. When it's used up, all threads of the container stop until the next period starts. This is **throttling**.

Now the opening is simple arithmetic. One request needs about 60 ms of CPU:

```text
0 ms        50 ms                 100 ms   110 ms
| works 50  | stopped, no quota   | works 10 | done
```

It is worse with threads. With a limit of 2 cores, eight busy threads use the 200 ms of quota in 25 ms, and then everything stops for 75 ms.

> [!NOTE]
> Many programs start one thread for each CPU they see. Go since 1.25 and current Java read the container's limit. In a container limited to 2 CPUs on a machine with 4, a Go 1.27 program used 2 at a time, while Python's `os.cpu_count()` still said 4. Check your own runtime and set the number yourself if it guesses wrong.

### Memory: a wall

Memory can't be taken back slowly. When a container goes over its memory limit and the kernel can't free anything, the **OOM killer** (out of memory) steps in. On current nodes (cgroup v2) it kills all processes of the container together. You see exit code 137, usually with the reason `OOMKilled`.

There is a second way to die. If the whole **node** runs short of memory, the kubelet removes pods, starting with those that use more than they requested. So a pod can stay under its limit and still be evicted because of its low request.

That is why the two numbers should be close together for memory. A request of 200Mi with a limit of 2Gi is a promise to the scheduler that you don't intend to keep.

| | CPU | Memory |
| --- | --- | --- |
| Above the request | Fine while the node has spare time | Fine, but first in line when the node is short |
| At the limit | Stopped until the next 100 ms period | Killed, exit code 137 |
| Good starting rule | Request from data, limit often left out | Request and limit equal or close |

### Should you set a CPU limit?

This is a favourite question, because both camps are right about something.

**Without** a limit, a pod can use idle CPU for a short peak, and that is free speed. Its request still guarantees its share when the node is busy. For services that answer users, I usually leave the limit out.

**With** a limit, speed is predictable. Nobody gets used to extra CPU that disappears on a busy day. That is useful for load tests, for code from other customers, and where each team pays for what it may use. Some companies also require it by policy.

What never works is leaving out both. Without a request, the pod gets almost nothing when the node is busy.

A detail that surprises people: if you set only a limit, Kubernetes copies it into the request. "limit 4 cores" then reserves 4 cores.

### Telling the scheduler where

| Tool | It says | Typical use |
| --- | --- | --- |
| `nodeSelector`, node affinity | Pod: "I want nodes with this label" | ARM machines, GPU, a zone |
| Taint and toleration | Node: "stay away, unless you accept this" | Expensive or special nodes |
| Topology spread | "Spread my copies evenly" | Survive the loss of a zone |
| Pod anti-affinity | "Not next to that pod" | Two replicas of one database |

A **taint** only keeps others out. A toleration doesn't pull a pod to the node: it opens the door, and the pod may still go elsewhere. For "GPU jobs only on GPU nodes, and nothing else there", you need both: a taint with a toleration, and a node selector.

Affinity comes in two strengths. `required...` is a filter: without a match, the pod stays Pending. `preferred...` only changes the score. When in doubt, prefer. A strict rule feels safe until the day when one zone is full.

### Who goes first when there is no room

A **PriorityClass** gives pods a number. If a pod with a higher number finds no place, the scheduler may remove pods with a lower one. That is **preemption**. The victims get their normal grace period.

This makes a good trade possible: customer traffic first, night jobs last, on the same machines. It becomes dangerous when every team declares itself most important. A few classes, owned by the platform team, are enough.

### Quotas for teams that share a cluster

A **ResourceQuota** caps the sum of requests, limits and objects in a namespace. A **LimitRange** fills in default values for containers that don't say anything, and sets the smallest and largest allowed. They belong together, for a reason you'll see below.

### Changing numbers without a restart

Until recently, new values meant new pods. Since version 1.35, **in-place resize** is stable: you change a running pod through its `resize` subresource, and the kubelet adjusts the kernel's limits.

```bash
kubectl patch pod search --subresource resize -p '{"spec":{"containers":[
  {"name":"api","resources":{"requests":{"cpu":"300m","memory":"96Mi"},
                             "limits":{"memory":"192Mi"}}}]}}'
```

```text
$ kubectl get pod search -o jsonpath='{.status.containerStatuses[0].resources}'
{"limits":{"memory":"192Mi"},"requests":{"cpu":"300m","memory":"96Mi"}}
```

The restart count stayed at 0. Three limits of the feature came up in the same test:

- If the node has no room now, the pod gets the condition `PodResizePending` with the reason `Deferred`, and the kubelet tries again later.
- The pod can't change its QoS class (Guaranteed, Burstable or BestEffort): "Pod QOS Class may not change as a result of resizing".
- It changes one pod, not the Deployment. The next rollout brings the old numbers back.

And remember the application. A Java heap that was fixed at start doesn't grow because the container may.

## In practice

### Numbers for a normal service

```yaml
    spec:
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: ScheduleAnyway
          labelSelector: { matchLabels: { app: pricing } }
      containers:
        - name: api
          image: registry.example.com/pricing:9c1e0b7
          resources:
            requests: { cpu: 250m, memory: 300Mi, ephemeral-storage: 500Mi }
            limits: { memory: 400Mi, ephemeral-storage: 1Gi }
```

`ephemeral-storage` covers the container's own files and its logs. Without it, one pod in debug mode can fill the disk of a node and take its neighbours down.

### Finding the numbers

Guess once, then measure. These two Prometheus queries give a start:

```text
# CPU in cores: each container stayed under this for 95% of the week
quantile_over_time(0.95,
  rate(container_cpu_usage_seconds_total{container="api"}[5m])[7d:5m])

# Memory: the highest value of the week
max_over_time(container_memory_working_set_bytes{container="api"}[7d])
```

Then I choose:

- **CPU request**: near the 95th percentile.
- **Memory request**: the weekly maximum plus about 20%, and the limit equal or a little higher.
- For a queue worker that may be slow at peak, less is fine.

Repeat it once a quarter, and after big releases. The Vertical Pod Autoscaler can make the same recommendation for you, as the Autoscaling topic shows.

### Seeing the throttling

The kernel counts it for each container, in the cgroup file system:

```text
$ kubectl exec pricing-... -- grep -E 'nr_(periods|throttled)' /sys/fs/cgroup/cpu.stat
nr_periods 150
nr_throttled 50
```

In Prometheus, divide the two counters `container_cpu_cfs_throttled_periods_total` and `container_cpu_cfs_periods_total`. One stopped period in three, as here, is bad for a service that answers users, and quite all right for a night job.

### Why is it Pending?

The scheduler explains itself, one reason for each node:

```text
$ kubectl describe pod hungry | tail -1
0/3 nodes are available: 1 node(s) had untolerated taint(s), 2 Insufficient cpu.
```

Then look at what a node has promised:

```text
$ kubectl describe node guide-worker2
  cpu                4120m (103%)
  memory             594Mi (3%)
```

More than 100% reserved on a node with 4 cores? This was real. One pod had asked for a resize to 3950m and was waiting as `Deferred`. The scheduler already counted the wish as taken, and other teams' pods could no longer start there. A failed resize isn't harmless: take it back.

### Two pods Pending on an empty cluster

Four replicas, a strict spread over nodes, two idle workers, and only two pods start:

```yaml
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: DoNotSchedule
    labelSelector: { matchLabels: { app: spread } }
```

```text
spread-6f6869dcf4-ljlwf   guide-worker    Running
spread-6f6869dcf4-sbh87   guide-worker2   Running
spread-6f6869dcf4-7kmkx   <none>          Pending
spread-6f6869dcf4-t577x   <none>          Pending
```

`maxSkew: 1` allows a difference of one pod between nodes. The third node, the control plane, is counted too, with zero pods. Its taint forbids pods there, so it stays at zero, and no other node may have more than one. A GPU node pool with a taint causes the same thing.

One line fixes it: `nodeTaintsPolicy: Honor` leaves out nodes that the pod can't use anyway. After that, the result was two and two.

> [!NOTE]
> **Coming from mobile or backend:** a phone gives your app the whole CPU for a moment and closes it when memory runs short. A container works the same way. CPU problems feel like a slow frame, and memory problems look like a crash without a stack trace.

## Pitfalls and interview traps

> [!TRAP]
> **"CPU is at 30% of the limit, so it isn't throttled."** The graph is an average over a minute, and the quota is counted in periods of 100 ms. Look at throttled periods, never at the average.

> [!TRAP]
> **"The node is idle, why is my pod Pending?"** The scheduler counts requests. An idle node can be fully reserved. Compare `Allocated resources` with real use.

> [!TRAP]
> **A quota without defaults.** With a ResourceQuota on CPU, pods without a request are refused. The Deployment shows `0/3`, `kubectl get pods` is empty, and the reason is only in the ReplicaSet's events: "failed quota: team: must specify requests.cpu". Add a LimitRange.

> [!TRAP]
> **A quota that is exactly full.** With up to three replicas, or with `maxUnavailable: 0`, a rolling update needs room for one extra pod. If the quota has none, the rollout can't start, and that is when you wanted to ship a fix.

> [!TRAP]
> **"A toleration sends my pod to the GPU nodes."** It only allows them. Add a node selector or affinity as well.

## Interview questions

### Q1. What is the difference between a request and a limit in Kubernetes?

The request is what the scheduler reserves. A pod is placed only on a node whose capacity, minus all requests there, is large enough. The request is also used later: as the CPU weight when the node is busy, and as the base for autoscaling in percent.

The limit is the ceiling, and the kernel enforces it while the container runs. Above the CPU limit, the container is paused for parts of each 100 ms. Above the memory limit, it gets killed.

So a wrong request hurts the cluster: too high wastes money, too low overloads nodes. A wrong limit hurts the app itself.

For a normal web service I set a CPU request from measured data, usually no CPU limit, and a memory request and limit that are equal or close.

### Q2. What happens when a container exceeds its CPU limit, and its memory limit?

CPU: it gets slower. The limit is a quota for each period of 100 ms. With a limit of half a core, the container gets 50 ms, and then all its threads wait for the next period. Nothing crashes and nothing is logged. The only sign is higher latency, and the counter for throttled periods.

Memory: it dies. The kernel kills the container's processes, the exit code is 137, and the kubelet restarts it with a growing delay.

The difference comes from the resource. CPU time can be given later. Memory that is in use can't be taken away.

That is also why their failures feel so different. A memory problem is loud and easy to find. CPU throttling can make a service slow for months while everyone looks at the database.

### Q3. Do you set CPU limits in Kubernetes?

For services that answer users, normally not. A CPU request already guarantees the share when the node is busy. A limit only adds pauses when CPU is free, and those pauses hit the slowest requests.

I do set them in three cases: when code from other customers runs on the node, when I need the same speed in every load test, and when the company's policy or billing requires it.

Then I set the limit well above the normal use, limit the number of threads to match, and put an alert on throttled periods.

I always set a memory limit, because one leak can take down a whole node.

If a team disagrees, I'd rather show than argue: the same load test with and without the limit, and compare the 99th percentile.

### Q4. How does the scheduler decide where a pod runs?

First it filters: which nodes can take the pod at all? It checks free space by requests, node selectors, taints, spread rules and where the pod's disk is. If no node is left, the pod stays Pending, and the event lists one reason for each node.

Then it scores the remaining nodes. By default it likes nodes with more free space, an even spread, and nodes that already have the image. The highest score wins, and the decision is written into the pod.

Two things are worth knowing. It works with reservations, not with real use. And it decides once. If the cluster becomes uneven later, nobody moves the pods. A descheduler, an extra tool, or the next rollout does that.

### Q5. The cluster uses 20% of its CPU, but new pods are Pending with "Insufficient cpu". Explain it and fix it.

The pods reserved far more than they use. The scheduler sees requests only, so the cluster is full on paper.

First I'd confirm it: `kubectl describe node` shows allocated requests near 100%, and the metrics show low use.

If something is urgent, I'd add a node or lower the request of one big, obviously oversized service.

Then the real work. I list the services by "requested minus used", in cores. Usually ten of them make up most of the waste. For these I set the request near the 95th percentile of the last weeks, one at a time, and watch latency.

I wouldn't cut everything to the average. Peaks come at the same time for most services, and then requests are the only protection. My goal would be perhaps 50 to 60% real use at peak, not 90%.

### Q6. What are taints and tolerations, and how do they differ from node affinity?

They work in opposite directions. A taint is on the node and keeps pods away. Only pods with a matching toleration may enter. Affinity is on the pod and says which nodes it wants.

For GPU nodes I need both. The taint keeps normal services from filling the expensive machines. The GPU job gets a toleration, so it may enter, and a node selector, so it doesn't start on a normal machine and fail there.

Taints also exist without anybody's plan. When a node stops answering, Kubernetes puts a taint on it, and after five minutes by default its pods are removed and started elsewhere.

A mistake I look for in reviews is a toleration for everything, copied from a log agent. It lets an ordinary service run on nodes that were reserved or are being emptied.

### Q7. How do you make sure that three replicas survive the loss of a zone?

I spread them with a topology spread constraint on the zone label, with a maximum difference of one. Then each of the three zones gets one pod.

For most services I choose `ScheduleAnyway`. That's a preference, so I check where the pods really are. The strict `DoNotSchedule` has a price: if a zone is full or gone, new pods stay Pending although other zones have space. That is the worst time for a strict rule.

Spreading isn't enough, though. Two pods must be able to carry the full load, so I calculate the replicas for two zones. The other parts must survive too: the database, the gateway, and node groups in all zones.

I'd prove it. In a test I empty all nodes of one zone and look at the errors. After the event, the spread isn't repaired by itself, so a new rollout is part of the runbook.

### Q8. What is wrong with these settings?

```yaml
resources:
  requests: { cpu: "2", memory: 128Mi }
  limits: { cpu: "2", memory: 4Gi }
```

*The service is a small API in Python with one worker. It uses 0.2 cores and 900 MiB.*

CPU is too high in both. It reserves two cores and uses a tenth of that. With one Python worker it can hardly use more than one core anyway. On fifty pods, that is ninety cores that are paid for and never used.

Memory is the dangerous one. It promises 128 MiB and uses 900. The scheduler puts too many such pods on a node, and when the node runs short, these pods are the first to be evicted, because they are far above their request. The high limit means that a leak can grow to 4 GiB before anything stops it.

I'd write a CPU request of about 300m without a limit, and memory of 1.1Gi for both numbers. Then I'd check again after a week.

### Q9. What is PriorityClass, and how would you use it?

It's a named number for the importance of a pod. If an important pod doesn't fit anywhere, the scheduler may remove less important pods to make room.

I'd define three or four classes for the whole company: critical platform parts, customer traffic, internal tools, and batch jobs that may be stopped at any time.

The benefit is money. Batch jobs fill the spare capacity that we keep for traffic peaks, and they leave when a peak comes. The jobs must be able to restart, of course.

Another use is a cheap reserve. Pods that do nothing, with a negative priority, keep space free on a node. A real pod takes their place at once, and the node autoscaler then adds a machine for them in the background.

The risk is inflation: if everything is critical, nothing is. So I'd limit who may use the top class, by quota or an admission rule.

### Q10. Finance asks you to cut the cluster bill by 30%. Where do you start?

With a table, not with a tool. For each service: cores and memory requested, used at peak, and the difference in money. That shows whether the waste is in the pods, in half-empty nodes, or in the price for each node.

Usually the order is this. First remove what nobody uses: old test environments, forgotten namespaces. Then lower the requests of the largest wasters. Then let the node autoscaler pack pods onto fewer machines, because lower requests save nothing until nodes disappear. Then switch test systems off at night. At the end come cheaper machines: spot for work that can restart, ARM where the images allow it, and a commitment for the steady rest.

I'd protect three things: zones, room for a node failure, and the memory of important services.

And I'd make it last. Each team sees the cost of its own namespace every month. Without this, requests grow back within a year.

> [!SENIOR]
> Say the number you would report: cost per order, or per thousand requests. A bill that grows more slowly than the business is a success, even if it grows.

### Q11. After a small traffic peak, one node after another went NotReady. How can requests cause that?

This is a chain reaction from memory requests that are too low.

Pods use far more memory than they promised, so nodes are packed too full. At the peak, use rises everywhere at the same moment. The first node runs out of memory, and it becomes slow or stops answering, because the kubelet and the container runtime suffer too. Its pods move to the other nodes, which were nearly full themselves. The next one fails.

To stop it: add nodes, scale down unimportant work, and slow down the incoming traffic, so that restarting pods can recover.

To prevent it: memory requests near real peak use, some memory reserved for the system on each node, and enough room that the loss of one node fits on the rest. I'd also add an alert that compares used memory with requested memory for each node, since this risk is visible for weeks before the peak.

### Q12. How do you get fifty teams to set good values, without checking each file yourself?

I make the good way the easy way, and I don't start with a ban.

The service template has sensible defaults. A LimitRange fills gaps, so nothing runs without a request. A quota for each team makes them think before they take more.

Then feedback where they work: a comment on the pull request or a page for each service, with "you request 2 cores, you used 0.3 at peak last week". The Vertical Pod Autoscaler in recommendation mode can deliver the numbers. Teams see the cost of their own namespace.

Only a few things become hard rules in admission: a memory limit must exist, and nobody requests more than a node has.

I wouldn't force the platform team's numbers on others. They know when their peak is. If a team wants to pay for more headroom, that is a fair decision, as long as it's a decision.

## Problem solving

### Problem 1: How many pods fit?

A node has 4 cores and 16 GiB. The system and the kubelet keep 0.2 cores and 1.5 GiB. Agents for logs, metrics and network on every node request 0.3 cores and 0.5 GiB together. Your API requests 500m and 1 GiB. How many pods fit? The API really uses 150m at peak. What do you change, and what limits you then?

#### Solution

What is left for you:

- CPU: 4 - 0.2 - 0.3 = 3.5 cores, so 3.5 / 0.5 = **7 pods**
- memory: 16 - 1.5 - 0.5 = 14 GiB, so 14 / 1 = 14 pods

The smaller number counts: **7**. At peak they use about 1 core, so the node is a quarter busy and full.

With a CPU request of 200m, CPU allows 17 pods. Now memory is the limit with 14. That is twice as many pods on each node, and nearly half the bill for this service.

Two checks before you celebrate. With 14 pods on a node, its failure takes twice as many copies, so check the spread. And a node with 1 GiB per 0.2 cores needs a lot of memory for its CPU. A machine type with more memory for each core may be cheaper still.

### Problem 2: The rollout that stops at two of three

A team's namespace has a quota of 1 core. The service has three replicas with 300m each. The new version was rolled out an hour ago, and the old one still serves traffic. `kubectl get pods` shows three running pods, all old. What happened, how do you find it, and what do you do?

#### Solution

Three pods use 900m of the 1000m. A rolling update with default settings first wants one extra pod, which would make 1200m. The quota refuses it. With three replicas, the default of 25% unavailable rounds down to zero, so no old pod may stop first. Nothing can move.

You find it one level above the pods:

```text
$ kubectl get events --field-selector reason=FailedCreate
Error creating: pods "web-..." is forbidden: exceeded quota: team,
requested: requests.cpu=300m, used: requests.cpu=900m, limited: requests.cpu=1
```

Today: set `maxUnavailable: 1` for this rollout, if two pods can carry the load, or raise the quota a little.

For good: a quota must include room for one rollout, so the largest service plus its extra pods. And the pipeline should wait for `kubectl rollout status` and fail loudly. An hour of silence is the real bug here.

## Recap

- Requests are for the scheduler: reservations, not use. Limits are for the kernel.
- Over the CPU limit you wait for the next 100 ms period. Over the memory limit you die with exit code 137.
- An average CPU graph hides throttling. Watch throttled periods.
- For user-facing services: a CPU request from data, often no CPU limit, and memory request and limit close together.
- Only a limit means that the request is the same number.
- Taints keep pods out, affinity pulls them in, spread constraints survive a zone. Prefer soft rules.
- A strict spread also counts nodes that your pods can't use: `nodeTaintsPolicy: Honor`.
- A quota needs a LimitRange beside it, and room for one rolling update.
- In-place resize changes a running pod without a restart, but not its Deployment.
