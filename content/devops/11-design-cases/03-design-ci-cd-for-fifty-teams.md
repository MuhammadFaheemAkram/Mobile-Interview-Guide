---
title: Design CI/CD for Fifty Teams
summary: "One delivery system for 300 engineers and 220 repositories: a shared pipeline treated as an API, rules that no team can skip, proof of origin at the cluster door, runner numbers, and a way to move everybody without an order from above."
level: senior
tags: [system-design, ci-cd, platform-engineering, supply-chain, gitops]
checked: 2026-12-27
---

## Overview

> "We have fifty teams, and each has its own way to build and deploy. Design one CI/CD system for all of them."

The company in this case has a first version already: one shared workflow that 180 repositories call. At 11:05 somebody on the platform team adds a line, so that every image gets signed.

```diff
   image:
     permissions:
       contents: read
       packages: write
+      id-token: write
```

The test repository is green, and the change is merged. Then every pipeline in the company stops, with a message like this:

```text
Error calling workflow 'example/pipelines/.github/workflows/service.yml@main'.
The nested job 'image' is requesting 'id-token: write', but is only allowed
'id-token: none'.
```

A shared workflow can't have more rights than its caller gives it, and 180 callers never gave this one. No job starts, not even a test. A team with an urgent fix for production now waits for a team that it has never talked to.

The line was right. What was missing is the design around it: a version, a test with the callers' real rights, and a rollout in small groups. **For fifty teams, the pipeline is a product with an interface, and its bad days hit everybody at once.**

Interviewers use this case to see if you think about people as well as YAML. Expect "how do you change it without breaking them?", "how do you stop a team from skipping the checks?" and "why would anybody move to your system?"

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| What do the teams ship? | 140 services, 40 websites, 10 mobile apps, 30 libraries | Three or four paths, not one |
| Where does it run? | Kubernetes on AWS, one cluster per environment | One way to deploy for services |
| Which tools exist? | GitHub, some Jenkins | We stay on GitHub, and Jenkins gets an end date |
| What hurts most today? | Slow builds, and nobody knows what is live | These come first, not our favourite tool |
| Which rules come from outside? | Auditors: who changed what, and a second pair of eyes | Records that make themselves |
| How big is the platform team? | Five people | They can't be on call for each team's build |

**What it does:** test, build once, sign, deploy in steps, go back, and show what is live where.

**How well:** from push to result in under 10 minutes for 95% of the runs. From merge to production in under an hour without a person waiting. A problem in the shared part reaches at most 10% of the repositories before we notice. If GitHub is down, running services aren't affected, and an urgent fix is still possible.

**Out of scope:** what the tests contain, and how teams plan their work.

> [!TIP]
> Ask what hurts before you design. If you answer "one CI system for all" with a tool name, you've skipped the reason why teams will or won't move.

## Step 2: Numbers

```python
DAYS = 21                           # working days a month
jobs = (300 * 3 + 350) * 6          # 3 pushes per engineer, 350 merges, 6 jobs
linux = jobs * 4                    # billed minutes a day
mac = 10 * 12 * 25                  # 10 apps, 12 runs, 25 minutes

print(f"{jobs:,} jobs and {linux:,} Linux minutes a day")
print(f"Linux ${linux * DAYS * 0.006:,.0f}, macOS ${mac * DAYS * 0.062:,.0f} a month")
for name, minutes in [("Linux", linux), ("macOS", mac)]:
    mean = minutes * 0.15 / 60      # 15% of the day falls into the busiest hour
    print(f"{name}: {mean:.0f} at once in the busy hour, {mean * 2.5:.0f} in a burst")
```

```text
7,500 jobs and 30,000 Linux minutes a day
Linux $3,780, macOS $3,906 a month
Linux: 75 at once in the busy hour, 188 in a burst
macOS: 8 at once in the busy hour, 19 in a burst
```

The prices are GitHub's for December 2026. Each line decides something:

- **188 jobs in a burst.** GitHub's Team plan runs 60 jobs at the same time, Enterprise 500. *On the Team plan, everybody would wait in the busy hour. So Enterprise. We need it anyway: for private repositories, GitHub's signed build statements and the merge queue exist only there.*
- **Ten mobile apps cost as much as everything else.** *The first saving is there: run the iOS build only when the app's code changed.*
- **19 macOS jobs in a burst.** The limits are 5 and 50. *Same decision again.*
- **Money isn't the problem.** $7,700 a month is $26 per engineer. *Half an hour saved for each of them pays for the machines. So we optimise waiting time, not minutes.*

About 300 merges a day end in a deployment, first to staging and then to production. That's 600 changes a day to the wanted state. Keep that number for the deploy repository.

## Step 3: The drawing

```mermaid
flowchart TD
  R["Team repo: code, 20 lines of CI"] -->|calls v3.7.2| P["Shared pipeline"]
  P --> T["Test job: no rights"]
  T --> B["Image job: build once, sign"]
  B --> REG["Registry"]
  B -->|new digest| D["Deploy repo"]
  D --> A["Argo CD in the cluster"]
  A --> G{"Built by our pipeline?"}
  G -->|yes| C["Canary, then all"]
  G -->|no| X["Refused"]
```

### What a team writes

This is the whole pipeline of a normal service:

```yaml
name: ci
on:
  pull_request:
  merge_group:
  push:
    branches: [main]
permissions: { contents: read }
jobs:
  service:
    uses: example/pipelines/.github/workflows/service.yml@v3.7.2
    permissions:
      contents: read
      packages: write
      id-token: write
      attestations: write
    with:
      name: refunds
```

The team also has `ci/test.sh`, a Dockerfile, and a folder in the deploy repository. The script is theirs. They can run it on a laptop, and the platform team never needs to know which test tool is inside.

### What the shared part does

```yaml
  image:
    if: github.ref == 'refs/heads/main'
    needs: test
    runs-on: ubuntu-26.04
    timeout-minutes: 15
    env:
      IMAGE: ghcr.io/example/${{ inputs.name }}
    steps:
      # checkout and registry login come first
      - id: push
        uses: docker/build-push-action@v7
        with:
          context: .
          push: true
          tags: ${{ env.IMAGE }}:${{ github.sha }}
      - uses: actions/attest@v4
        with:
          subject-name: ${{ env.IMAGE }}
          subject-digest: ${{ steps.push.outputs.digest }}
          push-to-registry: true
```

The test job runs code from the team and from hundreds of packages, so it gets no rights beyond reading the code. The image job has rights, and runs only on `main`. The last step writes a signed statement: this digest was built from this commit, by this workflow. The versions are readable tags here. In the real repository they're locked to commits.

`ghcr.io` belongs to GitHub. So the clusters pull from a copy in our own AWS registry. Otherwise an outage at GitHub would also take the images away. Copy the signed statement together with the image, or the check at the cluster door still depends on GitHub.

### Who deploys

CI doesn't deploy. It writes the new digest into the deploy repository, and **Argo CD** in each cluster reads it from there. I choose this for fifty teams for three reasons.

- CI holds no key to any cluster. With 220 repositories that is the largest reduction of risk in the whole design.
- "What is live?" becomes a file with a history. The auditors get their record without extra work.
- A rollback is the same for everybody: put the old digest back.

The price is a second repository and more words to learn. For five services I'd let the pipeline deploy directly.

## Step 4: Break it

| What breaks | Who is hit | What limits it |
| --- | --- | --- |
| A new version of the shared pipeline | Those who already took it | Fixed versions, groups, old version stays |
| GitHub is down | Nobody's users. No deploys | Emergency path, practised |
| Our AWS registry is down | New pods can't start | Spare pods already running, no deploys |
| An action we use is hijacked | Every job that runs it | Locked commits, test job without rights |
| Runners are full | Everybody waits | Alert on waiting time, not on CPU |
| Argo CD is down | No deploys, running pods continue | Restart, no hurry |
| A bad service version | That team's users | Canary with automatic return |

The first line happens every month. The others are rarer. So the first deep dive is clear.

## Step 5: Deep dives

### Change the pipeline without stopping the company

**Treat it as an API.** The callers depend on four things: inputs, outputs, required rights, and files that must exist, such as `ci/test.sh`. Everything else may change freely.

| Change | Kind |
| --- | --- |
| Faster cache, newer scanner, same rules | Patch or minor |
| New optional input | Minor |
| New **right**, new required input, input removed | Major |
| A scanner that now fails the build | Major in practice |

People forget the right, because it isn't an input. A small script compares the old and the new file on each pull request:

```python
import sys
import yaml

RANK = {"none": 0, "read": 1, "write": 2}

def contract(path):
    doc = yaml.safe_load(open(path))
    call = doc.get("on", doc.get(True))["workflow_call"]   # YAML reads "on" as true
    rights = {}
    for job in doc["jobs"].values():
        for name, level in (job.get("permissions") or {}).items():
            rights[name] = max(rights.get(name, "none"), level, key=RANK.get)
    return call.get("inputs") or {}, rights

(old_in, old_rights), (new_in, new_rights) = map(contract, sys.argv[1:3])
breaks = []
for name, level in new_rights.items():
    if RANK[level] > RANK[old_rights.get(name, "none")]:
        breaks.append(f"callers must now grant {name}: {level}")
for name, spec in new_in.items():
    if spec.get("required") and not old_in.get(name, {}).get("required"):
        breaks.append(f"input {name} is now required")
breaks += [f"input {name} is gone" for name in old_in.keys() - new_in.keys()]

print("\n".join(breaks) or "compatible")
sys.exit(bool(breaks))
```

It reads only rights that are written at each job, as ours are. The finished version stores GitHub's signed statement as well, so it needs two new rights. The script says so before the merge:

```text
callers must now grant id-token: write
callers must now grant attestations: write
```

**Fixed versions, moved by a bot.** Callers name an exact version, such as `v3.7.2`. A bot opens a pull request in each repository when there's a new one, and merges it by itself if the checks are green. It does this in groups: the platform team's own test services first, then 20 repositories, then the rest a day later.

Each of these merges also builds and deploys the service again. So the groups protect production too, not only the builds.

Why not let everybody point to `@v3` and move that tag? It's comfortable, and a security fix reaches everyone in a minute. So does a mistake. With exact versions, a mistake reaches one group, and going back is one revert in that group. For urgent fixes, the bot may skip the waiting time.

**Know who is where.** One line of shell over all repositories answers the question that comes first in each incident:

```bash
grep -rhoE 'pipelines/\.github/workflows/service\.yml@[A-Za-z0-9._-]+' \
  --include='*.yml' --include='*.yaml' . |
  sed 's/.*@//' | sort | uniq -c | sort -rn
```

```text
     96 v3.7.1
     51 v3.7.0
     24 v3.2.4
      6 v2.9.0
      3 main
```

The bottom of this list is a to-do list. The three on `main` get your mistakes first, and the six on `v2` would need work if version 2 had a hole today.

### Rules that nobody can skip

A template can be copied and changed. So **a template is help, and never a control**. Controls live in places where the team has no write access. There are three:

1. **At the merge.** An organisation ruleset in GitHub requires one review, and a workflow from the platform repository that must pass: secrets scan, dependency check. It runs in every repository, and path filters in it are ignored, so it can't be avoided with a clever condition.
2. **At the cluster door.** Production accepts only images with a valid statement that says "built by our pipeline, from `main`". An admission policy checks it. By hand, the check is:

```bash
gh attestation verify "oci://ghcr.io/example/refunds@$DIGEST" \
  --owner example --source-ref refs/heads/main \
  --signer-workflow example/pipelines/.github/workflows/service.yml
```

3. **At the cloud door.** The role that changes infrastructure trusts only one repository, one environment and one shared workflow:

```json
"Condition": {
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
    "token.actions.githubusercontent.com:repository_id": "2002",
    "token.actions.githubusercontent.com:environment": "production"
  },
  "StringLike": {
    "token.actions.githubusercontent.com:job_workflow_ref":
      "example/pipelines/.github/workflows/infra.yml@refs/tags/v3.*"
  }
}
```

`job_workflow_ref` names the shared workflow that is really running. So a team can't take the role into a job of its own, even inside its own repository. This moves the trust into the tags of one repository. Protect them: only the platform team may create one, with two people, and nobody may move or delete it.

> [!SENIOR]
> Notice what the checks at the two doors don't care about: how the team built its pipeline. A team may leave the template, and the door still holds. That's what makes freedom possible. If the only control is "please use our template", every exception is a security discussion.

### Runners

Start with GitHub's hosted machines for everything. Each job gets a clean one, and five people don't have to run a machine park.

Then add our own for two reasons only: jobs that must reach a private network, such as a test against an internal system, and very large builds. They run in a separate Kubernetes cluster with GitHub's runner controller. Each job gets a fresh pod, and the number of pods follows the number of waiting jobs.

Three rules for our own runners:

- **One job, then gone.** A machine that lives on carries files and secrets from one team to the next.
- **Groups by trust.** A job with production rights never shares a machine with a pull request.
- **Not in the production cluster.** Pull requests run code that nobody has reviewed yet.

The number to watch is the time from "created" to "started", at the 95th percentile. When it goes over a minute, we're too small. The How a Pipeline Works topic shows how suddenly that number explodes.

### The deploy repository at 600 commits a day

One repository for all teams sounds tidy. In the busy hour it gets about 90 commits. If a job needs 10 seconds to clone, change and push, there's a 22% chance that somebody else pushes in between, and Git refuses the push.

A retry solves it: pull with rebase, push again. Each service has its own folder, so there's never a real conflict. But the second effect remains. Each commit makes Argo CD look at its applications again, and everyone who may write there can change every service.

So I'd make about six, one for each business area. The chance of a collision drops to 4%, and each area's owners approve only their own files. Fifty repositories, one for each team, would be too many: a change to all services would mean fifty pull requests.

**Promotion.** The staging folder is changed by the pipeline directly. For production, a bot opens a pull request that changes one digest. It merges by itself when staging has been healthy for 15 minutes and the service has a canary. Teams that sell something at fixed hours can switch on a manual approval.

And the auditors' "second pair of eyes"? That's the review of the code before `main`. The digest leads back to the commit, the commit to the review. Nobody has to approve twice.

### Move fifty teams

The hardest part isn't technical. Four waves over about nine months:

1. **Two friendly teams, six weeks.** Different languages. We sit with them, and the template changes daily.
2. **All new services.** From now on, "new repository" means a template with everything inside. This stops the problem from growing.
3. **Forty services, by our hands.** We open the pull requests. The most boring services first, since they prove that it's normal.
4. **The rest, with a date.** Jenkins is switched off on a day that's announced six months before.

What brings people is what they get: 8 minutes instead of 30, dashboards for free, no more certificates to renew. What keeps them away is a missing feature, so the list of "why we can't move yet" is the roadmap.

Expect five teams that never fit: the firmware, the data science notebooks, the old monolith. They keep their own pipelines and pass through the same doors.

## Step 6: Wrap-up

### What it costs, and who does it

About $7,700 a month for machines, the GitHub plan on top, and **five people**. The people are the real price, so say it.

Is it worth it? Suppose each of 300 engineers waits 20 minutes a day less. That's 100 hours a day, about 12 full-time people. Count only half of it, because waiting time isn't fully lost. That's six people saved for five hired. It pays, but not by a wide margin, so faster fixes and easier audits must be part of the argument.

### How we know that it works

| Number | Target | Why |
| --- | --- | --- |
| Push to result, 95th percentile | Under 10 min | What developers feel |
| Red runs without a real cause | Under 2% | Trust |
| Merge to production, median | Under 1 hour | The point of it all |
| Repositories on the newest two versions | Over 90% | How fast we can fix a hole |

The last one is the platform team's own health. After the next supply-chain attack, it tells you if a fix takes a day or a month.

**What I gave up.** A shared pipeline is one thing that can hurt everybody, and fixed versions make fixes slower. I accept both, with groups and a bot. I'd change my mind with eight teams: then a good example repository and a chat channel do the job, and a platform team is too expensive.

## Pitfalls and interview traps

> [!TRAP]
> **Everybody calls `@main`.** Each merge in the platform repository is a deploy to 180 repositories in the same second. Exact versions, and groups.

> [!TRAP]
> **Counting a new permission as a small change.** The caller must grant it first. Without that, no job starts, and required checks never report, so nothing can be merged.

> [!TRAP]
> **"All teams use our template, so all are scanned."** Someone will copy it and delete the slow step. Put the rule into a ruleset and at the cluster door.

> [!TRAP]
> **One deploy role for all services.** It's easy, and then a hijacked package in one website can change production everywhere. One role per service, bound to repository, environment and workflow.

> [!TRAP]
> **Starting with the order "all teams must move by June".** Before the path is better than what they have, this only creates copies with your logo on them.

> [!TRAP]
> **No plan for the day when GitHub is down.** If CI is the only way to production, its outage is yours. Test the emergency path before you need it.

## What each level covers

### Mid-level

- **Drawing:** Test, build once, registry, deploy, with the same image in each environment.
- **Drawing:** Shares the common part instead of copying it into each repository.
- **Security:** No long-lived cloud keys in CI.
- **Failure:** A rollback that uses the previous image.

### Senior

- **Requirements:** Asks what hurts today and which rules come from outside.
- **Numbers:** Finds the peak of parallel jobs and compares it with the limits of the plan.
- **Deep dives:** Versions the shared pipeline, names what breaks callers, and rolls out in groups.
- **Security:** Separates jobs by rights and checks the origin of an image before it runs.
- **Failure:** Has a written and tested path for the day without CI.

### Staff

- **Organisation:** Treats it as a product with users who may leave, and says why they'd come.
- **Security:** Puts controls where a team can't change them, so that teams stay free elsewhere.
- **Migration:** Plans waves, an end date for the old system, and exceptions with the same rules.
- **Cost:** Compares five salaries with the time saved, and says for which size it isn't worth it.
- **Measurement:** Knows how many days a fix needs to reach all repositories.

## Interview questions

### Q1. One pipeline for all teams, or does each team build its own?

Something in between: shared building blocks and a few common paths, with rules that hold for everybody.

If each team builds its own, fifty teams solve the same problems, and nobody can answer "which of us use the broken action?" A security fix takes months.

If there's one pipeline without exceptions, the platform team becomes the bottleneck, and teams work around it.

So I'd offer three or four paths: service, website, mobile app, library. A team on a path writes about 20 lines and its own test script. A team with special needs may write its own jobs.

What isn't optional sits outside the template: required checks before a merge, a signed image at the cluster, limited cloud roles. Then I don't have to forbid anything, because leaving the template doesn't mean leaving the rules.

### Q2. How do you change a pipeline that 180 repositories use?

Like a public API. First I define what callers depend on: inputs, outputs, the rights they must grant, and the files we expect. A script compares old and new, and a change to one of these is a major version.

Callers use exact versions. A bot proposes the update in each repository and merges when the checks are green. It goes in groups: our own test services, 20 repositories, a day later the rest. If the first group turns red, the other groups never see it.

The test services must look like real callers, with exactly the documented rights and not with admin rights. Otherwise they stay green when all others fail.

For a security fix, the bot skips the waiting. And for a major version, we open the pull requests with the needed changes ourselves, and the old version keeps working until a published date.

### Q3. How does a pipeline get the right to deploy without stored keys?

For Kubernetes I'd avoid giving it the right at all. CI writes the new image digest into a deploy repository, and an agent in the cluster applies it. CI has no access to the cluster.

For cloud infrastructure, the job gets a signed identity token from the CI system, and AWS exchanges it for credentials that live for an hour or less. The trust policy of the role checks who is asking.

With many teams, the details of that policy matter. I'd check the id of the repository, the environment `production`, and which shared workflow is running, through the claim `job_workflow_ref`. So a copy of the job in another workflow gets nothing.

Each service or stack has its own role. If one repository is taken over, the attacker reaches that service, not all of them.

### Q4. Hosted runners or your own, for 300 engineers?

I'd calculate first. In this example, 7,500 jobs a day with 4 minutes each are about $3,800 a month on hosted Linux machines. Running our own would cost machines plus at least part of an engineer. So on price, hosted wins here.

Then I look at the limits. The burst is about 190 parallel jobs. The plan must allow that, or people wait.

I'd add our own runners for jobs that need a private network or much larger machines. They're used for one job and then destroyed, they run outside the production cluster, and trusted jobs are separated from pull requests.

At ten times this size I'd calculate again. Then the bill may justify two people for a runner platform. I'd decide with waiting time and total cost, including salaries, and not because our own feels cheaper.

### Q5. How do you make sure that no team skips the security checks?

By not relying on the template. A team can copy it and remove a step, often for an understandable reason, such as a slow scan.

I put the controls where the team can't edit them. A ruleset for the whole organisation demands a certain workflow before a merge. The production cluster accepts only images that carry a signed statement from our build workflow and come from the main branch. The cloud roles accept only certain workflows.

Then the checks have to be bearable. If the scan takes ten minutes and reports 300 findings without a priority, people will fight it. I'd block only new and serious findings, and give the rest a deadline.

And there's an exception process: a named person, a reason, an end date. If there's no official exception, there will be a secret one.

### Q6. What is wrong with this setup?

```text
180 repositories call deploy.yml@main
One AWS role "ci-deploy", AdministratorAccess
Trust policy: sub is like repo:example/*
Self-hosted runners: 10 virtual machines, always on, shared by all teams
Pull requests and deployments use the same runners
```

Each merge to the shared file reaches all 180 repositories at once, with no test group and no way for one team to stay behind.

The role can do everything, and every branch and pull request in every repository of the organisation may take it. A single hijacked package in one test job is enough to own the cloud account.

The runners live on. A job from a pull request can leave something behind on the machine, and the next deployment from another team runs into it.

I'd start with the role, because it's the largest danger: one role per service, tied to the repository and the production environment. Next, runners that exist for one job, separated for deployments. Then fixed versions of the shared workflow with a rollout in groups.

### Q7. How do you know what is running in production right now, across 140 services?

By making it a file. The deploy repository holds the digest of each service for each environment, and an agent keeps the cluster equal to it. So "what is live?" is a look at a folder, and "what changed since yesterday?" is a Git log.

From the digest I find the commit and the build, because the image carries a signed statement with that information. From the commit I find the review and the person.

I also check reality. The agent reports services that differ from the file, and a small job lists the digests that really run. If somebody changed something by hand in an emergency, it shows up there.

I'd send each production change as a mark to the monitoring system as well. In an incident, the first question is "what changed?", and a line on the graph answers it faster than a repository.

### Q8. GitHub is down, and a service needs an urgent fix. What does your design allow?

The services keep running. Nothing in their request path needs GitHub.

First I look for a way without a new build: a feature flag, or the previous image, which is also in our own AWS registry. With GitOps, the agent can't read new commits either. So a few on-call engineers may pause it for one application and set the digest directly. That access is limited in time and raises an alert.

If we really need new code, there's an emergency build: a clean machine, the same build script, two people, and a separate signing identity that production accepts only when a switch is on. This is why the build logic is in scripts and not in the workflow file.

Afterwards the change goes into Git, and the same commit runs through the normal pipeline.

We practise this twice a year. Without practice, the access has expired on the day we need it.

### Q9. A strong team says your platform slows them down and wants to leave. What do you do?

I ask to see it. I'd sit with them for an hour and watch what they do. Often there's a concrete thing: a scan that takes too long, a missing language version, a deploy that waits for a slot. If we can fix it in a week, everybody gains.

If their need is really different, I let them go, and say what stays the same: the required checks, the signed image, the limited role, being on call for their own pipeline. The controls work without the template, so this isn't a security discussion.

I keep a list of such teams. If it's two of fifty, that's healthy. If it's ten, my product is wrong, and I should learn from what they built. Perhaps their solution is the next version of ours.

What I'd avoid is an escalation to force them. I'd win one team and lose the honest feedback of all others.

### Q10. How do you move fifty teams to the new system?

In waves, and with work done by us.

Two friendly teams first, for some weeks, with different stacks. Then all new services start on the new path, so the old problem stops growing. Then we move the simple ones ourselves with prepared pull requests. That creates examples and teaches us the special cases. The last group gets a date for the end of the old system, announced long before, and help.

The argument must be the benefit: faster results, less maintenance, dashboards included. I measure it with the first two teams and show the numbers.

I'd report progress as the share of deployments on the new path, not of repositories, because 40 dead repositories say nothing.

And I plan for the last five. Some will never fit. They get their own solution with the same controls. Waiting for 100% can take longer than the whole rest.

### Q11. At nine in the morning you read that an action used in your shared pipeline was hijacked overnight. What now?

First, stop the use. I block the action in the organisation's settings, so no new job can run it, in any repository. That works in a minute, also for teams outside our template.

Second, find out who ran it. If we lock actions to commits, a moved tag didn't reach us, but I check: which versions did jobs resolve since the time of the attack? The logs and the lock files tell me. Jobs that installed it in a fresh way are the suspects.

Third, for each affected job: what could it reach? Every secret and token there counts as stolen. I replace them all at the same time, since a partial change lets the attacker read the new ones.

Fourth, check what was built in that time. Images from affected runs are rebuilt, and the old digests are refused at the cluster.

The design decides how bad the day is. If the action ran in a test job without rights, there's little to steal.

### Q12. The company wants to cut the cost of CI by a third. Where do you look?

First at the distribution. In this example the ten mobile apps cost as much as 210 other repositories. So I look at macOS jobs first: do they run for a change in the documentation? Can most checks run on Linux, and only the final build on a Mac? Can we build only before a merge and not for each push?

Then waste that nobody misses: runs that a newer push made useless, jobs without a time limit, nightly builds of projects without changes.

Then speed, since minutes are money: caches and splitting work sensibly.

I'd set a limit for the discussion. The whole bill is about $26 per engineer a month. If a saving makes people wait five minutes more a day, it costs many times more than it brings. So I'd cut waste, show the result, and argue against a target that makes builds slower.

### Q13. How do you measure if this platform was a good investment?

I compare the time before and after for the same teams, with a few numbers: push to result, merge to production, share of failed deployments, and time to recover. I start measuring before the first team moves, or I can't show anything later.

Then I ask people, twice a year, with the same three questions. What costs you time? Would you go back? What's missing?

For money, I put the hours saved against five salaries and the bill, and I count only a part of the hours, because a developer who waits also does other things.

And one number for risk: how long does it take until a fix in the shared part has reached 90% of the repositories? If it went from two months to two days, that's worth a lot on one bad morning.

I'd also say when I'd stop: if after a year most teams still avoid it, I'd rather shrink the team than force the numbers.

## Recap

- For fifty teams, the pipeline is a product with an interface. Its mistakes reach everybody.
- Inputs, outputs, required rights and expected files are the contract. A new right is a breaking change.
- Exact versions, moved by a bot, in groups. Never `@main`.
- Calculate the parallel jobs in a burst and compare them with the limit of the plan.
- CI writes a digest into a deploy repository. It holds no key to a cluster.
- A template is help, not a control. Controls are at the merge, at the cluster door and at the cloud door.
- The cluster checks who built the image. The cloud role checks which workflow is asking.
- Split the deploy repository by business area, and keep one folder per service.
- Prepare and practise the day without GitHub.
- Teams come because it's better. Move the simple ones yourself, and let the special ones keep the same rules.
