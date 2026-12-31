---
title: Container and Kubernetes Security
summary: "A cluster seen by its defender: where an intruder comes in, what a stolen service account token can do and for how long, which audit lines give it away, and what to block at the door."
level: advanced
tags: [kubernetes, containers, detection, audit-log, falco]
checked: 2026-12-30
---

## Overview

The image is signed. The scanner found nothing. The pod runs without problems and has done so for weeks. And the audit log of the cluster has these three lines, all from the same second:

```text
who: system:serviceaccount:shop:web    agent: kubectl/v1.38.0
list  secrets  kube-system   403   203.0.113.24
list  secrets  (all)         403   203.0.113.24
list  secrets  shop          200   203.0.113.24
```

The name belongs to the web shop's own pods. But the shop is a Python program. It doesn't use `kubectl`, it has never asked for a Secret, and its pods don't have the address `203.0.113.24`.

Somebody has copied the **token** that Kubernetes puts into every pod by default, and is trying it from outside. Two doors were closed. The third gave them the database password of the shop.

No image scan could find this, because nothing in the image is wrong. Container security has three moments: what you build, what you let start, and **what happens while it runs**. Many companies are good at the first and blind in the third.

Interviewers ask for the hardening of a pod early on. The DevOps & Cloud track covers that in Access Control and Pod Security. Here the question is the next one: "an attacker is inside a container. What do they do, what do you see, and what stops them?"

## How it works under the hood

### The surface, seen by the defender

| Place | What an intruder wants there | What limits it |
| --- | --- | --- |
| Image and build | To be shipped by you | Signing, pinned digests, a small base |
| API server | To act as you or as a pod | Network limits, short tokens, RBAC |
| Admission | To start a pod with special rights | Policies that refuse it |
| Running container | A shell, tools, secrets in memory | Non-root, read-only disk, detection |
| Node | All pods on this machine | No privileged pods, updates |
| Cloud account | The role of the pod or the node | A role per service, blocked metadata |

A container isn't a small virtual machine. All containers of a node share one kernel, so a hole in the kernel or a setting such as `privileged` leads to the node. And a node sees the secrets of **all** pods that run on it.

A usual attack isn't an escape, though. It's quieter: a bug in the app gives a shell, the shell finds a token or a cloud role, and the rest is done through APIs with valid rights.

### What a stolen token is worth

Every pod gets a token for its **ServiceAccount**, unless you say no. It's a signed JWT. Decoded, one from a test cluster with version 1.37 says:

```json
{ "sub": "system:serviceaccount:shop:web",
  "iat": 1798645073,
  "exp": 1830181073,
  "kubernetes.io": {
    "pod": { "name": "web-78d6bbd5b9-q5llq" },
    "warnafter": 1798648680 } }
```

(Shortened.) Calculate `exp` minus `iat`: 31,536,000 seconds, which is **365 days**. Many people say "these tokens live for an hour". The pod asks for about an hour and the file is renewed all the time. But for old programs that read the file only once, Kubernetes signs the token for a year by default, and only makes a note in the audit log when one older than an hour is used. On EKS the limit is 90 days.

What saves you is the binding: the token belongs to **one pod**. When that pod is gone, the token is dead. In the test cluster, the copied token worked from outside, then the pod was deleted, and the next call said:

```text
error: You must be logged in to the server (Unauthorized)
```

So you end a stolen pod token by deleting its pod. Until the pod has shut down, 30 seconds at most by default, the token still works. Save what you need for the investigation first.

The token is only useful if the API server can be reached. A new EKS cluster has a **public** endpoint, open to all addresses, unless you set it otherwise.

### The audit log is your camera

The API server can write one JSON line for each request: who, what, from where, allowed or not. It's off by default on EKS and on clusters you build yourself, and there it needs a policy file. Without it, the three lines at the top wouldn't exist.

Two details from real records surprise people:

**`kubectl exec` is a `get`.** Newer clients open the connection with WebSockets, and that begins with a GET. A rule that looks for `verb: create` on `pods/exec` misses it. Look at the resource and subresource, and accept both verbs. (The right you need for it is `create` in both cases since version 1.35.)

**One exec makes two lines**, one when the connection begins and one when it ends (`ResponseStarted` and `ResponseComplete`). Count one kind, or your numbers double.

And one detail helps: for a pod's token, the record contains the pod name and an id of the token itself. You know exactly from which pod it was copied.

```mermaid
flowchart TD
  A["Request with a pod token"] --> B{"From a pod or node address?"}
  B -->|no| C["Alert: copied token"]
  B -->|yes| D{"A call this app makes?"}
  D -->|no| E["Alert: strange behaviour"]
  D -->|yes| F["Normal"]
```

### What happens inside: runtime detection

The audit log sees the API. It doesn't see a program that starts in a container. For that, an agent on each node watches system calls, today mostly with eBPF, small checked programs that run in the kernel. Falco is the well-known open source one. GuardDuty Runtime Monitoring and the big endpoint products do the same as a service.

Containers have a big advantage over laptops here: **they're boring.** A web container starts one program and then does the same thing for weeks. A shell in it, a new binary that wasn't in the image, a connection to the cluster API: each is worth a look. Falco has stable rules for all three.

Its limits: it needs high rights on every node, it costs some CPU, and it reports what already happened. And serverless containers without access to the node need the provider's own version.

### Admission: refuse, and leave a trace

Admission rules look at objects before they're saved. For a defender they do two jobs. They refuse what's never right, such as a privileged pod in the shop's namespace. And a refusal is a signal, because an ordinary developer rarely runs into that rule at 3 am.

They also cover more than new pods. `exec`, `attach` and debug containers pass admission too. So "nobody opens a shell in production" can be a rule of the cluster and not only a sentence in the wiki. The example is below.

The rules themselves are a target. Whoever can edit or delete a policy can switch it off, so give that right to one pipeline and alert on changes.

### Trust in images, and where it ends

The topic Registries and Image Security in the DevOps & Cloud track explains digests, signatures and SBOMs. For the cluster it comes down to one question at the door: **was this image released by our pipeline?** A policy engine such as Kyverno checks the signature and the identity that made it, before the pod may start.

It stops a pod with a miner image from the internet, and an image pushed from a laptop. It doesn't stop a hole in your own signed code, or a bad library that your pipeline built in faithfully. A signature says who released it. It doesn't say that it's good.

## In practice

### Which pods carry a token they don't need?

Start with a list. This shows each ServiceAccount whose token is mounted somewhere, with the number of pods:

```bash
kubectl get pods -A -o json | jq -r '
  .items[]
  | select([.spec.volumes[]?.projected.sources[]?.serviceAccountToken]
           | any)
  | .metadata.namespace + "/" + .spec.serviceAccountName' | sort | uniq -c
```

```text
      2 kube-system/coredns
      1 kube-system/kindnet
      1 kube-system/kube-proxy
      ...
      1 ops/default
      1 shop/web
```

System parts need theirs. `ops/default` and most web apps don't. One line in the pod removes it: `automountServiceAccountToken: false`.

If the app does need the API, give it a token of its own with a short life. A token that you mount yourself keeps the time you ask for:

```yaml
volumes:
  - name: api-token
    projected:
      sources:
        - serviceAccountToken: { path: token, expirationSeconds: 600 }
```

In the test it was valid for ten minutes, and the kubelet renews the file in time. The client must read the file again, which current client libraries do.

### Repair the role

The shop's role had been written for one settings file. Somebody added `secrets` "for later":

```diff
 rules:
   - apiGroups: [""]
-    resources: [configmaps, secrets]
-    verbs: [get, list]
+    resources: [configmaps]
+    resourceNames: [web-settings]
+    verbs: [get]
```

After that, `kubectl auth can-i list secrets` for this account says `no`, and the one file still works. With this role, the thief would have found a settings file.

### Find a copied token in the audit log

The same trick as with stolen cloud keys: group the calls of an identity by address and program. DuckDB reads the log file as it is:

```sql
SELECT "user".username AS who, sourceIPs[1] AS source,
       userAgent AS agent, count(*) AS calls,
       count(*) FILTER (responseStatus.code = 403) AS refused
FROM read_json('audit.log', format = 'newline_delimited',
               maximum_depth = -1, union_by_name = true)
WHERE stage = 'ResponseComplete'
  AND "user".username LIKE 'system:serviceaccount:shop:%'
GROUP BY ALL ORDER BY source;
```

From the test cluster, with the outside address replaced by a documentation address:

```text
who                             source        agent             calls refused
system:serviceaccount:shop:web  10.244.0.7    shop-web/2.4          3       0
system:serviceaccount:shop:web  203.0.113.24  kubectl/v1.38.0...    5       3
```

The rule for the alert: a ServiceAccount is used from an address that isn't a pod, a node or your own exit address. In a managed cluster, look first at which addresses the API server really sees for your pods. With a public endpoint it can be the NAT gateway and not the pod.

### No shell in production

Kubernetes can do this with its built-in policies. `CONNECT` is the operation behind exec and attach:

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata: { name: no-shell-in-production }
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CONNECT]
        resources: [pods/exec, pods/attach]
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [UPDATE]
        resources: [pods/ephemeralcontainers]
  validations:
    - expression: "'break-glass' in request.userInfo.groups"
      message: "No shell in production. Use the break-glass role."
```

The second rule matters. Without it, `kubectl debug` puts a new container with a shell next to the app, and the ban on exec is only half a ban. The binding says where it applies:

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata: { name: no-shell-in-production }
spec:
  policyName: no-shell-in-production
  validationActions: [Deny, Audit]
  matchResources:
    namespaceSelector: { matchLabels: { tier: production } }
```

Now even a cluster administrator is refused (output wrapped):

```text
$ kubectl -n shop exec deploy/web -- id
error: unable to upgrade connection: pods "web-78d6bbd5b9-l6tp9" is
forbidden: ValidatingAdmissionPolicy 'no-shell-in-production' ... denied
request: No shell in production. Use the break-glass role.
```

Someone in the group `break-glass` gets in. Your company login puts people there for an hour, with a reason, and the audit log has the name. In that log a refused try has the code 422, with the policy's name in the annotations. That's a ready-made alert.

It doesn't bind somebody who can start a new pod in the namespace, or who holds the right `nodes/proxy`, which reaches the node's own API and skips these checks. So in production, only the delivery pipeline or a GitOps controller creates workloads, and nobody gets `nodes/proxy`.

### A rule for one boring container

The general rules of Falco fit everybody. The strongest rule fits one app, because you know what it does:

```yaml
- rule: Unexpected program in shop web
  desc: The web container only ever runs Python.
  condition: >
    spawned_process and container
    and k8s.ns.name = "shop" and container.name = "web"
    and not proc.name in (python, python3)
  output: >
    New program in shop web | program=%proc.name parent=%proc.pname
    command=%proc.cmdline user=%user.name pod=%k8s.pod.name
  priority: WARNING
  tags: [shop, container]
```

Falco's own check (`falco -V`) accepts it, which proves only the syntax. Start the app with it once: if `gunicorn` or a start script launches Python, that name belongs in the list. A name can also be faked, so this catches the usual case and not every case. And an app that is taken over inside Python starts no new program. That's why you also watch the network and the API.

### The cheapest three alerts

If you build only three on the audit log, take these:

1. A new binding to `cluster-admin`, by anybody except your pipeline.
2. Secrets listed by an identity that has never done it before.
3. A pod with `privileged`, `hostPID` or a `hostPath` outside the system namespaces.

> [!SENIOR]
> Decide where your wall is, and say it. A namespace is a wall against mistakes. It's a weak one against an attacker, since all pods share nodes and a kernel. If two groups must not trust each other, such as customers who run their own code, give them separate nodes with a sandboxed runtime, or separate clusters. That costs money and work each month. So ask who would write the letter to the customers if the weaker wall falls, and let that person choose.

## Pitfalls and interview traps

> [!TRAP]
> **"Our images have zero findings, so the cluster is safe."** A scanner knows published holes in packages. It doesn't know your code, your roles, your tokens or what runs right now.

> [!TRAP]
> **"Pod tokens expire after an hour."** The file is renewed each hour. The old copy is accepted for up to a year by default, and for 90 days on EKS, as long as the pod exists. Delete the pod to kill it.

> [!TRAP]
> **Kill the suspicious pod and go home.** The controller starts a fresh one with the same hole. First keep evidence and isolate, then delete, and close the way in.

> [!TRAP]
> **A policy only for Deployments.** Pods also come from Jobs, StatefulSets, DaemonSets and from hand. Pods are what runs in the end, so check pods, and use rules for the others only for a friendlier message.

> [!TRAP]
> **Secrets in the audit log.** Record Secrets with the level `Metadata`. With `Request` or `RequestResponse`, their values are in the log, and now the log is a treasure too.

## Interview questions

### Q1. How is the security of a container different from that of a virtual machine?

A virtual machine has its own kernel, and a hypervisor with a small interface stands between it and the host. A container is a normal process on the host's kernel, with a limited view and limited rights. So the wall is thinner: a kernel hole or a wrong setting can lead to the node and to everything on it.

On the other side, a container is easier to watch. It has one task, it changes only by a new image, and I can make its disk read-only. Anything unexpected stands out.

In practice, few attacks I plan for are kernel escapes. It's an app bug, then a token or a cloud role, then valid API calls.

So I harden the pod, keep nodes updated, and put most work into small rights for each service. If I must run code from strangers, I add a stronger wall: a sandboxed runtime or own nodes.

### Q2. An attacker has a shell in one of your web pods. What can they reach?

First what the app has: its environment variables, its files, its memory, and the database connection.

Then its identities. If the ServiceAccount token is mounted, they can ask the cluster API with the rights of that account. If the pod has a cloud role, they can use that as well. If the metadata address of the node isn't blocked, perhaps even the node's role.

Then the network. Without network policies, every pod in the cluster can be reached, also databases and internal tools without a login.

And if the pod is privileged or mounts the host's disk, the node, with all secrets of the pods there.

I'd limit each of these: no token if it isn't needed, a small cloud role, default deny in the network, the restricted pod level. Then a shell in a web pod is a problem of the web app and not of the company.

### Q3. How long does the token of a Kubernetes pod live, and how do you revoke it?

There are two answers, and the second one surprises people. The pod asks for about one hour, and the kubelet renews the file. But by default the API server signs it for a year, for old programs that read the file only once. On EKS it's 90 days. After the first hour, use of the old token only leaves a note in the audit log.

I can't revoke a single token by name. But it's bound to its pod. When I delete the pod, the token stops working as soon as the pod has shut down. Deleting the ServiceAccount also ends all of its tokens, and removing the role binding makes them useless.

So in an incident I save the evidence, delete the pod, and shrink the role.

Before an incident I don't mount tokens into apps that don't need them. For those that do, I mount one with a short life explicitly, and then the short time is real.

### Q4. What would you alert on in a Kubernetes audit log?

A few things that are nearly never right. A new binding to `cluster-admin`, or a role with stars, not made by our pipeline. Secrets being listed by an identity that never did it. A privileged pod or one that mounts the host. An `exec` into a production pod. Requests allowed for the anonymous user. A ServiceAccount used from an address outside the cluster.

For exec I match the subresource and accept the verbs `get` and `create`, because new clients use `get`.

I also count refusals: an identity that gets many 403s for different resources is looking around.

Before any of it I check that the log is on, since on EKS it isn't by default, and that Secrets are recorded without their content.

I'd tune with two weeks of our own data. Controllers and monitoring make a lot of noise, and they need precise exceptions.

### Q5. What is wrong with this rule, which should find shells opened in pods?

```yaml
detection:
  selection:
    verb: create
    objectRef.resource: pods
    objectRef.subresource: exec
    responseStatus.code: 101
  condition: selection
```

It wants the verb `create`. Current `kubectl` versions open exec with WebSockets, which starts as a GET, so the audit record says `get`. The rule sees only old clients and misses nearly everything. I'd accept both verbs.

It finds only `exec`. `attach` gives access to a running process, and `kubectl debug` adds a container with a shell, which the log shows as a `patch` of `pods/ephemeralcontainers`. I'd include both.

It finds only successful tries, code 101. If we have a policy that forbids shells in production, the refused tries have another code, 422 for the built-in policies, and they're interesting too.

And a request can be logged at more than one stage, so I'd pick one stage to avoid double alerts.

Then I'd test it: open a shell in a test pod and look if the alert comes.

### Q6. What does runtime detection add when you already scan images and use admission policies?

It sees what happens after the start. Scanning and admission look at the image and the settings. A hole in our own code, used on a Tuesday, changes neither.

An agent on the node watches system calls and reports behaviour: a shell in a web container, a program that wasn't in the image, a read of sensitive files, a connection to the cluster API.

For containers this works better than for laptops, because each has a narrow normal life. I can write a rule for one service: only these programs, only these destinations.

The costs are real. The agent has high rights on every node, so I check its supplier and updates. It takes some CPU. Somebody must answer the alerts. And it detects, it doesn't prevent, unless I let it kill processes, which I'd do only for very clear cases.

If I had to choose the order: small rights first, audit log second, runtime agent third.

### Q7. Your cluster's API server is reachable from the whole internet. Is that a problem?

It's an unnecessary risk and not an open door by itself. Requests still need a valid identity, and anonymous users can do almost nothing in a normal set-up.

What it changes is the value of a leak. A copied token or kubeconfig works from anywhere in the world. And if a serious hole in the API server is published, everybody can try it on the same day.

I'd limit it. The best is a private endpoint, reached through the company's access system or from the build network. If that isn't possible at once, a list of allowed addresses is a quick first step on a managed service.

Before I switch, I find out who uses it: pipelines on hosted runners, monitoring from outside, developers at home. The usual accident is that deploys stop.

And I'd alert on uses of pod identities from outside addresses, which is worth having in both cases.

### Q8. How do you make sure that only your own images run in production?

I check it where pods are admitted. The pipeline signs the digest of each image with its own identity. A policy in the cluster verifies for every pod that the image comes from our registry, has a digest, and carries a signature made by the release workflow of our repository. "Is signed" alone isn't enough, since anybody can sign.

Init containers and debug containers must be included, and system images need their own rule, or the cluster can't repair itself.

I'd run it in warning mode for some weeks, because old images and vendor charts will fail.

There's an availability question. If the check needs an outside service and that's down, new pods can't start, perhaps in the middle of an outage. So I'd plan for that: copies of the needed data inside, and a documented emergency switch with an alarm.

It proves the origin. For the quality of the content I still need reviews and scans.

### Q9. A runtime alert says that a shell was started in a payment pod in production. It's 2 pm. What do you do?

First I ask whether it was us. The audit log shows if somebody ran exec on this pod in that minute, and who. If it's a colleague with a ticket, I note it and improve the way they do such work.

If there's no exec, the shell came from inside the app, and I treat it as an attack. I isolate the pod with a network policy and take its label away, so that the service sends it no traffic and a clean one replaces it. I don't delete it yet.

I collect: processes, network connections, files that changed, the logs. Then I look at what its identities did, the ServiceAccount in the audit log and the cloud role in CloudTrail, and I block those sessions.

Then I delete the pod, which also ends its token.

The replacement has the same hole. So in parallel somebody searches the way in and limits it, with a filter or a rollback. A person informs the payment owner, because there may be a duty to report.

### Q10. Security wants to forbid all shells in production. The developers say that they can't work then. How do you solve it?

Both have a point. A shell in production can change anything without a trace in Git, and it can read customer data. But without any access, an outage takes longer.

I'd ask what the shells were used for in the last month. The audit log tells me. Often it's reading a log, checking a setting, or running a small repair. For the first two we can build something better: good logs, a page with the effective settings. Repairs become jobs that go through review.

Then I'd forbid it by policy with an exception: a break-glass group, joined for an hour with a reason, visible to the team. Not a request that somebody approves tomorrow, but access now and a look afterwards.

I'd start in warning mode for two weeks and share the numbers.

The measure of success is that break-glass is used rarely and never discussed. If it's used daily, the tooling is missing something, and I'd rather fix that than argue.

### Q11. You take over 12 clusters with 150 teams. What is your plan for security in the first half-year?

I'd find the state first. For each cluster: is the audit log on, who is cluster-admin, is the API public, how many privileged pods, how old is the version. That's a table in the first two weeks.

Month one and two: visibility and the big holes. Audit logs into the central store, three to five alerts, old administrators removed, API endpoints limited.

Then I change defaults and not teams. New namespaces come with the restricted level, default deny in the network, no mounted token, and a cloud role per service. For existing ones I switch on warnings, publish who has what, and go by risk.

In the last part, image signatures and runtime detection, first on the clusters with payment and personal data.

I'd avoid a big-bang policy. One blocked release on a Friday costs me the trust of 150 teams.

I'd report few numbers: administrators, privileged pods, share of namespaces on the restricted level, and the time from a test attack to an alert.

## Problem solving

### Problem 1: Read the night

A cluster for a clinic's booking system. The audit log shows, shortened:

```text
01:02:11 get    configmaps        booking      sa:booking:api      10.244.3.18
01:40:07 list   secrets           booking      sa:booking:api      10.244.3.18  403
01:40:09 create pods              booking      sa:booking:api      10.244.3.18  403
01:40:31 get    configmaps        booking      sa:booking:api      10.244.3.18
01:44:50 list   secrets           booking      sa:booking:backup   10.244.3.18
01:45:12 get    pods/exec db-0    booking      sa:booking:backup   10.244.3.18  101
```

What happened? What do you do first, second, third? What would have stopped it?

#### Solution

The address is the key. All lines come from the pod `10.244.3.18`, the API pod. At 01:40 it does two things that it never did, and both are refused. Then it reads the settings once more, and four minutes later the same pod speaks with **another** identity, `backup`. So somebody probably has a shell in the API pod and found a token of the backup account in those settings. With it they listed all Secrets of the namespace and opened a session in the database pod.

**First:** cut the API pod from the network and from its service. Note its name and node.

**Second:** make `backup` useless. Delete its role binding. The token didn't come from a live backup pod, so there may be no pod to delete. If it's an old token stored in a Secret, delete that Secret.

**Third:** treat all Secrets of the namespace as read and the database as touched. Change the passwords, look at the database log for 01:45 and later. Clinic data means that the people for law and data protection are called tonight.

**What would have stopped it:** no token in a settings file, and no long-lived tokens at all. A backup account that can't list Secrets or open a shell. A policy against exec. And an alert on the 403 at 01:40, almost five minutes before the damage.

## Recap

- Three moments: what you build, what you let start, what happens while it runs.
- The usual way isn't an escape. It's an app bug, a token or cloud role, and valid API calls.
- A mounted pod token is accepted for up to a year (90 days on EKS), and it dies with its pod.
- Don't mount tokens into apps that don't call the API. Give the others small roles and short tokens.
- The audit log is often off by default. Turn it on, with Secrets at `Metadata`.
- `kubectl exec` appears as `get`. Match the subresource and both verbs.
- A ServiceAccount used from outside the cluster is a strong signal.
- Admission can refuse shells and debug containers too, and each refusal is a signal.
- A signature proves who released an image, not that it's good.
- Containers are boring. Use that: anything new in them is worth a look.
