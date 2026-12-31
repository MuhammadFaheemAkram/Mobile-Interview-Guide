---
title: Design a Shared Kubernetes Platform
summary: "Forty teams, 300 services and six people to run it: how many clusters, what each team gets, what neighbours still share, and how 12 upgrades a year happen without 40 meetings."
level: senior
tags: [kubernetes, system-design, multi-tenancy, platform-engineering, cost]
checked: 2026-12-27
---

## Overview

The payments team deploys. Their own namespace, their own quota, nothing changed on their side. No pod starts:

```text
Error creating: Internal error occurred: failed calling webhook
"pods.search.example.com": failed to call webhook: Post
"https://label-checker.search.svc:443/check?timeout=10s":
dial tcp 10.96.48.139:443: connect: connection refused
```

The name in the error belongs to the search team. They had installed a small service that checks labels on new pods. It registered itself for the **whole cluster**, and this morning it was down. So the API server asked it about each new pod, got no answer, and refused the pod.

Two teams, two namespaces, no shared code, and one stopped the other. That's the subject of this case.

> "We have 40 product teams with about 300 services. Design the Kubernetes platform that they all share."

A **tenant** is one user of a shared system, here a team. **Multi-tenancy** means that several tenants live in it. The easy half is the drawing: a few clusters, a gateway, a GitOps tool that applies what is in Git. The hard half is the question behind each box: what can one tenant do to another, and who finds out first?

Interviewers push on five points: how many clusters, what a team gets, what a namespace doesn't separate, how you upgrade without asking everybody, and why a team would want to use it at all.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Do the tenants trust each other? | Yes, all are our own teams | Namespaces are enough for most. Strangers' code would need more |
| Who runs it? | Six people, on call for the platform | Managed control planes, few add-ons, no hand-made clusters |
| How bad is an hour without it? | Sales stop | No single cluster may take everything down |
| Special rules? | Card payments are audited | A small, separate place for that part |
| What do teams do today? | EC2, scripts, 40 ways to deploy | Migration and golden paths, not only a cluster |
| How fast must a new team start? | Within a day, no ticket | Tenants are created from a file |

**What it does:** runs web services and jobs, gives each team its own area, deploys from Git, and offers logs, metrics, secrets and a public address.

**How well:** 99.95% for the tier 1 services, a new team is ready in an hour, one team's mistake stays with that team, and a cluster can be upgraded in working hours.

**Out of scope:** databases (they stay in RDS), machine learning on GPUs, moving the old services.

> [!NOTE]
> "Tier 1" is a list you should ask for. In most companies, 30 of 300 services earn the money. If everything is tier 1, nothing is.

## Step 2: Numbers

| Number | How | What it decides |
| --- | --- | --- |
| 1,200 production pods | 300 services x 4 copies | Far below the limit of one cluster. Size isn't the reason to split |
| 360 cores, about 700 GiB | 300m and 600Mi requested per pod | On 16-core machines with 64 GiB, CPU needs 24 machines, memory 13. CPU decides |
| 27 machines, not 36 | See below | Priorities save nine machines |
| 1,700 addresses | Pods, 25% extra during rollouts, agents on each node | A `/24` has 251. Give the pods their own large range |
| 12 upgrades a year | 4 clusters x 3 versions | With a cluster per team and environment it would be 240 |

A 16-core machine doesn't give 16 cores to the teams. The system and the agents on each node take about one core and 6 GiB, so I count with 15.

The third line is worth doing aloud. If one of three zones dies, two must carry the load. For all 24 machines, that means 12 in each zone: 36. But not everything has to run in that hour. Suppose 30% of the requests are reports, batch jobs and internal tools that may wait. Then 17 machines must fit into two zones, so nine in each zone are enough: **27**. On a normal day 27 is more than the 24 we need.

This only works if Kubernetes knows who may wait. That's one field per service, a **PriorityClass**, and it's cheaper than nine machines.

## Step 3: The drawing

```mermaid
flowchart TD
  U["Users"] -->|1| LB["Load balancer"]
  LB --> PA["Production A"]
  LB --> PB["Production B"]
  PA --- CD["GitOps tool, one in each"]
  PB --- CD
  CD -->|2| GIT["Git: apps, tenants"]
  CD --- NP["Non-production"]
```

Not in the picture: a fourth, small cluster, where the platform team breaks things first. Teams never see it.

**Four clusters, and why.** Two for production, so that a broken upgrade, a bad network change or a full etcd (the database of the cluster) hits half of the services. The 30 tier 1 services run in both. One for everything that isn't production, in another AWS account. One for the platform team's own tests.

Three paths, as in every infrastructure drawing. The third one, a person, isn't in the picture to keep it readable:

1. **A request:** load balancer, gateway in the cluster, service. For tier 1, the load balancer has a target in both clusters and leaves one that fails its health check.
2. **A change:** a team merges to its repository. A controller **inside** the cluster pulls the change and applies it. No pipeline outside has rights in the cluster.
3. **A person:** signs in with the company login and may read their own namespaces. Writing by hand needs a request, expires after some hours, and gets logged.

Now trace one deploy: "Payments merges a new image digest. The controller in A sees it within minutes and applies it to `payments-prod`. Admission rules check the image source and the security settings. Pods start, the gateway sends traffic when they're ready. An hour later, if the error rate in A is fine, automation makes the same change in the folder that B follows."

If both clusters get each change at the same second, two clusters don't protect you from a bad change.

## Step 4: Break it

| You take away | What happens by itself | What a person does | Who feels it |
| --- | --- | --- | --- |
| One machine | Pods start elsewhere in a minute or two | Nothing | Nobody, with two copies |
| One zone | Low priority pods are pushed out, the rest moves | Watches, stops deploys | Reports are late |
| Cluster A | The load balancer sends tier 1 to B | Decides about the other services | Users of half of the smaller services |
| The control plane of A | Running pods go on, no new ones start | Stops deploys | Nobody, until something needs to move |
| The GitOps controller | Nothing changes any more | Repairs it, or uses the emergency role | Teams that want to deploy |
| A shared add-on (DNS, network, gateway) | Depends on the copies you run | Goes back to the previous version | **Everybody in the cluster** |

The last line is the one to talk about. Machines fail one at a time. A shared add-on fails for all tenants at once, and most often because **you** changed it. So the biggest risk to this platform is its own team, and the answer is order: test cluster, non-production, A, then B, with days between them.

For the fourth line, remember that the data path doesn't need the control plane. Requests still reach the pods. What has stopped is everything that adapts: autoscaling, new pods after a machine dies, certificate renewals. So you have hours, not days.

> [!SENIOR]
> "Tier 1 runs in both clusters" costs capacity. If each side must carry all of tier 1 alone, those services run twice. For 30 services that's fair. Doing it for all 300 doubles the bill to protect internal wikis. Say where you drew the line, and that the product owners agreed.

## Step 5: Deep dives

I'd offer three: what a tenant gets, what tenants still share, and how upgrades happen.

### A tenant is a file

A team asks for a place by adding a few lines to a repository: name, owner, cost centre, size, environments. From this, the platform generates the objects. Nobody writes them by hand, and tenant 41 is exactly like tenant 7.

First the area and its budget:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: payments-prod
  labels:
    team: payments
    cost-centre: "4410"
    pod-security.kubernetes.io/enforce: restricted
---
apiVersion: v1
kind: ResourceQuota
metadata: { name: team, namespace: payments-prod }
spec:
  hard:
    requests.cpu: "40"
    requests.memory: 160Gi
    requests.storage: 500Gi
    pods: "300"
    services.loadbalancers: "0"
    count/jobs.batch: "200"
    count/configmaps: "200"
```

Two lines are less common. `services.loadbalancers: "0"` keeps teams on the shared gateway. Without it, each one creates its own cloud load balancer, with its own price and its own hole to the internet:

```text
error: failed to create LoadBalancer service: services "web" is forbidden:
exceeded quota: team, requested: services.loadbalancers=1,
used: services.loadbalancers=0, limited: services.loadbalancers=0
```

And the counts protect etcd. A CronJob with a mistake can create thousands of objects in a night, and etcd is shared by everybody.

A quota needs defaults beside it, because a pod without requests would be refused:

```yaml
apiVersion: v1
kind: LimitRange
metadata: { name: defaults, namespace: payments-prod }
spec:
  limits:
    - type: Container
      defaultRequest: { cpu: 100m, memory: 128Mi }
      default: { memory: 256Mi }
      max: { cpu: "8", memory: 32Gi }
```

One side effect: because `max` names a CPU value and `default` doesn't, each container without a CPU limit gets a limit of 8 cores.

Then a network policy that refuses all traffic except DNS and the gateway, and the rights. People get `view`, which is a role that Kubernetes brings along:

```text
$ kubectl auth can-i ... -n payments-prod \
    --as=dev@example.com --as-group=team-payments
get pods:                  yes
get secrets:               no
create deployments.apps:   no
create pods/exec:          no
list nodes:                no
```

They can look at everything that helps to find a problem, except secrets. Changes go through Git. The GitOps tool then becomes the powerful one, so it needs a fence for each team:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: AppProject
metadata: { name: payments, namespace: argocd }
spec:
  sourceRepos: ["https://git.example.com/payments/*"]
  destinations:
    - { server: https://kubernetes.default.svc, namespace: "payments-*" }
  clusterResourceWhitelist: []        # nothing outside a namespace
  namespaceResourceBlacklist:
    - { group: "", kind: ResourceQuota }
    - { group: "", kind: LimitRange }
    - { group: rbac.authorization.k8s.io, kind: RoleBinding }
```

The empty list is the line that would have prevented the opening. A webhook registration is a cluster-wide object, so no team can create one, not even as a hidden part of a Helm chart.

### What a namespace doesn't separate

Say this list without being asked. It shows that you have lived in such a cluster. One word in it needs explaining: a **CRD** (custom resource definition) teaches the cluster a new type of object. It exists once, for everybody.

| Still shared | How a neighbour hurts you | What you do |
| --- | --- | --- |
| A node's CPU, memory, disk | A pod without limits, a log file that fills the disk | Requests, memory limits, `ephemeral-storage` |
| The API server | A controller that lists all pods each second | Fair queues, watches in place of lists |
| Webhooks and CRDs | One broken or old version for all | Only the platform team installs them |
| Cluster DNS | One job with a million lookups | A cache on each node, an alert per client |
| Host names | Team B takes `pay.example.com` | Names tied to namespaces |
| The kernel | An exploit leaves the container | Restricted pods, own nodes for risky code |

**The API server** has a built-in protection, called API Priority and Fairness. Requests are sorted into levels, and each level has its share. Within a level, each caller has its own queues. So one wild controller mostly waits behind itself, and gets `429 Too Many Requests` when its queue is full. The protection is good, not perfect: a list of 1,200 pods can be 10 MB, and the memory for the answer comes from the shared server.

**Host names** surprise people. On a shared gateway, whoever claims a name first gets the traffic. With the Gateway API, the platform owns the gateway and gives each team its own part of the name space:

```yaml
listeners:
  - name: payments
    protocol: HTTPS
    port: 443
    hostname: "*.payments.example.com"
    tls: { certificateRefs: [{ name: payments-wildcard }] }
    allowedRoutes:
      namespaces:
        from: Selector
        selector: { matchLabels: { team: payments } }
```

Only routes from namespaces with the label `team: payments` can attach here. The label comes from the tenant file, and teams can't change labels on namespaces.

### Twelve upgrades without forty meetings

If an upgrade needs a date from each team, it doesn't happen. So the platform must be allowed to restart any pod in working hours, and that must be harmless.

It's part of the contract, checked from day one:

- Tier 1 and 2 services run at least two copies, spread over zones.
- Each has a disruption budget with `maxUnavailable: 1`.
- Each stops cleanly on `SIGTERM`.
- Machines are replaced every 14 days at the latest, by the node autoscaler.

The last rule does the teaching. A service that breaks when a machine goes away breaks in its first two weeks, with one pod, on a calm day, while its team remembers what they built. Without it, you learn about all of them during the upgrade.

The upgrade itself goes in rings: test cluster on Monday, non-production two days later, A in the next week, B after another week. Before each step, a scan of all repositories for removed API versions opens a pull request at the team that owns the file.

For very large steps, such as a new network plugin, I'd build a new cluster next to the old one. The GitOps tool fills it from the same repositories, and traffic moves in parts. That's possible because nothing in our clusters exists only there: databases are outside, and the rest is in Git.

> [!TIP]
> Use that as a test of the design: "Can we delete cluster B on Tuesday morning and have it back by lunch?" If yes, upgrades and disaster recovery are the same exercise.

### When a namespace isn't enough

| The tenant needs | Give them |
| --- | --- |
| Normal services and jobs | A namespace |
| Special machines, or strange neighbours' code nearby | Own node pool, with a taint |
| Own CRDs or operators in versions of their choice | A virtual cluster, or a cluster of their own |
| Card payments under audit | Their own cluster in their own account |
| To run code from customers | Own cluster, and stronger isolation such as small virtual machines |

A **virtual cluster** has its own API server, which runs as pods in the real one. The team sees a full cluster and can install its own CRDs. The pods still run on shared nodes, so it separates the control plane and not the kernel.

Each step down costs you another thing to upgrade. The card payment part gets the fourth line because an auditor then looks at one small cluster, and not at 40 teams. It's a fifth cluster, so count honestly: 15 upgrades a year and not 12.

## Step 6: Run it

### Cost

Suppose a 16-core machine costs $560 a month.

| Line | Month |
| --- | --- |
| 27 production machines | $15,120 |
| 8 non-production machines, on for 60 of 168 hours a week | $1,600 |
| Test cluster, small machines | $420 |
| 4 control planes at $73 | $292 |
| Load balancers, NAT, logs, traffic | suppose $4,000 |
| Six people at, suppose, $12,000 | $72,000 |

The machines cost about $21,000 and the people more than three times that. This changes the argument. A cluster for each team and environment would add 76 control planes for $5,500. That's affordable. The 228 extra upgrades a year aren't, with six people.

And it tells you when the whole idea is wrong. With 20 services, six people for a platform is absurd. Take a managed container service.

**Showing each team its cost** changes behaviour more than any limit. Count what is reserved, not what is used, because machines are bought for reservations:

```text
sum by (namespace) (
  kube_pod_container_resource_requests{resource="cpu"})
```

Payments reserves 30 of 360 cores, so it carries a twelfth of the machines, $1,260. Show that next to what they really use. I'd start with showing (**showback**) and not with charging, since an internal invoice costs meetings and brings no money into the company.

### Security in three sentences

Pods run under the `restricted` standard, get cloud rights through their own identity and never through the node, and can only reach what a network policy allows. Images come from our registry, by digest. Nobody has permanent write access, and the audit log goes to an account that the platform team can't delete from.

### Daily work

Who is called at night for what? The platform team for: gateway errors, DNS, pods that can't be scheduled, a cluster that doesn't answer. The product team for its own service. If the platform team gets paged for a tenant's crash loop, the design has failed at an organisational level, and six people will burn out over it.

### Rollout, and why teams would come

Start with two teams who volunteer, one web service and one queue worker. Build what they miss. Only then open it. The first thing a new team should get is a running service with a dashboard within an hour, because that beats anything they have today.

I'd measure three things: time from request to first deploy, the share of new services that choose it, and incidents where one tenant hurt another. The last one has a target of zero, and each case gets a review.

**What I gave up:** full freedom for the teams (no own operators in shared clusters), and some machine use, since the reserve for a zone stands idle. I'd change my mind on shared clusters if tenants were outside customers.

## What each level covers

| | Mid-level | Senior | Staff |
| --- | --- | --- | --- |
| Clusters | "Production and staging" | Two for production, with a reason, and tier 1 in both | How many upgrades six people can carry |
| Tenants | Namespaces, RBAC | Quota, defaults, network, names, GitOps fence, all from one file | The contract: what teams owe the platform |
| Failure | A node dies | Shared add-ons, webhooks, the control plane | The platform's own changes as the main risk |
| Upgrades | "Drain the nodes" | Rings, budgets, constant node replacement | A cluster can be deleted and created again |
| Cost | Machines | Zone reserve cut by priorities | People against machines, and when not to build it |

## Pitfalls and interview traps

> [!TRAP]
> **"Each team gets a namespace, so they're isolated."** They are separated in names, rights and budgets. Nodes, kernel, API server, DNS, webhooks and CRDs are shared. Name at least four of these before the interviewer does.

> [!TRAP]
> **Two production clusters that get each change at the same time.** They protect you from a hardware problem and not from yourself. Leave time between them.

> [!TRAP]
> **Cluster-admin "only for the installation".** Many charts bring CRDs, cluster roles and webhooks. One helpful exception, and a tenant has power over all others. The platform team installs, or the team gets a virtual cluster.

> [!TRAP]
> **Quotas far above the real capacity.** If 40 teams each have 40 cores on paper and the cluster has 400, the quota protects nobody. Overbooking is normal, so watch the sum and let the node autoscaler have a limit that you chose.

> [!TRAP]
> **Designing the cluster and forgetting the users.** Without golden paths, 40 teams write 40 kinds of YAML, and your six people become a help desk.

## Interview questions

### Q1. One cluster for the whole company, or one for each team?

Neither, for a company with 40 teams and six platform engineers. I'd run a few shared clusters: two for production, one for everything else, one small one for the platform team's tests.

One big cluster is cheap and dangerous. A bad upgrade or a broken network add-on stops everything at once. One for each team separates well, but it multiplies the work. Forty teams with two environments are 80 clusters, and with three Kubernetes versions a year that's 240 upgrades. The control plane fee is small next to that.

I'd split further for a reason: another region, an audit such as card payments, customers' own code, or a team that needs its own cluster-wide components.

### Q2. What does a new team get, and how?

One file in a repository: name, owner, cost centre, size. After the merge, automation creates the same set for everybody.

The set is a namespace for each environment with security labels, a quota and default requests, a network policy that denies by default, read access for the team's group, an entry in the GitOps tool that limits where they can deploy, a host name area on the gateway, a cloud identity, and a dashboard.

The important part is that nobody clicks. A tenant made by hand is a bit different from the others, and you find out during an audit or an upgrade. It should take less than an hour, without a ticket.

### Q3. What do teams in different namespaces still share?

More than most people think. The nodes: CPU, memory, disk and the kernel. The API server and etcd. Cluster DNS and the network plugin. And all cluster-wide objects: CRDs, admission webhooks, storage classes, priority classes.

A typical incident is a webhook. A team installs a chart that registers a check for all pods, and its service goes down. If the failure policy is `Fail`, no pod can be created anywhere the rule matches.

So tenants can't create cluster-wide objects, pods run with restricted settings, and requests and quotas are required. If that isn't enough for a tenant, they get their own nodes or their own cluster.

### Q4. How do you protect the API server from a misbehaving tenant?

First, few people and programs get to talk to it directly. Teams deploy through Git, so there's one controller and not 40 pipelines.

Second, Kubernetes has API Priority and Fairness. Requests are put into priority levels, and each caller has its own queues within a level. A controller that asks a thousand times a second mainly delays itself and gets `429`.

Third, limits on the number of objects per namespace, since a runaway CronJob can fill etcd.

I'd watch request rates by user agent, the size of etcd and the time of `LIST` calls. The usual fix for a heavy client is that it should watch for changes and not list everything in a loop.

### Q5. What is wrong with this design?

```text
1 production cluster, 3 zones, 60 nodes
40 teams, a namespace each
Each team's pipeline has a kubeconfig with "admin" on its namespace
Each team creates its own LoadBalancer services
Upgrades: Saturday night, after all teams have confirmed
```

Four things. One cluster means that each upgrade is a risk for the whole company. Forty pipelines hold long-lived credentials that can read all secrets of their namespace, so one leaked CI variable opens a team's area. A load balancer for each service costs money and puts 40 doors on the internet, with nobody in charge of TLS or a firewall.

And the upgrade needs 40 confirmations, so it'll be postponed until support ends.

I'd fix the credentials first, by letting a controller in the cluster pull from Git. Then the shared gateway, then node replacement in working hours, and the second cluster.

### Q6. How do you upgrade clusters with 300 services that you don't know?

By making it normal. Machines are replaced all the time, at least every two weeks, so each service proves constantly that it survives a move. The contract asks for two copies, a disruption budget and a clean stop. A service that breaks shows it early, with one pod.

Then rings: test cluster, non-production, first production cluster, second one, with days between. Before that, a scan of the repositories finds removed API versions and opens pull requests at the owners.

I don't ask for permission. I announce dates, and teams can say if a day is really bad. A platform that needs 40 approvals stays on an old version, and then pays extra for it.

### Q7. How do you decide how much capacity to keep for the loss of a zone?

With three zones, the simple rule is 50% extra: two zones must carry what three do. If the load needs 24 machines, that means 36.

Then I ask what really has to run in that hour. If 30% of the reservations are batch jobs and internal tools, only 17 machines must fit into two zones, so nine in each zone are enough: 27 in total.

It works through priority classes. When a zone dies, important pods push out the low ones. Without priorities, it's luck who gets the free space.

I wouldn't rely on the autoscaler alone. In a zone outage, many customers ask for machines in the other zones at the same minute.

### Q8. A team wants to install an operator with its own CRDs. What do you say?

I ask what problem it solves, because sometimes the platform has an answer already.

If it's useful for several teams, the platform team installs and owns it, one version for the cluster, with upgrades in our rings. A CRD exists once in a cluster, so two teams can't have two versions.

If only this team needs it, a shared cluster is the wrong place. They get a virtual cluster, with an API server of its own, or a small cluster that they run. With that comes the work: they upgrade it and are on call for it.

What I don't do is give them cluster-admin for the installation. That's a quiet decision that one tenant can break all others.

### Q9. After six months, only 5 of 40 teams use the platform. What do you do?

I'd go and talk to people, before any decision about a mandate. First the five: what do they like, what do they work around? Then ten others, and I'd watch one of them try to deploy a service.

Usual reasons: the first hour is hard, something basic is missing, such as jobs or a database, or moving an old service costs two weeks and brings the team nothing.

Then I'd pick the largest group with a common blocker and remove it. For old services, I'd offer to do the first move together, or accept that some never move.

A mandate gives you 40 teams and hides the reason. I'd use one only for things like security, with a date and with help.

### Q10. One tenant's load test slowed down three other teams. How do you find out why, and what changes?

I'd first see what they shared: the same nodes, DNS, the gateway or a database. The graphs per node for the time of the test usually show it. If CPU on the nodes was full, I look at the victims' requests. A pod that reserved 50m and needs 500m is fine on a quiet node and slow on a busy one. Then the victims' numbers were wrong, and the load test only showed it.

If it was DNS or the gateway, per-client metrics show the caller, and I'd add limits per team there.

The lasting changes: requests checked against real use each month, rate limits at shared parts, and a place where load tests are allowed. I wouldn't forbid load tests. They found a real problem on a calm day.

### Q11. How do you charge teams for a shared cluster?

By what they reserve, because machines are bought for reservations. Take the CPU and memory requests by namespace, use the larger share of the two, and multiply by the cost of the machines. The rest, such as control planes, idle reserve and the platform's own pods, is spread by the same key and shown as its own line.

I'd show the numbers for a quarter before anybody pays. Teams find mistakes in the data, and many lower their requests as soon as they see them.

Charging for real use sounds fairer and gives the wrong signal: a team could reserve 100 cores, use five, and pay for five while we buy a hundred.

### Q12. When would you advise against building this platform?

When the number of services is small, or nobody wants to run it for years. Six engineers cost more than the machines for 300 services. With 20 services and three operations people, a managed container service gives most of the value: deploys, scaling, load balancing, without cluster upgrades.

Also when the main problem is somewhere else. If a release takes three weeks because of approvals, Kubernetes won't change that.

Signs that it's time: several teams have built the same deploy scripts, each audit takes weeks because everything is different, and new teams wait for people. And there's a sponsor who understands that this is a product with a permanent team, and not a project with an end date.

## Problem solving

### Problem 1: The full cluster that isn't

A shared production cluster has 27 machines with 15 usable cores each. The dashboard says: 392 of 405 cores requested, 96 cores used. Four teams have pods in `Pending`. The node autoscaler has reached the limit that you set. One manager suggests raising the limit by ten machines. What do you do in the next hour, and in the next month?

#### Solution

**This hour.** The Pending pods are real, so help first. Look at who they are. If some are tier 1, their priority should already have pushed out low priority pods, so check that the class is set. Then raise the limit by two or three machines, as a known, temporary cost of about $1,100 to $1,700 a month. Ten isn't needed: nobody knows yet what the wish is based on.

**The cause.** 392 cores reserved and 96 used means that three of four reserved cores do nothing. The cluster isn't full, it's booked.

```text
topk(10,
  sum by (namespace) (kube_pod_container_resource_requests{resource="cpu"})
  -
  sum by (namespace) (rate(container_cpu_usage_seconds_total[1h])))
```

This lists the namespaces with the largest gap. Usually a handful of teams holds most of it, often with a value copied from a template.

**The month.** Send each of them their own numbers with a suggestion: the 95th percentile of a week for CPU. The Vertical Pod Autoscaler in recommendation mode can write it. Suppose the ten largest go down by half and free 90 cores. That's six machines, $3,360 a month, and the limit can go back to where it was.

**Then prevent it.** Lower the default request in the template, show reserved against used on each team's page, and set an alert at 85% requested, so that the next talk happens before pods wait.

Be careful with memory. The same trick there leads to killed pods, so keep the weekly maximum plus a margin.

## Recap

- Ask who the tenants are. Your own teams can share a cluster. Strangers' code can't, without stronger isolation.
- A few shared clusters, not one and not eighty. Count the upgrades that your team can carry.
- Two production clusters only help if changes reach them at different times.
- A tenant is a file: namespace, quota, defaults, network policy, rights, host names, GitOps fence.
- Namespaces don't separate nodes, kernel, API server, DNS, webhooks and CRDs. Only the platform team creates cluster-wide objects.
- Constant node replacement makes upgrades boring and finds fragile services early.
- Priorities decide who runs when a zone is gone, and save reserve capacity.
- Show each team what it reserves next to what it uses.
- People cost more than machines here. With few services, don't build it.
