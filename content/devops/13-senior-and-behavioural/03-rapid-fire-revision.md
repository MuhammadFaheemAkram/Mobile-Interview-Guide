---
title: Rapid-Fire Revision
summary: "116 short questions with answers you can say in ten seconds, in the order of the track, plus the defaults and numbers to have ready before a DevOps interview."
level: core
tags: [devops, revision, flashcards, kubernetes, aws, linux]
checked: 2026-12-27
---

## Overview

"How long does Kubernetes wait between `SIGTERM` and `SIGKILL`?" "Ninety seconds." That's a real default, but it belongs to systemd. Docker waits 10 seconds, Kubernetes 30.

Such mix-ups often come from tiredness, not from missing knowledge. This page is for the evening before an interview. It doesn't teach. The groups follow the track, so a weak group tells you which section to open again.

Interviewers use quick questions at the start, to find the place where they want to go deeper. Give the direct answer, one reason, and stop.

## Numbers and defaults to know

Nobody expects exact prices. A wrong order of magnitude hurts, and so does the right number for the wrong product.

| Setting | Default |
| --- | --- |
| systemd: restarts allowed | 5 starts in 10 seconds |
| Open files, systemd service | Soft limit 1,024 |
| CrashLoopBackOff delay | 10 seconds, doubling to 5 minutes |
| Rolling update | 25% surge, 25% unavailable |
| HPA | Every 15 seconds, ignores 10% |
| Kubernetes events | Kept for 1 hour |
| GitHub Actions job timeout | 6 hours |
| SQS retention | 4 days |
| Lambda | 1,000 parallel runs per account and Region |
| ALB idle timeout | 60 seconds |

Sums that come up in design rounds:

| Fact | Value |
| --- | --- |
| 1 million requests a day | About 12 a second on average |
| 1 gigabit a second | 125 megabytes a second |
| 1 cent an hour | $7.30 a month |
| 99.99% in 30 days | 4.3 minutes |
| NAT gateway, Virginia, December 2026 | $0.045 an hour and $0.045 per GB |

## Pitfalls and interview traps

> [!TRAP]
> **A number without its owner.** "The timeout is 30 seconds" can be a pod's grace period, SQS or CloudFront. Say whose default it is, then the number.

> [!TRAP]
> **A definition when they asked for a difference.** For "liveness or readiness?", say what each one does when it fails. Two correct definitions still leave the question open.

> [!TRAP]
> **Going on after the answer.** The third extra sentence is usually the one that you can't defend. Stop, and let them choose the next step.

> [!TRAP]
> **Guessing a default.** "I don't remember the number, I'd check the docs. It matters because..." is a good answer. A confident wrong number makes them test the others.

## Interview questions

### Linux and the shell

### Q1. What does exit code 137 mean?

128 plus 9, so the process got `SIGKILL`. It can be the OOM killer, but also a stop that took too long. Look for the kernel's message before you add memory.

### Q2. What does exit code 143 mean?

128 plus 15: `SIGTERM`, so somebody asked it to stop. A program that catches the signal and exits with 143 itself, as Java does, counts as failed in systemd, unless the unit has `SuccessExitStatus=143`.

### Q3. How do you get rid of a zombie process?

Not with `kill`, because it's already dead. It only waits for its parent to read the exit code. Fix or restart the parent.

### Q4. Why does `exec` stand before the app in a start script?

It replaces the shell with the app. The app becomes process 1 in the container and receives `SIGTERM` itself.

### Q5. `df -h` shows free space, but writing fails with "No space left". Why?

Probably the inodes are used up by many small files. `df -i` shows it. Another candidate on ext4 is the 5% that is reserved for root.

### Q6. You deleted a huge log, and the disk is still full. Why?

A process still has the file open, so the data stays. `lsof +L1` finds such files. Restart the process or let it reopen its log.

### Q7. Which permission do you need on the folders above a file?

`x` on every one of them. `namei -l` prints the whole path, so you see which folder says no.

### Q8. Load is 30 on 4 CPUs, but the CPUs are idle. What is going on?

Linux also counts processes in state `D`, which usually wait for a disk or a network disk. More CPUs won't help. Find out what they wait for.

### Q9. `free` or `available`: which memory number counts?

`available`. Linux fills unused memory with file cache and gives it back when a program needs it. So a low `free` is normal.

### Q10. Whom does the OOM killer choose?

Roughly the biggest process, which isn't always the one with the leak. If the message says "Memory cgroup", a limit was hit and not the whole machine.

### Q11. What does iowait tell you?

That a CPU was idle while a disk request was open. It's a hint, not a measure of the disk. Check with `iostat`.

### Q12. What does `pipefail` change?

Without it, a pipe returns the exit code of its last command. So `pg_dump | gzip` succeeds even when the dump fails. With it, any failure counts.

### Q13. Where does `set -e` not help?

Inside a function that is called from `if`, `&&` or `||`. And `local v=$(cmd)` hides the failure, because `local` itself succeeds.

### Q14. How do you stop two runs of one cron job from overlapping?

With `flock` on a lock file. The kernel releases the lock when the process and its children have ended, even after `kill -9`.

### Networking

### Q15. How many round trips does a new HTTPS request need?

Four with TLS 1.3: DNS, TCP, TLS and the request itself. TLS 1.2 needs five. That's why reusing connections helps so much.

### Q16. "Connection refused" or a timeout: what is the difference?

Refused usually means that the machine answered and nobody listens on that port. A timeout means that packets vanish: a firewall, a wrong route or a dead host.

### Q17. A call takes a bit more than 5 seconds, always. What do you suspect?

DNS. The first question was lost, and the resolver asked again after its 5 seconds. A bit more than 1 second points to a lost `SYN`.

### Q18. How many addresses are in a /24, a /22 and a /20?

256, 1,024 and 4,096. Each step down in the number doubles the block. AWS keeps five addresses in every subnet for itself.

### Q19. Two routes match an address. Which one wins?

The most specific one, with the longest prefix. `ip route get` shows what the machine really decides.

### Q20. Small requests work, large ones hang. Why?

I suspect the MTU: big packets don't fit through a tunnel, and the ICMP message that says so is blocked.

### Q21. What does "stateful" mean for a firewall?

It remembers connections, so answers pass without a rule. A stateless one needs a rule for the way back, to the client's high ports, about 1024 to 65535.

### Q22. When do you lower the TTL before moving a service?

At least one old TTL before the move, because resolvers keep the old record for that long. Lowering it at the moment of the switch is too late.

### Q23. How long may a new public certificate live?

At most 200 days in December 2026, 100 days from March 2027 and 47 from March 2029. So renewal must be automatic, and so must the reload.

### Q24. Layer 4 or layer 7 load balancing?

Layer 4 places connections and doesn't look inside. Layer 7 reads the HTTP request, so it can choose by path and balance each request. For gRPC you usually want the second.

### Q25. 502, 503, 504: one phrase each?

502: the server behind broke or refused. 503: nobody is available. 504: too slow. Then find out which proxy said it.

### Q26. Why must the app's keep-alive be longer than the proxy's idle timeout?

Otherwise the app closes a connection at the moment when the proxy reuses it. Users see rare 502s, often on writes, because those aren't retried.

### Q27. What does HTTP/3 improve over HTTP/2?

It runs over QUIC on UDP, so a lost packet stops one stream and not all of them. A new connection also saves a round trip. A slow query stays slow.

### Containers

### Q28. What is a container, in one sentence?

A normal Linux process with a limited view (namespaces), a limited budget (cgroups) and its own files (an image). It shares the host's kernel.

### Q29. Why does an app in a container see 32 CPUs when it may use one?

The CPU limit is a time budget, not a smaller machine. Current Go and Java read the limit, but Python's `os.cpu_count()` still shows the host's CPUs. Check your runtime, and set the workers yourself.

### Q30. Is root in a container the host's root?

By default yes, the same user 0, but with fewer capabilities. Only a user namespace makes it a different user. So run as a normal one.

### Q31. Why is mounting the Docker socket dangerous?

Whoever can send commands to it can start a container that owns the host. Mounting it read-only doesn't change that.

### Q32. Does `rm` in a later Dockerfile step make the image smaller?

No. The file stays in the earlier layer and can still be read there. Delete it in the same step, or use a multi-stage build.

### Q33. In which order do you write Dockerfile steps?

From rare to frequent changes: base, dependency files, install, then the source code. After the first changed step, the ones that build on it run again.

### Q34. How do you give a build step a private token?

With `--mount=type=secret`. `ARG` stays in the image history, and `ENV` stays in the image itself.

### Q35. Does `EXPOSE` publish a port?

No, it's a note for people and tools. `-p` publishes. And the app must listen on `0.0.0.0`, not on `127.0.0.1`.

### Q36. What does plain Docker do with an `unhealthy` container?

Nothing. It's only a label. A restart policy reacts when process 1 ends, so a frozen process stays frozen.

### Q37. Tag or digest for a deployment?

Digest. It's the hash of the content and can't move, while a tag can be pushed again. Then every server runs the same bytes.

### Q38. The scanner reports 300 vulnerabilities. Where do you start?

With the base image, since most findings come from there. Then I sort: is there a fix, do we need the package, is it attacked in reality, can it be reached?

### CI/CD

### Q39. What decides the total time of a pipeline?

The longest chain of jobs that wait for each other. Making any other job faster changes nothing. Add the time spent waiting for a runner.

### Q40. Cache or artifact in a pipeline: what is the difference?

A cache makes a run faster and may disappear at any time. An artifact is a result that the next job needs. Never pass a build through the cache.

### Q41. Why "build once"?

A second build can pull a newer base image or package than the one you tested. So the same digest goes from staging to production.

### Q42. Two pull requests are green, and `main` is red. How?

Each was tested against an older `main`, never together. A merge queue tests the sum before it merges.

### Q43. You reverted a merge. How do you bring the feature back?

Revert the revert, then add the fix. Merging the branch again brings only its new commits, because Git counts the old ones as merged.

### Q44. What happens to a required GitHub check that was skipped?

A skipped job counts as passed. So a gate job needs `if: always()` and has to look at the results of the other jobs itself. If a path filter stops the whole workflow, the check stays pending.

### Q45. How does a workflow get into AWS without a stored key?

With OIDC: GitHub signs a short note about the job, and AWS exchanges it for temporary credentials. The trust policy must check the subject, so repository and branch or environment.

### Q46. Why is `${{ github.event.pull_request.title }}` inside `run` a risk?

GitHub pastes the text before the shell starts, so a title can become a command. Pass it through `env:` and quote the variable.

### Q47. Rolling, blue-green or canary?

Rolling is the cheap default. Blue-green switches everybody at once and goes back in seconds. A canary shows the version to a few users first, but needs metrics per version.

### Q48. What does a rollback not bring back?

Data that the new version wrote, migrations, sent messages and installed apps. So the old code must be able to read what the new code writes.

### Q49. What is expand and contract?

First add the new column, write both and copy the old data. Then read from the new one, and remove the old column in a later release. Until then, you can still go back.

### Q50. What makes GitOps more than YAML in Git?

The loop. A program such as Argo CD keeps comparing the cluster with Git after the deploy, and can repair differences. It also keeps cluster keys out of CI.

### Q51. Are prune and self-heal on by default in Argo CD?

No, both are off. Without prune, a CronJob deleted from Git keeps running. Without self-heal, manual changes stay.

### Q52. Signature, provenance, SBOM: what does each one tell you about an image?

The signature says who released it, provenance says how it was built, the SBOM says what is inside. None says that it's harmless, and something must check them.

### Kubernetes

### Q53. What does "created" after `kubectl apply` prove?

That the API server stored the object. No container has to exist yet. Follow it with `kubectl rollout status` and a timeout.

### Q54. Who starts the containers of a pod?

The kubelet on the node, through the container runtime. The scheduler only writes the name of the node into the pod.

### Q55. The control plane is down. Is the site down?

No. Running pods and their traffic go on. But nothing is repaired, scaled or deployed until it's back.

### Q56. How many etcd members may fail?

One of three, or two of five, because it needs a majority. Four survive no more failures than three.

### Q57. A node dies. When are its pods replaced?

After about six minutes with default settings: 50 seconds until it's `NotReady`, then five minutes of waiting. New traffic stops after the 50 seconds.

### Q58. A liveness probe and a readiness probe fail. What happens in each case?

Failed liveness restarts the container. Failed readiness only takes the pod out of the traffic. Neither should ask a shared database.

### Q59. An app needs 40 seconds to start. Which Kubernetes setting helps?

A startup probe. Liveness and readiness wait until it has passed. A long initial delay is only a guess.

### Q60. Why does a pod need a `preStop` sleep?

On deletion, the stop and the removal from traffic run at the same time. A few seconds of sleep let the last requests arrive before the app closes.

### Q61. Is `preStop` time extra time?

No, it's part of the grace period, 30 seconds by default. Sleep, longest request and some reserve must fit into it.

### Q62. Ten replicas, default rolling update: how many pods?

At least 8 available and at most 13 in total. Surge rounds up, unavailable rounds down. Pods that are still stopping come on top.

### Q63. What does a StatefulSet promise that a Deployment doesn't?

Fixed names and a separate disk for each one. It doesn't copy data between them. Replication and failover belong to the database.

### Q64. How often may a failing Job run?

Seven times by default: one try and six retries. So its work must be safe to repeat.

### Q65. Why does a node drain never finish?

Often a disruption budget allows zero disruptions, for example `minAvailable: 1` with one replica. Run a second copy.

### Q66. Six gRPC pods, and one gets all calls. Why?

A Service chooses a pod when a connection opens, and gRPC keeps one connection open. Balance in the client over a headless Service, or use a proxy that balances each call.

### Q67. First look when a Service answers "connection refused"?

`kubectl get endpointslices`. An empty list means that the selector doesn't match. If it has ready pods, compare `targetPort` with the port of the app.

### Q68. When does a pod see a changed ConfigMap?

Variables: only after a restart. Files in a volume: after a minute or two, if the app reads them again. `subPath` files: never.

### Q69. Is a Kubernetes Secret encrypted?

It's only base64. Encryption in etcd is a separate setting. And whoever can create pods in the namespace can read its Secrets.

### Q70. What happens to a container above its CPU limit, and above its memory limit?

Above CPU, the process waits for the next period of 100 ms. Above memory, the kernel kills it, usually with 137.

### Q71. A node is idle, and the pod is Pending. Why?

The scheduler counts requests, not real use. An idle node can be fully reserved. Taints and affinity rules are the next suspects.

### Q72. How does the HPA calculate?

Current pods times current value divided by target, rounded up. For CPU, the value is a percentage of the request. No request means no calculation.

### Q73. When does Karpenter or the Cluster Autoscaler add a node?

When pods are Pending because nothing fits. A hot node doesn't trigger it. If the requests are too low, no node comes.

### Q74. How far may the kubelet be behind the API server?

Up to three minor versions, and never ahead. So upgrade the control plane first, one minor version at a time, then the nodes.

### Q75. `kubectl logs` is empty after a crash. What now?

`--previous` shows the container that died. If the pod is Pending or can't pull its image, there is no log at all, so read the events.

### Terraform

### Q76. What is the Terraform state for?

It links each name in the code to a real resource. Without it, Terraform wants to create everything again.

### Q77. `count` or `for_each` in Terraform?

`for_each` for things with names, because it finds copies by key. `count` uses positions, so removing one item can replace the ones after it. Keep `count` for "one or none".

### Q78. You rename a resource in the Terraform code. What does the plan say?

Destroy and create. A `moved` block tells Terraform that it's the same thing under a new name.

### Q79. Does Terraform's S3 backend lock the state?

Only with `use_lockfile = true`. It's off by default, and there's no warning. A DynamoDB table is no longer needed.

### Q80. Does `sensitive = true` keep a password out of the Terraform state?

No, it only hides it on the screen. Use a write-only argument, or let the service create the password.

### Q81. Why save a Terraform plan to a file?

So that exactly the reviewed plan runs. A plain `apply` after the merge makes a new one that nobody has read.

### Q82. An apply fails halfway. Does Terraform roll back?

No. What is done stays done. Fix the cause and plan again.

### Q83. What do `~> 6.0` and `~> 6.0.0` allow in Terraform?

The first takes any 6.x and not 7.0. The second takes only 6.0.x.

### Q84. Terraform or Ansible?

Terraform creates cloud resources and remembers them. Ansible configures machines that exist, and keeps no memory. Many teams use both.

### AWS

### Q85. AWS Region or zone: what is the difference?

A Region is a place with its own copy of the services. A zone is one or more separate buildings inside it. Two zones protect from a fire, not from a bad deploy.

### Q86. How does IAM decide?

The default is no. Something must allow the call, every limit such as an SCP must include it, and one explicit deny beats everything.

### Q87. What are the two halves of an IAM role?

The trust policy says who may take the role. The permissions say what they can do with it.

### Q88. Why is `iam:PassRole` on `*` dangerous?

Someone can start a server or a function, give it a stronger role, and act through it. Name the roles that may be passed.

### Q89. When is a subnet public?

When its route table leads to an internet gateway. A machine there still needs a public address, and a security group that allows the traffic.

### Q90. Security group or network ACL?

A security group is stateful, sits on the resource and has only allow rules. An ACL is stateless, covers a subnet and can deny. I work with groups.

### Q91. How do private servers reach S3 without paying for NAT?

Through a gateway endpoint for S3. It's free and only needs a route, so I put one into every VPC.

### Q92. How much warning does a Spot server give?

Two minutes. So the work must be safe to repeat, and the group should use many instance types, because one type can run out at once.

### Q93. How long may a Lambda function run?

30 minutes since November 2026, before that 15. Behind API Gateway it doesn't help, because the gateway gives up after about 30 seconds by default.

### Q94. What does S3 delete when versioning is on?

With a normal delete, nothing. S3 puts a delete marker on top, and you keep paying for the old versions until a lifecycle rule removes them.

### Q95. How long does a presigned URL work?

Seven days at most, and never longer than the credentials that signed it. So with a role session of one hour, the link lives for one hour at most.

### Q96. Multi-AZ or read replica?

The Multi-AZ standby takes over when the primary fails, and normally answers no queries. A read replica gives you more reads. Neither is a backup.

### Q97. How much can one DynamoDB partition take?

1,000 write units and 3,000 read units a second, also with on-demand. A single hot key hits that limit while the table is nearly idle.

### Q98. What is the visibility timeout of SQS?

The time a received message stays hidden, 30 seconds by default. If the worker is slower, somebody else gets it too. Delete it only after the work.

### Q99. What do you set on every dead-letter queue?

Retention of 14 days, an alarm on the first message, and an owner. In a standard queue, the clock started at the first send, not at the move.

### Q100. An export behind an API gateway takes two minutes. What do you build?

A job: return an id at once, work in the background, and let the client ask for the state or fetch the file later.

### Q101. In which order do you save money on AWS?

Remove what nobody uses, make the rest smaller, change the kind, and only then sign a Savings Plan. Otherwise you commit to waste.

### Q102. Does an AWS budget stop spending?

Not by itself. It warns, hours later. To limit damage, use quotas, small permissions and separate accounts.

### Observability

### Q103. Why is a user id a bad metric label?

Each value creates a new series in memory. Ids belong in logs and traces. Labels come from a short list that you control.

### Q104. The service is down, and the error rate alert is silent. Why?

A dead process sends no numbers, and in Prometheus missing data is an empty result, not zero. Add `absent()` or `up`, and a check from outside.

### Q105. In PromQL, `rate` first or `sum` first?

`rate` first. It has to see each counter restart. A sum hides the restart of one copy, and the result jumps.

### Q106. Can you average the p99 of ten servers?

No, the result means nothing. Add up the histogram buckets of all servers, then calculate the percentile once.

### Q107. Head or tail sampling of traces?

Head decides at the start, cheap and blind. Tail waits for the whole trace, so it can keep errors, but it needs memory and all spans in one Collector.

### Q108. SLI, SLO, SLA: one word for each?

Measured, wanted, signed. The SLA is looser than the SLO, so you notice a problem before you pay for it.

### Q109. How fast does a 99.9% budget go at 1.5% errors?

At 15 times the allowed rate, so a 30-day budget lasts two days. The whole budget is about 43 minutes of full outage.

### Q110. What deserves a page at night?

Something urgent that needs a person and has a clear action. Page on what users feel. The rest is a ticket or a graph.

### Reliability and senior questions

### Q111. Three layers try three times each. How many calls arrive at the bottom?

27 for one failed request. Retry in one layer only, with jitter and a budget, for example at most 10% of the traffic.

### Q112. How much capacity do three zones need?

150% of the peak, half of it in each zone. Then two zones carry everything when one is lost. With two zones, you'd need 200%.

### Q113. RPO or RTO?

RPO is how much data you may lose, measured in time. RTO is how long you may be away. A nightly backup means an RPO of up to a day.

### Q114. 500 requests a second, 200 ms each. How many are in progress?

100, by Little's law: rate times duration. If they slow down to 2 seconds, it's 1,000 with the same traffic. That's how pools run out.

### Q115. Errors are at 30%. What do you do first?

Ask who is affected and since when, and look at what changed then. Undo that change, and tell people. The root cause can wait.

### Q116. Which DORA metrics are there?

Five: lead time, deployment frequency, recovery time after a failed deployment, change fail rate and rework rate. Compare a service with its own past, never people with each other.

## Recap

- Take one group at a time. Say the answer aloud before you open it, because reading feels like knowing.
- Write down the numbers of the questions you missed, and repeat only those.
- What you miss twice needs its topic: read that page's Overview, Traps and Recap.
- Learn each default together with its owner: systemd 90, Docker 10, Kubernetes 30.
- Direct answer, one reason, stop. Ten seconds are enough.
- For "A or B?", say what each does when it fails.
- Prepare one true story from your own work for each section that the advert names.
- Stop an hour before bed. Tomorrow, repeat the missed ones once and close the page.
