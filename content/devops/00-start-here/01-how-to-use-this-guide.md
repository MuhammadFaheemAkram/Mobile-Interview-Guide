---
title: How to Use This Guide
summary: "What DevOps, SRE, platform and cloud engineers do, how their interviews run, which sections fit which job, plans for 1, 2, 6 and 12 weeks with projects that cost cents, and one formula for any answer."
level: core
tags: [devops, sre, interview, study-plan, career]
checked: 2026-12-27
---

## Overview

Two adverts from the same week, with the same title:

```text
DevOps Engineer (A)               DevOps Engineer (B)
14 Kubernetes clusters on AWS     60 Windows servers in our building
Terraform, Argo CD, Prometheus    Jenkins, PowerShell, backups
You write Go or Python            You answer the support phone
On-call one week in six           Office hours
```

If you prepare for A and sit in front of B, you'll talk about clusters while they wait to hear about a broken backup. The title tells you almost nothing. The list of duties tells you what to read.

**DevOps** began as an idea, not a job: the people who write software and the people who run it work together and share the result, good or bad. Today it's also the name of the work in between. How does a change get to users? Where does it run? How do you notice that it's broken, and how do you get back?

You don't need experience in operations to start here. You need to be a programmer who isn't afraid of a terminal. Every term is explained when it first appears.

Interviewers for these roles ask less about definitions than you might expect. They give you a broken server, a drawing or an outage, and watch how you think. This page shows what to read for that, in which order, and what to build along the way.

### Your first hour

1. Read this page up to "The interviews".
2. Read DevOps for App and Backend Engineers. It follows one change from a laptop to a user and shows where each section belongs.
3. Skim DevOps Words in Plain English, so that you know it's there.

## Who does what

Companies use these titles loosely. The main question of each role is a better guide than its name:

| Role | Main question | Typical day |
| --- | --- | --- |
| DevOps engineer | How do changes get out quickly and safely? | Pipelines, Terraform, clusters |
| SRE | Is it reliable enough, and how do we know? | Objectives, incidents, automation code |
| Platform engineer | How can fifty teams help themselves? | Templates, a portal, support for developers |
| Cloud engineer | Is our cloud well built, safe and affordable? | Networks, permissions, accounts, cost |

**SRE** means site reliability engineer. The idea comes from Google: treat operations as a software problem, and use a measured target to decide between new features and stability.

These roles overlap a lot. In a company of 30 people, one person does all four.

What do adverts ask for? One job board counted 6,645 open DevOps adverts worldwide in November 2026. Share of adverts that name each skill:

| Skill | Share | Section |
| --- | --- | --- |
| CI/CD | 69% | 04 |
| Kubernetes | 59% | 05 |
| Python | 58% | Python track |
| AWS | 53% | 07 |
| Terraform | 51% | 06 |
| Docker | 39% | 03 |
| Observability | 36% | 08 |
| Linux | 35% | 01 |

It's one site's own count, and a named skill isn't always a required one. Azure stood at 39%. Markets differ too: among contract adverts in the UK in late 2026, Azure came before AWS. So take your ten favourite adverts and count for yourself. That half hour steers your plan better than any table.

> [!NOTE]
> Linux stands low in that list and high in interviews. Many adverts don't name it because they take it for granted.

## The interviews

There's no standard process. Few companies publish theirs, so most of this table comes from coaching sites and single reports by candidates. Treat it as a pattern and ask the recruiter about your case.

| Round | What they check | A senior answer |
| --- | --- | --- |
| Screen, 30 min | Your story, basic words | Short, correct, honest about what is new |
| Coding or scripting, 45 to 60 min | Parse a log, call an API, clean up | Works first, then errors, limits, a second run |
| Troubleshooting, 45 min | A broken server or cluster | Says what they expect before each command |
| Linux and networking, 45 min | How things work one level deeper | A mechanism, and how to see it live |
| Infrastructure design, 45 to 60 min | The whole system on a board | Failure, cost and operations without being asked |
| Take-home, some companies | Work you can explain | A small thing that runs, with an honest list of gaps |
| Behavioural, 45 min | Incidents, conflict, judgement | True events with your own actions |

Some concrete examples, one person each and not verified:

- A production engineer candidate at Meta (February 2026) had coding, Linux troubleshooting, production debugging and system design.
- A Google SRE candidate was asked to turn a small file-parsing script into production code, to work through an outage after a deployment, and to say what happens when you type a URL.
- A platform engineer candidate at Zendesk (July 2026) worked on a live cluster in a browser lab, then talked about access to Kubernetes, a database failover, Terraform and Argo CD.

Official information is rare. Amazon's preparation page for senior developers (SDE III) says that each interviewer in the loop brings two or three behavioural questions, so don't leave those for the last evening.

Ask the recruiter four things:

- Is there a live terminal, and what is installed on it?
- Which language may I use for scripting?
- Are documentation and AI assistants allowed? Companies differ, so never guess.
- Is the design round about AWS, another cloud, or no particular one?

> [!SENIOR]
> Seniority shows in what comes after the correct answer. Add who notices when it breaks, what it costs, and how you'd undo it. Three sentences are enough.

## Which sections for which job

The track has 14 sections and 73 topics. At 200 words a minute, that's about 30 hours of reading. Nobody needs all of it before a first interview.

| Section | What you learn | Hours |
| --- | --- | --- |
| 00 Start Here | This page, one change from start to end, the words | 1 |
| 01 Linux and the Shell | Processes, files, memory, scripts | 1.5 |
| 02 Networking | DNS, TCP, TLS, subnets, proxies | 1.5 |
| 03 Containers | What they are, images, registries | 1.5 |
| 04 CI/CD | Git, pipelines, releases, GitOps, security | 3 |
| 05 Kubernetes | How it works, running it, debugging it | 4.5 |
| 06 Infrastructure as Code | Terraform, state, modules, other tools | 2 |
| 07 AWS | Permissions, networks, compute, data, cost | 4 |
| 08 Observability | Logs, metrics, traces, objectives, alerts | 2 |
| 09 Reliability | Failure, recovery, incidents, load tests | 1.5 |
| 10 Platform Work | Secrets, internal platforms | 1 |
| 11 Infrastructure Design | A method and five cases | 3 |
| 12 Problem Solving | Broken things, calculations, scripts | 2 |
| 13 Senior and Behavioural | Judgement, people, revision | 1 |

Reading is less than half of the work. Count another half hour for each topic, for commands and for answers spoken aloud.

| The job says | Read first | Then |
| --- | --- | --- |
| DevOps engineer | 04, 05, 06 | 01, 07, 12 |
| SRE | 01, 08, 09 | 02, 05, 12 |
| Platform engineer | 05, 10, 04 | 06, 11 |
| Cloud engineer | 07, 06, 02 | 11, 09 |
| Backend engineer "with DevOps" | 03, 04, 08 | 07, Debugging Kubernetes |
| Google Cloud or Azure | As above | Accounts and Other Clouds, for the names |

Some sections stand on others. If a topic feels too hard, go one box up:

```mermaid
flowchart TD
  A["01 Linux, 02 Networking"] --> B["03 Containers"]
  B --> C["04 CI/CD"]
  B --> D["05 Kubernetes"]
  A --> E["07 AWS"]
  E --> F["06 Terraform"]
  C --> G["08 and 09: see it, survive it"]
  D --> G
  F --> H["11 Design, 12 Problems"]
  G --> H
```

### How to read a topic

Read the Overview and the mechanism slowly, once. Type at least one command and predict its output first. Two days later, answer the questions aloud in **Practice mode**, which hides the answers. Before the interview, read only the traps and the recap.

## Study plans

| Plan | For whom | Time |
| --- | --- | --- |
| 12 weeks | You want the whole field, next to a full job | 1 hour on weekdays, 2 at the weekend |
| 6 weeks | Experienced developer, new to this work | 1 hour on weekdays, 3 at the weekend |
| 2 weeks | You've done some of it, the interview is booked | 2 hours a day |
| 1 week | The interview is next week | 3 hours a day |

A topic takes about 25 minutes to read. So an hour gives you one topic, a few of its questions, and some typing.

### Six weeks

You build one tiny service, and it gets a better home each week. Ours tells visitors when a swimming pool closes. Yours can be anything that answers one request.

**Week 1: one machine**

| Day | Topic |
| --- | --- |
| 1 | DevOps for App and Backend Engineers |
| 2 | Processes, Signals and systemd |
| 3 | Files, Permissions and Disks |
| 4 | CPU, Memory and Load |
| 5 | From URL to Response |
| Weekend | Addresses, Subnets and Routing. Load Balancers, Proxies and CDNs |

*Build (free):* a small Linux virtual machine on your laptop. Run the service with systemd, with Nginx in front. Then break it in three ways: stop the service, fill a small disk, enter a wrong port. Write down what each looks like from outside.

**Week 2: a change reaches production**

| Day | Topic |
| --- | --- |
| 1 | What a Container Is |
| 2 | Images and Dockerfiles |
| 3 | How a Pipeline Works |
| 4 | GitHub Actions in Depth |
| 5 | Deployment Strategies and Rollback |
| Weekend | DNS and Certificates in Operation. Securing the Pipeline |

*Build (free):* a public repository. On each push, a pipeline tests the service, builds an image and publishes it. GitHub charges nothing for standard runners in public repositories, and nothing for public images (checked in late 2026).

**Week 3: Kubernetes**

| Day | Topic |
| --- | --- |
| 1 | How Kubernetes Works |
| 2 | Pods and Their Lifecycle |
| 3 | Deployments, StatefulSets and Jobs |
| 4 | Services, DNS and Traffic |
| 5 | Requests, Limits and Scheduling |
| Weekend | Configuration, Secrets and Storage. Debugging Kubernetes |

*Build (free):* a cluster on your laptop with kind, which runs Kubernetes nodes as containers. Deploy your image, release a broken version on purpose, and go back.

**Week 4: the cloud, as code**

| Day | Topic |
| --- | --- |
| 1 | Cloud Basics |
| 2 | IAM |
| 3 | VPC |
| 4 | How Terraform Thinks |
| 5 | State and Teamwork |
| Weekend | Compute Choices. Terraform in a Pipeline |

*Build (about 20 cents for an evening of three hours):* do the budget and the clean-up from "Before you create anything in the cloud" first. Then a network, one small server and a load balancer with Terraform. Create it, use it, destroy it, all in one evening.

**Week 5: see it, survive it**

| Day | Topic |
| --- | --- |
| 1 | Logs, Metrics and Traces |
| 2 | Prometheus and PromQL |
| 3 | SLOs and Error Budgets |
| 4 | How Systems Fail |
| 5 | Incidents and Postmortems |
| Weekend | Alerts, Dashboards and On-Call. Databases and Caches on AWS |

*Build (free):* Prometheus on your laptop reads numbers from your service. Write one alert for users, not for CPU. Make the service slow, wait for the alert, and write half a page about the "incident".

**Week 6: the interview**

| Day | Topic |
| --- | --- |
| 1 | The Infrastructure Design Framework |
| 2 | Design a Highly Available Web Platform |
| 3 | The Broken Server |
| 4 | The Broken Cluster |
| 5 | Cost |
| Weekend | Senior DevOps Questions. Behavioural Questions with STAR. Rapid-Fire Revision |

*Practise:* one design round and one troubleshooting round with another person. Finish the README of your project: what it does, what you broke, what it cost, what is missing.

> [!TIP]
> When you fall behind, drop topics and keep the build. "I broke it, and here is what I saw" carries an interview further than three more pages read.

### Twelve weeks

All 73 topics, six a week on average, in the order of the track. The builds are the ones above, with two weeks for each.

| Weeks | Sections | Build |
| --- | --- | --- |
| 1 and 2 | 00, 01, 02 | One machine |
| 3 and 4 | 03, 04 | The pipeline |
| 5 and 6 | 05 | The cluster |
| 7 and 8 | 06, 07 | The cloud, as code |
| 9 and 10 | 08, 09, 10 | Alert and incident |
| 11 and 12 | 11, 12, 13 | Mock rounds, README |

Weeks 7 and 8 are the fullest, with 15 topics. Read Cloud Basics, IAM and VPC before the Terraform pages, because their examples create things in AWS. If you don't aim at AWS, leave Queues, Events and Workflows and API Gateway, CloudFront and the Edge for later.

### Two weeks

Two topics a day in Practice mode: answer first, then read only what you missed.

| Day | Focus | Topics |
| --- | --- | --- |
| 1 | Find the gaps | Rapid-Fire Revision, all of it. List what you missed |
| 2 | Linux | Processes, Signals and systemd. CPU, Memory and Load |
| 3 | Network | From URL to Response. Load Balancers, Proxies and CDNs |
| 4 | Containers | What a Container Is. Images and Dockerfiles |
| 5 | Kubernetes | How Kubernetes Works. Pods and Their Lifecycle |
| 6 | Kubernetes | Deployments, StatefulSets and Jobs. Services, DNS and Traffic |
| 7 | Hands on | Debugging Kubernetes. The Broken Server |
| 8 | Delivery | GitHub Actions in Depth. Deployment Strategies and Rollback |
| 9 | Terraform | How Terraform Thinks. State and Teamwork |
| 10 | AWS | IAM. VPC |
| 11 | Seeing | Prometheus and PromQL. SLOs and Error Budgets |
| 12 | Failing | How Systems Fail. Incidents and Postmortems |
| 13 | Design | The Infrastructure Design Framework. One case on paper |
| 14 | People | Behavioural Questions with STAR. The list from day 1 |

Swap by advert. SRE: replace day 9 with Capacity and Load Testing and Alerts, Dashboards and On-Call. Platform engineer: replace day 11 with Platform Engineering and Team Health and GitOps with Argo CD.

### One week

| Day | First half | Second half |
| --- | --- | --- |
| 1 | Rapid-Fire Revision, aloud | The advert: mark five subjects, open their topics |
| 2 | The two weakest subjects | Their questions, aloud |
| 3 | The Broken Server, with a clock | Debugging Kubernetes |
| 4 | The Infrastructure Design Framework | One case on paper, 45 minutes |
| 5 | Scripting and Take-Home Projects: two tasks | Find the Bug |
| 6 | Four true stories from your work, with numbers | Senior DevOps Questions |
| 7 | Recaps of your five subjects | Stop early |

> [!WARNING]
> Don't start a new tool in this week. Interviewers go deep where you claim experience, and two honest years with Compose are safer ground than three days with a service mesh.

## Before you create anything in the cloud

The Cloud Basics topic shows how to make a new account safe. Two things belong in place before your first `terraform apply`.

### First the alarm

This is a budget in Terraform. Keep it in a folder of its own, so that destroying a project doesn't destroy its alarm.

```hcl
resource "aws_budgets_budget" "month" {
  name         = "learning"
  budget_type  = "COST"
  limit_amount = "5"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_types {
    include_credit = false # count what I use, even while credit pays
  }

  dynamic "notification" {
    for_each = [20, 100, 400] # percent: at 1, 5 and 20 dollars
    content {
      notification_type          = "ACTUAL"
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      subscriber_email_addresses = ["you@example.com"]
    }
  }
}
```

It writes to you at one, five and twenty dollars. You need more than one step, because each mail comes only once a month: a few normal evenings use up the first one. The numbers behind it are hours old, so a mail can arrive a day late.

The line about credit matters for new accounts. By default a budget subtracts credits, so your first 100 dollars could disappear while the budget shows zero.

An alarm stops nothing. What stops the spending depends on your plan:

- **Free plan:** you're never charged. After six months, or when the credit is used, AWS closes the account.
- **Paid plan:** AWS charges you for whatever runs once the credit is gone. Since September 2026 you can set a **spend limit** for a project in AWS Settings, from 20 dollars a month. When it's reached, AWS stops everything in the project. If you then do nothing for 90 days, it deletes the data.

### Then the way out

Build the exit before the entrance. Give everything one tag, in one place:

```hcl
provider "aws" {
  region = "us-east-1"
  default_tags {
    tags = { project = "pool-lab" }
  }
}
```

`terraform destroy` removes what Terraform made. It doesn't know what you added by hand, so give those things the same tag yourself. Then ask AWS what still carries it:

```python
import sys

import boto3

tagging = boto3.client("resourcegroupstaggingapi", region_name="us-east-1")
pages = tagging.get_paginator("get_resources").paginate(
    TagFilters=[{"Key": "project", "Values": [sys.argv[1]]}])
left = [r["ResourceARN"] for page in pages for r in page["ResourceTagMappingList"]]
print("\n".join(left) or "nothing left with this tag")
sys.exit(bool(left))
```

This run comes after a destroy, against a local stand-in for AWS. Somebody had also added a disk by hand and tagged it:

```text
$ terraform destroy
Destroy complete! Resources: 4 destroyed.
$ python left.py pool-lab
arn:aws:ec2:us-east-1:123456789012:instance/i-f5dfe5ea230276038
arn:aws:ec2:us-east-1:123456789012:volume/vol-109b350706898a175
```

The first line is the server that was just terminated. Such entries can stay visible for a while and cost nothing. The second is the forgotten disk, and it would be on every bill from now on. The script can't see things without a tag or in other Regions, so look at the bill by service two days later as well.

### What an evening costs

One small server (`t4g.small`), its disk of 8 GB, a load balancer and three public addresses, for three hours, at prices for Virginia in December 2026:

```text
one evening: $0.17
forgotten for a month: $40.28
```

That server has an Arm processor, so build your image for Arm too, or it won't start there.

What costs you here is time. These are the things that hurt when they stay:

| Left running | A month, roughly | Cheaper for practice |
| --- | --- | --- |
| Managed Kubernetes (EKS), without nodes | $73 | kind on your laptop |
| NAT gateway (lets private servers call out) | $33 | A public subnet, for a lab only |
| Load balancer | $16 and more | Destroy it each evening |
| Public IPv4 address | $3.65 | The same |

## One formula for any answer

Four steps, for almost any technical question in this field:

1. **What.** One or two plain sentences that answer it.
2. **How.** The mechanism: who does what, in which order.
3. **What breaks.** The typical failure, and what users see then.
4. **How I'd notice, and how I'd get back.** A signal and an undo.

Then stop. Step 4 is the one people forget, and it's what makes you sound like someone who has been on call.

An example: *"What is a readiness probe?"*

- **What:** "A check that Kubernetes repeats, to decide if a pod may get traffic."
- **How:** "The kubelet on the node calls the pod, for example an HTTP path. If it fails a few times in a row, the pod is taken out of the Service's list. It isn't restarted."
- **What breaks:** "If the check asks the shared database, one slow database takes every pod out at once, and users get errors from a service that could still show half its pages."
- **Notice and back:** "I'd alert on the error rate at the entrance and look at ready pods per service. Then I'd change the check back to testing only the process itself."

For a broken system, use another order: **who is affected, since when, what changed, stop the damage, then the cause.** The Incidents and Postmortems topic trains it.

| Question | Weak | Senior |
| --- | --- | --- |
| Why Kubernetes? | "It's the standard" | "For three services I wouldn't. For forty, because..." |
| How do you deploy? | "Jenkins" | "Build once, 5% first, back in a minute" |
| Is it highly available? | "It's in three zones" | "We cut one off in March. This broke" |
| The server is slow | "Restart it" | "Is it CPU, memory, disk or waiting? I'd look at..." |

## Pitfalls and interview traps

> [!TRAP]
> **Collecting tools.** Ten logos on a CV invite ten deep questions. Choose one tool for each job, learn how it fails, and say "I know what the others do, and I've used this one".

> [!TRAP]
> **Only reading about broken systems.** Troubleshooting is a skill of the hands. Break your own service every week, in a way that you haven't tried, and note what you typed first.

> [!TRAP]
> **Turning practice into production.** "I run Kubernetes" becomes painful at "how did your last upgrade go?". Say "in my own lab" in the first sentence. What you broke there is still real knowledge.

> [!TRAP]
> **Jumping over Linux and networking.** They feel old, and Kubernetes feels new. But many cluster questions end in a process, a port, a DNS answer or a full disk.

## Interview questions

These open and close interviews. The technical ones are in the other topics.

### Q1. What does a DevOps engineer do?

I make the way from a finished change to a happy user short, safe and repeatable. That means pipelines, the infrastructure as code, and the signals that tell us if it works.

I also try to remove myself from the way. If a team needs me for each deploy, I've built a queue. The better result is a path that they use alone, with the checks built in.

It isn't "the person who does operations for the developers". The word started as the opposite of that: the people who build a service also feel how it runs. So part of the job is technical, and part is changing who knows what.

### Q2. What is the difference between DevOps, SRE and platform engineering?

They answer different questions. DevOps is a way of working: build and run belong together, small changes, automation, shared responsibility. SRE is one concrete way to do it, with numbers: an objective for reliability, an error budget that decides between features and stability, and a limit on manual work. Platform engineering turns the shared parts into an internal product, so that each team doesn't build its own pipeline and cluster.

In practice they overlap. A small company has one person for all of it. With fifty teams, a platform makes sense, because fifty different pipelines are expensive.

Then I ask how they use the words. In one company, an SRE writes software all day. In another, it's a new title for the on-call team.

### Q3. Tell me about yourself. (You come from mobile or backend.)

Two minutes: now, before, next. A sample to adapt, with only what is true for you:

"I'm a senior engineer. For years I've shipped apps and the APIs behind them, so staged releases, crash rates and old clients in the field are daily work for me. Over time I became the person who fixed the pipeline and looked at the server when something was slow. I liked it, so I went deeper.

In the last months I built a small service from start to end in my own lab: pipeline, cluster, Terraform. I broke it on purpose each week and wrote down what I saw. Now I'm looking for a role where that is the main work."

Then I stop. They'll choose the part they want to hear more about.

### Q4. Do you have production experience with Kubernetes? (You only have a lab.)

"No, not in production. I've run it in my own lab for four months. I can tell you what I've seen there: a rollout that got stuck because the new image missed a file, a pod killed for memory, a service without endpoints because of a wrong label.

What I haven't done is upgrade a cluster with real users on it. I know the order: removed APIs first, then the control plane, then the nodes, and I know that disruption budgets can block a drain. I'd want to do my first one together with somebody."

The clear "no" costs less than people fear. It makes the rest believable. An invented yes usually ends at the second follow-up question, and then they doubt everything else too.

### Q5. How much programming does this work need?

More than many people think. I read code to find out why a service is slow or doesn't stop cleanly. I write scripts and small tools: clean-ups, checks, a program that calls the cloud's API. For SRE and platform roles, it's normal software with tests and reviews.

Bash is enough while I mostly start other programs. As soon as there is data, retries or more than about fifty lines, I take Python or Go.

And configuration is code too. A Terraform module has an interface, versions and users who are unhappy when it changes. The habits from application work, such as small changes, tests and clear names, transfer directly.

### Q6. Which tools do you know best?

I name two or three and say what I've learned about their bad sides. "Terraform and GitHub Actions. With Terraform I've learned to read the plan for replacements, since a renamed block without a `moved` entry means destroy and create. With Actions, I check what a skipped job does to required checks."

Then I add how I choose: "I start from the need. For three services I'd take a managed container service and not a cluster."

If their stack is different, I translate. "You use GitLab. The ideas are the same: jobs, artifacts, runners. I'd have to look up when a job is created and how rules work, and I'd expect that to take days, not months."

A long list impresses nobody, because each name is an open door for the next question.

### Q7. You're in a troubleshooting round and you're stuck. What do you do?

I say it, and I go back to what I know for sure. "Let me sum up. The process runs, the port is open, and requests hang. So it's not the start and not the firewall. It's somewhere between accept and answer."

Then I split what remains in half with one test. For example: does it also hang when I call it on the machine itself? Does another path work?

I say what I expect before I press Enter. If the result is different, that's the most useful moment of the round.

If I don't remember an option, I use `--help` or ask. Nobody fails for that. What fails is typing ten commands in silence, or restarting the thing and losing the evidence.

### Q8. They ask about something you've never used. What do you say?

"I haven't used Istio. I know what a service mesh is for: encryption between services, retries and traffic splitting, without changes in the code. The price is a proxy or agent in the path of each call, and one more thing to upgrade. I'd first ask which of those three things we need, since you can get some of them with less."

That's honest at once, shows the concept, and names the cost. The last part tells them how I'd decide.

I don't bluff with vocabulary. In this field it's easy to check, because the next question is "and what did you see when it failed?"

### Q9. What is wrong with this practice project?

```text
README: "Production-grade platform for my to-do app"
- EKS, 3 nodes, Istio, Argo CD, Vault
- 2 NAT gateways, 1 load balancer
- terraform.tfstate in the repository
- "Runs since May"
```

The technology isn't the problem. The reasons are missing. One to-do app doesn't need a mesh and a secret store, and an interviewer will ask about each of them.

The state file is a real mistake. It can contain passwords, and it shows that nobody else could work on this.

"Runs since May" means a bill. The two NAT gateways and the control plane alone are about 139 dollars a month at the prices of December 2026, before a single node. For a lab, I'd create it, test it and destroy it on the same evening.

I'd shrink it: one service, a pipeline, a local cluster, a small Terraform part. Then a section "What I broke and what I saw". That's the part people want to talk about.

### Q10. Is DevOps a culture or a job?

Both, and I don't argue about it. The idea is a culture: the team that builds a service also cares how it runs, and problems are nobody's private fault. You can't hire that.

But somebody has to build the pipeline, the network and the alerts, and that's a job.

It goes wrong when the job replaces the culture. A company renames its operations team to DevOps, developers still hand over a finished package on Friday, and nothing is different except the title.

So I ask in the interview: "Who gets the page when a service fails at night, and who may deploy?" If the answers are two different teams that rarely talk, I know what the first year will be about.

### Q11. You join a team that has an incident every week. What do you do in your first three months?

In the first weeks I mostly listen and read. I go on call with somebody, read the last twenty incident notes, and sort them by cause and by how they were noticed. Often a few causes make most of the noise, for example bad deploys that take an hour to undo.

Then I fix one thing that everybody feels. A one-click rollback or deleting thirty useless alerts brings more trust than a plan with fifty points.

In the second month I'd measure: how many users were hurt, how long until we noticed, how long until it was over. With that I can say which work pays off, and show the product manager what incidents cost.

By month three I want a small agreed list with owners, and a target for reliability that decides what comes first. What I don't do is announce a migration in week two. I wouldn't yet know why things are as they are.

### Q12. A start-up with six developers asks if it needs a DevOps engineer. What do you advise?

Probably not yet. Six people with one product need few moving parts more than they need a specialist. I'd suggest a managed container platform, a managed database, one pipeline, and infrastructure as code from the start, because that's cheap now and expensive later. Two of the six should know it well, so that holidays are possible.

I'd look for signals that this has changed. Developers lose a day a week to infrastructure. A customer asks for security evidence. The cloud bill grows faster than the business. Nobody dares to touch the network.

If they hire then, I'd look for someone who removes work and teaches, not for someone who builds a cluster because it's interesting. And the developers stay on call for their own code. Otherwise the new person becomes the bottleneck with a pager.

### Q13. Do you have questions for us?

Yes, always two or three whose answers could change my decision:

- "What was your last bad incident, and what's different since then?"
- "How long does a one-line fix take from merge to users?"
- "How often does on-call wake somebody, and what happens the day after?"
- "What do developers complain about when they talk about your team?"

The first one tells me most. If they answer openly, with causes and changes, people can speak there. If the answer is a name, or "we don't have incidents", I ask once more in another way.

The second shows the real state of delivery. The third shows whether they look after people.

## Problem solving

### Problem 1: Lift a flat answer

"What is a load balancer?" A candidate says: "It distributes traffic so that the servers don't get overloaded. We used an ALB." Improve it with the four steps, in under a minute.

#### Solution

- **What:** "It's one address in front of several servers. Each request goes to one that is healthy."
- **How:** "It checks each server again and again, for example every 10 seconds. For HTTP it can choose for each request, by path or by who has the fewest open ones. Layer 4 balancers choose once for a whole connection."
- **What breaks:** "A server that fails quickly looks free, so it attracts more traffic. That's why the health check matters. And during a deploy, a server must first be taken out, then stopped, or users see 502."
- **Notice and back:** "I'd watch errors at the balancer and not only at the servers, because it can produce its own. If a new version causes them, I shift the traffic back to the old group."

The first answer wasn't wrong. It just gave the interviewer nothing to write down.

### Problem 2: A plan for one advert

You have three weeks and one hour a day, plus three hours each weekend. You know Docker and have a small API on one server. The advert: "Site reliability engineer. Kubernetes on Google Cloud, Prometheus, Go or Python, on-call rotation." What do you read, and what do you leave out?

#### Solution

That's about 24 hours. With an hour for each topic, there's room for roughly 18 topics and one build.

1. **Week 1, the base:** Processes, Signals and systemd. CPU, Memory and Load. From URL to Response. How Kubernetes Works. Pods and Their Lifecycle. Debugging Kubernetes at the weekend.
2. **Week 2, the core of the role:** Prometheus and PromQL. SLOs and Error Budgets. Alerts, Dashboards and On-Call. How Systems Fail. Incidents and Postmortems. Capacity and Load Testing.
3. **Week 3, the interview:** Requests, Limits and Scheduling. Deployment Strategies and Rollback. The Broken Server. The Broken Cluster. The Infrastructure Design Framework. Behavioural Questions with STAR.

**The build:** the service on a local cluster, with one alert that follows from an objective, and one invented incident with a written review. That's the job in small.

**Left out:** AWS details and Terraform. They use Google Cloud, so read only the part about it in Accounts and Other Clouds, and say openly that your cloud experience is from elsewhere. Go is optional as long as "or Python" stands in the advert.

## Recap

- Read the duties in the advert, not the title. They decide which sections come first.
- The rounds are usually scripting, troubleshooting, Linux and networking, design and people. Ask the recruiter for the real list.
- The track is about 30 hours of reading. Leave topics out on purpose.
- Build one tiny service and give it a better home each week. Break it each time.
- Before anything in the cloud: a budget with several alarms that ignores credit, one tag for everything, and a tested way to delete it.
- An evening of practice costs cents. The same things forgotten for a month cost forty dollars.
- Answer in four steps: what, how, what breaks, how you'd notice and get back. Then stop.
- Say plainly what was a lab and what was production.
