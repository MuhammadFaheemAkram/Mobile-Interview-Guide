---
title: Access Control and Pod Security
summary: "Who may do what in a cluster, how a harmless-looking right leads to every Secret, and the settings that keep one hacked pod from becoming a hacked cluster."
level: senior
tags: [kubernetes, security, rbac, pod-security, network-policy]
checked: 2026-12-27
---

## Overview

An auditor asks a simple question: can the build robot read the payroll password? The team checks, and the answer looks clear.

```text
$ kubectl -n shop auth can-i get secrets \
    --as=system:serviceaccount:shop:ci
no
```

The robot may only create pods and read their logs. Then a colleague, using only the robot's account, starts a pod that prints one environment variable:

```text
$ kubectl -n shop logs report --as=system:serviceaccount:shop:ci
example-only
```

That's the password. The robot never read the Secret. It asked for a pod that uses the Secret, and the cluster filled it in.

So the question isn't only "who may read this?" but "what can someone reach with the rights they have?" Kubernetes answers in four layers:

- **Who are you?** Authentication.
- **What may you ask for?** Authorisation, almost always RBAC.
- **Is this object acceptable?** Admission: rules about the content, such as "no root containers".
- **What can the running container touch?** The kernel, the network, the cloud account.

Interviewers rarely want YAML from memory. They ask you to give a team access, to harden a pod, or to say what an attacker can do from inside one. They listen for whether you know the paths around a rule as well as the rule.

## How it works under the hood

### A request passes three gates

Everything in a cluster goes through one door, the API server: you, the pipeline, the controllers, the nodes.

```mermaid
flowchart TD
  A["Request"] --> B["Who is it?"]
  B -->|unknown| X["401"]
  B --> C["Is it allowed?"]
  C -->|no| Y["403"]
  C --> D["Admission rules"]
  D -->|refused| Z["403 or 422 with a reason"]
  D --> E["Saved in etcd"]
```

The difference between the codes saves time. **401** means the cluster doesn't know you: an expired or broken token. **403** means it knows you and says no, and the message names the user, the verb and the resource. A refusal by admission is usually a 403 too, with the rule in the text. The built-in admission policies answer **422** by default.

Admission never runs for `get` or `list`, so it can't hide anything from a reader.

### Two kinds of identity

Kubernetes has **no user objects**. You can't create a person with `kubectl`. People come from outside: your company login through OIDC, or the cloud's own system. On EKS, **access entries** connect an IAM role to rights in the cluster. The older `aws-auth` ConfigMap, which many articles still teach, is deprecated.

Some clusters hand out client certificates, such as kubeadm's `admin.conf`. A certificate **can't be revoked** in Kubernetes. If one leaks, you wait until it expires or replace the certificate authority. Don't give them to people.

Programs in the cluster use a **ServiceAccount**. Every pod has one. If you name none, it's the one called `default` in its namespace, and a token is placed in `/var/run/secrets/kubernetes.io/serviceaccount/`. That token is a signed JWT, tied to one pod, and it stops working when the pod is deleted.

A pod that never calls the Kubernetes API doesn't need it. Most web services never do: set `automountServiceAccountToken: false`.

### RBAC: four objects and no "deny"

**RBAC** is role-based access control. A role is a list of rights. A binding gives the role to somebody.

| Object | Reach |
| --- | --- |
| Role | Rights inside one namespace |
| ClusterRole | Rights for the whole cluster, or a template to reuse |
| RoleBinding | Gives a Role or ClusterRole in one namespace |
| ClusterRoleBinding | Gives a ClusterRole everywhere |

Rights only add up. There's **no deny rule**. If somebody has too much, find the binding that gives it and remove it. A second role can't take anything away.

Four built-in ClusterRoles are meant for people. `view` reads most things but not Secrets. `edit` changes workloads and does include Secrets and `pods/exec`. `admin` adds roles inside a namespace. `cluster-admin` can do everything.

Names after a slash are separate rights. `pods` doesn't include `pods/log` or `pods/exec`.

### Rights that are bigger than they look

This is the part that separates a senior answer. Some rights give you other rights:

| Right | What it really gives |
| --- | --- |
| Create pods, Deployments or Jobs | Every Secret, volume and ServiceAccount in that namespace |
| `list` or `watch` on Secrets | The full contents, not only the names |
| `pods/exec` | Whatever the running app can do |
| `create` on `serviceaccounts/token` | The identity of that account |
| `escalate`, `bind`, `impersonate` | Rights you don't have yet |
| `nodes/proxy` | Close to root on the nodes. Old monitoring agents ask for it. Use `nodes/metrics` |

Kubernetes protects one of these by itself. A user who may edit roles can't write a role with more rights than they hold:

```text
Error from server (Forbidden): roles.rbac.authorization.k8s.io "getsec"
is forbidden: user "system:serviceaccount:shop:ed" ... is attempting to
grant RBAC permissions not currently held:
{APIGroups:[""], Resources:["secrets"], Verbs:["get"]}
```

It doesn't protect the first row. So treat the **namespace as the security border**: whoever can start a workload in it owns everything in it. Payroll and the build robot belong in different namespaces.

### What a container can do to its node

Containers share the node's kernel. With a few settings in its YAML, a pod can become the node: `privileged: true`, `hostPID`, or a `hostPath` volume that mounts `/`.

**Pod Security Standards** are three ready-made levels:

- **privileged**: no limits, for system agents.
- **baseline**: blocks the known ways onto the node.
- **restricted**: also requires a non-root user, no extra kernel rights, and a filter on system calls.

You switch a level on with a label on the namespace, in three modes: `enforce` refuses the pod, `warn` tells the person who applies it, `audit` writes it to the audit log. They can be combined, which is how you introduce a stricter level without breaking anyone.

> [!NOTE]
> **User namespaces** (`hostUsers: false`, stable since 1.36) make root inside the container an ordinary, powerless user on the node. The application notices nothing. You must ask for it in each pod, and the node needs a recent kernel and runtime.

### Your own rules: admission policies

The standards don't know your company's rules, such as "images only from our registry". For those, write an **admission policy**.

Since 1.30 this is built in: a `ValidatingAdmissionPolicy` holds a condition in CEL, a small expression language, and the API server evaluates it itself. `MutatingAdmissionPolicy`, which changes objects, followed in 1.36.

Before that you needed a webhook: a service of your own which the API server calls for every write that matches. Tools such as Kyverno and OPA Gatekeeper work this way, and they still do more: they check image signatures, create objects and report on existing ones. (Kyverno 1.20 removed the old `ClusterPolicy` type in November 2026, so many examples on the web no longer work.)

A webhook can fail. If it's down and set to `failurePolicy: Fail`, nobody can deploy, sometimes not even its own fix.

### The network is open until you close it

By default every pod can talk to every pod, in every namespace. A **NetworkPolicy** changes that. It selects pods and lists what may come in or go out.

Two rules explain its behaviour. A pod that no policy selects is open. As soon as one selects it for a direction, everything in that direction is refused except what some policy allows. The policies add up, and there's no order.

### An identity in the cloud

A pod that reads a bucket needs AWS rights. The bad way is an access key in a Secret: it never expires and it gets copied. The other bad way is to give the rights to the node, because then every pod on it has them.

The right way gives the ServiceAccount its own cloud role. On EKS that's **Pod Identity** (an agent on each node hands out temporary keys, one role can serve many clusters) or the older **IRSA** (the cluster's own OIDC issuer is registered in IAM). Google and Azure call theirs workload identity.

Also block pods from the node's metadata address, `169.254.169.254`. Otherwise a pod can ask there for the node's own role. On EC2, requiring IMDSv2 with a hop limit of 1 does it for all pods except those on the host's network.

## In practice

### Give a pipeline the least it needs

A deploy robot shouldn't create any workload it likes. Let it change the image of one Deployment:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { name: deploy-shop, namespace: shop }
rules:
  - apiGroups: [apps]
    resources: [deployments]
    resourceNames: [shop]
    verbs: [get, list, watch, patch]
  - apiGroups: [apps]
    resources: [replicasets]
    verbs: [get, list, watch]
```

This is better, not perfect. Whoever can patch a Deployment can change its command and mount any Secret of the namespace. To close that, let the pipeline write to Git and let a controller in the cluster apply it, so that no outside robot has rights at all.

### Ask who can do what

```bash
kubectl auth can-i --list -n shop --as=system:serviceaccount:shop:ci
kubectl auth can-i create pods/exec -n shop --as=dev@example.com
```

`can-i` starts from a person. For the other direction, "who is cluster-admin?", read the bindings:

```bash
kubectl get clusterrolebindings -o json | jq -r '
  .items[] | select(.roleRef.name=="cluster-admin")
  | .metadata.name + " -> " +
    ([.subjects[]? | .kind + ":" + .name] | join(", "))'
```

```text
cluster-admin -> Group:system:masters
kubeadm:cluster-admins -> Group:kubeadm:cluster-admins
```

On an old cluster this list is long, and half of the names have left the company. Members of `system:masters` skip RBAC completely, so no binding change can stop them.

### A pod that passes "restricted"

Start with a plain `nginx:1` Deployment in a namespace that warns. The message is a to-do list:

```text
Warning: would violate PodSecurity "restricted:latest":
allowPrivilegeEscalation != false (...),
unrestricted capabilities (... capabilities.drop=["ALL"]),
runAsNonRoot != true (...),
seccompProfile (... "RuntimeDefault" or "Localhost")
```

The pod part of a Deployment that fixes all four, and goes two steps further:

```yaml
spec:
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    fsGroup: 10001
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: web
      image: python:3.14-slim
      command: [python, -m, http.server, "8080", -d, /tmp]
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: { drop: [ALL] }
      volumeMounts: [{ name: tmp, mountPath: /tmp }]
  volumes:
    - name: tmp
      emptyDir: { sizeLimit: 64Mi }
```

Look from inside to prove it:

```text
$ kubectl -n shop exec deploy/web -- sh -c \
    'id; touch /app.txt; grep -E "CapEff|NoNewPrivs" /proc/self/status'
uid=10001 gid=10001 groups=10001
touch: cannot touch '/app.txt': Read-only file system
CapEff:	0000000000000000
NoNewPrivs:	1
```

- `CapEff` all zeros: no special kernel rights at all.
- The read-only disk means that an attacker can't drop a program next to yours. Most apps need one writable folder, usually `/tmp`.

### Turn a level on without breaking the shop

Never go straight to `enforce`. Ask the server first, with a dry run:

```text
$ kubectl label ns kube-system --dry-run=server --overwrite \
    pod-security.kubernetes.io/enforce=baseline
Warning: existing pods in namespace "kube-system" violate the new
PodSecurity enforce level "baseline:latest"
Warning: kindnet-92s4m (and 2 other pods): non-default capabilities,
host namespaces, hostPath volumes
...
```

Then set `warn` and `audit`, give the teams a date, and enforce. Running pods aren't stopped. They fail at their **next** start, perhaps weeks later, when a node is replaced.

### A rule of your own

Only images from the company registry, pinned by digest:

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata: { name: pinned-images }
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: [apps]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [deployments]
  validations:
    - expression: >-
        object.spec.template.spec.containers.all(c,
        c.image.startsWith('registry.example.com/') &&
        c.image.contains('@sha256:'))
      message: "Use registry.example.com and pin the image by digest."
```

The policy does nothing until a **binding** says where it applies and how hard:

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata: { name: pinned-images }
spec:
  policyName: pinned-images
  validationActions: [Warn, Audit]
  matchResources:
    namespaceSelector: { matchLabels: { tier: production } }
```

Change `[Warn, Audit]` to `[Deny]` when the warnings have stopped. Then the reply is a clear one:

```text
error: failed to create deployment: deployments.apps "test" is forbidden:
ValidatingAdmissionPolicy 'pinned-images' ... denied request: Use
registry.example.com and pin the image by digest.
```

This example has two holes on purpose: it ignores `initContainers`, and it ignores StatefulSets, Jobs and plain pods. A real one needs both.

### Default deny, with DNS

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: default-deny, namespace: shop }
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: allow-dns, namespace: shop }
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector:
            matchLabels: { kubernetes.io/metadata.name: kube-system }
          podSelector: { matchLabels: { k8s-app: kube-dns } }
      ports:
        - { protocol: UDP, port: 53 }
        - { protocol: TCP, port: 53 }
```

Forget the second one, and every name lookup in the namespace fails. (With a DNS cache on each node, pods ask that address instead, so allow it too.) After these two, add one small policy for each real connection: web to API, API to database. With default deny in both directions, a connection needs **two** permissions: out at the sender, in at the receiver.

### The audit log: who did that?

The API server can write one JSON line per request. A policy file decides how much, and the first rule that matches wins:

```yaml
apiVersion: audit.k8s.io/v1
kind: Policy
omitStages: [RequestReceived]
rules:
  - level: Metadata
    resources:
      - { group: "", resources: [secrets, configmaps, serviceaccounts/token] }
  - level: Request
    verbs: [create, update, patch, delete]
    resources: [{ group: rbac.authorization.k8s.io }]
  - level: Metadata
```

`Metadata` for Secrets matters: with `Request`, the log itself would contain the passwords. One shortened line:

```json
{ "level": "Metadata", "verb": "get",
  "user": { "username": "ci@example.com" },
  "objectRef": { "resource": "secrets", "name": "payroll-db" },
  "responseStatus": { "code": 200 } }
```

On EKS this log is **off by default** and has a price per gigabyte in CloudWatch. You can't switch it on for last week, so do it before you need it.

## Pitfalls and interview traps

> [!TRAP]
> **"The developer can't read Secrets, I checked with can-i."** If they can create a pod or run `exec` in the namespace, they can. Base your answer on the namespace, not on the verb `get`.

> [!TRAP]
> **The Deployment that was "created" and has no pods.** Pod Security refuses pods, not Deployments. `kubectl apply` prints success, the Deployment shows `0/1`, and the reason stands only in the events of the ReplicaSet. A pipeline that ends after `apply` reports green.

> [!TRAP]
> **A NetworkPolicy that nobody enforces.** The API server saves it, but the network plugin does the work. On a test cluster whose nodes lacked the kernel support, all policies were listed, no command showed an error, and a pod that should have been blocked still got its page. Always test with a connection that must fail.

> [!TRAP]
> **`runAsNonRoot: true` alone.** The kubelet doesn't change the user, it only checks. An image that runs as root then stays in `CreateContainerConfigError` with "container has runAsNonRoot and image will run as root". Set `runAsUser`, or build the image with a numeric `USER`.

## Interview questions

### Q1. What is the difference between authentication, authorisation and admission in Kubernetes?

They're three gates in the API server, in this order.

Authentication finds out who sends the request: a person through the company login or the cloud, or a pod through its ServiceAccount token. A failure is a 401.

Authorisation asks if this identity may use this verb on this resource, in this namespace. That's normally RBAC, and a failure is a 403.

Admission looks at the content of a write. The user may create pods, but this pod runs as root, so it's refused, usually with a 403 or 422 that names the rule. Admission can also add default values.

In practice the codes tell me where to look. With a 401 I check the token and the account I'm using. With a 403 I read the message, because it says whether RBAC or an admission rule refused.

### Q2. Role, ClusterRole, RoleBinding, ClusterRoleBinding: explain them with an example.

A Role lists rights in one namespace. A ClusterRole lists rights without a namespace. A binding gives one of them to a user, a group or a ServiceAccount.

The combination that people forget is a ClusterRole with a RoleBinding. I write "developer" once as a ClusterRole, and bind it in each team's namespace. Then the payments team has it only in `payments`.

A ClusterRoleBinding gives the rights everywhere, including in namespaces created later, so I use it rarely: for a monitoring agent that reads all pods, or for the platform team.

There's no deny rule. If somebody can do too much, I search for the binding that allows it and remove that.

### Q3. A developer has only "create pods" in a namespace. What can they reach?

Almost everything in that namespace. A pod can mount any Secret and any volume there, and it can run as any ServiceAccount there. So the developer starts a pod that prints a Secret, although `get secrets` is refused.

If nothing limits the pod's settings, it goes further. A pod with a `hostPath` mount of the root disk, or a privileged one, can take over the node, and with it the identities of all pods on that node.

So I do three things. I treat a namespace as one trust zone and split teams and sensitive apps. I enforce at least the baseline Pod Security level, which closes the way to the node. And I keep powerful ServiceAccounts out of namespaces where people can start workloads.

### Q4. What does this message mean, and what do you do?

```text
Error from server (Forbidden): secrets "payroll-db" is forbidden:
User "system:serviceaccount:shop:ci" cannot get resource "secrets"
in API group "" in the namespace "shop"
```

Authentication worked: the cluster knows the caller as the ServiceAccount `ci` in `shop`. Authorisation said no. The empty API group is the core group, where Secrets and pods live.

Before I add a right, I ask why the program needs it. Often the answer is that it doesn't: the Secret could be mounted into the pod, or the program runs under the wrong account.

If the need is real, I add a Role with `get` on `secrets`, limited by `resourceNames` to this one Secret, and a RoleBinding. I don't add `list`, because `list` returns the contents of all of them. I check with `kubectl auth can-i` and the `--as` option.

### Q5. How would you harden a normal web service pod?

I aim for the restricted level and check from inside the container.

- A non-root user with a number, and `runAsNonRoot`.
- `allowPrivilegeEscalation: false` and all capabilities dropped.
- The seccomp profile `RuntimeDefault`, which blocks rare system calls.
- A read-only root disk with a small `emptyDir` for `/tmp`.
- No ServiceAccount token, unless the app calls the Kubernetes API.
- A memory limit, so that it can't take the node down.

Around it: a small image without a shell, a NetworkPolicy that allows only the needed connections, and its own cloud role.

The aim is that an attacker inside the app finds no tools, no token and no way to the next system.

### Q6. What is wrong with this manifest?

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: { name: dashboard }
subjects:
  - kind: ServiceAccount
    name: default
    namespace: monitoring
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: cluster-admin
```

It gives full control of the whole cluster to the `default` ServiceAccount of `monitoring`. Every pod there that names no account of its own uses `default`, and gets the token mounted automatically. One bug in any of those pods, for example one that reads a file for an attacker, and the cluster is lost.

I would create a separate ServiceAccount for the dashboard and bind it to `view`, which doesn't include Secrets. Then I would check the audit log for what the `default` account did while this existed, because deleting the binding doesn't undo that.

### Q7. How does a pod get access to an S3 bucket without a stored key?

The pod's ServiceAccount is connected to an IAM role. On EKS I use Pod Identity: an agent on each node gives the pod temporary credentials for that role, and the AWS SDK finds them by itself. The older way, IRSA, uses a token signed by the cluster, which AWS checks against the cluster's OIDC issuer. Fargate and Windows pods still need that one.

Nothing long-lived exists that could leak, each app has only its own rights, and CloudTrail shows which role was used.

Two mistakes to avoid: giving the rights to the node's role, because then all pods on the node have them, and leaving the metadata address open to pods, because that role can be fetched there.

### Q8. You enforce the restricted level on a namespace. The deploy is green, but the new version never appears. What happened?

Pod Security checks pods. The Deployment object itself was accepted, with a warning that nobody reads in a pipeline log. The ReplicaSet then tried to create a pod, was refused, and tries again and again.

I would see it with `kubectl get deploy`, which shows zero up-to-date pods, and with `kubectl describe rs`, where the event says `violates PodSecurity "restricted:latest"` and lists the missing settings.

The old pods still run, so users notice nothing.

Two fixes: the pipeline must wait with `kubectl rollout status` and fail on a timeout, and new levels start with `warn` and `audit` before `enforce`.

### Q9. How do you introduce NetworkPolicies in a cluster that has run without them for years?

Slowly, and with data. First I check that the network plugin enforces policies at all, with a test connection that must fail.

Then I collect the real connections, from flow logs of the plugin or from service mesh data, for at least a week, so that weekly jobs are included. I start with one quiet namespace: allow DNS, allow what I saw, then default deny. I do ingress before egress, because egress breaks more: DNS, cloud APIs, webhooks.

I keep a prepared way back. Deleting the deny policy opens the namespace in seconds, and the person on call must know that.

### Q10. An alert says that a web pod in production may be compromised. What do you do in the first 30 minutes?

First I contain it without destroying evidence. I remove the pod's Service label, so it gets no traffic and the Deployment starts a clean one. I also remove the labels that the allow policies select, and select the pod with a policy that allows nothing. Policies add up, so an empty one doesn't cancel an allow rule that still matches. I don't delete the pod: its memory and disk are evidence.

Then I ask what it could reach. Which ServiceAccount, and what can that account do? Which Secrets were mounted? Which cloud role? I replace those credentials, starting with the database and the cloud, and I look at the audit log and CloudTrail for their use since the first sign.

If the pod was privileged or had a host mount, I treat the whole node as lost: cordon it, keep a disk snapshot, and replace it.

After that comes the way in. The clean copy has the same hole.

> [!SENIOR]
> Say early who else you call. A possible leak of customer data has legal deadlines, so security and legal people join in the first hour, not after the technical work.

### Q11. Twenty teams share a cluster and all want admin rights. What do you propose?

I'd ask what they can't do today. Usually it's three things: see logs, restart something and debug at night.

So each team gets a namespace per environment, with the company's groups bound to roles: broad rights in staging, read-only plus restart in production. Changes in production go through Git, so there's a review and a history. Nobody needs a permanent admin account for that.

For emergencies there's a separate role, taken for an hour, with a reason, and it sends a message to a channel. It must be quick, otherwise people keep secret admin accounts.

The namespace comes from a template with quota, Pod Security level and default deny. If a team really needs cluster-wide objects or custom controllers, it may need its own cluster, and I would say that openly, with the cost.

## Problem solving

### Problem 1: Policy without a way back

A webhook-based policy engine runs with one replica, `failurePolicy: Fail`, and matches all pods in all namespaces. The node with this replica dies. What happens, and how do you get out and prevent it?

#### Solution

The API server can't reach the webhook, so it refuses every new pod, in the whole cluster. The engine's own replacement pod is also refused. Nothing heals by itself, and pods that die elsewhere don't come back.

Way out: delete the `ValidatingWebhookConfiguration` (and the mutating one, if it exists). That needs an admin, and it works because webhooks aren't called for their own configuration objects. The engine starts, and then the configuration is applied again.

Prevention:

- Three replicas on different nodes, with a PodDisruptionBudget.
- A `namespaceSelector` that leaves out `kube-system` and the engine's namespace.
- A short timeout, 2 to 3 seconds. The default is 10.
- `Ignore` for rules that are only hygiene, `Fail` for the few that protect.
- Simple checks moved to a ValidatingAdmissionPolicy, which has no server to lose.
- The way out written in the runbook, and tried once.

## Recap

- 401 is an unknown caller, 403 is a known one without the right, and admission checks the content of writes only.
- RBAC only adds rights. To take one away, remove the binding.
- Who can create pods in a namespace can use every Secret and ServiceAccount in it. The namespace is the border.
- `list` on Secrets shows the contents. `pods/exec` gives the app's rights. `nodes/proxy` is close to root on the node.
- Restricted pods: numeric non-root user, no privilege escalation, no capabilities, seccomp, plus a read-only disk and no token.
- Start new levels and policies with `warn` and `audit`, then enforce. Running pods fail only at their next start.
- Default deny needs a rule for DNS, and a test connection that must fail.
- Give each ServiceAccount its own cloud role. No keys in Secrets, no rights on the node.
- Turn on the audit log before you need it, and log only metadata for Secrets.
