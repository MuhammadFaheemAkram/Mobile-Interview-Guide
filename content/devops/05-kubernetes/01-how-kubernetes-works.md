---
title: How Kubernetes Works
summary: "What really happens between kubectl apply and a running container: the API server, etcd, the controllers and the kubelet, and where to look when one of them stops."
level: core
tags: [kubernetes, control-plane, etcd, controllers, reconcile]
checked: 2026-12-27
---

## Overview

The deploy job is green. Its last lines look like every other release:

```text
$ kubectl apply -f orders.yaml
deployment.apps/orders created
$ echo $?
0
$ kubectl get pods
No resources found in shop namespace.
```

Nothing is slow and nothing has crashed. There is no failed container to inspect, because no container was ever tried. The file names a service account `orders-svc`, and the real one is called `orders`. Yet `apply` said "created" and returned success.

It told the truth. `kubectl apply` only stores a wish in a database. Other programs read the wish later and try to make it real, and one of them failed after `kubectl` had already finished. This page is about those programs, and how to find the one that is stuck.

**Kubernetes** runs containers on a group of machines. You send it objects that describe what should exist: "three copies of this image". A set of small programs compares that with what does exist, and works on the difference, for ever.

Interviewers use one question to open the subject: "what happens after `kubectl apply`?" A weak answer lists component names. A good one follows the object from hand to hand, and says who writes what. Then come the follow-ups: what if etcd is lost, what if the control plane is down, what if a node dies.

## How it works under the hood

### One database, one door, many workers

A cluster has two kinds of machines. The **control plane** decides, and the **worker nodes** run your containers.

```mermaid
flowchart TD
  U["kubectl, CI, dashboards"] --> A["API server"]
  A <--> E["etcd"]
  C["Controllers"] <--> A
  S["Scheduler"] <--> A
  A <--> K["Kubelet on each node"]
  K --> R["containerd and your containers"]
```

| Part | Its one job |
| --- | --- |
| API server | The only door. Checks every request, reads and writes objects |
| etcd | Stores every object. A small, consistent key-value database |
| Controller manager | One process with dozens of controllers inside |
| Scheduler | Chooses a node for each pod that has none |
| Kubelet | The agent on each node. Starts and checks containers |

The arrows are the important part. The scheduler doesn't call the kubelet, and the controllers don't call the scheduler. **They all talk only to the API server, and only it talks to etcd.** Each reads objects, does its small job, and writes the result back as another object.

So any part can stop and return. The work waits in the database, and nobody has lost a message.

Two more pieces run on most nodes: **kube-proxy**, which makes Service addresses work, and a **network plugin** (CNI), which gives each pod an IP address.

### An object has two halves

Every object has a type (`apiVersion` and `kind`), a name, and usually these two parts:

- `spec`: what you want. You write it.
- `status`: what is true, as last seen. A controller or a kubelet writes it.

Two numbers connect the halves. The API server increases `metadata.generation` each time the `spec` changes. The controller copies the number that it has handled into `status.observedGeneration`. If the second is lower, the status describes your previous version, and a script that reads it too early is fooled. `kubectl rollout status` checks this for you.

### From apply to a running container

1. `kubectl` turns the YAML into an HTTP request.
2. The API server asks: who are you, may you do this, is the object valid, does a policy change or refuse it? Then it writes to etcd and answers. **Here `apply` ends.**
3. The Deployment controller sees a Deployment with no matching **ReplicaSet** (the object that means "N copies of exactly this pod") and creates one.
4. The ReplicaSet controller counts zero pods, wants three, and creates three Pod objects. They are only rows in etcd so far, with no node.
5. The scheduler picks a node for each and writes the name into the pod.
6. The kubelet on that node notices a pod with its own name on it. It asks containerd to pull the image and start the containers, and reports back.

In the opening, step 4 failed: a pod with an unknown service account is refused by the API server. The refusal went to the ReplicaSet controller, not to you. So the error is written on the **ReplicaSet**:

```text
$ kubectl describe replicaset orders-dff54d978 | tail -3
  Type     Reason        Age               From                   Message
  Warning  FailedCreate  2s (x10 over 4s)  replicaset-controller  Error creating:
    pods "orders-dff54d978-" is forbidden: ... serviceaccount "orders-svc" not found
```

That gives a rule for debugging: **walk down the chain, and stop at the first object that exists while its child doesn't.** Deployment yes, ReplicaSet yes, Pod no: read the ReplicaSet. An exceeded namespace quota looks exactly the same.

### The reconcile loop

A **controller** is a loop with three steps: read what is wanted, read what exists, do one thing that makes the difference smaller. Repeat.

Good controllers are **level-triggered**. They act on the current state ("I count two, I want three"), not on the event ("a pod was deleted"). Think of a thermostat: it reads the temperature, and doesn't need to know who opened the window.

This is why the system heals. If the controller was down when the pod died, it missed the event. When it starts again it counts, and sees two. An event-driven script would wait for a message that has already passed.

> [!NOTE]
> **Coming from mobile or backend:** SwiftUI and Compose also take a description and compute the difference. The big change is time. A screen updates once per state change, while a controller never finishes. It also repairs changes that somebody made behind its back.

### Watches: how everybody hears the news

Asking "anything new?" every second from every node would crush the API server. Instead, a client **lists** once and then opens a **watch**: one long HTTP response where the server writes a line for each change.

Every object carries a `resourceVersion`. The client says "I have seen up to this version, send me what follows". If the connection was away too long, the server answers that the version is too old, and the client lists again. A missed event costs one extra list, never a wrong state for ever.

The same number protects writes. If two clients read version 100 and both send an update, the second gets `409 Conflict`. That is **optimistic locking**: no one waits, but nobody overwrites a change they haven't seen.

### What etcd needs

etcd runs as three or five copies that vote. A write counts only when a **majority** has it on disk.

| Copies | Majority | May fail |
| --- | --- | --- |
| 1 | 1 | 0 |
| 3 | 2 | 1 |
| 4 | 3 | 1 |
| 5 | 3 | 2 |

Four copies are no safer than three, only slower. The vote waits for disks, so etcd wants fast SSDs and short network distances: zones of one region, not two continents.

It is also small on purpose. One request may hold about 1.5 MiB, and the default database limit in version 3.7 is 2 GiB, with 8 GiB as the suggested maximum. Kubernetes objects are settings, not a place for your data.

### If the control plane stops

Your containers keep running and Services keep sending traffic, because the nodes already know what to do. The kubelet even restarts a crashed container by itself.

What stops is change. No deploys, no new pod for one that was deleted, no autoscaling, no reaction to a dead node. So an outage of the control plane is a slow danger: nothing breaks at first, and every small failure stays broken.

## In practice

### Watch the pieces work

Open a watch in one terminal, create a Deployment with one replica in another, and then delete its pod:

```text
$ kubectl get pods -w --output-watch-events
EVENT      NAME                      READY   STATUS              AGE
ADDED      orders-5c648c7bf8-b26lb   0/1     Pending             0s
MODIFIED   orders-5c648c7bf8-b26lb   0/1     ContainerCreating   0s
MODIFIED   orders-5c648c7bf8-b26lb   1/1     Running             1s
MODIFIED   orders-5c648c7bf8-b26lb   1/1     Terminating         6s
ADDED      orders-5c648c7bf8-24dw2   0/1     Pending             0s
...
DELETED    orders-5c648c7bf8-b26lb   0/1     Completed           7s
MODIFIED   orders-5c648c7bf8-24dw2   1/1     Running             1s
```

The replacement was added while the old pod was still stopping. The ReplicaSet controller doesn't count pods that are on their way out. And the new pod has a new name: pods are **replaced**, never brought back.

### Write a controller

The whole idea fits in one loop of bash. A ConfigMap named `kitchen` says how many `cook` pods we want:

```bash
#!/usr/bin/env bash
# Keeps as many "cook" pods as the ConfigMap asks for.
set -euo pipefail
first='{.items[0].metadata.name}'

while true; do
  want=$(kubectl get configmap kitchen -o jsonpath='{.data.cooks}')
  have=$(kubectl get pods -l app=cook -o name | wc -l)

  if (( have < want )); then
    echo "have $have, want $want: create one"
    kubectl run "cook-$RANDOM" --image=busybox:1 -l app=cook -- sleep 1d
  elif (( have > want )); then
    echo "have $have, want $want: delete one"
    pod=$(kubectl get pods -l app=cook -o jsonpath="$first")
    kubectl delete pod "$pod" --grace-period=1
  else
    sleep 2
  fi
done
```

Set `cooks` to 3, delete two pods by hand, then set `cooks` to 1. The loop prints:

```text
have 0, want 3: create one
have 1, want 3: create one
have 2, want 3: create one
have 1, want 3: create one
have 2, want 3: create one
have 3, want 1: delete one
have 2, want 1: delete one
```

There is no code for "somebody deleted a pod". Lines four and five come from counting.

What is missing before this could run in production? It should use a watch, not a question every two seconds. It needs a **leader election**, so that two copies don't both create pods. And each pod should carry an **owner reference**, a link to its parent, so that deleting the parent cleans up the children.

Real objects have that link, and it answers "where does this pod come from?":

```bash
kubectl get pod orders-5c648c7bf8-24dw2 \
  -o jsonpath='{.metadata.ownerReferences[0].kind}{"\n"}'   # ReplicaSet
```

### Two writers, one field

Suppose team A owns a limit and team B applies another value with **server-side apply**, where the API server remembers who set each field:

```text
$ kubectl apply --server-side --field-manager=team-b -f limit.yaml
error: Apply failed with 1 conflict: conflict with "team-a": .data.limit
```

Plain `kubectl apply` still works on the client side by default (kubectl 1.37), and gives no such warning: the last one wins. That is why a number that you change with `kubectl scale` at night returns to the old value at the next pipeline run. The file says 3, so 3 it is.

### Namespaces

A **namespace** is a folder for objects. Names must be unique inside it, and permissions, quotas and network rules can apply to it. Pods, Deployments, Services and Secrets live in one. Nodes, StorageClasses, custom types (CRDs) and cluster roles belong to the whole cluster:

```bash
kubectl api-resources --namespaced=false
```

A namespace alone is not a wall. Without extra rules, a pod in `test` can open a connection to a pod in `prod`, and both share the CPU, kernel and disk of the node.

### Managed clusters

On EKS, GKE or AKS, the provider runs the API server and etcd, repairs them and backs them up for its own recovery. EKS and GKE charge $0.10 per cluster hour for that (December 2026), so about $73 a month before any node.

You still own everything around it: when to upgrade, node images, add-ons, permissions, network rules, cost, and your YAML. You also can't log in to etcd or change most control plane flags, and you rarely need to.

## Pitfalls and interview traps

> [!TRAP]
> **"`kubectl apply` succeeded, so it is deployed."** It means that the API server accepted the object. Pods may be missing, pending or crashing. Follow with `kubectl rollout status` and a timeout.

> [!TRAP]
> **"The scheduler starts the containers."** It only writes a node name into the pod. The kubelet on that node starts them, through the container runtime.

> [!TRAP]
> **"If the control plane goes down, the site goes down."** Running pods and traffic continue. What is lost is every change and every repair. Say both halves.

> [!TRAP]
> **Two sources of truth for one field.** A pipeline applies `replicas: 3` while an autoscaler or a colleague sets 10. Each apply throws away seven pods. Leave the field out of the file when something else owns it. Take care when you remove it: with client-side apply, deleting the line sets the number back to 1 once.

> [!TRAP]
> **"Namespaces isolate teams."** They separate names, permissions and quotas. They don't separate the network, the kernel or cluster-wide objects by themselves.

## Interview questions

### Q1. What are the parts of a Kubernetes control plane, and what does each one do?

There are four. The API server is the only door: it checks who you are and what you may do, validates objects, and stores them. etcd is the database behind it. The controller manager runs many loops, one per kind of object, which compare what is wanted with what exists. The scheduler chooses a node for each pod that doesn't have one.

In a cloud there is a fifth, the cloud controller manager, which creates load balancers and removes nodes whose machine is gone.

The design point is that the workers never call each other. All of them read and write through the API server. So each can restart, or run as several copies with one leader, and no work is lost.

### Q2. You run `kubectl apply` with a new Deployment. What happens until a container runs?

kubectl sends the object to the API server. It authenticates me, checks my permissions, runs admission rules, validates, and writes to etcd. At this point kubectl is finished.

The Deployment controller watches Deployments and creates a ReplicaSet. The ReplicaSet controller creates the pods, still without a node. The scheduler filters and scores nodes, and writes a node name into each pod. The kubelet on that node sees it, pulls the image and starts the containers through containerd. It reports the status. When the pod is ready, its address is added to the Service.

Each step is a place where it can stop. No pods at all means that I read the ReplicaSet. A pending pod usually points to the scheduler, and a pod that is stuck creating points to the kubelet.

### Q3. What is a reconcile loop, and why is it level-triggered?

It is a loop that reads the wanted state, reads the real state, and takes a step to close the gap. Then it does it again.

Level-triggered means that it acts on what is true now, not on the message about a change. If I want three pods and count two, I create one. I don't care why one is missing.

The gain is that lost, repeated or late events do no harm. A controller can be down for an hour and still do the right thing at the next start. It also makes each step safe to repeat, which every controller needs, since it may crash halfway.

The price is that the answer isn't immediate. The API says "accepted", and I have to check the result separately.

### Q4. What does declarative mean in practice? Why not run commands?

With commands I say how: start a container here, add it to the load balancer. If step three fails, I need to know which steps already ran.

Declarative means that I describe the result and the system works out the steps. Applying the same file twice changes nothing the second time. The file is in Git, so I can review it, compare it with the cluster, and go back.

There are two costs. The result comes later, so I must wait and check. And a manual change to anything that the file sets disappears at the next apply, because the file is the truth. In an incident I may still scale by hand, but I put the same change in the file directly afterwards.

### Q5. What is etcd, and how can it hurt you?

It is the key-value store that holds all cluster state. Three or five copies vote on each write, and a write needs a majority on disk. With three, one may fail. With an even number I pay for one more machine and gain nothing.

It hurts in three ways. Slow disks make every write slow, and in bad cases the leader changes again and again. Too much data fills the quota, and then it refuses writes: usual causes are huge numbers of events, or an operator that stores big objects. And losing the majority stops all changes.

If I run it myself, I take regular snapshots, keep them outside the cluster and practise the restore. It also contains every Secret, so I limit access and encrypt them. On a managed cluster the provider does this, and I back up my objects through the API or keep them in Git.

### Q6. The control plane is unreachable for ten minutes. What do your users notice?

Probably nothing. The containers run on the nodes, and the Service rules are already in the kernel there. The kubelet also restarts a crashed container without help.

What I lose is change. No deploy, no replacement for a pod on a dead node, no autoscaling, no new cron jobs. A readiness change also can't reach the Service, so a broken pod may keep getting traffic.

So the first thing I do is to freeze deploys, and to avoid anything that removes capacity, such as restarting nodes. Then I look at the API server's health and at etcd, or at the provider's status page.

I would also check which of our own programs call the Kubernetes API at request time. Those do fail at once, and it's usually a surprise.

### Q7. A deploy pipeline is green, but the new version isn't running. What is wrong with this step?

```yaml
- name: Deploy
  run: kubectl apply -f k8s/
```

It checks only that the API server accepted the files. Everything that matters comes later: creating pods, pulling the image, passing the readiness probe.

I add `kubectl rollout status deployment/orders --timeout=180s` after it. It returns an error if the new pods aren't available in time, so the job turns red. On failure the pipeline prints the pods and recent events, and either undoes the rollout or stops for a person.

For the release that already failed, I start at the Deployment and go down. If there is a new ReplicaSet but no new pods, its events hold the reason: a missing service account, a quota or a policy. If there are pods, I describe one of them.

> [!SENIOR]
> Add a check from outside as well. A rollout can be complete while the Service selects the wrong pods. One request to the public address, that compares the version it returns, closes the gap.

### Q8. What is wrong with this home-made controller?

```bash
have=$(kubectl get pods -l app=cook -o name | wc -l)
if (( have > want )); then
  pod=$(kubectl get pods -l app=cook -o name | sed -n 1p)
  kubectl delete "$pod" --wait=false
fi
```

It runs in a tight loop, and it counts pods that are already stopping. A deleted pod stays visible for up to its grace period, 30 seconds by default. So the loop counts three again, picks the same first pod again, and deletes it dozens of times. With a random choice it would be worse: it would delete healthy pods and end far below the target.

The fix is to ignore every pod that has a `deletionTimestamp`, in the count and in the choice. The real ReplicaSet controller does that.

The general lesson is that a controller sees state that is slightly old, and its own actions take time. It has to recognise work that it has already started, or it will do it twice.

### Q9. What is a namespace, and what does it not give you?

It is a scope for names inside one cluster. Two teams can both have a Service called `api`. I can attach permissions, a resource quota, default limits and network policies to it, and deleting it deletes what is inside.

It doesn't isolate by itself. Pods in different namespaces can reach each other until a network policy says no. They share nodes, so one team can starve another without quotas and requests. And nodes, custom resource definitions and cluster roles are global, so two teams can't install different versions of one CRD.

I use namespaces per team or per application. For production against test, or for customers who don't trust each other, I prefer separate clusters or at least separate nodes.

### Q10. A script fails with `409 Conflict: the object has been modified`. What does it mean, and what do you do?

Two writers read the same version of an object, and the other one saved first. Kubernetes refused my write, because it was based on old data. Without that check I would have removed the other change without noticing.

The right reaction is to read the object again, apply my change to the fresh copy, and retry a few times. Even better, I don't send the whole object. A patch, or server-side apply, sends only the fields I care about, so unrelated changes don't collide.

What I don't do is force the write. And if it happens all the time, two systems probably fight over the same field, for example an autoscaler and a pipeline. Then I decide on one owner.

### Q11. A worker node loses power. Describe the next ten minutes.

Each kubelet renews a small lease object about every 10 seconds. When that stops, the node controller waits 50 seconds by default, then marks the node `NotReady`. Its pods are marked not ready too, so Services stop sending them traffic.

The node gets a taint, and pods tolerate it for 300 seconds by default. After that they are marked for deletion, and the ReplicaSet creates new ones on other nodes. So the full replacement takes about six minutes, plus start time.

In a cloud it can be faster. If the provider says that the machine no longer exists, the cloud controller removes the node at once.

So the service must survive on the remaining copies. I run at least two or three, spread over nodes and zones, with spare capacity. I can shorten the 300 seconds, but too short means that a small network problem moves everything.

> [!SENIOR]
> A StatefulSet is different. Kubernetes can't know if the old pod is dead or only cut off, so it doesn't start a second one with the same name. The pod stays in `Terminating` until the node returns or is removed. Mention that before the interviewer does.

### Q12. The API server of a large cluster became slow after a team installed a new tool. How do you investigate?

First I measure where the time goes. The API server exports request duration by verb and resource, and etcd exports how long its disk writes take. If etcd is slow, everything is slow. If only `LIST pods` is slow and frequent, I suspect a client.

To find the client I use the audit log, because it has the user and the user agent of every request. A typical finding is an agent on each node that lists all pods in the cluster, so 500 nodes ask for 20,000 pods each.

To protect the rest today, I scale the tool down. If it must stay, I use API Priority and Fairness, which puts its requests in a separate, limited queue.

Then the real fix: use a watch, filter by node name, and check object counts. I would also add a rule for new tools: they are tried on a small cluster first, with their API requests on a graph.

## Problem solving

### Problem 1: Where did it stop?

For each symptom, name the component or controller that you suspect first, and the object that you would describe.

1. The Deployment exists, and no ReplicaSet exists. New CronJobs also do nothing.
2. The ReplicaSet wants 5, and 3 pods exist. No pod is failing.
3. Five pods exist. Two are `Pending`, and their node field is empty.
4. A pod has a node, and is `ContainerCreating` for ten minutes.
5. All pods are `Running` and ready, and the Service has no addresses.

#### Solution

1. The controller manager. Nothing that depends on it moves. Look at its pod in `kube-system`, and at its lease there: is it being renewed? On a managed cluster, open a ticket.
2. The API server refuses the last two pods. Describe the **ReplicaSet**. The most common reason is a `ResourceQuota` on the namespace.
3. The scheduler finds no node that fits. Describe one **pending pod**: the event says how many nodes failed for which reason.
4. The kubelet, the network plugin or the storage. Describe the **pod**, then read the kubelet's log on that node. Typical: a Secret that doesn't exist, or a volume that can't be attached.
5. Everything did its job, so the wish is wrong. Compare the **Service's** selector with the pod labels.

### Problem 2: Pull one bad pod out of the group

One of three `orders` pods answers wrongly. You want to keep it for investigation, but it must not get traffic, and there should still be three good ones. Use only what you know about controllers and labels.

#### Solution

The ReplicaSet and the Service both find their pods by label. Remove the label, and the pod leaves both:

```text
$ kubectl label pod orders-5c648c7bf8-24dw2 app-
pod/orders-5c648c7bf8-24dw2 unlabeled
$ kubectl get pods --show-labels
orders-5c648c7bf8-24dw2   1/1   Running   11s   pod-template-hash=5c648c7bf8
orders-5c648c7bf8-nj448   1/1   Running   6s    app=orders,pod-template-hash=...
orders-5c648c7bf8-w2cmn   1/1   Running   6s    app=orders,pod-template-hash=...
orders-5c648c7bf8-wbdsf   1/1   Running   3s    app=orders,pod-template-hash=...
```

The controller counted two and created a third. The old pod lost its owner reference, so nobody manages it now, and deleting the Deployment won't remove it. Write down that you must delete it yourself.

One warning: if it is a queue worker, it still reads messages. The label only controls Service traffic.

## Recap

- `kubectl apply` stores a wish. "Created" says nothing about running containers, so follow it with `kubectl rollout status`.
- The API server is the only door, and etcd is the only memory. All other parts read and write objects through that door.
- Deployment, ReplicaSet, Pod, node name, containers: each step is done by a different program.
- To debug, walk down that chain. Read the events of the last object that exists.
- Controllers compare wanted and real state in a loop. They act on what is true now, so missed events do no harm.
- Watches carry the changes, and `resourceVersion` protects against overwriting somebody else's write.
- etcd needs a majority: three copies survive one failure, five survive two.
- Without a control plane, pods and traffic continue, and repair and change stop.
- After a node dies, expect about six minutes with default settings before its pods are replaced.
- Give each field one owner. A pipeline and an autoscaler must not both set `replicas`.
