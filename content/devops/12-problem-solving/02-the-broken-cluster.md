---
title: The Broken Cluster
summary: "Twelve Kubernetes faults, each reproduced on a real cluster: what the interviewer says, what you type, the real output, the cause, the fix, and how it stays away."
level: advanced
tags: [kubernetes, troubleshooting, kubectl, incidents, interview-practice]
checked: 2026-12-27
---

## Overview

Nobody has changed the shop service for five weeks. On Tuesday someone restarts it to pick up a rotated certificate, and it never comes back:

```text
$ kubectl logs deploy/shop
  File "/code/shop.py", line 2, in <module>
    port = int(os.environ.get("SHOP_PORT", "8080"))
ValueError: invalid literal for int() with base 10: 'tcp://10.96.127.119:80'
```

Nobody ever set `SHOP_PORT`. No manifest contains it. Yet there it is, with an address that belongs to the cluster. The first round below explains where it comes from.

Interviewers like such cases because `kubectl describe` doesn't solve them alone. You need to know what Kubernetes does without telling you: values it adds, fields it never removes, objects it refuses to delete.

This page has twelve rounds in that style. All of them were produced on a cluster with version 1.37, one by one. The output is real, only shortened, with some names changed. Read the symptom, say what you'd type, then open the answer.

The page on debugging in the Kubernetes section teaches the basic method and the common states: Pending, `CrashLoopBackOff`, `ImagePullBackOff`, a wrong selector. Start there if those are new. Here the first look is misleading, or everything seems fine.

## How to play a round

### Four versions of the truth

Most of these faults are a gap between two neighbours in this chain:

```mermaid
flowchart TD
  A["The file in Git"] --> B["The object in the API"]
  B --> C["The pod on a node"]
  C --> D["The process and what it sees"]
```

So the useful question is never only "is it right?". It's "is it the same as one step further?".

| Compare | With | It finds |
| --- | --- | --- |
| File and object | `kubectl get -o yaml` | Leftovers from manual changes |
| Object and pod | ReplicaSets, pod image, age | Rollouts that don't move |
| Pod and process | `kubectl exec ... -- env`, `ls`, `netstat` | Hidden files, added variables |
| Two pods, two nodes | The same request to each | Local rules, missing copies |

### The first minute, always the same

```bash
kubectl config current-context        # the right cluster?
kubectl get deploy,sts,pods -o wide   # how far did it come, on which node?
kubectl get events --sort-by=.lastTimestamp | tail -15
kubectl rollout history deploy/shop   # did anything change?
```

Say aloud what you see, and what you **don't** see. "No events at all" is a strong hint, as the second round shows.

> [!NOTE]
> **Coming from mobile or backend:** it's like a view that shows old data. The bug can be in the database, the API, the cache or the screen. You compare two neighbours until they differ, and you don't start by rewriting the screen.

## Interview questions

### Q1. A pod crashes after a restart because a variable has the value `tcp://10.96.127.119:80`. Nobody set it. Where does it come from?

*Interviewer: "The code reads `SHOP_PORT` and uses 8080 if it's missing. It worked for five weeks."*

#### Answer

An address in 10.96 is a Service in this cluster. I look at what a fresh pod in the namespace gets:

```text
$ kubectl get svc shop
shop   ClusterIP   10.96.127.119   <none>   80/TCP   ...
$ kubectl exec envtest -- env | grep ^SHOP
SHOP_PORT=tcp://10.96.127.119:80
SHOP_SERVICE_HOST=10.96.127.119
SHOP_SERVICE_PORT=80
...
```

Kubernetes puts variables for every Service of the namespace into each new container. That's an old way of finding services, from before cluster DNS. A Service named `shop` creates `SHOP_PORT`, and our code uses the same name for something else.

Why only now? The variables are set when a container **starts**. The pod was older than the Service. The bug was created on the day of the Service and waited for the next restart.

**Fix:** `enableServiceLinks: false` in the pod spec. Or rename our variable, for example to `HTTP_PORT`.

One more thing I noticed: the crashing pod had replaced the good one. Without a readiness probe, a pod counts as ready as soon as it runs, for a second. With a probe, the old pod would have stayed.

**So it stays fixed:** the switch goes into the shared template for all services, together with the probe.

### Q2. `kubectl apply` says "configured", but the new version never starts. There are no errors and no events. Why?

*Interviewer: "I've applied it four times. The pods are healthy, but they're the old ones."*

#### Answer

No error means that nothing was tried. I compare the object with its pods:

```text
$ kubectl get deploy shop
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
shop   1/1     0            1           43s
$ kubectl get rs -l app=shop
shop-84c965d59    1    1    1    5s
...
```

`UP-TO-DATE` is 0: no pod has the new template, and no new ReplicaSet exists. So the Deployment controller doesn't act. The conditions say why:

```text
$ kubectl describe deploy shop | grep -A4 Conditions
  Available      True     MinimumReplicasAvailable
  Progressing    Unknown  DeploymentPaused
```

Somebody ran `kubectl rollout pause`, probably to collect several changes, and forgot the second half. The field `spec.paused` isn't in our file, so `apply` leaves it alone.

**Fix:** `kubectl rollout resume deploy/shop`. First I check what has piled up, because all waiting changes roll out at once. `kubectl rollout undo` refuses to work while it's paused, which hurts in an incident.

**So it stays fixed:** the pipeline waits with `kubectl rollout status --timeout=180s`. It would have failed on the first try: "0 out of 1 new replicas have been updated". And an alert on Deployments that are paused for more than an hour.

### Q3. The image runs fine with `docker run`, but in Kubernetes the container says its program doesn't exist. What do you check?

*Interviewer: "Same image, same digest. It started after we moved the config into a ConfigMap."*

```text
Reason:    StartError
Message:   ... exec: "/app/server": stat /app/server: no such file or directory
Exit Code: 128
```

#### Answer

If the image has the file and the container doesn't, something lies on top of it. I look at the mounts:

```text
$ kubectl describe pod menu | grep -A2 Mounts
    Mounts:
      /app from config (rw)
```

The ConfigMap is mounted on `/app`, and the program lives in `/app`. A mount **covers** the folder of the image. To see it, I start a copy that doesn't need the program:

```text
$ kubectl debug menu --copy-to=menu-debug --container=api -- sleep 300
$ kubectl exec menu-debug -- ls /app
config.yaml
```

Only the config is there. The program is under it.

**Fix:** mount the config in a folder of its own, such as `/etc/menu`, and tell the program where to look. If the path can't change, mount one file:

```yaml
volumeMounts:
  - { name: config, mountPath: /app/config.yaml, subPath: config.yaml }
```

That works, with a price: a `subPath` file never updates in a running pod.

**So it stays fixed:** a rule for all images: code in `/app`, configuration in `/etc/NAME`, data in `/data`. Then no mount can hide the program. This also happens with an empty volume for uploads that is mounted one level too high.

### Q4. A Job fails with "exec format error". The image is right for the processor. What else can it be?

*Interviewer: "Everybody says ARM against x86. We have only x86, and other pods use the same image."*

```text
$ kubectl logs job/clean-carts
exec /scripts/clean.sh: exec format error
```

#### Answer

"Exec format error" is the kernel saying "I don't know how to run this file". A program for another processor is the common reason. A **script without a first line** is the other one.

```text
$ kubectl get cm clean -o jsonpath='{.data.clean\.sh}' | head -2
# nightly clean-up of old carts
echo cleaning
```

There's no `#!/bin/sh`. The kernel looks at the first two bytes. Without `#!` it can't find an interpreter.

It confuses people because the same file works by hand. If I type its name in a shell, the shell gets the same error, and then runs the file itself as a script. Kubernetes has no shell in between.

**Fix:** add `#!/bin/sh` as the very first line, with no comment and no empty line above. Or name the interpreter: `command: ["sh", "/scripts/clean.sh"]`.

A close relative is a different message: "permission denied". Files from a ConfigMap have mode 0644, so they can't be executed. Then `defaultMode: 0755` on the volume helps. With `sh` in front, neither the mode nor the first line matters.

**So it stays fixed:** ShellCheck in the pipeline reports a missing first line. And I run the Job once in staging with `kubectl create job test-1 --from=cronjob/NAME`, before the night does it.

### Q5. A pod shows `Init:0/1` for twenty minutes, and `kubectl logs` gives an error. How do you find out what it waits for?

*Interviewer: "The booking API doesn't start after the move to its new namespace."*

```text
$ kubectl logs booking
Defaulted container "api" out of: api, wait-db (init)
Error ... container "api" in pod "booking" is waiting to start: PodInitializing
```

#### Answer

`Init:0/1` means that none of one init container has finished. The main container hasn't started, so it has no log. But the message names the other one, and I ask that:

```text
$ kubectl logs booking -c wait-db --tail 2
waiting for postgres
nc: bad address 'postgres'
```

`bad address` is a name that doesn't resolve. It isn't a refused connection. So the database may be fine, and we look for it in the wrong place:

```text
$ kubectl get svc -A | grep 5432
data   postgres   ClusterIP   10.96.96.213   <none>   5432/TCP
```

It lives in the namespace `data`. A short name is only searched in the pod's own namespace.

**Fix:** use `postgres.data` in the init container **and** in the application's settings. Otherwise the pod gets past the wait and then fails.

**So it stays fixed:** I'd question the endless loop. It turns a clear error into a silent wait, and no alert fires, because nothing crashes. Give it a limit, such as 60 tries, so that it ends with an error. Better, let the application retry by itself. It must survive a database restart anyway, and then no init container helps.

### Q6. Two replicas run on two nodes. Each rollout gets stuck with one Pending pod, although the nodes are almost empty. Why?

*Interviewer: "The first deploy worked. Since then every update hangs until someone deletes a pod."*

#### Answer

The scheduler writes down its reasons, so I read the event of the Pending pod:

```text
0/3 nodes are available: 1 node(s) had untolerated taint(s),
2 node(s) didn't match pod anti-affinity rules.
```

The team wanted both copies on different nodes and wrote a **required** anti-affinity: never two pods with `app: checkout` on one node. With two worker nodes and two copies, both places are taken.

The rollout wants to start a third pod first. The default is 25% for `maxSurge`, rounded up to 1, and 25% for `maxUnavailable`, rounded down to 0. So it may not stop an old pod before a new one is ready, and the new one has no place. Both wait.

**Fix:** decide which rule may give way.

```yaml
strategy:
  rollingUpdate: { maxSurge: 0, maxUnavailable: 1 }
```

I tried that on the stuck rollout, and it finished at once. The price is one copy during an update. If that's too little, use `preferredDuringScheduling...` instead of `required...`, or a third node.

There's also a way to keep the hard rule. With `matchLabelKeys: [pod-template-hash]` in the anti-affinity term (stable since 1.33), it counts only pods of the **same version**. A new pod may then stand next to an old one during the update, and the two new ones still get different nodes. I tried it with two copies on two nodes, and the rollout went through. Only the update that introduces the field can hang once more, because the old pods still have the old rule.

**So it stays fixed:** for services without data, spread the pods as a wish, not as a law. Keep "required" for databases, where two copies on one machine break the promise. And calculate it once: with a hard rule you need at least replicas plus surge nodes.

The next failure is also waiting here. If one node dies, the second copy can't start anywhere.

### Q7. `kubectl port-forward` works, but the Service answers "connection refused". The endpoints are right. What is left?

*Interviewer: "The admin page opens on my laptop. From another pod it's refused. Selector and port are correct."*

```text
$ kubectl get endpointslices -l kubernetes.io/service-name=admin
NAME          ADDRESSTYPE   PORTS   ENDPOINTS
admin-wqt2v   IPv4          8080    10.244.2.220
```

#### Answer

The two ways end at different doors. `port-forward` connects **inside** the pod's network, to `localhost`. The Service sends packets to the pod's **address**. A program that listens only on 127.0.0.1 answers the first and refuses the second. So I look at where it listens:

```text
$ kubectl exec deploy/admin -- netstat -tln
Proto Recv-Q Send-Q Local Address           State
tcp        0      0 127.0.0.1:8080          LISTEN
```

**Fix:** listen on `0.0.0.0` (or on `[::]` in a cluster with IPv6). In most frameworks that's one setting, and the default for development is often `localhost`.

If the image has no `netstat`, the program's own log often has the line "listening on 127.0.0.1:8080". A debug container with `--target` works too.

**So it stays fixed:** a readiness probe with `httpGet`. The kubelet calls the pod's address, so the pod would never have become ready, and the rollout would have stopped. An `exec` probe that runs `curl localhost` inside passes and proves nothing.

I'd say it as a rule: `port-forward` tests the program. It doesn't test the Service, the NetworkPolicy or the address the program listens on.

### Q8. One DaemonSet can't resolve any Service name. All other pods can. What is special about it?

*Interviewer: "DNS is broken, but only for our node agent."*

```text
$ kubectl logs ds/node-agent --tail 1
wget: bad address 'menu-api'
$ kubectl exec toolbox -- wget -qO- http://menu-api
menu from menu
```

#### Answer

If one pod fails and its neighbour works, DNS itself is fine. I compare what the two use:

```text
$ kubectl exec toolbox -- cat /etc/resolv.conf
search shop.svc.cluster.local svc.cluster.local cluster.local
nameserver 10.96.0.10
$ kubectl exec ds/node-agent -- cat /etc/resolv.conf
nameserver 172.18.0.1
```

The agent uses the **node's** DNS server, which has never heard of our Services. Then I check two fields:

```text
$ kubectl get ds node-agent -o jsonpath='{..hostNetwork} {..dnsPolicy}'
true ClusterFirst
```

`hostNetwork: true` puts the pod in the node's network. For such pods, `ClusterFirst` is treated like `Default`, which means "take the node's file". The name of the setting promises the opposite.

**Fix:** `dnsPolicy: ClusterFirstWithHostNet`. After that, the same call worked.

The agent could reach the Service by its IP all the time. So the network was fine, and only the name was missing. That's a good test to separate the two.

**So it stays fixed:** I'd ask if it needs the host network at all. It can see the node's traffic, takes real ports of the node, and usual network policies don't apply to it. Log and metric agents often need only a `hostPath` or one `hostPort`.

### Q9. A NodePort answers on one node and times out on the other. Nobody has set up a firewall. Why?

*Interviewer: "Our own load balancer says that half of the nodes are dead."*

```text
node-1 menu from menu
node-2 curl: (28) Connection timed out after 3002 milliseconds
```

#### Answer

Normally each node accepts traffic for a NodePort and passes it on, wherever the pod is. If only some do, I look at where the pod runs and at one field:

```text
$ kubectl get pod menu -o wide
menu   1/1   Running   0   3m   10.244.2.213   node-1
$ kubectl get svc front -o jsonpath='{.spec.externalTrafficPolicy}'
Local
```

`Local` means: only pass traffic to pods on **this** node. Node 2 has none, so it drops the packets. It doesn't refuse, and that's why it looks like a firewall.

It isn't a mistake by itself. With `Local`, the pod sees the real address of the client, and a hop is saved. Somebody wanted the client's address for the logs.

**Fix:** there are two honest ways. With `Cluster`, every node answers, and the client's address is lost. I tested it, and both nodes answered. Or keep `Local`, and let the load balancer send traffic only to nodes that have a pod.

For a Service of type `LoadBalancer`, Kubernetes offers that check on its own port, `healthCheckNodePort`, and the cloud integrations use it. Our hand-made balancer doesn't know about it.

**So it stays fixed:** if we stay with `Local`, spread the pods over the nodes, because traffic is shared by node, not by pod. A node with three pods gets as much as a node with one.

### Q10. A pod has an environment variable that isn't in the manifest. You apply the manifest again, and it's still there. How do you explain it?

*Interviewer: "Customers saw test prices. The file in Git is clean."*

```text
$ kubectl exec deploy/prices -- env | grep -E 'FAKE|TTL'
CACHE_TTL=90
FAKE_PRICES=true
$ grep -c FAKE prices.yaml
0
```

#### Answer

`kubectl apply` doesn't make the object equal to the file. It changes what the file **says**, and removes only what an earlier `apply` had set. A field that came by another way isn't its business. Even `diff` says that all is well:

```text
$ kubectl diff -f prices.yaml; echo $?
0
```

But the object remembers who wrote each field:

```text
$ kubectl get deploy prices -o json --show-managed-fields | jq ...
{"manager":"kubectl-client-side-apply","env":["CACHE_TTL"]}
{"manager":"kubectl-set","time":"2026-12-27T06:46:58Z","env":["FAKE_PRICES"]}
```

Somebody used `kubectl set env` at that minute. The audit log knows who.

**Fix:** `kubectl set env deploy/prices FAKE_PRICES-`. The minus at the end removes it. `kubectl replace -f` also cleans up, because it writes the complete object. But everything that the file doesn't mention goes back to its default. A replica number set by an autoscaler becomes 1.

**So it stays fixed:** nobody has write access to production by hand, except for emergencies that expire.

> [!SENIOR]
> Don't promise that GitOps finds this. Argo CD, for example, normally compares only the fields that Git defines, so a variable that was added by hand can stay `Synced`. I'd test ours with exactly this case. A second check lists fields whose manager isn't our pipeline. It's a few lines with `--show-managed-fields`.

### Q11. A bad image was deployed to a StatefulSet. You applied the correct one, and the broken pod still doesn't recover. Why?

*Interviewer: "The object has the right image. The pod has the wrong one. It just stays like that."*

```text
$ kubectl get pods -l app=broker
broker-0   1/1     Running        0   39s
broker-1   1/1     Running        0   38s
broker-2   0/1     ErrImagePull   0   34s
```

#### Answer

I check my assumption first, that the correction arrived:

```text
$ kubectl get sts broker -o jsonpath='{..containers[0].image}'
registry.example.com/broker:1
$ kubectl get pod broker-2 -o jsonpath='{..containers[0].image}'
registry.example.com/broker:1.1
```

It did. A StatefulSet updates in order and waits until each pod is **ready** before it goes on. `broker-2` was made from the bad version and will never be ready. So the controller waits for a pod that can't recover, and doesn't replace it, although a better template exists.

A Deployment behaves differently: it creates a new ReplicaSet and removes the broken pod. The StatefulSet is careful on purpose, since a pod that isn't ready could be a database in the middle of a repair.

**Fix:** after the correction, delete the broken pod by hand.

```text
$ kubectl delete pod broker-2
$ kubectl get pods -l app=broker
broker-2   1/1     Running   0   6s
```

The disk stays, because it belongs to the claim and not to the pod. In this case the bad version never started, so it hasn't written anything. If it had been running and unhealthy, I'd first look at whether it holds the newest copy of the data.

**So it stays fixed:** the rollback runbook for StatefulSets has two steps, not one. And the update can start with one pod: `partition: 2` changes only `broker-2` until I say go.

### Q12. Someone deleted the volume claim of a running database. It shows "Terminating" and everything still works. What do you do?

*Interviewer: "They ran it in the wrong window ten minutes ago. Now they want to restart the pod to 'clean it up'."*

```text
$ kubectl get pvc
NAME           STATUS        VOLUME               CAPACITY   ACCESS MODES
archive-data   Terminating   pvc-08c3296f-ac57... 100Mi      RWO
```

#### Answer

"Nobody restarts anything." The data lives exactly as long as this pod.

```text
$ kubectl describe pvc archive-data | grep -E 'Finalizers|Used'
Finalizers:    [kubernetes.io/pvc-protection]
Used By:       archive-7c669c4c6-cvmlc
```

A finalizer keeps the claim while a pod uses it. The delete can't be taken back. When the pod ends, for any reason, the claim goes, and with the reclaim policy `Delete`, the disk goes too. So I change the policy of the **volume** first:

```bash
PV=$(kubectl get pvc archive-data -o jsonpath='{.spec.volumeName}')
kubectl patch pv "$PV" \
  -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
```

Now the disk survives. Then a backup: a dump by the database, and a snapshot of the disk, made at the storage provider. A `VolumeSnapshot` in Kubernetes may be refused, because its source claim is being deleted.

After that, in a planned pause, I scale the workload to 0. The claim disappears, and the volume is `Released`. It still remembers the ID of the old claim, so I remove that. The name stays, and it keeps the disk reserved: no other claim can take it.

```bash
kubectl patch pv "$PV" --type json \
  -p '[{"op":"remove","path":"/spec/claimRef/uid"},
       {"op":"remove","path":"/spec/claimRef/resourceVersion"}]'
```

Then I create the claim again, with the old name:

```yaml
kind: PersistentVolumeClaim
metadata: { name: archive-data }
spec:
  volumeName: pvc-08c3296f-...       # the old disk
  # access mode, class and size as before
```

I ran the complete sequence, and the old file was there after the restart.

> [!SENIOR]
> Removing the finalizer by hand is the most dangerous "fix" here: it deletes the claim at once, under a running database. For the time after: `Retain` as the default class for databases, no delete right on claims for people, and a restore that has been practised.

## Pitfalls and interview traps

> [!TRAP]
> **"I applied it, so it runs."** `configured` is only the API's answer. Compare the image and the age of the pods, or wait with `rollout status`.

> [!TRAP]
> **Trusting a green test that takes another way.** `port-forward` goes round the Service. An `exec` probe goes round the network. A shell runs scripts that the kernel refuses.

> [!TRAP]
> **Deleting pods until it works.** With a deleted claim, that destroys the data. With a crashing pod, it destroys the log. Know what the pod holds before you remove it.

> [!TRAP]
> **Looking only at what changed today.** A new Service, a pause or a manual variable can sleep for weeks until the next start. Ask "what is different since this pod last started?".

> [!TRAP]
> **Repairing by hand and stopping there.** The next apply or restart brings the fault back, or your repair becomes the next hidden difference. End with the change in Git.

## Recap

- Compare neighbours: file, object, pod, process. The fault sits where two of them differ.
- Services add variables such as `SHOP_PORT` to new containers. Switch it off with `enableServiceLinks: false`.
- No events and `UP-TO-DATE 0`: look for a paused Deployment.
- A mount hides the image's folder. Keep code, configuration and data in separate places.
- "Exec format error" is another processor or a script without `#!`.
- A hard anti-affinity needs more nodes than copies, a rollout with `maxSurge: 0`, or `matchLabelKeys`.
- Listening on 127.0.0.1 passes `port-forward` and fails for the Service.
- `hostNetwork` pods need `ClusterFirstWithHostNet` to find Services.
- `externalTrafficPolicy: Local` drops traffic on nodes without a pod.
- `apply` never removes what it didn't set. `--show-managed-fields` shows who did.
- A StatefulSet waits for a broken pod for ever. Correct the template, then delete that pod.
- A claim in "Terminating" lives only as long as the pod that uses it. Set the volume to `Retain` before anything else.
