---
title: Configuration, Secrets and Storage
summary: "How settings, passwords and disks reach a pod: when a change arrives and when it never does, what a Secret protects and what not, and when a database belongs in the cluster."
level: core
tags: [kubernetes, configmap, secrets, storage, statefulset]
checked: 2026-12-27
---

## Overview

A clinic's API moves to Kubernetes, and the database refuses it. The password is right: a colleague pastes it into a client on a laptop and is in.

```text
$ kubectl exec api -- psql -h db -U clinic -c 'select 1'
FATAL:  password authentication failed for user "clinic"

$ kubectl get secret db-login -o jsonpath='{.data.password}'
ZXhhbXBsZS1wYXNzCg==
```

The password `example-pass` has 12 characters. The pod received 13. The Secret was made from a file, the file was written with `echo`, and `echo` adds a line break. The encoded text shows it to those who know: `Cg==` at the end is that line break.

Two people can look at this for an hour, because every screen shows the right password. The problem sits between the setting and the process that reads it, and that is the subject of this page.

An image should be the same in test and production. So everything that differs, or must survive, comes from outside:

- **ConfigMap**: settings that anyone may read
- **Secret**: the same thing for passwords, keys and certificates
- **PersistentVolume**: a disk that outlives the pod

Interviewers ask why a changed setting doesn't arrive, how safe a Secret is, what happens to a disk when a pod moves, and whether you'd run a database on Kubernetes. The last one has no single right answer, and they want your reasons.

## How it works under the hood

### Two ways in, and only one of them can change

A ConfigMap is a small object with keys and values, at most 1 MiB. A pod can read it in two ways:

```yaml
spec:
  containers:
    - name: web
      image: registry.example.com/shop:4f1c2aa
      env:
        - name: FREE_DELIVERY_FROM
          valueFrom:
            configMapKeyRef: { name: shop-settings, key: FREE_DELIVERY_FROM }
      volumeMounts:
        - { name: settings, mountPath: /etc/shop }
  volumes:
    - name: settings
      configMap: { name: shop-settings }
```

An **environment variable** is copied once, when the container starts. A process can't receive a new environment from outside, on any system. So this value is fixed until the container restarts.

A **file** in a volume is different. The kubelet, the agent on the node, writes it again when the ConfigMap changes. Here is a test: the value was changed from 50 to 30 while the pod ran, with the same file also mounted through `subPath`.

```text
changed after 86 s
env      50
volume   free_delivery_from = 30
subPath  free_delivery_from = 50
```

Three ways to read one setting, three answers. The delay is normal: the kubelet looks about once a minute, and adds the time of its cache. `subPath`, which mounts a single file into an existing folder, **never** updates.

And even the new file helps only if the app reads it again. Most apps read their settings once, at start.

### Why the files are links

Look inside the mounted folder:

```text
..2026_12_27_05_56_33.3904378808/
..data -> ..2026_12_27_05_56_33.3904378808
settings.ini -> ..data/settings.ini
```

The kubelet writes a complete new folder, and then moves one link, `..data`. So the app never sees half of the old settings and half of the new ones.

This matters if you write a file watcher. The file itself doesn't change, the link does. A watcher on `settings.ini` may see nothing or fire once and go blind. Watch the folder, or read the file again every minute.

### Making a change arrive safely

Changing settings under a running system sounds nice, but think about what it means. All pods change within a minute or two, without a health check, and `kubectl rollout undo` can't bring the old value back, because the Deployment didn't change.

The safer habit is to treat settings like code: **a new setting is a new version of the pods.** Give the ConfigMap a name that contains a hash of its content. Kustomize does it for you:

```yaml
configMapGenerator:
  - name: shop-settings
    literals: [FREE_DELIVERY_FROM=30]
```

```text
$ kubectl kustomize .
kind: ConfigMap
metadata:
  name: shop-settings-md2b48bk5k
```

A new value gives a new name, so the pod template changes, and Kubernetes starts a normal rolling update. A bad value stops at the first pod that doesn't become ready, and undo really goes back. That works only while the old ConfigMap still exists, so don't let a clean-up job or a GitOps tool delete it too early. In Helm charts, people get the same effect with an annotation that holds a checksum of the file.

Two related switches: `immutable: true` forbids changes to an object and saves the kubelets from watching it. And `kubectl rollout restart` is the quick way when you changed a value by hand.

Keep live reload for things that must change in seconds without a deploy, such as a log level. A feature flag service does that job better than a ConfigMap.

### What a Secret is, and what it isn't

A Secret is a ConfigMap with another name and a few protections. The values are **base64**, which is an encoding, so that binary data fits in JSON. It isn't encryption. Anyone who can read the object can read the password.

What it does give you:

- a separate object type, so access rules can allow ConfigMaps and forbid Secrets
- on the node, it is kept in memory and not written to disk
- it goes only to nodes that run a pod which needs it
- tools hide it in their normal output

What it doesn't give you by itself: encryption in **etcd**, the cluster's database. By default the values lie there in plain form, and in every backup of it. Encryption at rest has to be switched on, best with a key from a cloud key service. Many managed clusters do this for you: check, don't assume.

```mermaid
flowchart TD
  M["Secret manager, the source"] --> E["Sync operator"]
  E --> S["Secret object"]
  S --> K["Kubelet on the node"]
  K --> P["Pod: file or variable"]
```

> [!WARNING]
> Whoever may **create pods** in a namespace can read all its Secrets: they start a pod that mounts one and prints it. `get secrets` is not the only permission to look at. Namespaces are the real border.

So where does the real value live? Not in Git as base64. Either encrypted in Git, or in a secret manager that an operator copies into the cluster. The Secrets and Configuration topic compares those tools.

### Files or variables for secrets?

Both work, and every framework can read a variable. I still prefer files. A new value arrives without a restart, and a file is harder to leak by accident. A variable is inherited by every program that the process starts, and many crash tools send the whole environment to a server. That is how keys end up in an error tracker.

The best secret is one that doesn't exist. On a cloud, a pod can get a short-lived identity for its service account, and needs no stored key at all.

### Disks: claim, volume, class

A container's own files disappear with it. To keep data, three objects work together:

- **PersistentVolumeClaim** (PVC): the request. "I need 20 GiB that one node can write to." The developer writes it.
- **PersistentVolume** (PV): the real disk, as an object in the cluster.
- **StorageClass**: the recipe. Which driver creates the disk, which type, and what happens to it at the end.

You create a claim, the driver creates a disk that fits, and the two are bound for life. The driver is a plugin that follows the **CSI** standard (Container Storage Interface), one for each storage product.

```text
$ kubectl get pvc photos
NAME     STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS
photos   Pending                                      standard
$ kubectl describe pvc photos | tail -1
Normal  WaitForFirstConsumer  waiting for first consumer to be created
```

`Pending` here isn't an error. With `volumeBindingMode: WaitForFirstConsumer`, the disk is created only when a pod needs it. The reason is zones: a cloud disk usually lives in **one** zone. If it were created first, it could end up in a zone where the pod can't run.

### Access modes, and the word that misleads everyone

| Mode | Who may mount it for writing |
| --- | --- |
| `ReadWriteOnce` | One **node**, with any number of pods on it |
| `ReadWriteOncePod` | One pod in the whole cluster |
| `ReadWriteMany` | Many nodes: needs a shared file system such as NFS or EFS |
| `ReadOnlyMany` | Nobody writes, many nodes read |

"Once" in the first line means once per node. Two pods with one `ReadWriteOnce` claim on the same node both started and saw each other's files. With `ReadWriteOncePod`, the second pod waits:

```text
2 node(s) unavailable due to PersistentVolumeClaim with ReadWriteOncePod
access mode already in-use by another pod
```

For a database that is the mode you want. Two servers writing to one data folder destroy it.

### StatefulSets: each pod keeps its own disk

A Deployment gives all its pods the same claim. A **StatefulSet** gives each pod its own, made from a template: `data-store-0`, `data-store-1`. If `store-1` dies, its replacement has the same name and gets the same disk.

By default these claims stay when you scale down or delete the StatefulSet:

```text
$ kubectl delete statefulset store
$ kubectl get pvc
data-store-0   Bound   1Gi   RWOP   standard
data-store-1   Bound   1Gi   RWOP   standard
```

That protects data, and it also leaves disks on the bill for years. `persistentVolumeClaimRetentionPolicy` changes it, separately for scaling and for deleting.

## In practice

### Creating a Secret without the line break

```bash
printf '%s' "$DB_PASSWORD" > password.txt     # printf adds nothing
kubectl create secret generic db-login --from-file=password=password.txt
rm password.txt

# How many bytes does the pod really get?
kubectl get secret db-login -o jsonpath='{.data.password}' | base64 -d | wc -c
```

Use a file rather than `--from-literal`, because a literal stays in your shell history. The byte count at the end finds the line break in one second. It also helps with certificates and keys that were cut when somebody copied them.

### The errors you will meet

If a variable points to a missing ConfigMap or key, the container doesn't start:

```text
NAME   READY   STATUS                       RESTARTS
miss   0/1     CreateContainerConfigError   0
Error: configmap "nope" not found
```

With a volume, the pod stays in `ContainerCreating`, and the events name the missing object. That is good: it fails early and says why. In a rolling update the old pods go on working. `optional: true` on the reference turns this off, so use it only when the app has a sensible default.

A pod whose disk is somewhere else:

```text
0/3 nodes are available: 1 node(s) didn't match PersistentVolume's node
affinity, 1 node(s) didn't match Pod's node affinity/selector, ...
```

In a cloud, this is usually a zone problem. The disk is in zone a, and the only nodes with free space are in b and c. More replicas don't help. You need a node in zone a.

And growing a disk, on a class that doesn't allow it:

```text
Error from server (Forbidden): only dynamically provisioned pvc can be
resized and the storageclass that provisions the pvc must support resize
```

Check `allowVolumeExpansion: true` on the StorageClass **before** the first database goes live. Disks can grow, but never shrink. For a StatefulSet there is one more step: its template can't be changed ("field is immutable"), so you enlarge each claim, and then recreate the StatefulSet object with `--cascade=orphan`, which leaves the pods running.

### Deleting a claim that is in use

```text
$ kubectl delete pvc photos --wait=false
$ kubectl get pvc photos
photos   Terminating   pvc-011a1ba7-8649-...   1Gi   RWO   standard
```

It hangs, and that gives you time. A **finalizer**, a note that says "not yet", protects a claim while a pod uses it. But the delete can't be taken back. When the last pod stops, the claim goes, and with `reclaimPolicy: Delete`, the usual setting for created disks, **the disk and its data go too**.

If you see this on a database, don't restart the pod. First set the volume to keep its data:

```bash
kubectl patch pv PV_NAME -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
```

Then take a backup. Afterwards you can plan calmly how to bind the disk to a new claim.

### A database on Kubernetes, or not?

A StatefulSet restarts a pod with its disk. It does **not** know what a primary is, how to fail over, or how to restore yesterday at 14:05. A person or a program has to know it.

That program is an **operator**: a controller that knows one product. For Postgres, CloudNativePG is a well-known one. It creates replicas, promotes one when the primary dies, and sends backups to object storage.

| | Managed database | Operator in the cluster |
| --- | --- | --- |
| Night work | Mostly the provider's | Yours |
| Price | Higher per CPU | Lower, plus people |
| Good reason | You have few experts | Many small databases, own hardware, strict location rules |

> [!TIP]
> My default: a managed service for data that the company lives from, and the cluster for caches, test databases and things that can be rebuilt. I'd change my mind for a team that already runs an operator well and has restored a backup this quarter.

> [!NOTE]
> **Coming from mobile or backend:** a ConfigMap is like remote config, and it has the same trap: the new value is there, but the running screen read the old one. A pod's own disk is like the cache folder. The system may empty it whenever it wants.

## Pitfalls and interview traps

> [!TRAP]
> **"I changed the ConfigMap, so the app has the new value."** Variables and `subPath` files never change in a running pod. Volume files change after a minute or more, and the app must read them again. Restart the pods, or use a name with a hash.

> [!TRAP]
> **"Secrets are encrypted, look, it's unreadable."** It's base64. `base64 -d` shows the value. Encryption in etcd is a separate setting, and access rules do the real protecting.

> [!TRAP]
> **A line break at the end of a password.** `echo` writes it, `kubectl` keeps it, and the login fails while every screen looks right. Count the bytes.

> [!TRAP]
> **"ReadWriteOnce means one pod."** It means one node. Two pods on that node can both write. For a database, use `ReadWriteOncePod`.

> [!TRAP]
> **A Deployment with a `ReadWriteOnce` disk and a rolling update.** The new pod starts before the old one stops. If it lands on another node, it waits for the disk, and the old pod waits for the new one to be ready. The rollout hangs. Use `strategy: Recreate` or a StatefulSet.

## Interview questions

### Q1. What is the difference between a ConfigMap and a Secret?

Technically very little. Both hold keys and values up to 1 MiB, and pods read them as variables or files.

A Secret is meant for passwords, keys and certificates, and gets some extra care: its own permission rules, storage in memory on the node, and hidden values in normal tool output. Its content is base64 encoded, which protects nothing.

The important part is what you add yourself: encryption at rest for etcd, narrow access rules, and a source of truth outside the cluster such as a secret manager.

I use the split to keep reviews simple. A ConfigMap can be in Git, readable for everybody. If I hesitate whether a value may be public, it's a Secret.

### Q2. You changed a ConfigMap, but the app behaves as before. Why?

It depends on how the pod reads it.

If it's an environment variable, the value was copied when the container started, so it needs a restart. If it's a file in a volume, the kubelet updates it, typically within one or two minutes, but the app must read the file again, and most don't. If the file was mounted with `subPath`, it never changes.

To confirm, I exec into the pod and look at the variable and the file.

The quick fix is `kubectl rollout restart`. The lasting one is to put a hash of the content into the ConfigMap's name. Then each change is a normal rollout with health checks, and going back works too. With an edit in place, `rollout undo` restores the old pods with the new, bad value.

### Q3. Are Kubernetes Secrets secure?

By themselves, only a little. The value is encoded, not encrypted. By default it's stored readable in etcd and its backups. Everyone with `get secrets` can read it, and so can everyone who may create pods in that namespace, because they can mount it.

So I'd do four things. Turn on encryption at rest with a key from a key service. Keep access rules narrow, one namespace for each team or service. Don't put values in Git, but sync them from a secret manager. And watch the audit log for reads of Secrets.

Better still, I remove secrets. A pod with a cloud identity gets short-lived credentials and stores nothing.

For most companies this is good enough. If nobody in the cluster may ever see a value, the app has to fetch it directly from the secret manager.

### Q4. Environment variables or mounted files for secrets?

I prefer files. A file can be renewed while the pod runs, so rotating a certificate needs no restart if the app reads it again. A variable is fixed until the next start.

Variables also leak more easily. Child processes inherit them, a debug page may print them, and some crash reporters send the whole environment.

In reality, many frameworks expect variables, and I wouldn't rewrite an app for this. Then I make sure that the crash reporter filters them, and rotation includes a rolling restart.

What matters more than the choice: the value is never in the image, never in Git, and its rotation has been tried at least once.

### Q5. Explain PersistentVolume, PersistentVolumeClaim and StorageClass.

The claim is a request from the application side: 20 GiB, writable by one node, class "fast". The volume is the actual disk, represented in the cluster. The class is the recipe: which driver, which disk type, may it grow, and is it deleted with the claim.

With a class, disks are created on demand. I write the claim, the driver makes a disk, and the two are bound one to one.

Splitting it this way means that the same manifest works on a laptop and in a cloud, because only the class differs.

The setting I always check is `reclaimPolicy`. It's normally `Delete`, so deleting the claim deletes the data. For important data I want `Retain`, and backups in any case.

### Q6. What do the access modes mean? Can two pods share a disk?

`ReadWriteOnce` allows one node to mount the disk for writing. Two pods on that node can both use it, which surprises people. `ReadWriteOncePod` really means one pod. `ReadWriteMany` allows many nodes, and needs a shared file system, for example NFS or EFS. A normal cloud disk can't do that.

If someone asks me for `ReadWriteMany`, I ask why. Often the reason is uploads that several copies of a web app must see. Object storage is better for that: cheaper, no mounting, and it works in every zone.

A shared file system is right for older software that insists on a common folder. I'd test its speed with many small files first, because that is where network file systems are slow.

### Q7. A pod with a volume is stuck in Pending after its node died. The cluster has free nodes. What's going on?

Most likely the disk is in one zone and the free nodes are in others. A normal cloud disk can only be attached in its own zone. The event says that nodes "didn't match PersistentVolume's node affinity". I'd compare the zone on the volume with the zones of the nodes.

The fix is a new node in that zone. A node autoscaler should do that, if it has a node group there or may choose the zone.

If the pod is in ContainerCreating instead, the disk is often still attached to the dead node. Kubernetes waits, because attaching a disk twice could destroy data. When I'm sure that the machine is really gone, I tell the cluster so, by deleting the node or marking it as out of service.

For the future: replicate at the level of the database over zones, and don't rely on one disk.

### Q8. What is wrong with this setup? The deploy never finishes.

```yaml
kind: Deployment
spec:
  replicas: 1
  strategy: { rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } }
  template:
    spec:
      containers: [{ name: wiki, image: registry.example.com/wiki:9 }]
      volumes:
        - name: data
          persistentVolumeClaim: { claimName: wiki-data }   # ReadWriteOnce
```

The rolling update starts the new pod first and stops the old one only when the new one is ready. But the disk is attached to the old pod's node. If the new pod is placed on another node, it can't attach the disk and waits. The old pod waits for the new one. Nobody moves.

It is worse when both land on the same node: then two versions write to the same files at the same time.

With one replica and one disk, use `strategy: Recreate`: stop, then start, with a short break. A StatefulSet behaves like that too. If the break isn't acceptable, the app needs a shared database instead of a local folder.

### Q9. A team wants to run its production Postgres in the cluster to save money. What do you say?

I ask three questions. How much do we save each month? Who is called at night? When did that person last restore a backup?

Technically it works today. With a good operator we get replicas, failover and backups to object storage. A StatefulSet alone isn't enough.

But the price of a managed database pays for patching, tested failover, restore to any minute, and somebody else's experience. If we have three databases, the saving is less than a few days of an engineer each year. If we have two hundred small ones, or our own hardware, the answer may turn around.

I'd offer a middle way: development and test databases in the cluster now, with the same operator. After half a year we have numbers on work and incidents, and can decide about production.

If we do it, I'd insist on separate nodes for databases, disk alerts, and a restore drill every quarter.

### Q10. A database password has leaked. How do you change it on Kubernetes without downtime?

The trick is to have two valid passwords for a while.

I create a second database user with the same rights, or use the database's own support for two passwords if it has one. I put the new login into the secret manager, and the operator updates the Secret.

Then the pods must pick it up. If the app reads a file and opens new connections with it, I wait until all have switched. Otherwise I do a rolling restart. I check in the database that no session uses the old user any more, and only then disable it.

With an active leak I turn the order around where I must: a few minutes of errors are better than an attacker with access. I also read the database log for what that login did.

Afterwards I ask why a long-lived password existed at all. Short-lived credentials from a secret manager or cloud identity make this a non-event.

> [!SENIOR]
> Two details show experience: connection pools keep old sessions open after the password changes, and the Secret may exist in more places than one, such as a CI variable or a copy in another namespace. Search before you switch.

### Q11. How do you organise configuration for 30 services and four environments?

I separate three kinds of values, because they have different owners and speeds.

Values that belong to the code, such as timeouts, live in the image as defaults. Values that differ by environment, such as addresses, live in Git as small overlays: one base and only the differences for each environment, so a review shows what really changes. Secrets live in a secret manager, and Git holds only a reference.

Values that product people change every day aren't configuration for Kubernetes at all. They go to a flag service.

Then a few rules. The app checks its settings at start and stops with a clear message if one is missing. A change goes through the same pipeline as code. And production differs from staging in a short list that someone can read in a minute.

The usual sickness is copying: four full files for each service that slowly drift apart. I look for that first.

## Problem solving

### Problem 1: Find the three problems

A review shows this for a web app with three replicas. It works in the test cluster.

```yaml
kind: Secret
metadata: { name: mail }
data:
  api-key: ZXhhbXBsZS1rZXkK
---
kind: Deployment
spec:
  replicas: 3
  template:
    spec:
      containers:
        - name: web
          image: registry.example.com/web:71
          volumeMounts:
            - { name: uploads, mountPath: /app/uploads }
      volumes:
        - name: uploads
          persistentVolumeClaim: { claimName: uploads }   # ReadWriteOnce
```

#### Solution

1. **The key is in Git, only encoded.** Everybody with access to the repository has it, and it stays in the history after a delete. Rotate it, then load it from a secret manager.
2. **The value ends with a line break.** `ZXhhbXBsZS1rZXkK` decodes to `example-key` plus one more byte. Some clients trim it, others send it and get a 401. An encoded text that ends in `K`, `o=` or `Cg==` deserves a look.
3. **Three pods, one `ReadWriteOnce` disk.** The test cluster has one node, so all three pods can mount it. In production they land on different nodes, and only the pods on the first one start.

The lasting fix for the third is object storage. The app uploads there, all copies see the files, and no pod is tied to a node or a zone.

### Problem 2: The setting that took down the shop

Someone edits a ConfigMap at 16:00: a connection timeout goes from `5` to `5s`. The app expects a number. Nothing happens. At 02:10 a node is replaced, and the pods that move crash at start. By 02:30 half the shop is down, and `kubectl rollout undo` changes nothing. Explain it, fix it, and prevent it.

#### Solution

**Explain.** The value is read from a variable, so running pods kept the old one. The bad value waited ten hours for the first restart. Undo doesn't help, because the Deployment never changed: every old revision points to the same ConfigMap with the same bad value.

**Fix.** Put `5` back into the ConfigMap. New pods start correctly. Crashed ones come back on their next try, or at once if you delete them. Don't restart the healthy half first.

**Prevent.** Use a ConfigMap name with a hash, so that the edit at 16:00 would have started a rollout, and the first new pod would have failed while people were at work. Mark the objects `immutable`. Change them only through Git. And let the app print which setting it rejected.

The general lesson is worth saying in an interview: a change that takes effect later, at a random moment, is worse than one that fails at once.

## Recap

- Variables are copied at container start and never change. Volume files update after a minute or two. `subPath` files never update.
- Treat a new setting as a new version: a name with a hash gives you a rollout, a health check and a real undo.
- base64 isn't encryption. Turn on encryption at rest, keep access narrow, and remember that whoever creates pods can read the namespace's Secrets.
- Prefer files over variables for secrets, and a cloud identity over both.
- A claim asks, a volume is the disk, a class is the recipe. Check `reclaimPolicy` and `allowVolumeExpansion` before data arrives.
- `ReadWriteOnce` means one node. A cloud disk usually lives in one zone, and its pod must run there.
- A StatefulSet keeps names and disks. Failover and backup need the product itself, an operator or a managed service.
- One replica with one disk needs `Recreate`, not a rolling update.
