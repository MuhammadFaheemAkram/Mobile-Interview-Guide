---
title: Debugging Kubernetes
summary: "One method for any broken pod: find the stage where it stopped, ask the component that owns that stage, and know what Pending, CrashLoopBackOff, OOMKilled, no endpoints and NotReady really mean."
level: core
tags: [kubernetes, debugging, troubleshooting, kubectl, incidents]
checked: 2026-12-27
---

## Overview

The interviewer shares a terminal. "This report job doesn't work. Find out why." The candidate starts with the command that everybody starts with, and then tries it twice more:

```text
$ kubectl logs report
$ kubectl logs report
$ kubectl logs report
$ kubectl get pod report
NAME     READY   STATUS    RESTARTS   AGE
report   0/1     Pending   0          3s
```

No output and no error either. The answer is in the word `Pending`: no node has been found for this pod, so no container ever started. There's nobody who could write a log.

Most time in Kubernetes debugging is lost like this: a good command, used at the wrong stage.

A pod goes through a fixed series of steps, and a different component is responsible for each. The status tells you which step it reached. So the method is short: **find the step, then ask the component that owns it.**

This page gives you that map, then each common failure with real output. Interviewers love this subject, because nobody can fake it: they want to see an order in your steps, and hear what you expect before you press Enter.

## How it works under the hood

### Five stages, five places to look

```mermaid
flowchart TD
  A["1. Scheduled to a node"] --> B["2. Image pulled, volumes mounted"]
  B --> C["3. Container runs"]
  C --> D["4. Ready"]
  D --> E["5. Gets traffic"]
```

| What you see | Stuck in stage | Ask first |
| --- | --- | --- |
| Deployment `0/1`, no pod at all | Before 1 | Events of the ReplicaSet |
| `Pending` | 1 | Events of the pod |
| `ContainerCreating`, `ImagePullBackOff`, `CreateContainerConfigError` | 2 | Events of the pod |
| `CrashLoopBackOff`, `Error`, `OOMKilled` | 3 | Logs of the previous run |
| `Running` but `0/1` | 4 | Events: probe failures |
| `1/1`, but users get errors | 5 | The Service's endpoints |

**Logs help only in stages 3 to 5.** Before that, everything is in the events.

### Events are the cluster's diary

An **event** is a small note that a component writes about an object: the scheduler, the kubelet, a controller. `kubectl describe` shows them at the end. This shows all warnings of a namespace, in order:

```bash
kubectl get events --field-selector type=Warning --sort-by=.lastTimestamp
```

Two limits. Events are deleted after **one hour** by default, so for last night's problem you need them exported to your log system. And repeated ones are counted: `x4 over 100s` is one line for four events.

### What a restart destroys

When a container crashes, the kubelet starts a **new** container in the same pod. The new one has an empty log. That's why the log of a crashing pod often looks perfectly healthy: you're reading the fresh start.

The old log is one flag away: `--previous`. Only the last run is kept, and it's lost with the pod. So look before you delete anything.

### Read the exit code

| Code | Meaning |
| --- | --- |
| 0 | The process ended by itself, without error. A server shouldn't do that |
| 1, 2 | The application gave up. Its log says why |
| 126, 127, 128 | The command can't be run, or wasn't found |
| 137 | Killed by signal 9: out of memory, or too slow to stop |
| 139 | Memory error in native code |
| 143 | Ended by signal 15, a normal stop request |

Above 128, subtract 128 and you have the signal number.

### Ask what changed

Before you look at single pods, spend 30 seconds on the size of the problem. One pod, one node, one service, or everything?

- All failing pods on **one node**: it's the node.
- All pods of **one version**: it's the release. Roll back first, then investigate.
- Several services at the same minute: something shared, such as DNS, the network, a certificate, a database.

In an incident, getting back to a good state comes before understanding. Save the evidence (logs, `describe` output), roll back, then think.

## In practice

### Pending: no node fits

The event is a complete calculation, one reason per group of nodes:

```text
$ kubectl events --for pod/report
Warning  FailedScheduling  0/3 nodes are available:
1 node(s) had untolerated taint(s),
2 Insufficient cpu.
```

Three nodes, three answers. The control plane node has a taint, so normal pods stay away. The other two don't have enough CPU **left to promise**. That's about requests, not about use: the nodes may be almost idle. This pod asked for 6 CPUs on machines with 4.

Other texts you'll meet:

- `didn't match Pod's node affinity/selector`: the pod wants a label that no node has.
- `persistentvolumeclaim "data" not found`: a typo, or the claim is in another namespace.
- `volume node affinity conflict`: the disk is in one zone, and the free node in another.

If the requests are honest, you need a bigger or another node. Check whether the node autoscaler tried and failed, often because of a quota in the cloud account.

### The pod exists nowhere

If a Deployment shows `0/1` and `kubectl get pods` is empty, the ReplicaSet was refused. Its events have the reason: a quota, a security level, an admission rule or a missing ServiceAccount.

```bash
kubectl describe rs -l app=web | tail -5
```

### ImagePullBackOff

```text
Failed to pull image "localhost:5055/shop:2.4.1": rpc error:
code = NotFound ... localhost:5055/shop:2.4.1: not found
```

Only the end of this long line matters:

- `not found`: wrong name or tag, or the pipeline didn't push it. Or it exists only for another processor type.
- `401` or `403`, "pull access denied": no permission. The pull secret is missing in **this** namespace, or the node's role is wrong. Docker Hub gives the same answer for a typo in the repository name.
- `429`, "too many requests": the registry's limit.
- `i/o timeout`: no way to the registry, for example from a private subnet.

`ErrImagePull` is the failed attempt. `ImagePullBackOff` is the waiting time before the next one. They're the same problem.

### CreateContainerConfigError and ContainerCreating

```text
Error: configmap "shop-setings" not found
MountVolume.SetUp failed for volume "c" : secret "tls-cert" not found
```

A missing ConfigMap or Secret in an environment variable gives the first. As a file in a volume it gives the second, and the pod stays in `ContainerCreating`. Both heal alone as soon as the object exists. A disk that is still attached to another node also ends in `ContainerCreating`, with a `Multi-Attach` or `FailedAttachVolume` event.

### CrashLoopBackOff

This isn't an error of its own. It means: "it crashed, I restarted it, it crashed again, now I'm waiting." The wait grows from 10 seconds to 5 minutes. In between, the same pod may show `Error`, `Completed` or even `Running`, so look at the RESTARTS column.

```text
$ kubectl logs api
starting orders-api 3.2.0

$ kubectl logs api --previous
starting orders-api 3.2.0
fatal: DATABASE_URL is empty
```

The first command shows the new container, three seconds before its death. The second one shows the answer.

If the log is empty, the program didn't start at all. Then `describe` has it:

```text
exec: "/app/server": stat /app/server: no such file or directory
```

For a container that dies too fast to look inside, make a copy of the pod with another command:

```bash
kubectl debug api -it --copy-to=api-debug --container=main -- sh
```

The copy has the same settings and volumes. Delete it afterwards.

### The restart with a clean exit

This pod restarts again and again, and its last state says that everything was fine:

```text
$ kubectl logs slow --previous
loading model
got SIGTERM
```

```json
{ "exitCode": 0, "reason": "Completed" }
```

The app didn't crash. It was told to stop, and it obeyed politely. The events name the one who asked:

```text
Unhealthy  Liveness probe failed: ls: /tmp/ready: No such file ...
Killing    Container main failed liveness probe, will be restarted
```

It needs 25 seconds to load, and the liveness probe loses patience after 10. The fix is a startup probe, not a longer delay on the liveness probe.

### OOMKilled

```text
    Last State:     Terminated
      Reason:       OOMKilled
      Exit Code:    137
```

The container used more memory than its limit, and the kernel killed a process. The log ends in the middle of normal work, because nobody warned the program.

Sometimes the reason is only `Error` with code 137. The same pod can show both, at different restarts. If you see 137 without `OOMKilled`, compare the memory graph with the limit, and look at the kernel log of the node before you search elsewhere.

Then decide: is it a leak (memory grows for hours, then falls), a peak (one big request), or a limit that was never measured? Raising the limit fixes the third, delays the first and hides the second.

### Running, but not ready

```text
$ kubectl get pods
shop-d84b85776-g2dcv   0/1     Running   0     119s

$ kubectl get events --field-selector reason=Unhealthy
Readiness probe failed: HTTP probe failed with statuscode: 404
```

The process works, and the probe asks for the wrong path. Read the failure text closely: `404` is a wrong path, `connection refused` a wrong port or an app that isn't listening yet, `context deadline exceeded` a slow answer. A `503` means that your own code says "not now".

### Healthy pods, broken Service

All pods are `1/1`, and the Service still doesn't answer. Follow the chain: Service, endpoints, pod port.

```text
$ kubectl get endpointslices -l kubernetes.io/service-name=shop
NAME         ADDRESSTYPE   PORTS     ENDPOINTS   AGE
shop-xbxr7   IPv4          <unset>   <unset>     21s
```

No endpoints: the Service's `selector` matches no pod. Compare it with the real labels:

```bash
kubectl get svc shop -o jsonpath='{.spec.selector}'
kubectl get pods --show-labels
```

If there are addresses, look at the port. Here `targetPort` is 8080, and nginx listens on 80:

```text
NAME         ADDRESSTYPE   PORTS   ENDPOINTS                 AGE
shop-xbxr7   IPv4          8080    10.244.1.75,10.244.2.59   19s
```

A trap in this output: the list also contains pods that are **not ready**, and they get no traffic. The condition is only in the full object. `kubectl describe svc` shows ready ones only:

```text
$ kubectl get endpointslices -l kubernetes.io/service-name=shop -o json \
    | jq -c '.items[].endpoints[] | {ip:.addresses[0], ready:.conditions.ready}'
{"ip":"10.244.2.57","ready":false}
{"ip":"10.244.1.73","ready":false}
```

### Refused, timed out or unknown name

Test from inside the cluster, with a small pod:

```bash
kubectl run toolbox --image=busybox:1 --restart=Never -- sleep 3600
kubectl exec toolbox -- wget -qO- -T 3 http://shop
```

| Message | Meaning | Look at |
| --- | --- | --- |
| `bad address 'shop'` | The name isn't known | Spelling, namespace, DNS |
| `Connection refused` | Somebody answered "nobody here" | No ready endpoints, or the wrong port |
| `download timed out` | Packets disappear | NetworkPolicy, firewall, dead address |
| `404`, `503` | The network works | The application or the proxy |

The most common "DNS problem" is a missing namespace. From another namespace, `http://api` fails and `http://api.payments` works.

If **no** name works, even `kubernetes.default`, look at the CoreDNS pods and at egress policies in your own namespace.

### Terminating for ever

An object that should be deleted waits for its **finalizers**: names of controllers that want to clean up first. If the controller is gone, nobody removes the name. A namespace tells you what holds it:

```text
$ kubectl get ns team-a -o json | jq -r '.status.conditions[]
    | select(.status=="True") | .message'
Some resources are remaining: previews.example.com has 1 resource
instances
Some content in the namespace has finalizers remaining:
example.com/cleanup in 1 resource instances
```

First ask what the finalizer protects: a cloud load balancer, a disk, a DNS record. Bring the controller back if you can. Removing the finalizer by hand works at once, and leaves the outside thing behind, with its cost:

```bash
kubectl patch preview login-fix -n team-a --type merge \
  -p '{"metadata":{"finalizers":null}}'
```

A **pod** in this state usually sits on a node that no longer answers.

### Node NotReady

Each kubelet reports to the API server every few seconds. After 50 seconds of silence the node becomes `NotReady`, with the text "Kubelet stopped posting node status". The pods there stop getting traffic. After **five more minutes** they're deleted and created elsewhere.

Here "NotReady" says that the kubelet is silent, not that the machine is dead. Its containers may still run and still write to your database.

The kubelet can also report a problem itself, for example a container runtime or a network plugin that doesn't work. `kubectl describe node` shows the difference: the `Ready` condition is `Unknown` for a silent node, and `False` with a reason for one that complains.

```bash
kubectl describe node NODE              # conditions, pressure, events
kubectl debug node/NODE -it --image=busybox:1 --profile=sysadmin
chroot /host journalctl -u kubelet -n 50
```

The second command starts a pod on the node with the node's disk under `/host`. It works only while the kubelet does. Otherwise use the cloud's console access. Usual causes: disk full, memory exhausted by pods without limits, the container runtime hanging, a network change.

On a cloud node, don't spend an hour on it. Save the logs and replace the node. If it happens again, investigate the pattern.

### Look inside a container without a shell

Good images have no shell and no `curl`. Attach a temporary container that shares the target's process view and network:

```bash
kubectl debug -it POD --image=busybox:1 --target=web --profile=general -- sh
```

Inside, `ps` shows the app's processes, `wget localhost:80` asks it directly, and `/proc/1/root/` is its file system.

## Pitfalls and interview traps

> [!TRAP]
> **`kubectl logs` as the first command, always.** For Pending, image and configuration problems there is no log. Look at the status, then at the events.

> [!TRAP]
> **Reading the log of the new container.** After a crash, the fresh log looks healthy. Use `--previous`, and with more than one container name it with `-c`.

> [!TRAP]
> **"Exit code 0, so the app is fine."** A server that ends with 0 was asked to stop or ran out of work. Look for a failed liveness probe in the events, or for a main process that starts another one in the background and ends.

> [!TRAP]
> **Deleting the pod to see if it helps.** It often does, and takes the last log, the events and the memory state with it. Copy them first. If there are several copies, take one out of the traffic by changing its label, and keep it for study.

> [!TRAP]
> **Endpoints with addresses means ready.** `kubectl get endpointslices` also lists pods that aren't ready. Check the `ready` condition or `kubectl describe svc`.

## Interview questions

### Q1. A pod doesn't work. What are your first steps?

I look at `kubectl get pods -o wide`: status, ready count, restarts, age and node. That tells me how far the pod came, and whether the problem is on one node.

If it's Pending or can't create its container, I read the events with `describe`, because no container has run yet. If it restarts, I read the log of the previous run and the exit code. If it runs but isn't ready, I look for probe failures. If it's ready and users still see errors, I check the Service, its endpoints and the port.

At the same time I ask what changed. If it started with a release, I roll back first and continue on the evidence I saved.

I say my expectation before each command. That keeps me from trying things at random.

### Q2. What does CrashLoopBackOff mean?

The container starts, ends, and is started again, several times. Between the attempts the kubelet waits longer each time, from 10 seconds up to 5 minutes. The word describes this waiting, not the cause.

For the cause I use `kubectl logs --previous` and the last exit code. Code 1 is the application itself, usually with a message: a missing setting, a database that isn't reachable. 137 points to memory. An empty log and 127 or 128 point to a wrong command.

One case confuses people: the app exits with 0, or gets a SIGTERM. Then a liveness probe is killing it, or the main process simply ends.

If I need to look inside, I copy the pod with `kubectl debug --copy-to` and start a shell in place of the program.

### Q3. A pod has been Pending for ten minutes, although the nodes use only 20% CPU. Why?

The scheduler counts requests, not use. If the pods on a node have reserved all of its CPU, nothing more fits, even when the machine is idle.

The event says it exactly, for example "2 Insufficient cpu". `kubectl describe node` shows the sum of the requests in percent.

But CPU isn't the only reason. The same event may name a taint, a node label that doesn't exist, a rule that keeps copies apart, or a volume in another zone.

If it's really the requests, I compare this pod's request with its normal use. Often it's far too high. If it's honest, we need another node, and I ask why the node autoscaler didn't bring one: a maximum size, a cloud quota, or no instance type that is big enough for this pod.

### Q4. All pods are Running and 1/1. Users get "connection refused" from the Service. What do you check?

"Refused" means that something answered, so the network path exists. I follow the chain from the Service.

First the endpoints. If there are none, the selector of the Service doesn't match the labels of the pods. That happens after somebody renames a label in only one of the two files.

If there are addresses, I compare `targetPort` with the port on which the process really listens. `containerPort` in the manifest is only information, it opens nothing.

Then I call one pod directly by its IP. If that's refused too, the process listens on 127.0.0.1 only, or on another port. If it works, the mistake is in the Service.

I do this from a small pod in the same namespace, because my laptop takes another way.

### Q5. What is wrong here? The new version never gets traffic.

```yaml
kind: Service
spec:
  selector: { app: orders, version: v1 }
  ports: [{ port: 80, targetPort: http }]
---
kind: Deployment
spec:
  template:
    metadata: { labels: { app: orders, version: v2 } }
    spec:
      containers:
        - name: api
          image: registry.example.com/orders:v2
          ports: [{ containerPort: 8080 }]
```

There are two mistakes. The selector asks for `version: v1`, and the new pods have `v2`. Every label in the selector must match, so there are no endpoints. If this isn't a planned blue-green switch, I remove the version from the selector.

After that fix it still fails. `targetPort: http` is a port **name**, and the container's port has no name. The endpoint has no port to send traffic to. I add `name: http` to the container port.

Neither mistake gives an error on `apply`. I would find both with `kubectl get endpointslices`, and I'd have the pipeline make one real request through the Service after each deploy.

### Q6. How do you debug a container that has no shell?

With an ephemeral container: `kubectl debug` adds a temporary container with my tools to the running pod. With `--target` it sees the processes of the app, and it always shares the pod's network. So I can call `localhost`, look at open connections, and read the app's files through `/proc/1/root`.

The app isn't restarted, which matters if the problem appears only after days.

If the container crashes at once, that doesn't help. Then I use `--copy-to` to make a copy of the pod with another command.

Both need rights that not everybody should have in production. A debug container can read what the app reads, secrets included. I give this right for a limited time, and it's in the audit log.

### Q7. A container was killed with exit code 137, but the reason isn't OOMKilled. What are the possibilities?

137 is 128 plus 9, so the process got a SIGKILL. Someone sent it, and there are three candidates.

The kernel, because of memory. Sometimes the runtime misses that event, or the kernel killed a child process and not the main one. I check the memory graph against the limit and the kernel log on the node.

The kubelet, after a stop request that took too long. In a deploy or after a failed liveness probe, it sends SIGTERM, waits for the grace period, 30 seconds by default, and then kills. The events show "Killing". Then I look at why the app doesn't stop: often a shell as process 1 that doesn't pass on the signal.

Or the node was short of memory as a whole. Then other pods on it died at the same time.

### Q8. A namespace has been Terminating for two days. What do you do?

I read the conditions in its status. They name the resources that remain and the finalizers that hold them.

A finalizer is a promise: a controller wants to clean up something before the object disappears. If it's stuck, the controller has been removed, has lost its rights, or fails to delete the outside thing. The classic cause is deleting an operator together with its namespace: the operator dies first, and its objects wait for it for ever.

The clean way is to install the controller again and let it finish. If that isn't possible, I look at what it would have cleaned, delete this by hand in the cloud, and then remove the finalizer from the object.

I don't remove the finalizer of the namespace itself. That only hides the leftovers.

### Q9. A node becomes NotReady. What happens to its pods, and when?

The kubelet's reports stop. After 50 seconds without one, the control plane marks the node as not ready. Its pods are taken out of the Services, so new traffic goes elsewhere.

The pods stay for five more minutes, because each pod tolerates an unreachable node for 300 seconds by default. Then they're deleted, and a Deployment creates new ones on other nodes. So without extra copies, recovery takes about six minutes plus the start time. For a stateless service I can shorten the toleration.

A StatefulSet is careful: it doesn't start a second `db-0` while the old one may still be running. That pod stays in Terminating until the node returns, its Node object is deleted, or an admin marks it with the `out-of-service` taint. This is right, because two copies with one disk destroy data.

The node itself may still be running its containers. Only the report is missing.

### Q10. At 3 am, five services report errors at the same minute. No deploys tonight. How do you proceed?

Five services at the same time means a shared cause, so I don't read their logs one by one.

I check the shared parts in a fixed order. Nodes: is one NotReady, or is a whole zone missing? Then DNS, with one lookup from a test pod. The gateway and its certificate. The database and the cache. The cloud's status page. Then changes without a deploy: a certificate that expired at midnight, a rotated secret, a cron job, automatic node updates, a policy.

`kubectl get events -A` sorted by time often shows the first domino.

Meanwhile I tell people what we know and when the next update comes, and I ask a second person to join after 15 minutes without a lead.

> [!SENIOR]
> Say what you do about the next time. If the cause was a certificate or a full disk, the result of this night is an alert days before, not a better runbook for the same surprise.

### Q11. Your team spends hours each week on the same Kubernetes problems. How do you reduce that?

I would first count. For a month, each problem gets one line: symptom, cause, time spent. Usually a few causes make up most of it: missing requests, wrong probes, missing settings, image tags.

Then I move each one to the left. A wrong Service selector is found by a smoke test in the pipeline. A missing limit or probe is refused by an admission rule with a helpful text. A missing Secret is found by a check before the deploy. Shared templates have good defaults.

For the rest, developers must be able to help themselves: events kept for two weeks in the log system, a dashboard with restarts and the last exit reason per service, and one page with the stages of a pod.

I'd measure it with the number of questions in the platform channel and the time until a broken deploy is noticed.

## Problem solving

### Problem 1: The deploy that is stuck and harmless

You run `kubectl rollout status deploy shop` and get:

```text
Waiting for deployment "shop" rollout to finish: 1 out of 2 new
replicas have been updated...
error: deployment "shop" exceeded its progress deadline

$ kubectl get pods -l app=shop
shop-796f68d8b9-m7fxk   0/1   ImagePullBackOff   0   16s
shop-7fddcc9cd6-4nv6c   1/1   Running            0   101s
shop-7fddcc9cd6-h8t6n   1/1   Running            0   102s
```

Are users affected? What do you do now, and what do you change?

#### Solution

Users are fine. The two old pods serve, and the rolling update waits for the new one before it removes them. The danger is elsewhere: the Deployment now describes a broken version. If an old pod dies or its node is drained, it's replaced from the **old** ReplicaSet, so that's still safe. But if somebody scales up, or changes a setting, the broken image is used again.

Now:

1. `kubectl describe pod shop-796f68d8b9-m7fxk`: the end of the message says `not found`. The tag was never pushed.
2. `kubectl rollout undo deploy shop`, or a revert in Git if a GitOps tool owns it. Otherwise the tool puts the broken version back.
3. Look at the pipeline: why did the deploy run without the image?

Later: the pipeline deploys the digest that the build step returned, so a missing image can't be deployed. It also waits with `rollout status` and fails loudly. Kubernetes marks a rollout as failed after 10 minutes by default, but it never goes back by itself.

### Problem 2: Only every third request fails

A Service has three pods, all `1/1`. About a third of the requests end in "connection refused". What are your steps?

#### Solution

A third with three pods: one of them is bad, or one of the addresses isn't what you think.

1. List the endpoints with IP, name and ready state: `kubectl get endpointslices -l kubernetes.io/service-name=shop -o json`.
2. Compare the owners. A selector such as `app: shop` may also match a pod of **another** Deployment, for example a worker with the same label, which listens on no port. If it has no readiness probe, it counts as ready as soon as it runs. This is the most likely answer.
3. Call each pod directly by IP from a toolbox pod. The bad one shows itself.
4. If all three belong to the right Deployment, look at the bad one: is its process listening on another port because of a setting? Is it on another node, and does every pod on that node have the problem?

The fix for the likely case: give the worker its own label, and use two labels in the selector, such as name and component. Then add readiness probes, because a pod without one is always "ready".

## Recap

- Find the stage first: scheduled, image and volumes, running, ready, traffic. Each has its own place to look.
- Logs exist only after a container has started. Before that, read the events. They're kept for one hour.
- After a crash, use `kubectl logs --previous` and the exit code. Above 128, subtract 128 to get the signal.
- Pending is about requests and rules, not about real use.
- A restart with exit code 0 usually means a failed liveness probe.
- Service problems: selector, endpoints that are ready, `targetPort`. Refused, timed out and unknown name are three different problems.
- Terminating for ever is a finalizer without its controller. Find out what it protects before you remove it.
- NotReady after 50 seconds of silence, pods move after five more minutes, StatefulSet pods wait.
- In an incident: scope, last change, save evidence, roll back, then find the cause.
