---
title: Autoscaling
summary: "More pods, bigger pods or more machines: what each autoscaler looks at, why help always comes late, which metric to trust, and where more pods make things worse."
level: advanced
tags: [kubernetes, autoscaling, hpa, keda, karpenter, capacity]
checked: 2026-12-27
---

## Overview

Tickets for a concert go on sale at ten. The service has an autoscaler with room for twenty pods, reviewed and merged weeks ago. At five past ten, two pods are still doing all the work, and somebody looks at it properly for the first time:

```text
$ kubectl get hpa
NAME   REFERENCE        TARGETS              MINPODS   MAXPODS   REPLICAS
tax    Deployment/tax   cpu: <unknown>/60%   2         20        2
```

`<unknown>` means that the autoscaler has never seen a number. It can't calculate, so it does nothing, politely and for weeks. No pod crashed and no alert fired. The reason stood in `kubectl describe hpa` all the time.

There are three different things you can scale, and each has its own tool:

- **More pods**: the Horizontal Pod Autoscaler (HPA), or KEDA for queues and events
- **Bigger pods**: the Vertical Pod Autoscaler (VPA)
- **More machines**: Karpenter or the Cluster Autoscaler

They depend on each other. New pods without free machines stay Pending. New machines without new pods are only cost.

The word "auto" promises too much. Autoscaling reacts to a load that is already there, so it's late by design. And it can only add what it was told to add, even when the real limit is a database. Interviewers ask for the formula, then for the delay, then for the metric you'd choose, and at the end for the day when scaling made an outage worse.

## How it works under the hood

### The HPA loop, and what the formula hides

Every 15 seconds, the HPA compares a metric with its target:

`wanted = ceil(current pods x current value / target value)`

Four pods at 90% with a target of 60% give six. The Python track shows this arithmetic in its topic on containers and Kubernetes. Here is what happens around it.

- **The percentage is a share of the request.** If one container in the pod has no CPU request, for example a sidecar that a tool injected, the value for the pod is undefined and the HPA does nothing. A CPU request set for the pod as a whole also counts.
- **Small differences are ignored.** Within 10% of the target, nothing changes. Since version 1.37 this is a stable setting for each HPA.
- **Pods that aren't ready yet count as idle** when the HPA wants to scale up on CPU. So it doesn't ask for even more while the first wave is still starting.
- **Several metrics**: each gives an answer, and the largest wins.
- **Up fast, down slowly.** By default it may double the pods, or add four, every 15 seconds. Before it goes down, it looks back over 5 minutes and takes the highest answer in that window.

CPU and memory numbers come from **metrics-server**, an add-on. Plain Kubernetes doesn't include it, and without it you get the `<unknown>` of the opening. Other numbers, such as requests per second or queue length, need an adapter that offers them to the HPA.

### Why help is late

Count the seconds between the first extra user and the first extra pod that works:

| Step | Typical time |
| --- | --- |
| Load shows up in the metric | 15 to 30 s |
| The HPA looks | up to 15 s |
| A new machine starts, if none is free | about 1 minute or more |
| The image is pulled | 5 to 60 s |
| The app starts and passes readiness | 5 to 60 s |

One to three minutes is normal. A sale that starts at ten sharp is decided in the first thirty seconds.

There are only three honest answers to a sudden peak:

1. **Be there before it.** Raise the minimum on a schedule when you know the time.
2. **Keep spare room.** A target of 60% instead of 90% is not waste. It's the capacity that carries you until help arrives.
3. **Say no politely.** Queue the work, or refuse some requests early, so that the rest is served.

Making the start faster helps all three: a small image, few imports, no heavy work before readiness.

### The metric decides how fast you recover

CPU has a weakness that few people know. A pod can't use more than its limit or its node allows. When all pods are at that maximum, the number stops there, whether the load is a little too high or five times too high.

Suppose the maximum equals the request. Then the HPA only sees "100 of 60" and asks for 1.7 times as many pods. (Without a limit, the value can go to 200% or more of the request, but it stops as well.) When the new pods are full too, it asks again. It climbs a staircase.

A metric that measures **demand** has no ceiling. Requests per second, or requests in progress, or messages in a queue show the whole problem at once.

This small simulation compares the two. The load jumps to 600 requests a second. One pod can do 50, and needs 45 seconds to start:

```text
cpu
 15 s: 4 ready, asks for 7
 75 s: 7 ready, asks for 12
135 s: 12 ready, asks for 20
270 s: queue empty, longest queue 39,000
requests
 15 s: 4 ready, asks for 8
 30 s: 4 ready, asks for 16
 45 s: 4 ready, asks for 20
135 s: queue empty, longest queue 27,000
```

Both end at 20 pods. The second is done in half the time. The code is below, so that you can put in your own start time.

| Metric | Good for | Its trap |
| --- | --- | --- |
| CPU | Work that really computes | Stuck at its maximum in overload, low when waiting |
| Memory | Almost nothing | Many runtimes never give it back, so it never scales down |
| Requests per second per pod | Web services with similar requests | One slow kind of request breaks the estimate |
| Requests in progress | Services that wait for others | Rises too when a dependency is slow |
| Queue length or age | Workers | Length says nothing without the time per message |

### Bigger pods: the VPA

The **Vertical Pod Autoscaler** watches real use and suggests better requests. It's an add-on with three parts: one calculates, one applies, and one changes new pods as they are created.

It has modes. `Off` only recommends, which is the safest and most useful one. `Initial` sets values when pods are created. `Recreate` evicts pods to change them. `InPlaceOrRecreate` first tries to resize the running pod, and evicts it if that isn't possible. You'll still see `Auto` in articles: it's deprecated and means `Recreate`.

> [!WARNING]
> Don't let the HPA and the VPA both act on CPU for the same service. The VPA raises the request, so the percentage falls, so the HPA removes pods, so each pod gets more work, and the VPA raises the request again.

### More machines: Karpenter and the Cluster Autoscaler

Both start from the same signal: **a pod that is Pending because no node has room**. They look at requests, not at real use. A cluster with hot nodes and no Pending pods gets no new machine.

```mermaid
flowchart TD
  L["More load"] --> H["HPA adds pods"]
  H --> P{"Room on a node?"}
  P -->|yes| R["Pod starts"]
  P -->|no| N["Pod is Pending"]
  N --> K["Node autoscaler buys a machine"]
  K --> R
```

The **Cluster Autoscaler** changes the size of node groups that you defined before. All machines in a group should look the same. By default it checks every 10 seconds, and removes a node when less than half of it has been requested for 10 minutes and its pods fit elsewhere.

**Karpenter** has no groups. It reads what the waiting pods need and picks a fitting machine type directly. It also goes on tidying: it replaces machines with cheaper or fewer ones, which is called **consolidation**, and renews nodes after 30 days by default.

The cost of tidying is movement. Your pods are stopped more often, in the middle of a normal afternoon. That works if they shut down properly, have more than one copy and have a PodDisruptionBudget. If they don't, Karpenter will find out for you.

### Down to zero

A test environment that nobody uses at night should cost nothing. **KEDA** has done this for years: it watches a source, such as a queue, starts the first pod when work appears, and lets an HPA do the rest.

Since version 1.37 the HPA itself can go to zero, but only with an object or external metric. With CPU it's impossible, because zero pods use no CPU, so nothing would ever wake them:

```text
The HorizontalPodAutoscaler "zero" is invalid: spec.metrics: Forbidden:
must specify at least one Object or External metric to support scaling
to zero replicas
```

For web traffic, zero has a second problem. A Service doesn't keep a request until a pod exists, so the first visitor gets an error. You need a proxy that waits. For queues, zero is natural, because the message simply stays in the queue. And if the machines stay, zero pods save nothing.

## In practice

### An HPA for a queue worker

It needs Kubernetes 1.37 or newer, because of the zero. It goes from zero to thirty pods, up quickly and down carefully:

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: invoices }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: invoices }
  minReplicas: 0
  maxReplicas: 30
  metrics:
    - type: External
      external:
        metric: { name: invoice_queue_messages }
        target: { type: AverageValue, averageValue: "20" }
  behavior:
    scaleUp:
      policies: [{ type: Pods, value: 10, periodSeconds: 30 }]
    scaleDown:
      stabilizationWindowSeconds: 120
      policies: [{ type: Percent, value: 50, periodSeconds: 60 }]
```

`AverageValue: 20` means one pod for every 20 messages. The metric needs an adapter that you install yourself.

### The same with KEDA

KEDA brings the adapters. One object replaces the HPA and the metric plumbing:

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: { name: invoices }
spec:
  scaleTargetRef: { name: invoices }
  minReplicaCount: 0
  maxReplicaCount: 30
  cooldownPeriod: 300        # only for the last step, from 1 to 0
  triggers:
    - type: aws-sqs-queue
      authenticationRef: { name: invoices-aws }
      metadata:
        queueURL: https://sqs.eu-west-1.amazonaws.com/123456789012/invoices
        awsRegion: eu-west-1
        queueLength: "20"
```

It creates an HPA behind the scenes, so everything above stays true. By default, it also counts the messages that are being processed now. That is right: otherwise it would remove workers while they are still busy.

And scaling down can hit a pod in the middle of a job. The worker has to stop taking messages on `SIGTERM` and finish, or give the message back. For jobs that take an hour, use KEDA's ScaledJob, which starts one Job for each piece of work and doesn't scale it down while it runs.

### A node pool with limits

```yaml
apiVersion: karpenter.sh/v1
kind: NodePool
metadata: { name: general }
spec:
  template:
    spec:
      nodeClassRef: { group: karpenter.k8s.aws, kind: EC2NodeClass, name: default }
      expireAfter: 720h
      requirements:
        - { key: karpenter.sh/capacity-type, operator: In, values: [spot, on-demand] }
        - { key: kubernetes.io/arch, operator: In, values: [amd64] }
  limits: { cpu: "200" }
  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 5m
    budgets:
      - { nodes: "10%" }
```

Two lines protect you. `limits` caps what this pool may buy, so that a bug in one Deployment doesn't become an invoice. During a very fast scale-out Karpenter can go a little over it. `budgets` says how many nodes may be changed at the same time.

### The simulation

```python
from math import ceil

LOAD, PER_POD = 600, 50     # requests a second: arriving, and per busy pod
START, TARGET = 45, 0.6     # seconds to become ready, wanted CPU use

def run(metric, top=40):
    born, queue, worst, old = [-99] * 4, 0, 0, (4, 0.6)
    for t in range(0, 601, 15):                  # the HPA looks every 15 s
        ready = sum(b + START <= t for b in born)
        if metric == "cpu":                      # value from 15 s ago
            pods, use = old
            want = ceil(pods * use / TARGET)
        else:
            want = ceil(LOAD / (PER_POD * TARGET)) if t else 4
        want = min(want, max(len(born) * 2, len(born) + 4), top)
        if want > len(born):
            print(f"{t:>3} s: {ready} ready, asks for {want}")
            born += [t] * (want - len(born))
        queue = max(0, queue + (LOAD - ready * PER_POD) * 15)
        worst = max(worst, queue)
        old = (ready, min(1, LOAD / PER_POD / ready))   # never above 100%
        if len(born) == ready >= LOAD / PER_POD and queue == 0:
            break
    print(f"{t:>3} s: queue empty, longest queue {worst:,}")

for metric in ("cpu", "requests"):
    print(metric)
    run(metric)
```

It follows the rules above: the 15-second loop, at most double or four more, and starting pods that don't count. Change `START` to 15 and see what a fast start is worth. No setting of the autoscaler gives you more.

### When the numbers don't move

```text
$ kubectl describe hpa tax
Conditions:
  AbleToScale    True    SucceededGetScale
  ScalingActive  False   FailedGetResourceMetric  ... unable to fetch metrics
                 from resource metrics API: the server could not find the
                 requested resource (get pods.metrics.k8s.io)
```

`ScalingActive False` is the line to alert on. "Could not find the requested resource" means that metrics-server is missing. A message about a missing request means that one container in the pod has no CPU request. A third condition, `ScalingLimited True`, says that the HPA wanted more than `maxReplicas`. That one deserves an alert too: you have reached your own ceiling.

## Pitfalls and interview traps

> [!TRAP]
> **An HPA that was never tested.** `<unknown>` in the target means that it does nothing. After each new HPA, create load in staging and watch it add a pod.

> [!TRAP]
> **`replicas` in the manifest next to an HPA.** Each deploy sets the number back to the file's value, in the middle of the peak. Leave the field out. And careful with the change itself: removing the line from an applied file once took a Deployment from 6 pods to 1, because the default is 1.

> [!TRAP]
> **Scaling into a full database.** More pods bring more connections and more queries. If the database is the limit, each new pod makes it slower. Set `maxReplicas` from what the dependency can take.

> [!TRAP]
> **Memory as a metric.** Many runtimes keep memory that they once used. The HPA goes up, and never down again.

> [!TRAP]
> **"The node autoscaler will help, the nodes are at 95% CPU."** It reacts to Pending pods, not to hot nodes. If requests are too low, everything fits on paper, and no machine comes.

## Interview questions

### Q1. How does the Horizontal Pod Autoscaler work?

It's a control loop. Every 15 seconds it reads a metric, compares it with the target, and sets the number of replicas: current pods times current value divided by target, rounded up. Four pods at 90% with a target of 60% become six.

For CPU, the value is a percentage of the request, so each container needs one. Differences under 10% are ignored.

It goes up quickly, at most double or four more pods in each step. It goes down slowly, using the highest result of the last five minutes, so that it doesn't jump.

It only changes a number on the Deployment. The Deployment creates the pods, the scheduler places them, and if there is no room, a node autoscaler has to bring a machine. So a slow reaction can come from any of these four steps.

### Q2. An HPA shows `<unknown>` as its current value. What do you check?

First `kubectl describe hpa`, because the condition `ScalingActive` gives the reason in words.

The usual causes, in my order:

1. metrics-server isn't installed or isn't healthy. `kubectl top pods` fails as well.
2. A container has no CPU request. Often it's a sidecar that somebody added later, so an HPA that worked for a year stops working.
3. The pods are new, and there is no value yet. That goes away in a minute.
4. For custom metrics, the adapter is broken or the metric has a new name.

While I fix it, I set the replicas by hand to a safe number.

Then I add an alert on this condition. An autoscaler that can't see is worse than none, because everybody believes that it's there.

### Q3. Why is CPU sometimes the wrong metric for scaling?

There are two reasons.

The first is a service that waits. An API that calls a slow partner has hundreds of open requests and 15% CPU. The HPA sees nothing, or even removes pods, while users wait. There I scale on requests in progress for each pod.

The second is overload. CPU stops at what the pod may use. Whether the load is twice or ten times too high, the metric shows the same value, and the HPA adds pods in small steps. A demand metric such as requests per second shows the real size at once, so it reaches the right number in fewer steps.

CPU is fine for work that computes: image processing, rendering, encryption. It's also simple, because it needs no adapter. So I start with CPU, and change when a load test shows that it reacts badly.

### Q4. What is the difference between HPA, VPA and a cluster autoscaler?

The HPA changes how many pods there are. The VPA changes how big each one is. A cluster autoscaler changes how many machines there are.

They answer different problems. More users: HPA. Wrong requests, or software that can't run in several copies, such as some databases: VPA. Pods that are Pending for lack of space: node autoscaler.

In a typical setup, I use the HPA for web services and workers, Karpenter or the Cluster Autoscaler for nodes, and the VPA only to recommend values.

HPA and VPA shouldn't both act on CPU for one service. The VPA changes the request, which changes the percentage that the HPA looks at, and they push each other around. The HPA on requests per second together with the VPA on memory is possible.

### Q5. How do you prepare a service for a peak that starts at an exact time, like a ticket sale?

Not with reactive scaling alone. It needs one to three minutes, and the sale is decided earlier.

I scale before it. The minimum number of pods goes up half an hour earlier, by a schedule, and machines and database connections are ready too. Then I warm up: caches filled, connection pools open, and load balancers and partners informed if needed.

How many pods? From a load test of the whole path, not from a guess. The test also shows what breaks first, and that is rarely the web pods.

For the part that we can't serve, I use a waiting room or a queue. A clear "you are number 4,200" is better than a timeout.

Afterwards the minimum goes down again automatically. Somebody always forgets that by hand, and then the peak capacity runs for a month.

### Q6. Karpenter or the Cluster Autoscaler?

Both add machines when pods are Pending, and remove them when they aren't needed.

The Cluster Autoscaler works with node groups that I define: this machine type, from 2 to 20. It's proven and works with many clouds. With many different needs, I get many groups to maintain.

Karpenter has no groups. It looks at the waiting pods and chooses from many machine types, so it often starts faster and packs better. It also replaces expensive or half-empty machines by itself.

On AWS I'd choose Karpenter today, or a managed version of it. On another cloud I'd take what the provider supports.

The condition is that the applications tolerate being moved. Karpenter does it often. I'd check graceful shutdown, budgets and copies first, start with a small disruption budget, and protect long jobs from being moved.

### Q7. What is wrong with this autoscaler?

```yaml
kind: HorizontalPodAutoscaler
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: api }
  minReplicas: 1
  maxReplicas: 200
  metrics:
    - type: Resource
      resource:
        name: memory
        target: { type: Utilization, averageUtilization: 70 }
```

Three things.

**Memory** as the only metric. Load often barely changes it, and most runtimes don't give it back. So this goes up at some point and stays there, or it doesn't move when users come.

**A minimum of 1.** If that pod's node fails, the service is gone until a new one starts. And one pod must carry the first minutes of each peak alone. Two or three is the sensible minimum in production.

**A maximum of 200.** It looks like a number that nobody calculated. With ten database connections for each pod, that is 2,000. A bug or an attack would also turn into a bill.

I'd use CPU or requests per second, from 3 to a maximum that the database can take, with an alert when the maximum is reached.

### Q8. How do you scale workers that read from a queue?

By work waiting for each worker, not by CPU. The number should come from a promise: "a message is done within five minutes".

If one pod does 50 messages a minute, it can do 250 in five minutes. I subtract the start time and set the target to about 200 messages for each pod. With 3,000 waiting, that gives 15 pods.

KEDA is made for this. It reads the queue length, can go to zero, and creates the HPA.

Three things around it matter as much. The maximum must respect whatever the workers call, such as a mail provider's limit. Workers must finish or give back a message when they are stopped. And I alert on the **age** of the oldest message, not on the length: a long queue that moves fast is fine, and a short one that stands still isn't.

### Q9. During a peak, the HPA doubled the pods and the error rate went up. Explain it, and tell me what you change.

The pods weren't the bottleneck. Something behind them was, most often the database.

Each new pod opened its own connections. The database reached its limit, or spent more time switching between queries than working. Requests got slower, so more were in progress, so the HPA saw even more demand and added more pods. That is a feedback loop.

In the incident, I'd do the opposite of the reflex: cap the replicas at the last good number, and drop or delay the less important traffic. Then the database recovers.

Afterwards I change three things. `maxReplicas` is calculated from the database: connections available, divided by the pool size, with room for a rolling update. A pooler in front lets many pods share few connections. And under overload, the service refuses early instead of queuing.

I'd also check the metric. If it rises when a dependency is slow, it calls for help that can't help.

> [!SENIOR]
> Name the general rule: autoscale only the part that is the limit. Everything behind it needs its own protection, because the autoscaler will find the next bottleneck for you.

### Q10. Every deploy during the day causes a short drop in capacity, though the HPA is in place. What do you suspect?

First, a `replicas` field in the manifest. The HPA had scaled to 12, the pipeline applies a file that says 3, and Kubernetes removes nine pods. Fifteen seconds later the HPA begins to repair it, and users notice. With GitOps it's worse: the tool may see the HPA's number as drift and set it back again and again.

I'd check it with the ReplicaSet events, or simply by looking at the desired replicas during a deploy.

The fix is to leave `replicas` out of the file, and tell the GitOps tool to ignore that field. Removing it needs care. With client-side apply, deleting the line resets the number to the default of 1 once. So I first remove the field from the stored last configuration, with `kubectl apply edit-last-applied`, or I do it at a quiet hour and scale back by hand at once.

If it isn't this, I'd look at the rollout itself: `maxUnavailable`, and new pods that say "ready" before they are warm.

### Q11. How do you decide the target, the minimum and the maximum?

From a load test and two failure questions.

**Target.** I find the load where latency starts to bend, for example at 80% CPU. Then I subtract the growth that can arrive in the two minutes before new pods work. If traffic can rise by a third in that time, the target is about 60%.

**Minimum.** It must survive the loss of a zone at normal load, and carry the first minutes of a normal morning. So at least two or three, often more.

**Maximum.** From the first dependency that breaks: database connections, a partner's rate limit, or the budget. If the maximum is lower than the expected peak, I have an architecture problem, and no setting will solve it.

I write these three reasons next to the numbers. Six months later someone wants to change them, and "because the load test of March showed it" helps more than a bare 60.

## Problem solving

### Problem 1: Size a mail worker

A pod sends 5 mails at a time, and each takes 6 seconds. Normally 200 mails arrive each minute. After a newsletter, 3,000 arrive at once, and all must be out within 5 minutes. A new pod needs a minute to start. The mail provider accepts 1,000 mails a minute. Find the normal number of pods, the target for each pod, and the maximum.

#### Solution

One pod sends 5 mails in 6 seconds, so **50 a minute**.

- Normal: 200 / 50 = **4 pods**.
- Peak: 5 minutes, minus 1 for the start, leaves 4. One pod sends 4 x 50 = **200 mails** in that time. This is the target for the queue length for each pod.
- 3,000 / 200 = **15 pods**.
- Maximum: 1,000 / 50 = **20 pods**. More would only produce errors from the provider.

Check the peak against the provider: 15 pods send 750 a minute, which is under 1,000. But the normal 200 a minute keep coming, and need 4 pods more. 19 pods send 950. That fits, with almost no reserve.

So say it: "The next bigger newsletter won't fit. Either it may take longer than five minutes, or we ask the provider for a higher limit." The calculation has found the real limit before the customers did.

And give password mails their own queue. Nobody should wait for a reset link behind a newsletter.

### Problem 2: The tidy-up that removed five of six pods

A reviewer asks a colleague to delete `replicas: 2` from a Deployment file, since an HPA controls it now. The HPA has scaled to 6. The pipeline runs `kubectl apply`:

```text
$ kubectl get deploy web        web   6/6
$ kubectl apply -f web.yaml     deployment.apps/web configured
$ kubectl get deploy web        web   1/1
```

Why 1, when the file says nothing about replicas? How do you do it safely?

#### Solution

`kubectl apply` compares three things: the new file, the running object and the **last applied file**, which is stored in an annotation. The last file had `replicas`, and the new one doesn't. To apply, that means "the owner wants this field removed". Kubernetes removes it, and fills in the default, which is 1.

The review was right about the goal. The step was dangerous.

Safe way: remove the field from the stored copy first, and then from the file.

```bash
kubectl apply edit-last-applied deployment/web    # delete the replicas line
kubectl apply -f web.yaml                         # the field is left alone now
```

It happens only once. When the same file was applied again with 6 pods running, the 6 stayed.

If it has already happened: `kubectl scale deployment/web --replicas=6` at once, and don't wait for the HPA. One pod with six pods' traffic may never become healthy enough to be measured.

## Recap

- HPA changes the number of pods, VPA their size, Karpenter or the Cluster Autoscaler the machines.
- `<unknown>` means that the HPA does nothing. Alert on `ScalingActive False`, and on reaching the maximum.
- Percent means percent of the request. One container without a request stops the calculation.
- Help takes one to three minutes. For known peaks, scale before. For the rest, keep spare room or refuse early.
- CPU stops at what a pod may use, so scaling on it climbs in steps. Demand metrics find the right number faster.
- Node autoscalers react to Pending pods, never to hot machines.
- Zero works for queues. Web traffic needs something that holds the first request.
- The maximum comes from the database or the partner behind the service, not from hope.
- Leave `replicas` out of the manifest when an HPA is in charge, and remove it carefully.
