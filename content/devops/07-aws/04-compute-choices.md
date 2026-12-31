---
title: Compute Choices
summary: "EC2, Fargate, EKS or Lambda: what each one leaves for you to do, how to choose without following a fashion, and how groups of servers replace, scale and use spare capacity at a discount."
level: core
tags: [aws, ec2, ecs, fargate, lambda, auto-scaling, spot]
checked: 2026-12-27
---

## Overview

A broken time zone file makes a ticket shop print wrong dates. On Thursday the team copies the right file to the running servers. For the future they build a new machine image and add it to the launch template, the recipe for new servers. All good. On Saturday the crowd comes, autoscaling adds servers, and some customers see wrong dates again.

```text
version  default  image
1        True     ami-03cf127a
2        False    ami-12c6146b
```

The fixed image is version 2. But the group was set to use the template's **default** version, and a new version doesn't become the default by itself. For two days nobody noticed, because no new server was needed. The bug came back at the first moment with real traffic.

This is a problem of one kind of computing on AWS: servers that you own. With a container service there would be no such template, and there would be other traps. **Compute** means "where my code runs", and AWS offers at least six answers. They differ in one thing: how much of the machine is your job.

Interviewers ask for a choice with reasons: EC2, Fargate, EKS or Lambda for this load, this team, this budget. They also check if you know what happens to your process when a server is replaced, and whether you can use Spot capacity without losing work.

## How it works under the hood

### Six answers, from most work to least

| Option | You manage | Good for |
| --- | --- | --- |
| EC2 | System, patches, scaling rules | Special software, GPUs, steady load |
| EKS | Kubernetes add-ons, upgrades, pods | Many services, a platform team |
| ECS on EC2 | Containers and the servers under them | Cheap steady containers |
| ECS on Fargate | Containers only | Most web services |
| ECS Express Mode | An image and two roles | A first version, a small team |
| Lambda | Code and permissions | Events, rare or uneven load |

Two names in between. **ECS Managed Instances** runs your containers on EC2 servers that AWS patches and replaces, for a fee on top. And **App Runner**, which many articles still recommend for simple apps, is closed to new customers. AWS points to ECS Express Mode.

How a function starts cold, what a pod is and how platforms stop a process is covered in the topic Containers, Serverless and Kubernetes in the Python track. Here we look at the choice, and at the part that it leaves out: groups of servers.

### EC2 in five words

- An **instance** is one virtual server.
- An **AMI** (Amazon machine image) is the disk it starts from: system, packages, maybe your app.
- An **instance type** is its size. In `m8g.large`, `m` is the family (balanced), `8` the generation, `g` the chip (Graviton, Arm), `large` the size.
- A **launch template** is the recipe: image, type, role, network, start script. It has numbered versions.
- An **Auto Scaling group** (ASG) keeps a number of instances alive in several zones, made from that recipe.

The families follow a simple pattern: `c` has 2 GB of memory per virtual CPU, `m` has 4, `r` has 8, and `t` is small and cheap with a CPU allowance. If your service needs 1 CPU and 7 GB, `r` is right, and an `m` twice the size would waste half.

**Graviton**, AWS's own Arm chips, usually gives more work per dollar. For most languages the change is only a new image build for `arm64`. Check native libraries and agents first.

### An Auto Scaling group replaces, it doesn't repair

The group compares what it has with what it wants, all the time. An unhealthy server is terminated and a new one is made.

```mermaid
flowchart TD
  A["Desired: 6"] --> B{"6 healthy?"}
  B -->|too few| C["Launch from the template"]
  B -->|sick one| D["Terminate it"]
  D --> C
  B -->|yes| E["Wait"]
  C --> B
  E --> B
```

Three facts follow from this, and each one is an interview question:

- **Changes made by hand disappear.** Someone logs in and fixes a file. Next week the server is replaced, and the fix is gone. The image or the start script is the only place that counts.
- **What "healthy" means is your choice.** By default the group only checks that the virtual machine runs. A server with a crashed app stays for ever. Set the type to `ELB`, and the load balancer's check decides.
- **A new template version changes nothing that already runs.** You start an **instance refresh**, which replaces the servers in steps.

The speed of help matters too. A new server needs its boot, its start script and the warm-up of your app. Together that's often several minutes. An image that contains everything (a **golden image**) starts much faster than one that installs packages at boot, and it doesn't fail because a package server is down.

### Spot: the same servers, but borrowed

AWS sells unused capacity as **Spot instances** with a discount of up to 90 percent. The condition: AWS can take one back with **two minutes** of warning.

It works well when you accept three rules:

1. **Be flexible.** Allow many instance types and all zones. AWS suggests at least ten types. If one kind runs out, you get another.
2. **Let the work be repeatable.** A job must be able to stop in the middle and start again without harm.
3. **Keep a base.** Run the minimum that you need on normal, on-demand servers.

Good for CI runners, batch work, queue consumers, and part of a stateless web layer. Wrong for a database.

An earlier hint can come too, the **rebalance recommendation**, but AWS doesn't promise that it's earlier. An ASG with **capacity rebalancing** then starts a replacement before the old server goes.

### Containers on ECS

**ECS** is Amazon's own container scheduler. A **task definition** is the recipe, a **task** is a running copy, a **service** keeps the wanted number alive behind a load balancer. **Fargate** means that the machine under the task belongs to AWS. You pay for the CPU and memory you ask for, per second.

Fargate has no GPU, and one task can have up to 32 virtual CPUs and 244 GB of memory. Much of a task's start time is the download of the image, so a small image also means faster scaling. **Fargate Spot** has the same bargain as above: cheaper, with a two-minute warning.

A deployment can be rolling, blue-green, linear or canary, and ECS can roll back by itself on an alarm.

> [!NOTE]
> **Coming from mobile or backend:** if you ran `docker compose up` on one server, ECS on Fargate is the next step. The Compose file becomes a task definition, `restart: always` becomes the service, and the server disappears from your to-do list.

### Choosing

```mermaid
flowchart TD
  A["Runs when something happens, minutes?"] -->|yes| L["Lambda"]
  A -->|no| B["Special hardware or system?"]
  B -->|yes| E["EC2"]
  B -->|no| C["Platform team, many services?"]
  C -->|yes| K["EKS"]
  C -->|no| F["ECS on Fargate"]
```

The order of the questions matters more than the arrows. First the shape of the work, then what it needs, then **who will run it**. The last question is the one that people skip.

## In practice

### What does the shape of the load cost?

Take an API whose requests need 120 ms and 512 MB. With list prices of Virginia in December 2026, Lambda costs 24 dollars for 20 million requests a month and 240 for 200 million. Two small Fargate tasks (half a CPU, 1 GB each) cost 36 dollars, whatever the traffic:

```python
def lambda_month(requests, seconds=0.12, gb=0.5):
    return requests * (0.20 / 1e6 + seconds * gb * 0.0000166667)

def fargate_month(tasks, vcpu=0.5, gb=1, hours=730):
    return tasks * hours * (vcpu * 0.0405 + gb * 0.00445)

for millions in (2, 20, 60, 200):
    print(f"{millions}M requests: ${lambda_month(millions * 1e6):.0f}")
print(f"2 small tasks: ${fargate_month(2):.0f}")
```

```text
2M requests: $2
20M requests: $24
60M requests: $72
200M requests: $240
2 small tasks: $36
```

So below about 30 million requests a month Lambda is cheaper, if two small tasks can carry the load. Both sums leave out Lambda's free monthly amount, the load balancer or API gateway in front, logs and network, and these can be larger than the compute.

A steady load always favours paying for time. A load that sleeps for 20 hours a day favours paying per use.

### A web group that updates itself

```hcl
resource "aws_autoscaling_group" "web" {
  name                      = "web"
  min_size                  = 3
  max_size                  = 12
  vpc_zone_identifier       = var.app_subnets
  target_group_arns         = [aws_lb_target_group.web.arn]
  health_check_type         = "ELB"
  health_check_grace_period = 90

  launch_template {
    id      = aws_launch_template.web.id
    version = aws_launch_template.web.latest_version
  }

  instance_refresh {
    strategy = "Rolling"
    preferences {
      min_healthy_percentage = 100
      max_healthy_percentage = 134
      auto_rollback          = true
    }
  }
}
```

Without `target_group_arns`, the type `ELB` would have nothing to check.

The line `version = ... latest_version` repairs the problem from the top. It writes the **number** of the newest version into the group. A new image changes the number, the plan shows it, and the change starts a refresh. `terraform apply` doesn't wait for the end of that refresh, so watch it separately.

You could write the text `"$Latest"` instead. It looks the same and is worse: the group always launches the newest version, but Terraform sees no difference, so no refresh starts, and any test version that somebody saves goes to production at the next scale-out.

The two percentages mean: never fewer than the wanted number, and up to a third more during the change. With three servers, one new one comes first and then one old one goes.

### Workers on Spot

```hcl
resource "aws_autoscaling_group" "workers" {
  name                = "workers"
  min_size            = 2
  max_size            = 40
  vpc_zone_identifier = var.app_subnets
  capacity_rebalance  = true

  mixed_instances_policy {
    instances_distribution {
      on_demand_base_capacity                  = 2
      on_demand_percentage_above_base_capacity = 0
      spot_allocation_strategy                 = "price-capacity-optimized"
    }
    launch_template {
      launch_template_specification {
        launch_template_id = aws_launch_template.worker.id
        version            = aws_launch_template.worker.latest_version
      }
      override { instance_type = "m8g.large" }
      override { instance_type = "m7g.large" }
      override { instance_type = "c8g.xlarge" }
      override { instance_type = "r8g.large" } # ... more types
    }
  }
}
```

Two normal servers always run, everything above is Spot. All the types use the same Arm image. If you mix in Intel types, they need their own image.

The worker has to do its part: notice the warning, take no new message, finish or return the current one. On EC2 the warning isn't a signal to your process. It appears in the instance metadata, under `spot/instance-action`, and as an EventBridge event, so something must watch for it. On Fargate Spot the container gets `SIGTERM`. If a message takes 40 minutes, two minutes of warning don't help. Then save progress, or cut the work into pieces.

### Roll it out by hand, and look

```bash
aws ec2 create-launch-template-version \
  --launch-template-name web --source-version 1 \
  --launch-template-data '{"ImageId":"ami-12c6146b"}'
aws ec2 modify-launch-template \
  --launch-template-name web --default-version 2
aws autoscaling start-instance-refresh --auto-scaling-group-name web \
  --preferences MinHealthyPercentage=100,MaxHealthyPercentage=134
aws autoscaling describe-auto-scaling-groups \
  --auto-scaling-group-names web --query \
  'AutoScalingGroups[0].Instances[].[InstanceId,LaunchTemplate.Version]'
```

Without the two percentages, the default is 90 and 100: an old server goes first, then the new one comes. The last command is the proof: which version did each server start from? Put this into the check after every image release. "The deploy finished" and "all servers are new" are two statements.

> [!SENIOR]
> Test the launch, not only the running system. Teams discover on the busiest day that a new server hasn't been able to start for weeks: the image was deleted, a package moved, a secret changed its name. Replacing all servers every few days, with a maximum lifetime on the group, turns this into a small problem on a quiet Tuesday.

## Pitfalls and interview traps

> [!TRAP]
> **"Lambda is always cheaper, because you pay only for use."** Under steady load it isn't. And the function is often the small part of the bill, next to the gateway, the logs and the database that must accept its connections.

> [!TRAP]
> **"Lambda stops after 15 minutes."** That was right for years. Since November 2026 the limit is 30 minutes. It doesn't make long HTTP requests possible: API Gateway gives up after about 30 seconds by default.

> [!TRAP]
> **One instance type for all Spot workers.** When that type runs out in your zone, you lose all of them in the same two minutes, and no replacement comes. Diversity is the protection, not the price limit.

> [!TRAP]
> **T-type servers for steady load.** `t` instances earn CPU credits while they're idle and spend them under load. In unlimited mode, the default since `t3`, you pay extra when they run hot all day. In standard mode the CPU drops to a small baseline, and the service becomes slow for no visible reason.

> [!TRAP]
> **State on a server in a group.** Sessions, uploads, a local queue: the group may terminate any server at any time. If losing one hurts a user, move that state out first, then turn on autoscaling.

## Interview questions

### Q1. When do you choose EC2, containers on Fargate, or Lambda?

I start from the work. If something runs because an event happened, for seconds or minutes, and often nothing happens, I take Lambda. It costs nothing when idle and there's nothing to patch.

For a normal web service or a queue worker that runs all day, I take containers on Fargate. The process stays warm, connection pools work, and the image also runs on my laptop.

EC2 is for what the others can't do: a GPU, a special kernel module, licensed software, or a very large steady load where the price per CPU decides.

Then I look at the team. Three people shouldn't care for servers if they don't have to. And I'd say what would change my mind, for example a bill that shows that Fargate costs far more than the hours it saves.

### Q2. What is an Auto Scaling group, and what does it do when a server is sick?

It keeps a wanted number of servers running across zones, made from a launch template. If one is unhealthy, the group terminates it and launches a new one. It never repairs.

What counts as unhealthy is important. By default it's only the state of the virtual machine. If the app has crashed but Linux still runs, the group sees nothing wrong. With the health check type `ELB`, the load balancer's check counts, and a server that doesn't answer gets replaced.

I also set a grace period, so that a slow start isn't taken for a failure. If it's too short, the group kills servers before they are ready, again and again.

And I'm careful with what the health check tests. If it includes the database, a slow database makes the group replace all servers.

### Q3. You published a new AMI in the launch template. New servers still use the old one. Why?

A launch template has versions. Creating version 2 doesn't make it the default. If the group points to `$Default`, or to a fixed number, it goes on with version 1. It becomes visible only when the next server starts, which may be days later.

So I set the default version, or better, let the group point to an exact number that my infrastructure code updates.

Second, servers that already run never change. I start an instance refresh, which replaces them in steps and can roll back on failure.

I'd avoid `$Latest` in production. Any saved version would then go live at the next scale-out, without a plan or a review.

And I'd check the result by listing the version of each running server, because a finished pipeline doesn't prove it.

### Q4. How do Spot instances work, and what would you run on them?

Spot is AWS's unused capacity, up to 90 percent cheaper. AWS can take a server back with two minutes of notice.

So I run work that can be interrupted: CI jobs, batch processing, queue consumers, and a part of a stateless web layer. I don't run databases or anything that holds the only copy of data.

To make it stable, I allow ten or more instance types in all zones and use the strategy `price-capacity-optimized`. A base of on-demand servers covers the minimum. Capacity rebalancing starts replacements early.

The application must cooperate. It stops taking work at the warning, finishes or gives back the current item, and each item can safely run twice.

I'd test it: terminate a worker in the middle of a job and check that nothing is lost.

### Q5. What is wrong with this setup? The service is slow after every scale-out.

```text
ASG web: min 2, max 20, target CPU 50%
health check: EC2, grace period 0
user data: apt-get update, install node, git clone, npm install, start
image: plain Ubuntu
```

Each new server installs everything at boot. That takes minutes, so help comes when the peak is over. And it depends on the package servers, GitHub and npm. If one of them is down, no new server becomes ready.

I'd build an image with the runtime and the app, and let the start script only fetch settings. Then it's ready much sooner, and each server is the same.

The health check is `EC2`, so a server where the script failed counts as healthy. With `ELB` it would be replaced. Then the grace period must be longer than the start.

A minimum of 2 is small if one zone fails at peak. And for a known peak, I'd raise the minimum in advance instead of hoping that 50 percent CPU reacts in time.

### Q6. ECS or EKS for a company with ten services?

I'd take ECS on Fargate, unless there's a reason for Kubernetes. ECS has few parts, no version upgrades to plan, and it works directly with IAM, load balancers and CloudWatch. One engineer can understand it completely.

Kubernetes gives more: a huge set of tools, the same API on every cloud, strong scheduling, operators. But somebody must run it. The control plane costs 73 dollars a month, which is nothing. The upgrades several times a year, the add-ons and the knowledge cost a part of a team.

I'd choose EKS if the company already has that knowledge, if customers want to install the product on their own clusters, or if we need special scheduling such as GPUs.

Both use the same images. So starting with ECS doesn't close the door, and I'd say that clearly when people are afraid to choose wrong.

### Q7. What does Graviton change for a team?

Graviton is AWS's family of Arm processors. The instances usually cost less for the same work, so it's one of the simplest savings.

For Go, Java, Python, Node or Kotlin services, the code doesn't change. The image must be built for `arm64`, best as a multi-platform image, so that old and new servers can both run it. Then I check what's native: database drivers, image libraries, monitoring agents. That's where the problems are.

I'd move one stateless service first, send a part of the traffic to it, and compare latency and cost per request, not CPU percent, because the two chips count differently.

The build pipeline needs Arm runners. With emulation, builds become very slow, and developers would hate the change for the wrong reason.

### Q8. A Lambda function processes uploaded files. Now files get larger and it fails. What are the options?

First I look at how it fails. Out of memory, out of time, or no space in `/tmp`: each has a setting. Memory goes to 10 GB and brings more CPU with it. Temporary storage goes to 10 GB as well. The time limit is 30 minutes since November 2026.

Before I raise all three, I'd ask if the function must hold the whole file. Streaming it from S3 in parts often solves the problem without a bigger machine.

If the work can be divided, I'd split the file and process the parts in parallel, with a workflow that joins them.

If a single piece needs an hour or a GPU, Lambda is the wrong place. The event then starts a container task: Fargate for normal work, AWS Batch for many jobs in a queue. The upload and the event stay the same, only the worker changes.

### Q9. How do you deploy without users noticing, on EC2 and on ECS?

The idea is the same: add new, wait until it's healthy, then drain the old.

On EC2 I start an instance refresh with at least 100 percent healthy. New servers join the load balancer, pass the check, and only then does an old one go. Deregistration gives open requests time to finish.

On ECS a rolling deployment does it with tasks. For a risky change I use canary or blue-green, which ECS supports itself, with an alarm that rolls back automatically.

Three things decide if users notice. The app must handle the stop signal and finish its requests. The health check must mean "I can really work". And the database must fit the old and the new version at the same time.

Then I prove it with a steady load test during a deploy. Zero errors, or I look for the reason.

### Q10. Autoscaling is on, yet the site went down in a sudden peak. How is that possible?

Scaling is a reaction. The metric is collected, the alarm waits, the server starts, the app warms up. That's several minutes. A push notification to a million phones brings the peak in seconds.

So for sudden peaks I need capacity that's already there: scheduled scaling before known events, a higher minimum, a lower target such as 40 percent CPU.

Second, maybe more servers didn't help. If the database was the limit, each new server opened more connections and made it worse.

Third, it may have failed quietly: the maximum was reached, the subnet had no free addresses, a quota of the account stopped it, or new servers never became healthy. The activity history of the group shows this.

After that I'd protect the service itself: a queue for slow work, limits per client, and a simple page from the CDN when it's too much.

### Q11. Your EC2 bill is 40,000 dollars a month. How do you reduce it, and in which order?

First remove, then shrink, then discount. In the other order I'd commit for three years to servers that nobody needs.

Remove: test environments that run at night and at weekends, groups of forgotten projects, disks without a server. Someone owns each of them, so I need tags or a kind question.

Shrink: compare the size with real CPU **and** memory over some weeks. Many servers were chosen once with fear. One size smaller halves the price.

Then change the kind: Graviton where images allow it, Spot for CI and batch.

At the end, a savings plan for what's certainly left, for example 70 percent of the lowest use. I keep the rest flexible.

I'd report cost per order or per user next to the total, so that growth isn't punished. And I'd stop when the next saving costs more of our time than it brings.

> [!SENIOR]
> Give the risk with the saving. "Smaller instances in the checkout group save 900 dollars a month and take away our reserve for a zone failure, so I left them." It shows that you know what the money was buying.

### Q12. A team insists on Lambda for everything. Another insists on Kubernetes for everything. You decide. What do you do?

I'd take the technology out of the discussion for an hour and list the workloads: how often they run, how long, how steady, how sensitive to latency, who gets called at night.

Usually the list splits by itself. Event handlers and small jobs fit Lambda. Steady APIs fit containers. Then the question is only if we can afford two ways of working.

Two ways are fine if both have a golden path: one template each, with logs, alarms, permissions and a deploy pipeline. Five ways aren't, because then nobody can help another team.

So I'd write a short decision: default for services, default for events, and how to ask for an exception. With a date to look at it again.

I'd also listen for the reason behind the insisting. Often it's a bad experience, for example slow cold starts or a painful upgrade. If the plan answers that point, the argument ends.

## Problem solving

### Problem 1: Four workloads, one table

Choose a home for each, with one sentence of reason and one risk:

a) An API for a delivery app, 300 requests a second by day, 20 at night. b) A PDF invoice, created 2,000 times a day at random moments, 3 seconds each. c) Nightly route planning, 6 hours of CPU on 16 cores, can restart from saved steps. d) An old Windows program with a hardware-bound licence.

#### Solution

**a) ECS on Fargate** with autoscaling between day and night. The load is steady enough that per-request pricing would cost more. Risk: scaling is slow for a sudden rain shower, so keep a reserve.

**b) Lambda**, started from a queue. It's 2,000 x 3 seconds a day, so it's idle 93 percent of the time even with one worker. Risk: the invoice must be safe to create twice.

**c) EC2 Spot**, best through AWS Batch. It can restart, it needs many cores, and nobody waits for it at 02:00. Risk: Spot may be scarce that night, so allow many types and set a time after which on-demand servers take over. Here the saved steps are what makes it cheap.

**d) EC2**, maybe on a dedicated host if the licence demands it. Nothing else runs it. Risk: it's a single server. Take images regularly, practise starting a new one from the image, because the licence has to move with it, and plan its replacement.

### Problem 2: The refresh that stops halfway

An instance refresh on a group with 6 servers, allowed to go down to 66 percent healthy, is marked as failed at 0 percent complete. Two servers have the new version, four the old one. The new servers passed the EC2 status checks and failed the load balancer's. What do you do now, and what do you change?

#### Solution

Now: users first. Four old servers carry the load, and that's 67 percent of the capacity. Go back: start a refresh to the old template version. The rollback command only works while a refresh is still running, and this one has ended. Don't "finish" the refresh with weaker health settings.

Before that, save one of the new servers for the investigation. Put it into **standby**, so that the group doesn't terminate it, and let the refresh **ignore** standby servers. Started by API, it otherwise waits an hour for them and fails. Then look at the application log and the start script's log (`/var/log/cloud-init-output.log`). Typical causes: a security group or path of the health check changed, a secret that the new version needs is missing, or the start takes longer than the grace period.

Why did capacity fall at all? The refresh was allowed to remove before adding. With a minimum of 100 percent healthy, two new servers would have failed next to six old ones, and nobody would have noticed. Add `auto_rollback`, and test each new image by starting one server from it in the pipeline before the group sees it.

## Recap

- The options differ in how much of the machine is your job. Ask who will run it.
- Events and rare work: Lambda. Services: Fargate. Special hardware or systems: EC2. Many services and a platform team: EKS.
- Steady load favours paying for time, uneven load favours paying per use.
- An Auto Scaling group replaces servers. Fixes made by hand are lost.
- A new template version is not the default, and running servers never change without a refresh.
- Use the `ELB` health check, a complete image and a grace period longer than the start.
- Spot: two minutes of warning, many types, a normal base, work that may run twice.
- Autoscaling reacts in minutes. For known peaks, scale before.
- Save money in this order: remove, shrink, change the kind, commit.
