---
title: Pods and Their Lifecycle
summary: "How a pod starts, proves that it works, stops without losing requests and dies: probes, sidecars, exit codes, graceful shutdown, eviction, and the order in which each happens."
level: core
tags: [kubernetes, pods, probes, graceful-shutdown, sidecars, eviction]
checked: 2026-12-27
---

## Overview

Nobody has deployed the catalogue service for weeks. Then a node is replaced during normal maintenance, its pod moves to a new one, and never comes back.

```text
$ kubectl logs catalog --previous
05:52:43 starting catalogue
05:52:48 loaded 10000 of 80000 products
...
05:53:08 loaded 50000 of 80000 products
$ kubectl describe pod catalog | grep -A2 'Last State'
    Last State:     Terminated
      Reason:       Error
      Exit Code:    143
```

There is no error in the log. It simply ends, always around 50,000. When the service was written, the shop had 40,000 products and loading them took 20 seconds. Now it takes 40. The liveness check begins at once and fails three times in the first 30 seconds. So Kubernetes restarts a perfectly healthy process that needed only a little longer. The old pods never showed the problem, because they had started long ago.

So most pod trouble is about timing: what starts first, who asks which question and when, and how long you have to leave.

A **pod** is the smallest thing that Kubernetes runs: one or a few containers that are placed together, share one IP address, and live and die as a group. It is disposable. It gets replaced, not repaired.

Interviewers ask about probes, exit codes and shutdown, because these decide if a deploy loses requests. They like a candidate who can read `Exit Code: 143` and say who sent the signal.

## How it works under the hood

### What the containers of a pod share

A pod holds a network namespace, and all its containers join it. So they:

- have one IP address and reach each other on `localhost`,
- can't both listen on the same port,
- can share files, but only through a **volume** that both mount,
- run on the same node, always.

They don't share their file system or, by default, their view of processes.

Put two containers in one pod only if they must live together, such as an app and the proxy that encrypts its traffic. An API and its database belong in two pods: they scale and fail separately.

### The order of a start

```mermaid
flowchart TD
  A["Scheduler picks a node"] --> B["Volumes and IP address"]
  B --> C["Init containers, one by one"]
  C --> D["Sidecars start and stay"]
  D --> E["App containers start"]
  E --> F["Startup probe passes"]
  F --> G["Readiness passes: traffic"]
```

An **init container** runs to the end before the next one starts. Typical jobs: fetch a model file, or fix the permissions of a volume. If it fails, it is retried, and the app doesn't start. You then see `Init:Error` or `Init:CrashLoopBackOff`.

A **sidecar** is an init container with `restartPolicy: Always`. The odd syntax has a good reason: it takes its place in the start order, but keeps running. The app starts after the sidecar has started, or after its startup probe has passed if it has one. Sidecars stop **after** the app, in reverse order.

This solves two old problems. A proxy used to die before the app, so the app's last requests failed. And a sidecar used to keep a Job alive for ever. Now a Job counts as complete when the main container has finished.

### Phase is not the STATUS column

`status.phase` has only five values:

| Phase | Meaning |
| --- | --- |
| `Pending` | Accepted, but not all set up: no node yet, or pulling images |
| `Running` | At least one container runs, starts or restarts |
| `Succeeded` | All ended with exit code 0 and won't restart |
| `Failed` | All ended, at least one badly, and won't restart |
| `Unknown` | The node can't be reached |

What `kubectl get pods` prints is a friendlier text, made from several fields: `CrashLoopBackOff`, `OOMKilled`, `Terminating`. A pod that crashes every minute is in phase `Running`. So never write a check that waits for `phase == Running`. Wait for the **Ready condition**:

```bash
kubectl wait --for=condition=Ready pod/catalog --timeout=120s
```

### Restart or replace

These two are mixed up all the time.

| | Container restarts | Pod is replaced |
| --- | --- | --- |
| Who | Kubelet | Deployment, Job and so on |
| Where | Same node | Any node |
| Name and IP | Stay | New |
| `emptyDir` volume | Stays | Gone |
| Container's own files | Gone | Gone |

A crashed container restarts at once the first time. After that the kubelet waits longer after each crash: 10 seconds, 20, 40, up to 5 minutes. A container that runs for 10 minutes without a crash resets the delay. The waiting is called `CrashLoopBackOff`. On a test cluster, a container that exits immediately started at 0, 1, 13, 38 and 95 seconds.

`restartPolicy` says when this happens: `Always` (the default, and the only choice in a Deployment), `OnFailure`, or `Never`. With `Always`, exit code 0 also leads to a restart. A script that finishes its work and exits happily therefore ends in `CrashLoopBackOff`. It belongs in a Job.

### Three probes, and who pays for a wrong one

The kubelet asks from the node, over HTTP, TCP, gRPC or a command inside the container.

- **Startup:** has it started? Until this passes, the other two don't run.
- **Liveness:** is it stuck for ever? On failure the container is restarted.
- **Readiness:** can it take traffic now? On failure the pod leaves the Service, and nothing is restarted.

The defaults explain most incidents: every 10 seconds, a **timeout of 1 second**, three failures. HTTP codes from 200 to 399 count as success. The initial delay is 0.

A wrong readiness probe costs traffic. A wrong liveness probe costs the process, with everything it was doing. So liveness must be the laziest of the three: a tiny endpoint, a longer timeout, no database, no other service. It answers one question: would a restart help?

A service without a liveness probe is a respectable choice. A process that crashes is restarted anyway. You need liveness only for one that hangs without dying.

### Stopping: two things at once

When a pod is deleted, the kubelet and the network learn about it at the same time, and they don't wait for each other.

```mermaid
sequenceDiagram
  participant K as Kubelet
  participant A as App
  participant T as Traffic
  Note over K,T: pod marked for deletion
  K->>A: preStop starts
  T->>A: late requests
  Note over T: address removed
  K->>A: SIGTERM
  A-->>K: finish, exit 0
  Note over K,A: SIGKILL if time is over
```

One clock covers the whole left side. `terminationGracePeriodSeconds`, 30 by default, starts when the deletion does, so the `preStop` time is **part of it**. After it ends, whatever still runs gets `SIGKILL`.

The Service side is quick but not instant. The pod's endpoint changes from `ready: true` to `ready: false, serving: true, terminating: true`, and every node and load balancer must hear about it. A process that closes its socket on `SIGTERM` within a millisecond refuses the requests that are still on their way.

### Exit codes

Above 128, the code is 128 plus the number of a signal.

| Code | Usually means |
| --- | --- |
| 0 | Finished normally |
| 1 or 2 | The app gave up: bad config, an exception |
| 126, 127 | A shell couldn't run the command, or didn't find it |
| 128 | With `StartError`: the container's own command doesn't exist |
| 137 | `SIGKILL` (9): out of memory, or too slow to stop |
| 139 | `SIGSEGV` (11): crash in native code |
| 143 | `SIGTERM` (15): somebody asked it to stop |

The code alone isn't enough for 137. If `Reason` is `OOMKilled`, memory is the cause. If it is `Error`, look for a failed liveness probe or a shutdown that took too long, and check the memory graph too: the reason is sometimes missing after a real memory kill.

### Who is evicted first

The kubelet protects the node. When memory, disk or inodes run low, it kills pods to get some back. This is **node-pressure eviction**. Pods that use more than they requested go first, then lower priority decides.

Kubernetes puts each pod into a quality class (QoS), which follows from its requests and limits:

| Class | Condition | Under pressure |
| --- | --- | --- |
| `Guaranteed` | CPU and memory limits equal requests, everywhere | Last |
| `Burstable` | Some request or limit is set | In between |
| `BestEffort` | Nothing is set | First |

A drain for maintenance also "evicts", but it is a polite one through the API: it respects the grace period and disruption budgets. The kubelet under pressure ignores budgets, and in the hard case gives no grace at all.

## In practice

### The catalogue, repaired

The startup probe gives it up to 5 minutes, once. After that, liveness can be strict again:

```yaml
spec:
  terminationGracePeriodSeconds: 45
  containers:
    - name: api
      image: registry.example.com/catalogue:7f3a1c2
      startupProbe:                # up to 60 x 5 s to start
        httpGet: { path: /livez, port: 8080 }
        periodSeconds: 5
        failureThreshold: 60
      livenessProbe:               # stuck for 30 s: restart
        httpGet: { path: /livez, port: 8080 }
        periodSeconds: 10
        timeoutSeconds: 3
      readinessProbe:              # out of traffic after 10 s
        httpGet: { path: /readyz, port: 8080 }
        periodSeconds: 5
        failureThreshold: 2
      lifecycle:
        preStop: { sleep: { seconds: 5 } }
```

The common fix, `initialDelaySeconds: 60` on the liveness probe, is worse. It makes every start wait for the slowest case, and it fails again when the catalogue doubles. A startup probe ends as soon as the app answers.

### What five seconds are worth

Take a small HTTP service with four pods that exits at once on `SIGTERM`. A client sends requests through the Service without a break, while the Deployment is restarted. Measured on a three-node test cluster:

| | Requests | Failed |
| --- | --- | --- |
| No `preStop` | about 10,900 | 97 |
| `preStop` sleep of 5 s | about 16,800 | 0 |

Both runs used `maxUnavailable: 0` and a readiness probe. The failures were refused connections and timeouts, all from pods that were leaving. With a cloud load balancer in front, the news travels more slowly, so 10 seconds or more is usual there. Measure it with your own load balancer.

The timeline of one stop, written by the container itself:

```text
06:00:51 preStop          <- kubectl delete pod
06:00:56 SIGTERM
06:01:00 exit             <- the app needed 4 s to finish
```

### The signal that nobody hears

This container needs its full grace period to stop, on every deploy:

```yaml
command: ["sh", "-c", "while :; do work; sleep 1; done"]
```

It is process 1 in its container, and Linux doesn't apply the default action of `SIGTERM` to process 1. A program without a handler simply ignores it. Go and Java programs bring a handler and stop with 143. Python and Node.js programs don't, and wait for the kill. The same happens when a shell script starts your app as a child: the shell gets the signal and the app never hears it. After the grace period comes `SIGKILL`, and the exit code is 137.

Handle the signal in the app, and start it with `exec`, so that it takes the place of the shell. The Images and Dockerfiles topic shows both.

### A container without a shell

Small images often have no shell, which is good for security and annoying at night:

```text
$ kubectl exec quiet -- sh
... exec: "sh": executable file not found in $PATH
```

An **ephemeral container** joins a running pod, with its own image and tools, and without a restart:

```text
$ kubectl debug quiet --image=busybox:1 --target=quiet -it -- ps
PID   USER     TIME  COMMAND
    1 65535     0:00 /pause
   18 root      0:00 ps
```

`--target` lets you see the processes of that container. The app's files are under `/proc/1/root`. An ephemeral container can't be removed from the pod afterwards, so delete the pod when you are done. If the app crashes too fast to look at, `kubectl debug POD --copy-to=NAME` makes a copy with a different command.

## Pitfalls and interview traps

> [!TRAP]
> **"CrashLoopBackOff is the error."** It is only the waiting time between restarts. The error is in the last state, the exit code and `logs --previous`. Between restarts the column may also show `Error` or `Completed`, so a script that searches for the word misses many.

> [!TRAP]
> **"137 means out of memory."** It means `SIGKILL`. Without `Reason: OOMKilled`, the process was usually too slow to stop, or failed its liveness probe and then ignored `SIGTERM`.

> [!TRAP]
> **A long `preStop` in a short grace period.** With a sleep of 25 and a grace period of 30, the app has 5 seconds between `SIGTERM` and the kill. The API refuses a `sleep` that is longer than the grace period, but it can't check a script in an `exec` hook. Add the sleep and the longest request, then some reserve.

> [!TRAP]
> **Raising `initialDelaySeconds` after each incident.** It's a guess about the slowest start, and data grows. Use a startup probe.

## Interview questions

### Q1. What is a pod, and why doesn't Kubernetes schedule single containers?

A pod is one or more containers that always run on the same node and share an IP address and volumes. It's the unit that is scheduled, scaled and replaced.

The reason for the extra layer is helpers. Some processes must be next to the app: a proxy that encrypts traffic, an agent that ships logs from a shared folder. They need `localhost` and the same files, but they come from other teams and have their own image and version.

Most pods have one app container. I add a second only if it can't work from another node. A database next to an API in one pod is the classic mistake, because then I can't run three APIs without three databases.

### Q2. A pod shows `Running`, but users get errors. How can that be?

`Running` only means that at least one container has started. It doesn't mean that the app works, or that it gets traffic.

I look at the `READY` column first. `0/1` means that the readiness probe fails, so the pod is outside the Service. With all pods like that, users get connection errors or a 503 from the proxy. Then I read the probe's message in the events.

If it is `1/1`, readiness passes but the app fails. Perhaps the probe asks a static page that says nothing about the real path, or there is no probe at all, and then a container counts as ready when it starts.

And I check restarts. A pod that crashes every two minutes is `Running` most of the time.

### Q3. What is the difference between an init container and a sidecar?

An init container does one job and ends before the app starts. They run one after another. I use them for preparation, such as downloading a file into a shared volume.

A sidecar runs next to the app for its whole life. In Kubernetes it is written as an init container with `restartPolicy: Always`. So it starts before the app, and stops after it.

That order matters. The app can use the proxy for its first request and for its last one. And a Job with such a sidecar completes when the main container is done. With the old way, two normal containers, the Job never finished.

The cost is resources: a sidecar with 100 MB in 500 pods is 50 GB of memory.

### Q4. A service needs between 30 and 90 seconds to start. How do you configure its probes?

I give it a startup probe with enough room: every 5 seconds, 36 failures, which is 3 minutes. While it hasn't passed, liveness and readiness don't run. When the app is ready after 30 seconds, it continues at once.

Then liveness can be normal, for example three failures at 10 seconds, on an endpoint that touches nothing else. Readiness is separate and quicker, because leaving the traffic is cheap and reversible.

I don't use a long `initialDelaySeconds`. It delays every start and is wrong again when the start becomes slower.

I would also ask why it takes 90 seconds. A slow start makes autoscaling late, and rollouts and recovery long. Loading data in the background or from a snapshot may be the better fix.

### Q5. A pod is in `CrashLoopBackOff`. How do you find the reason?

The name says only that the container ended several times, and that the kubelet waits before it tries again. The delay grows from 10 seconds to 5 minutes.

I describe the pod and read three things: the last state with its reason, the exit code, and the events. Then I read `kubectl logs --previous`. Without `--previous` I see the fresh container, which hasn't failed yet.

Exit code 1 with a message is usually configuration: a missing variable, a database that refuses the login. 127, or 128 with `StartError`, means that the command doesn't exist. `OOMKilled` is memory. 143 or 137 with a "failed liveness probe" event means that Kubernetes itself killed it. Exit code 0 means that the program finished, and shouldn't be a Deployment.

If it dies too quickly, I start a copy with a shell as its command.

### Q6. A pod is deleted during a deploy. Why can users see errors, and how do you prevent it?

Two things start at the same time. The kubelet begins to stop the container, and the pod's address is removed from the Service. The second has to reach every node and load balancer, so for a moment new requests still arrive. If the app closes its socket immediately on `SIGTERM`, those are refused.

I add a short `preStop` sleep, about 5 seconds inside the cluster and more behind a cloud load balancer. The app keeps serving in that time. Then it gets `SIGTERM`, stops accepting, finishes its open requests and exits. The grace period must cover both parts plus some reserve.

It works only if the app receives the signal, so it must not hide behind a shell.

I prove it with a constant load during a rollout: the number of failed requests should be zero.

### Q7. What do exit codes 1, 137 and 143 tell you?

1 comes from the application: it decided to stop, and the reason should be in its log.

Codes above 128 are signals. 143 is 128 plus 15, `SIGTERM`: something asked the process to stop, and it didn't turn that into a clean 0. During a deploy that is normal. In the middle of the day, I look for a failed liveness probe.

137 is 128 plus 9, `SIGKILL`. Either the kernel killed it because it reached its memory limit, and then Kubernetes shows `OOMKilled`. Or it ignored `SIGTERM` until the grace period ended.

So for 137 I always read the reason next to it. Raising the memory limit doesn't help a process that only needs to handle a signal.

### Q8. What is wrong with this pod specification?

```yaml
spec:
  terminationGracePeriodSeconds: 30
  containers:
    - name: api
      image: registry.example.com/api:9c1e
      command: ["sh", "-c", "/app/migrate && /app/server"]
      livenessProbe:
        httpGet: { path: /health/full, port: 8080 }
      lifecycle:
        preStop: { sleep: { seconds: 30 } }
```

Several things. The sleep uses the whole grace period, so the server is killed with its requests still open.

The server runs behind a shell. Depending on the shell, it never gets `SIGTERM`. `exec /app/server` fixes that.

The liveness probe calls a "full" health page. If that page checks the database, a slow database restarts every pod. The timeout is also only one second. And without a startup probe, a long migration is killed after 30 seconds.

The migration itself runs in every pod at every start, several at the same time. It should be one Job before the rollout.

And there is no readiness probe, so traffic arrives as soon as the container starts.

### Q9. What are the QoS classes, and when do they matter?

They come from requests and limits. If CPU and memory limits equal the requests in every container, the pod is `Guaranteed`. If something is set, it's `Burstable`. If nothing is set, it's `BestEffort`.

They matter when a node runs out of memory. The kubelet and the kernel then choose victims, and the unprotected pods go first. The kubelet looks first at who uses more than requested, then at priority. So a `Burstable` pod that stays under its memory request is fairly safe.

My practice is to set memory requests from measured use for everything, with limits equal to requests for memory on important services. I don't leave production pods in `BestEffort`. For batch work that can start again, it's acceptable.

### Q10. You find twenty failed pods with the reason `Evicted`. What happened?

The kubelet stopped them to protect its node, or because they used more local disk than allowed. The pod objects stay behind as `Failed`, so that somebody can read the reason, and the Deployment has already created replacements.

`kubectl describe` shows which resource it was. The status column may only say `Error`, so I look there. Often it's disk: a container that writes logs or temporary files to its own file system, or an `emptyDir` above its size limit. For memory, I compare use with requests on that node. Usually many pods request far too little, so the scheduler packed too many together.

The fix is honest requests, limits for temporary storage, and logs on standard output with rotation. I delete the old objects afterwards.

If it moves from node to node, I treat it as an incident, because each eviction pushes the load to the next one.

### Q11. The image has no shell. How do you debug the running container?

With an ephemeral container. `kubectl debug POD --image=busybox --target=api -it` adds a container with tools to the running pod. It shares the network, so I can test DNS and ports exactly as the app sees them. With `--target` I also see its processes, and its files through `/proc/1/root`.

The app isn't restarted, which matters if the problem disappears after a restart.

There are limits. It can't be removed until the pod goes. It may be refused by the security policy of the namespace, and it should be: adding a debug container to production is a strong permission. I keep it for few people, and it's in the audit log.

If I need it every week, the app is missing metrics or logs. I fix that instead.

### Q12. At peak traffic, pods fail their readiness probe one after another until none is left. Explain it and fix it.

It's a cascade. All pods are near their limit. One becomes slow and misses the one-second timeout three times, so it leaves the Service. The same traffic now goes to fewer pods, they get slower, and the next one leaves. When the last is out, users get only errors, although every process still works.

Right now I reduce the load: limit traffic at the edge, or switch off an expensive feature. I add pods if the database can take them. If the probe is the problem, I raise its timeout, but that itself starts a rollout, so I'm careful with it at the peak.

Then I change the design. Readiness shouldn't measure load. The app should reject the excess quickly with a 503 or 429 and a queue limit, and answer the probe from a path that isn't in the same queue. I scale earlier, on requests per pod.

> [!SENIOR]
> Say what readiness is for: a condition of this one pod that others don't share. When all pods can fail for the same reason, removing them helps nobody.

### Q13. A worker processes video jobs of up to 20 minutes. How do you deploy it ten times a day without losing work?

A deploy sends `SIGTERM` to every worker, so the first question is what a worker does then. It must stop taking new jobs at once.

For the running job there are two ways. I can let it finish, with a grace period of 25 minutes. That's allowed, but each rollout takes that long, node maintenance waits too, and a node failure still kills the job.

The better way is to make the job safe to stop. The worker saves its progress every minute to object storage, gives the message back to the queue, and exits within 30 seconds. Another worker continues. This also covers crashes and cheap spot machines, which give only a short warning.

The third option is one Kubernetes Job per video. A deploy then only changes new ones, and running ones aren't touched.

> [!SENIOR]
> The grace period only covers planned stops. State it: "I assume the process can disappear at any moment, and graceful shutdown makes the normal case faster." That shows which mechanism you trust.

## Problem solving

### Problem 1: It was listening, and then it was killed

A service restarts every minute. This is all that you have:

```text
$ kubectl logs prices --previous | tail -2
06:08:48 loaded 80000 of 80000 products
06:08:48 listening on 8080
$ kubectl describe pod prices
    Last State:     Terminated
      Reason:       Error
      Exit Code:    137
      Started:      06:08:07
      Finished:     06:09:07
  Normal  Killing  43s  kubelet  Container api failed liveness probe, will be restarted
```

A colleague wants to double the memory limit. Explain each time, and give two fixes.

#### Solution

It's probably not memory: the reason would normally be `OOMKilled`.

- 06:08:07: the start. Loading takes about 40 seconds.
- About 06:08:37: the third liveness probe fails. The kubelet decides to restart the container and sends `SIGTERM`. The decision is final.
- 06:08:48: loading ends, and the service listens. It would be healthy now, but it's too late.
- 06:09:07: 30 seconds of grace are over. The app never reacted to `SIGTERM`, so it gets `SIGKILL`: 128 + 9 = 137.

First fix: a startup probe with room for growth, since the start is slower than liveness allows. Second fix: handle `SIGTERM`. Otherwise every deploy waits 30 seconds for each pod and cuts its open requests.

### Problem 2: Calculate the grace period

An API behind a cloud load balancer has these facts: the load balancer needs up to 15 seconds to stop sending requests, the slowest request takes 20 seconds, closing the database pool takes 2. The default grace period is in place, and there is no `preStop`. What breaks today, and what do you set?

#### Solution

Today, the app gets `SIGTERM` at second 0 and stops accepting, but requests arrive until second 15. Those fail.

Set `preStop` to a sleep of 15 seconds. The last request can arrive at second 15 and runs until 35. Closing the pool brings it to 37. With some reserve, set `terminationGracePeriodSeconds: 45`.

With only the sleep and the default of 30, the slowest requests would be cut at second 30. Changing one number without the other moves the error to another place.

## Recap

- A pod is replaced, not repaired. A container restart keeps the node, the IP address and `emptyDir`. A replacement keeps nothing.
- Order of a start: init containers, sidecars, app, startup probe, readiness, traffic.
- Slow start: use a startup probe, not a long initial delay.
- Liveness restarts, readiness only removes traffic. Keep liveness small, and never let it depend on something shared.
- `CrashLoopBackOff` is a waiting time. The reason is in the last state, the exit code and `logs --previous`.
- 143 is `SIGTERM`, 137 is `SIGKILL`. `OOMKilled` proves a memory problem. Without it, check the memory graph before you rule memory out.
- On deletion, the stop and the removal from traffic run in parallel. A `preStop` sleep covers the gap.
- The grace period includes `preStop`. Sleep plus longest request plus reserve must fit.
- Process 1 must handle `SIGTERM`. A shell in front of the app often hides it.
- Under pressure, the kubelet evicts pods that use more than they request first.
