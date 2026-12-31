---
title: DevOps Words in Plain English
summary: "About 100 DevOps and cloud terms in one or two plain sentences each, grouped by theme with the topic that explains them, plus the pairs that interviewers ask you to tell apart."
level: core
tags: [devops, glossary, vocabulary, communication]
checked: 2026-12-27
---

## Overview

The incident channel, a few minutes after a release. A new colleague reads this message twice and still can't say what is happening:

> Canary of orders is burning budget, p99 over 2 s, HPA at max. Drain of node 7 is stuck on the PDB, leave it. Going back to the previous digest now. Postmortem tomorrow.

It's a good message. It says what's wrong, what is being done and what to leave alone. But it has nine words that you have to know first, and nobody explains them at that moment.

This page is for that. Each word has one or two plain sentences and the topic that explains it properly. You don't need to read it from top to bottom. Skim it once, then come back when a word stops you.

Interviewers seldom ask "what is a canary?". They ask for the **difference** between two words: liveness and readiness, tag and digest, high availability and disaster recovery. People who have only heard the words mix these up. The questions at the end practise it.

They also listen to how you explain. In an incident you talk to support, to a product manager and sometimes to a customer, and none of them should need a dictionary.

## One message, translated

```mermaid
flowchart TD
  A["All requests for orders"] --> B{"Load balancer"}
  B -->|"most"| C["Old version"]
  B -->|"a small share"| D["Canary: new version"]
  D --> E["Slow and failing"]
  E --> F["Budget burns"]
  F --> G["Back to the old digest"]
  G --> C
```

- **Canary:** the new version runs for a small share of the users first.
- **Burning budget:** the team allows itself some failed requests each month, the **error budget**. Now they fail so fast that it won't last.
- **p99 over 2 s:** the slowest 1% of requests take longer than two seconds.
- **HPA at max:** Kubernetes adds copies by itself when there's more load. It has reached the highest number it may use.
- **Drain:** a machine is being emptied for maintenance. **PDB**: a rule that says how many copies must stay up. The rule is holding the maintenance back, and that's correct right now.
- **Previous digest:** the exact image that ran before, named by its content.
- **Postmortem:** a written review afterwards, without blame.

In plain words: "The new version of the order service is slow and fails for a small group. We're switching everybody to the old one. The maintenance on one machine is waiting, and that's fine. We'll look for the cause tomorrow."

## The words, by theme

### Linux and machines

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Process | A running program with its own memory | Processes, Signals and systemd |
| Signal | A small message to a process: stop, reload or die | Processes, Signals and systemd |
| Exit code | The number a program leaves when it ends. 0 means success | Processes, Signals and systemd |
| systemd | The program that starts services on most Linux servers and restarts them | Processes, Signals and systemd |
| Inode | The record of a file on disk. A name only points to it | Files, Permissions and Disks |
| Mount | Hanging a disk into the folder tree | Files, Permissions and Disks |
| Load average | How many tasks run or wait. It isn't the same as CPU use | CPU, Memory and Load |
| OOM killer | The part of the kernel that kills a process when memory runs out | CPU, Memory and Load |
| cgroup | The kernel's way to limit CPU and memory for a group of processes | CPU, Memory and Load |

### Networking

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Round trip (RTT) | The time for a packet to go there and an answer to come back | From URL to Response |
| CIDR | The way to write a block of addresses, such as `10.0.0.0/24` | Addresses, Subnets and Routing |
| Subnet | A block of addresses that are neighbours | Addresses, Subnets and Routing |
| NAT | Rewriting addresses, so that many private machines share a public one | Addresses, Subnets and Routing |
| Stateful firewall | One that remembers who started a conversation and lets the answer through | Addresses, Subnets and Routing |
| DNS | The system that turns a name into an address | DNS and Certificates in Operation |
| TTL | How long an answer may be kept. In DNS, in seconds | DNS and Certificates in Operation |
| TLS certificate | A signed statement that a key belongs to a name, until a date | DNS and Certificates in Operation |
| mTLS | Both sides show a certificate, not only the server | DNS and Certificates in Operation |
| Reverse proxy | A server that takes requests and passes them to one behind it | Load Balancers, Proxies and CDNs |
| Load balancer | It spreads requests or connections over several servers | Load Balancers, Proxies and CDNs |
| CDN | Servers near the users that keep copies of your answers | Load Balancers, Proxies and CDNs |
| 502, 503, 504 | A proxy says: broken answer, nobody available, too slow | Load Balancers, Proxies and CDNs |

### Containers

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Container | A normal process with a limited view, limited resources and its own files | What a Container Is |
| Image | The packed files and settings from which containers start | Images and Dockerfiles |
| Layer | The files that one build step added or changed | Images and Dockerfiles |
| Volume | Storage that survives when the container is replaced | Container Networking, Storage and Compose |
| Compose | One file that describes several containers on one machine | Container Networking, Storage and Compose |
| Registry | The server that stores images and hands them out | Registries and Image Security |
| Tag | A readable name for an image. It can point elsewhere tomorrow | Registries and Image Security |
| Digest | The hash of an image. It always means the same content | Registries and Image Security |

### Delivery

| Word | Plain meaning | Topic |
| --- | --- | --- |
| CI (continuous integration) | Everybody's changes are merged and tested often, at least daily | How a Pipeline Works |
| CD | Continuous delivery or deployment. See the first question | How a Pipeline Works |
| Pipeline | The program that tests, builds and releases after each change | How a Pipeline Works |
| Runner, agent | The machine that does the pipeline's work | How a Pipeline Works |
| Artifact | A result that later steps need, such as a package or a report | How a Pipeline Works |
| Trunk-based development | Short branches and one main line that can always be released | Git Workflows and Releases |
| Rolling deployment | Copies are replaced a few at a time | Deployment Strategies and Rollback |
| Blue-green | Two complete sides. All traffic switches from one to the other | Deployment Strategies and Rollback |
| Canary | A small share of users gets the new version first | Deployment Strategies and Rollback |
| Rollback | Returning to the version before | Deployment Strategies and Rollback |
| Expand and contract | Changing a database in steps, so that old and new code both work | Deployment Strategies and Rollback |
| GitOps | The wanted state is in Git, and a program keeps making it true | GitOps with Argo CD |
| OIDC in a pipeline | The job proves who it is and gets a short-lived key, so none is stored | GitHub Actions in Depth |
| SBOM | The list of everything inside a package | Securing the Pipeline |
| Provenance | A signed record of how and from what something was built | Securing the Pipeline |

### Kubernetes

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Cluster, node | A group of machines run as one, and one of these machines | How Kubernetes Works |
| Control plane | The part that decides. The nodes do the work | How Kubernetes Works |
| etcd | The database in which the cluster keeps its state | How Kubernetes Works |
| Controller | A loop that compares wanted with real and works on the difference | How Kubernetes Works |
| Pod | One or a few containers that live, move and die together | Pods and Their Lifecycle |
| Probe | A repeated question to a container: started, ready, alive? | Pods and Their Lifecycle |
| Deployment | Keeps a number of equal pods and changes their version in steps | Deployments, StatefulSets and Jobs |
| StatefulSet | Pods with fixed names, each with its own disk | Deployments, StatefulSets and Jobs |
| PDB (PodDisruptionBudget) | How many pods must stay during planned work | Deployments, StatefulSets and Jobs |
| Service | A stable name and address for pods that come and go | Services, DNS and Traffic |
| Gateway, Ingress | The door for traffic from outside | Services, DNS and Traffic |
| Request, limit | What a container reserves, and the most it may use | Requests, Limits and Scheduling |
| HPA | Changes the number of pods by load | Autoscaling |
| RBAC | Rules that say who may do what in the cluster | Access Control and Pod Security |
| Helm chart | A package of templates for the files of one application | Helm and Kustomize |
| Drain | Emptying a node in an orderly way before maintenance | Running Clusters |
| CRD, operator | A new kind of object, and the program that looks after it | Running Clusters |

### Infrastructure as code

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Infrastructure as code | Networks, servers and rights are described in files and made by a tool | How Terraform Thinks |
| Idempotent | Doing it twice has the same result as doing it once | How Terraform Thinks |
| Plan | The list of changes that Terraform would make now | How Terraform Thinks |
| Provider | The plug-in through which Terraform talks to one cloud or service | How Terraform Thinks |
| State | Terraform's record of which real thing belongs to which name | State and Teamwork |
| Module | Reusable infrastructure code with inputs and outputs | Modules and Environments |
| Drift | The real world no longer matches the files | Terraform in a Pipeline |

### AWS

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Region | A place in the world with its own copy of the services | Cloud Basics |
| Availability Zone | One or more separate data centres inside a Region | Cloud Basics |
| Managed service | The provider runs it. You use it and look after your data and access | Cloud Basics |
| IAM role | An identity without a password, borrowed for a short time | IAM |
| Policy | A document that says which actions are allowed or denied | IAM |
| VPC | Your own private network in the cloud | VPC |
| Security group | A stateful firewall around one resource | VPC |
| EC2 | Virtual servers, paid for the time they run | Compute Choices |
| Fargate | Containers without servers that you look after | Compute Choices |
| Lambda | A function that runs when something happens. You pay for each call and its run time | Compute Choices |
| Spot | Spare machines, much cheaper, that AWS can take back with two minutes' warning | Compute Choices |
| S3 | Storage for files, reached over HTTP | S3 and Storage |
| Multi-AZ | A second copy of the database in another zone, ready to take over | Databases and Caches on AWS |
| SQS | A queue: work waits there until somebody does it | Queues, Events and Workflows |
| DLQ (dead-letter queue) | The place for messages that failed too often | Queues, Events and Workflows |

### Observability

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Metric | A number over time | Logs, Metrics and Traces |
| Trace, span | The path of one request, and one step of it | OpenTelemetry and Tracing |
| Cardinality | How many different series a metric has. Too many make it expensive | Logs, Metrics and Traces |
| Percentile (p99) | 99% of the requests are at least this fast | Prometheus and PromQL |
| SLI, SLO, SLA | The measurement, your target, the contract | SLOs and Error Budgets |
| Error budget | The failures that the target still allows | SLOs and Error Budgets |
| Burn rate | How fast the budget is used. 1 means it lasts exactly the period | SLOs and Error Budgets |
| Page | An alert that interrupts a person now | Alerts, Dashboards and On-Call |
| Runbook | A short page: what this alert means and what to do first | Alerts, Dashboards and On-Call |

### Reliability and teams

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Timeout | The longest time you wait before you give up | How Systems Fail |
| Backoff and jitter | Waiting longer after each try, with a random part | How Systems Fail |
| Circuit breaker | After many failures, stop calling for a while | How Systems Fail |
| Load shedding | Refusing some requests early, so that the others work | How Systems Fail |
| Blast radius | How much is hit when this one thing breaks | GitOps with Argo CD |
| High availability | Small failures happen, and users don't notice | High Availability and Disaster Recovery |
| Disaster recovery | Coming back after something big is lost | High Availability and Disaster Recovery |
| RPO, RTO | How much data you may lose, and how long you may be away | High Availability and Disaster Recovery |
| Postmortem | A written, blameless review after an incident | Incidents and Postmortems |
| Headroom | Free capacity for a failure or a peak | Capacity and Load Testing |
| Secret | A value that gives access: a password, a key | Secrets and Configuration |
| Toil | Manual, repeated work that grows with the system | Platform Engineering and Team Health |
| Golden path | The easiest supported way to do a common thing | Platform Engineering and Team Health |

> [!NOTE]
> **Coming from mobile or backend:** three words change their meaning here. A **service** can be a systemd unit, a Kubernetes object or your program. A **role** in AWS is something that a program borrows, not a user's job. And a **deployment** can be the act of releasing or the Kubernetes object. When it matters, say which one you mean.

## How to explain a word

Three sentences are enough for people outside the field:

1. **What it does for them,** not how it works.
2. **One comparison** from daily life.
3. **Where the comparison ends,** or what it costs.

For example, an error budget for a product manager: "We allow ourselves about 40 minutes of trouble a month. It's like a data plan: while there's some left, we release as often as we like. When it's used up, we first repair what used it. The difference is that you can't buy more in the middle of the month."

> [!SENIOR]
> In an incident, write two messages. One for the engineers, short and full of these words. One for everybody else: who is affected, what they can do, when you write again. If one message has to serve both, nobody reads it properly.

## Pitfalls and interview traps

> [!TRAP]
> **Using a word one level above your knowledge.** "We had a service mesh with mTLS" invites "how did you rotate the certificates?". Use the word that you can explain two questions deep.

> [!TRAP]
> **"Kubernetes does the scaling and healing."** It starts a new copy when one dies. It doesn't repair a bug, a full disk or a slow database. Say which failure you mean.

> [!TRAP]
> **p99 as the average of p99s.** Percentiles of several servers can't be averaged. Add up the underlying counts first, then calculate.

> [!TRAP]
> **"Serverless means no servers."** It means that somebody else looks after them. Limits, cold starts and timeouts are still there, and they become your design questions.

## Interview questions

### Q1. What is the difference between continuous delivery and continuous deployment?

In both, each change that passes the checks could go to production. In continuous delivery, a person decides when. In continuous deployment, nobody decides: green means live.

Continuous integration comes before both. Everybody merges small changes often, and each merge is tested.

The step from delivery to deployment is about trust in the checks, not about the tool. If nobody presses the button, something else must notice a bad version: a release to a small share first, a comparison of errors, an automatic way back.

I'd choose per service. A web API with good tests can deploy itself 20 times a day. For a mobile app, the store and its review set the rhythm. In a bank, a person may have to approve because a rule says so, and then I'd make sure that the approval costs minutes and not days.

### Q2. What is the difference between a container and a virtual machine?

A virtual machine has its own kernel on virtual hardware. A container is a process on the host's kernel, with a limited view and limited resources.

That explains the rest. A container starts in well under a second and costs little extra memory. A virtual machine boots an operating system, which takes seconds to minutes.

It also explains the security difference. All containers on a machine share one kernel, so a hole in it can reach all of them. Between virtual machines stands a much smaller interface. So for code from strangers I'd want a virtual machine around it, or a small one for each job.

In practice we use both: containers for packing and placing software, on virtual machines that the cloud provider rents to us.

### Q3. What is the difference between an image and a container?

An image is the package: files and settings, read-only. A container is one running copy, with a thin layer on top for what it writes. From one image I can start fifty containers. It's like a class and its objects, or an app in the store and the app on a phone.

It matters in two everyday cases. What a container writes into its own files is gone when it's replaced, so data belongs into a volume or a database.

And a new image changes nothing that already runs. `docker restart` starts the same container again, from the old image. I have to replace the container. Many "I deployed it, and nothing changed" problems are exactly this.

### Q4. What is the difference between a tag and a digest?

A tag is a name, such as `shop:2.4.1`. Somebody can push another image under it, and then it means something else. A digest is the hash of the content, `sha256:...`. If one byte changes, the digest changes, so it can never point to anything else.

I use both. The tag is for people: which version is this? The digest is for machines: deploy exactly this.

Without digests, two servers with the same tag can run different code, because one pulled it last week and the other today. A rollback to a tag may not bring back what ran before.

So the pipeline builds once, records the digest, and production gets that. In the registry I also forbid overwriting release tags.

### Q5. What is the difference between a liveness and a readiness probe?

They have different consequences. If liveness fails, Kubernetes restarts the container. If readiness fails, the pod stays and gets no traffic until it's ready again.

So the questions are different too. Liveness: is this process stuck so badly that only a restart helps? Readiness: can it serve requests right now?

The classic mistake is a liveness check that asks the database. The database has a slow minute, all pods fail the check, and all restart at once. Now a small problem is a large one. A shared dependency doesn't belong there.

For slow starts there's a third one, the startup probe. The other two wait until it has succeeded. I often begin with readiness only, and add liveness when I know a way in which the process really hangs.

### Q6. What is the difference between a request and a limit in Kubernetes?

The request is a reservation. The scheduler uses it to find a node with enough room, and it counts even if the container sleeps. The limit is a ceiling that the kernel enforces while the container runs.

What happens above the limit depends on the resource. With CPU, the container has to wait, so it gets slower. With memory, a process in it is killed, usually with exit code 137.

For a service with users, I set the CPU request from measured use and often leave out the CPU limit, so that it may use what is free. For memory, I set both close together, because memory can't be taken back politely.

On cost: we pay for nodes, and nodes are bought for requests. A team that requests four times what it uses pays for four times the machines.

### Q7. What is the difference between an SLI, an SLO and an SLA?

The SLI is what I measure: "the share of order requests that succeed in under a second". The SLO is my target for it: "99.9% over 30 days". The SLA is a contract with a customer, with a consequence if we miss it.

The order matters. The SLA is looser than the SLO, so that we notice trouble before it costs money. An internal service usually needs no SLA at all.

What the target leaves over is the error budget. At 99.9% that's one request in a thousand. While there's budget, we release freely. When it's gone, reliability work comes first.

A common mistake is to choose the number that sounds good. I'd look at what we reach today and at what users notice, and start there.

### Q8. What is the difference between monitoring and observability?

Monitoring answers questions that I asked in advance: is the error rate above 2%, is the disk nearly full? Observability is a property of the system: can I answer a question that I didn't expect, without shipping new code?

An example. The dashboard says that 0.6% of payments fail. That's monitoring. Which ones? If each request is recorded with app version, country and payment method, I can split the failures and find that all come from one version. That's observability.

I need both. Alerts must be simple and few, so they come from metrics that I chose. The search afterwards needs detail, so it needs logs and traces with good fields.

I'd add that buying a tool doesn't create it. Somebody has to decide what each service writes down.

### Q9. What is the difference between high availability and disaster recovery?

High availability is for small failures that happen all the time: a server, a disk, a data centre. A second part takes over in seconds or minutes, and users hardly notice. Disaster recovery is for big ones: a whole region is gone, or the data is wrong. Users do notice, and we come back in an agreed time with an agreed loss.

One doesn't replace the other. A standby database copies everything at once, also a wrong `DELETE`. So it protects from a dead server and not from a mistake. For that I need a backup, best in another account.

I'd describe disaster recovery with two numbers: RPO, how much data we may lose, and RTO, how long we may be away. Both cost money, so the business decides them. And only a restore that we've practised, with a clock, proves them.

### Q10. What is the difference between blue-green and canary?

Blue-green has two complete sides. The new version runs beside the old one without users, I test it, and then all traffic moves at once. The way back is the same switch, in seconds. But a mistake that I didn't see hits everybody at the same moment.

A canary gives the new version to a small share first, for example 5%, and compares errors and speed with the old version. A mistake hurts few people. It takes longer, and it needs enough traffic: with ten requests an hour, 5% tells me nothing.

So I choose blue-green for small traffic or when I want a very quick way back, and a canary for services with many requests.

Both have the same weak point, the database. Both versions use it, so its schema has to fit the old and the new code.

### Q11. What is the difference between Terraform and Ansible?

Terraform makes things exist: networks, databases, permissions, through a cloud's API. Ansible sets up the inside of machines: packages, files, services, usually over SSH.

The deeper difference is memory. Terraform keeps a state file. If I delete a block from the code, it knows that the thing exists and removes it. Ansible normally keeps nothing. If I delete a task, whatever the task did stays on the server, until I write a task that removes it.

They overlap, and each can do some of the other's work, badly. A common combination is Terraform for the servers and Ansible for what's on them.

With containers and managed services, there's less inside a machine to set up, so I'd need Ansible less. For a hundred existing Linux servers, it's still a very good answer.

### Q12. What is wrong with this status message to customers?

```text
We are seeing elevated 5xx on the orders API due to an OOM loop after the
14:00 deploy. The pods are being rolled back. ETA 10 min. Sorry!
```

It's written for engineers. A customer wants to know three things: does this concern me, what should I do, when do I hear more? "5xx", "OOM loop" and "pods" answer none of them.

It gives a cause before anybody is sure of it. If the cause turns out to be another one, we have to correct ourselves in public.

And it promises ten minutes. If it takes thirty, that's the second broken promise today. I'd promise the next message, because that's in my hands.

Better: "Since 14:05, some orders can't be completed. You haven't been charged for an order that shows an error. Please wait before you try again. We're working on it and will write again at 14:45." I'd only write the sentence about the charge after I've checked that it's true.

### Q13. A product manager asks why you want an "error budget" when the goal should be zero errors. What do you say?

"Zero errors would mean zero changes. Most of our problems come from changes, and you want changes.

So let's agree how much trouble users accept without leaving. Say 99.9%: about 40 minutes a month. While we stay inside it, my team won't slow you down, and we can try risky things. When we've used it, we spend the next days on what caused it. Then you don't have to argue with me about each release, and I don't have to argue with you about each repair."

I'd bring one real month: this incident used 25 minutes, that one used 10. Then it isn't theory any more.

I'd also say what it isn't. It's no permission to be careless, and a single customer with a broken account doesn't count less because the average is fine. And going from 99.9 to 99.99 costs a lot, so I'd want to know who would notice.

### Q14. In your company, "deployed" means different things to different teams. Does it matter, and what do you do?

It matters in the worst moment. "It's deployed" means "merged" to one team, "in staging" to the next, and "visible to users" to support. In an incident, someone then says "nothing was deployed today", and it's wrong for an hour.

I wouldn't write a glossary of fifty words. I'd pick the five that have hurt us, for example deployed, released, done, down and critical, and define each with something you can check. "Deployed: this commit runs on all production copies. Released: users can see it, the flag is on."

Then I'd put the definitions where the words are used: in the pipeline's messages, in the incident template, in the status page. A bot that writes "deployed commit 27aa721 to production, flag off" teaches more than a wiki page.

And I'd use them myself, every time. A shared word saves the question "what exactly do you mean?" when nobody has time for it.

## Problem solving

### Problem 1: Translate it for support

An engineer writes: "Failover to the standby in zone b done, 90 s. Two tasks still have stale connections in the pool, recycling them. Read replica lags 4 min, so reports are behind. No data loss, RPO 0." The support lead asks what to tell callers. Write it in four sentences, and add the one thing you'd ask the engineer first.

#### Solution

**First ask:** "Do some users still get errors right now?" The two tasks with old connections may still fail for some requests, and support needs to know that before anything else.

**For support:** "Our main database had a problem, and a second one took over after about a minute and a half. Most people can work again. A few may still see an error for some minutes, and trying again usually helps. Nothing that was saved is lost, but the numbers in the reports are about four minutes old at the moment."

What changed on the way: no zones, no pool, no RPO. The delay of the replica became "the reports are four minutes old", because that's what a caller would notice.

### Problem 2: One word for each

Name each thing with one term from this page:

1. A script that creates a user, and does nothing if the user already exists.
2. Somebody opened a port in the console, and the Terraform files don't know it.
3. The service answers "busy, please come back later" to every tenth request, so the other nine stay fast.
4. Messages that failed five times lie in a place of their own.
5. The new column is optional for now. In three weeks it becomes required and the old one goes.
6. An engineer restarts the same service by hand every Monday.

#### Solution

1. **Idempotent.** Running it again changes nothing.
2. **Drift.** The next plan would show it, and an apply would close the port again.
3. **Load shedding.** A circuit breaker would be on the caller's side: it stops calling after many failures.
4. **Dead-letter queue.** Somebody has to look into it, or it's only a slow way to lose messages.
5. **Expand and contract.** This is the expand part.
6. **Toil.** Automating the restart makes it quieter. Finding out why it's needed ends it.

If 3 and "circuit breaker" got mixed up, remember who acts: the server sheds, the caller breaks.

## Recap

- Interviewers ask for differences, not for definitions. Say what each word does, then what happens when it fails.
- Liveness restarts, readiness removes traffic. A request reserves, a limit stops.
- A tag can move, a digest can't. An image is the package, a container is one running copy.
- SLI is measured, SLO is wanted, SLA is signed. The error budget is what the SLO leaves over.
- High availability hides small failures. Disaster recovery brings you back from big ones.
- Blue-green switches everybody at once. A canary starts with a few.
- Terraform remembers what it made. Ansible doesn't.
- "Service", "role" and "deployment" have several meanings. Say which one.
- For people outside: what it means for them, one comparison, and where it ends.
