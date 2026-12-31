---
title: Running Clusters
summary: "The work that starts after the cluster exists: three upgrades a year, nodes that must be emptied, sharing between teams, backups that restore, cost, and which add-ons are worth their upkeep."
level: senior
tags: [kubernetes, upgrades, operations, multi-tenancy, backup, cost]
checked: 2026-12-27
---

## Overview

Finance asks about one line in the August bill. The fee for a cluster is six times what it was in June, and the change log is empty: no new nodes, no new features, nothing deployed there since spring.

```text
EKS control plane, one cluster, 730 hours
June      $0.10 an hour     $73
August    $0.60 an hour    $438
```

Nothing changed, and that's the reason. The cluster runs Kubernetes 1.33. On 29 July 2026 that version left standard support on EKS, and the old-version price began.

A cluster isn't something you install and keep. Kubernetes publishes three versions a year and supports each for about one year. The nodes need security patches in between. Every add-on has its own calendar.

This page is about that work: upgrades without an outage, emptying a node, sharing a cluster between teams, a backup that really restores, and the cost.

Interviewers ask it as "How do you upgrade a production cluster?", "One cluster or many?" and "Do you need a service mesh?" They want an order of steps, the reason for the order, and what you do when a step gets stuck.

## How it works under the hood

### The calendar you signed up for

| Version | Released | Community support ends | EKS standard support ends |
| --- | --- | --- | --- |
| 1.35 | Dec 2025 | Feb 2027 | Mar 2027 |
| 1.36 | Apr 2026 | Jun 2027 | Aug 2027 |
| 1.37 | Aug 2026 | Oct 2027 | Dec 2027 |
| 1.38 | Dec 2026 | Feb 2028 | Not offered yet in Dec 2026 |

On EKS a version gets 14 months of standard support, then 12 months at six times the price, and then AWS upgrades the control plane for you. Google charges extra in a similar way, and Azure sells long support in its premium tier.

So a team does two or three upgrades a year, for ever. One person who does it by hand once a year will always be late and always be nervous. Small, frequent and boring is the goal.

### The order: control plane first

Parts of different versions must work together for a while, and the rules say how far apart they may be. This is the **version skew** policy:

- A kubelet (the agent on each node) may be up to **three** minor versions older than the API server, and never newer.
- The scheduler and the controller manager may be one older, never newer.
- `kubectl` may be one version away in either direction.
- The control plane goes up **one minor version at a time**. You can't jump from 1.35 to 1.37.

```mermaid
flowchart TD
  A["Fix removed APIs"] --> B["Check add-on versions"]
  B --> C["Control plane, one minor"]
  C --> D["Add-ons"]
  D --> E["Nodes, group by group"]
  E --> F["Watch, then next cluster"]
```

The rule of three helps when you're late. You can take the control plane from 1.34 to 1.37 in three steps while the nodes stay on 1.34, and replace the nodes only once at the end.

### What really breaks

The control plane itself upgrades well. The surprises come from around it:

- **Removed APIs.** A manifest with an `apiVersion` that no longer exists can't be applied. Existing objects keep working, so you notice it at the next deploy.
- **Add-ons.** The network plugin, DNS, the ingress or gateway controller, cert-manager, the autoscaler. Each supports a range of versions. In December 2026, for example, Karpenter 1.16 covered Kubernetes up to 1.37 and not yet 1.38.
- **Changed defaults.** Since 1.35 a kubelet doesn't start on a node with the old cgroup v1. The IPVS mode of kube-proxy is deprecated.
- **Workloads that can't move.** One copy, no graceful stop, or a budget that forbids any interruption.

### Nodes are replaced, not repaired

You don't patch a Kubernetes node by hand. You start a new one from a new image and remove the old one. It has two steps:

- **Cordon**: no new pods are placed on the node.
- **Drain**: each pod is asked to leave, through a request called an **eviction**.

An eviction respects the **PodDisruptionBudget**, a promise such as "at least two copies stay". The budget only covers planned work. When a node dies, nobody asks it.

A drain moves pods by deleting them, and their Deployment starts new ones elsewhere. So a drain is a deploy without a release: if an app loses requests when it stops, every node patch loses requests.

### Going back

In plain Kubernetes there's no way back for a control plane. Newer versions may write data in a form that the older one can't read.

> [!NOTE]
> EKS changed this in July 2026: within **7 days** of an upgrade you can roll the control plane back by one minor version. The nodes must go back first, because they may not be newer. Your data and your add-ons aren't rolled back.

Use it as a safety net, not as the plan. The plan is a test cluster with the same add-ons, and for very critical systems a **second cluster**: build the new version beside the old one, move the traffic in parts, and delete the old one. That costs double for some days, and it works only if everything in the cluster can be created again from Git.

### Sharing: one cluster or many?

**Multi-tenancy** means that several teams or customers use one cluster. Namespaces separate names, rights and budgets. They don't separate the kernel, the nodes, the API server or the cluster-wide objects.

| | One big cluster | Many small ones |
| --- | --- | --- |
| Upgrade | One, everybody at risk | Many, small risk each |
| Cost | Less idle capacity | Fees and add-ons per cluster |
| Separation | Weak | Strong |
| CRD versions | One for all | Free choice |

A sensible start: production and everything else in separate clusters, in separate accounts. Split further for a reason: another region, another law, customers who run their own code, or a team that needs its own cluster-wide components.

Code from strangers needs more than a namespace, because containers share a kernel. Give it separate nodes at least, or stronger isolation such as gVisor or small virtual machines.

### What a backup must contain

Three different things live in a cluster:

1. **Objects**: Deployments, Services and so on. If they come from Git, Git is the backup.
2. **Objects that nobody wrote in Git**: Secrets made by hand, certificates, objects created by operators. These get forgotten.
3. **Data in volumes**: databases. A copy of the YAML doesn't contain them.

On a cluster you run yourself, all objects are in etcd, and you take a snapshot of it. On EKS, GKE and AKS you can't reach etcd. There you use a tool such as Velero or the cloud's backup service, which reads objects through the API and makes snapshots of the volumes.

A disk snapshot of a running database is like pulling its power cable. Most databases recover from it. Still, use the database's own backup for anything important, or better, a managed database outside the cluster.

### Operators and CRDs

A **CustomResourceDefinition** (CRD) teaches the API server a new type. A controller that acts on this type is an **operator**: you write "a Postgres with three copies and a daily backup", and it does the steps that an administrator would do.

The definition alone does nothing. It's a table without a program.

> [!WARNING]
> Deleting a CRD deletes **every object of that type** in the whole cluster, without a question. If the type is `Database`, think about what the operator does when its objects disappear.

An operator is also software that you now run. It has cluster-wide rights, versions, bugs and an upgrade order. If it stops, the databases keep running, and nobody does the failover. Take one when it replaces real, repeated work, and when somebody in the team will read its release notes.

### Service mesh or not

A **service mesh** puts a proxy on the path between services. In exchange you get encryption with identities on both sides (mTLS), retries and timeouts without code, traffic splitting, and the same metrics for every call.

The price is CPU, memory and latency for each proxy, one more system to upgrade, and one more suspect in every incident.

Istio's **ambient** mode lowers it: one shared proxy per node for encryption, and extra proxies only where you need HTTP rules. Linkerd is the simpler classic. Its open source project has published only edge releases since 2024, and stable builds come from vendors.

If the only need is encryption, look first at what the network plugin offers. If the only need is a canary, a gateway or a rollout tool can do it.

## In practice

### Before an upgrade

Who still uses old APIs? The API server counts it:

```bash
kubectl get --raw /metrics | grep ^apiserver_requested_deprecated_apis
```

```text
apiserver_requested_deprecated_apis{group="",removed_release="",
resource="endpoints",subresource="",version="v1"} 1
```

A value in `removed_release` is the version that takes the API away: fix that first. The metric says which API, and the audit log says who calls it. Also scan your Git repositories, because a job that runs once a month isn't in today's metrics. EKS shows similar findings as **upgrade insights**.

Then list what can't move:

```bash
kubectl get pdb -A
kubectl get deploy -A -o json | jq -r '.items[]
  | select(.spec.replicas == 1)
  | .metadata.namespace + "/" + .metadata.name'
```

A budget with `ALLOWED DISRUPTIONS` at 0 on a normal day will block the drain.

### A drain that never ends

One copy, and a budget that says one must always stay:

```text
$ kubectl get pdb
NAME       MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
checkout   1               N/A               0                     2s

$ kubectl drain guide-worker2 --ignore-daemonsets
node/guide-worker2 cordoned
evicting pod shop/checkout-6db8c64ff9-22dtz
error when evicting pods/"checkout-6db8c64ff9-22dtz" -n "shop"
(will retry after 5s): Cannot evict pod as it would violate the
pod's disruption budget.
```

It repeats this for ever. The arithmetic allows no other end. A managed node group on EKS gives up after 15 minutes, and the node update fails.

The fix is a second copy. With two, the same budget allows one interruption, and the drain ends in a second:

```text
NAME       MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
checkout   1               N/A               1                     20s
```

For the app that really can't have two copies, delete the budget and agree on a time. A budget can't create availability that the app doesn't have.

> [!TIP]
> Write budgets as `maxUnavailable: 1`. It stays correct when an autoscaler changes the number of copies. And add `unhealthyPodEvictionPolicy: AlwaysAllow`, otherwise broken pods, which serve nobody, also block the drain.

### A fair share for each team

A **ResourceQuota** limits what a namespace may request in total:

```yaml
apiVersion: v1
kind: ResourceQuota
metadata: { name: team, namespace: search }
spec:
  hard: { requests.cpu: "20", requests.memory: 40Gi, pods: "100" }
```

It has a side effect that surprises people. From then on, a pod **without** requests is refused:

```text
Error creating: pods "y-75f594dc4d-t6pjm" is forbidden: failed quota:
team: must specify requests.cpu for: nginx; requests.memory for: nginx
```

The Deployment is still created and stays at `0/1`. Add a **LimitRange** with default requests to the namespace, and this problem is gone.

### Snapshot and restore of etcd

Only for control planes that you run yourself. Two tools: `etcdctl` talks to a running server, `etcdutl` works on files.

```bash
etcdctl --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key \
  snapshot save /backup/etcd.db

etcdutl snapshot status /backup/etcd.db -w table

etcdutl snapshot restore /backup/etcd.db \
  --data-dir /var/lib/etcd-restored \
  --bump-revision 1000000000 --mark-compacted
```

The order: stop all API servers, restore every etcd member from the **same** snapshot, point etcd at the new folder, then start the API servers again. Restart the scheduler, the controller manager and the kubelets too, because they may hold old data.

The last two flags matter: a restore turns the internal change counter back, and controllers that remember a higher number could miss changes. Bumping it forces them to read everything again.

The snapshot holds all Secrets. Encrypt it, store it in another account, and keep the encryption key of the cluster somewhere else, because without it the Secrets are useless.

### Where the money goes

Nodes are the big part of the bill, and nodes are bought for **requests**, not for use. Suppose this month:

```text
40 nodes at $140               $5,600
CPU of the nodes, requested      82%
CPU of the nodes, used           19%
```

The cluster is "full" and does little. Another node type or a discount saves a part. Setting requests near to real use could remove half of the nodes. Do it in this order: right-size requests, then let the node autoscaler pack the pods closer, then buy commitments for what remains.

Report cost per team by namespace, from requests. A team that sees its own number each month changes more than any policy does.

## Pitfalls and interview traps

> [!TRAP]
> **"The upgrade went fine", said after the control plane.** The API version is half of it. Nodes three versions back, a DNS add-on from last year and an autoscaler that doesn't know the new version fail later, one by one.

> [!TRAP]
> **A budget as protection against outages.** A PodDisruptionBudget only slows down planned evictions. It doesn't help when a node dies, and it doesn't limit a rolling update of the Deployment itself.

> [!TRAP]
> **A backup that nobody has restored.** Objects come back in the wrong order, a CRD is missing, the volumes are in another zone, or the load balancer gets a new address. Restore into an empty cluster twice a year and measure the time.

> [!TRAP]
> **Namespaces as a wall between customers.** They separate names and rights. A kernel bug, a noisy neighbour on the node or a cluster-wide object crosses them.

> [!TRAP]
> **`kubectl drain --force --disable-eviction` to get finished.** It ignores the budgets and deletes pods that nothing will create again. On a database with two of three copies up, this is the outage.

## Interview questions

### Q1. How do you upgrade a production Kubernetes cluster?

First I prepare: read the release notes, look for removed APIs in the metrics and in Git, check that every add-on supports the new version, and check for budgets that allow no disruption.

Then I do it on a test cluster with the same add-ons, and wait some days.

In production the order is fixed: the control plane, one minor version, then the add-ons, then the nodes. For nodes I bring up a new group with the new version, cordon and drain the old ones slowly, and watch error rates between the steps.

I start with the least important cluster. And I keep a written point of no return: until which step I can stop, and what I do after it.

The upgrade itself takes hours. The preparation decides whether it's boring.

### Q2. Why must the control plane be upgraded before the nodes?

Because the API server must understand everything that the kubelet sends. The project tests an old kubelet with a newer API server, up to three minor versions apart. The other direction isn't supported: a newer kubelet could use fields or APIs that an older server doesn't know.

That gap is useful. If a team is late, it can upgrade the control plane several times, one version at a time, and replace the nodes once.

It also means that I can pause between control plane and nodes. If something looks wrong after the first part, I investigate with the old nodes still serving. I just don't leave it like that for a year, because the nodes also carry the operating system patches.

### Q3. A node drain has been hanging for an hour. What do you check?

The output of the drain names the pod and the reason, so I read that first.

The most common one is a PodDisruptionBudget with zero allowed disruptions. Either the app has only one copy, or some of its copies are already broken, or the budget asks for 100%. I look at `kubectl get pdb` and at the pods.

If a copy is broken, I repair that, and the drain continues alone. If there's only one copy, I scale to two for the time of the drain.

Other causes: a pod with a very long grace period, a finalizer, or a volume that doesn't detach.

I don't force it as a reflex. The budget was written by somebody for a reason, often a database. I call the owner, and only with their agreement delete the pod.

### Q4. What is wrong with this budget?

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: orders }
spec:
  minAvailable: 100%
  selector: { matchLabels: { app: orders } }
```

It forbids every voluntary eviction. No node with an `orders` pod can be drained, so node patches, upgrades and the node autoscaler all stop there. The author wanted "always available", but the effect is that somebody will one day remove it by force.

I'd write `maxUnavailable: 1`. With four copies, one may go at a time. It also stays right when the number of copies changes.

I would check two more things: does the app have at least two copies on different nodes, and does it stop cleanly? Those give the availability. The budget only sets the speed.

To find such cases early, I alert on budgets that allow zero disruptions for more than an hour.

### Q5. One large cluster for the company, or one per team?

I start in the middle: one for production and one for the rest, per region, in separate accounts.

One cluster for everything is cheap and simple to look after. But one bad upgrade or one broken cluster-wide component hits everybody, and all teams must agree on versions of shared parts.

A cluster per team gives freedom and a small damage area. But thirty teams mean thirty upgrades, three times a year, and thirty sets of monitoring, DNS and gateway pods. Without strong automation nobody does that well.

I split when there's a hard reason: regulation, untrusted code, very different scale, or a team that needs its own operators. And I create clusters from code from the start, so that the second one costs a day and not a month.

### Q6. What do you back up in a managed cluster, and how do you know that it works?

The cloud runs etcd, so I think about what I'd need to build everything again somewhere else.

Most objects are in Git, and the GitOps tool puts them back. For the rest, such as certificates and objects made by operators, I use Velero or the cloud's service, daily, stored in another account. Secrets come from a secret manager, so they aren't lost with the cluster.

Data gets its own backup, with the database's tool, because I want to restore one table or one point in time and not a whole disk.

I know that it works because we restore it. Twice a year we create an empty cluster, restore, run the smoke tests and write down the time. The first time always finds something: a manual Secret, a DNS name, a permission.

### Q7. What is an operator, and when would you not use one?

It's a controller for a type of my own. I describe the wanted thing in a custom resource, for example a Postgres cluster, and the operator creates the pods, sets up replication, makes backups and does the failover.

It makes sense when the work after the installation is hard and repeated, and when a good community or vendor stands behind it.

I wouldn't use one if a managed service does the same: a database from the cloud costs more per hour and less per incident. I also wouldn't write one for something that a Helm chart or a CronJob can do. An operator is a program with wide rights that runs for years, and somebody must own it.

Before I install one, I ask what happens when it's down, how it's upgraded, and what it does if its CRD is deleted.

### Q8. Do we need a service mesh?

I ask what problem it should solve. There are three good answers: encryption between all services with proof of identity, because a rule demands it. The same retries, timeouts and metrics across many languages. Or fine control over traffic between versions.

With five services in one language, a library and a NetworkPolicy do most of that.

The cost is real. There are proxies on the path, an upgrade of its own, and people who can debug it at night. Retries in the mesh and in the code can multiply: three times three are nine calls to a service that is already in trouble.

If we do it, I'd start with encryption only, for one namespace, in a mode without a proxy in every pod, such as Istio ambient. I'd measure latency before and after, and write down how to take a service out again.

### Q9. The CPU of the cluster is 80% requested and 20% used. Finance wants a lower bill. What do you do?

Node cost follows requests, so I work on them first. I take the use of each workload over at least two weeks, with peaks, and compare it with its request. Usually ten workloads hold most of the waste.

I lower those together with their teams: CPU requests near to normal use, memory near to the real peak, because running out of memory kills the pod. I do it in steps and watch latency.

Then I let the node autoscaler remove and repack nodes. Pods that can't be moved, or strange node rules, may keep half-empty nodes alive.

Only then I buy savings plans, for the level that's always there. The other way round, I'd pay for the waste for one or three years.

I'd also promise a target that isn't 100%. Some headroom is what makes a node failure harmless.

### Q10. Three months after a cluster upgrade, one team can't deploy. The error says that there are no matches for the kind and version in their manifest. What happened?

Their manifest uses an API version that the upgrade removed. Existing objects weren't affected, because the server stores them in its own form and offers them under the new version. So the app kept running, and nobody noticed until this team's next deploy.

The immediate fix is to change `apiVersion` in the manifest and any renamed fields, then check with a dry run on the server.

If it's a Helm release, there's an extra problem: Helm compares with the old manifest in its history, which still has the removed version, and the upgrade can fail even with a corrected chart. The `mapkubeapis` plugin repairs that record. I check first that it supports our Helm version.

To prevent it: scan all repositories before each upgrade, not only the metrics of the API server, because those forget teams that rarely deploy.

### Q11. During an upgrade, the control plane is on the new version, half of the nodes too, and the error rate rises. What do you do?

I stop the node replacement at once. That's always safe, because mixed versions are supported, and I have old nodes that still work.

Then I compare: do the errors come from pods on new nodes only? If yes, I cordon the new nodes and move the pods back to old ones. The cause is probably something on the node: the image, the kernel, the runtime, the network plugin.

If pods on both are affected, I look at what's shared: DNS, the ingress, the plugin versions, or simply that pods were restarted and an app loses requests at each stop.

I decide about a rollback of the control plane last. On EKS it's possible for 7 days, but the nodes must go back first, and it's slow. Often a fixed add-on version is the faster way.

> [!SENIOR]
> Name the person who decides, and the limit agreed in advance, such as "error rate above 1% for five minutes: stop and go back". Without a limit, a tired team argues at the worst moment.

### Q12. You take over 14 clusters, on five different versions, some without support. Where do you start?

With a list: version, support date, owner, how critical, what runs there, and whether it can be created again from code. Two or three clusters usually turn out to be unused, and deleting them is the cheapest upgrade.

Then I sort by risk. Clusters without security patches that face the internet come first.

For the rest I build one way of doing it: the same add-ons and versions, defined in code, and one pipeline that upgrades test clusters, waits and continues. I move the clusters onto it one at a time, and for some it's easier to build a new one and move the apps.

To management I show two numbers: what extended support costs us per month, and how many days the oldest cluster is out of support. Then I agree on a rule, for example never more than two versions behind, and on the hours for it in each quarter.

## Problem solving

### Problem 1: Plan an upgrade that is late

It's early January 2027. A cluster on EKS runs 1.34, control plane and nodes. Standard support ended on 2 December 2026. The newest version there is 1.37. You have two evenings a week, and nodes take a long time because of three databases on them. Make a plan.

#### Solution

What the delay costs: 730 hours x ($0.60 - $0.10) = $365 a month. That's not an emergency, but it's a good argument for the time.

- **Week 1.** Scan for removed APIs from 1.35 to 1.37. Check each add-on against 1.37, and check that the nodes use cgroup v2, because 1.35 refuses the old one. Build a test cluster and do all three steps there.
- **Week 2.** Production control plane to 1.35. Add-ons that need it. Look at it for two days. Then to 1.36.
- **Week 3.** Control plane to 1.37. The nodes are still on 1.34, three versions behind, which is the permitted maximum. So this state must be short.
- **Week 4.** New nodes on 1.37, first for stateless apps, then the databases one by one, with a failover before each drain.

The databases move once instead of three times. That's the advantage of the skew rule.

Then ask the next question: 1.37 leaves standard support on 1 December 2027, so put the next upgrade into the calendar now. And should the databases be in this cluster at all?

### Problem 2: The namespace of a partner company

A partner wants to run its own containers next to your services, "just give us a namespace". What do you answer, and what would you need at the least?

#### Solution

A namespace alone isn't enough, since code from outside would share kernels with your services. The clean answer is a separate cluster in a separate account, connected through one private address. The fee is about $73 a month plus nodes.

If it must be the shared cluster:

- Own nodes for them, with a taint, and an admission rule that puts their pods there and nowhere else.
- The restricted Pod Security level, enforced, with a rule against changing it.
- Default deny on the network in both directions, and one opened path. Test it from their side.
- A ResourceQuota, also for the number of objects, so that they can't fill etcd.
- No rights on cluster-wide objects, so no CRDs and no operators of their own.
- Their own registry path, log access only for their namespace, and an end date.

Write the list with its monthly work next to the price of a second cluster. The second cluster usually wins.

## Recap

- Three versions a year, about a year of support each. Late clusters cost six times the fee on EKS, and lose patches elsewhere.
- Order: removed APIs, add-on versions, control plane one minor at a time, add-ons, nodes.
- A kubelet may be up to three versions older than the API server, never newer.
- A drain respects budgets. Zero allowed disruptions means that it never ends. The cure is a second copy.
- Rollback of a control plane is an exception: EKS allows it for 7 days, one version, nodes first.
- Namespaces separate rights and quotas, not kernels. Untrusted code needs its own nodes or its own cluster.
- Git, a tool such as Velero and the database's own backup cover three different things. Practise the restore.
- Operators and meshes are software that you run. Take them for real, repeated work.
- Nodes are bought for requests. Right-size first, buy commitments last.
