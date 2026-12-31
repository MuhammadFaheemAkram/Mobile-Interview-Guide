---
title: How a Pipeline Works
summary: "Stages, runners, artifacts and caches, why jobs wait for forty minutes before a nine-minute run, what parallel jobs cost, and how to keep a pipeline that people trust."
level: core
tags: [ci-cd, runners, caching, artifacts, queueing]
checked: 2026-12-27
---

## Overview

The platform team shows a slide: average pipeline time, 9 minutes, stable since spring. A developer in the second row says it takes 40. Both are honest.

```text
14:02:10  push
14:02:14  job "test" created
14:33:51  job "test" picked up by runner-3
14:42:40  job "test" passed
```

The slide counts from the moment a machine starts the job. The developer counts from the push. The company has four build machines, and on a busy afternoon they work almost without a pause. The missing half hour is a queue, and nobody was measuring it.

A **pipeline** is a program that runs on clean machines after each change. It answers two questions: can we trust this change, and how does it get to users? The parts are simple: jobs, machines, files that travel between them. The hard questions are about time, trust and money. Why does it wait? What may be reused? When is red really red?

Interviewers like this topic because everybody has used a pipeline and few people have run one for others. Expect "make it faster", "tests fail randomly", "cache or artifact?", and, for senior roles, "how would you know that your pipeline is good?"

## How it works under the hood

### From a push to a running job

```mermaid
sequenceDiagram
  participant D as Dev
  participant S as CI server
  participant R as Runner
  D->>S: push a commit
  S->>S: plan the jobs
  R->>S: any work?
  S-->>R: job and token
  R->>R: run the steps
  R-->>S: log, exit code
  S-->>D: green or red
```

The **CI server** reads a file in the repository and builds a graph: which jobs exist and which need another one first. A **runner** is the program on a machine that executes one job. In GitHub and GitLab the runner asks for work, so it needs only outgoing connections. That's why it can sit in a private network.

A job is a list of commands. What decides the colour at the end is an **exit code**: zero is green, anything else is red. Everything about trust rests on that small number.

### Stages or a graph

Older systems think in **stages**: all checks, then all builds, then the deploy. A stage starts when everything in the one before it is done. It's easy to read, but the slowest job in each stage holds up everyone.

A **graph** says for each job what it needs. The web build waits for the web tests and not for the Android ones. The total time is then the **critical path**: the longest chain of jobs that wait for each other. Making any other job faster changes nothing.

### Clean machines

A **hosted runner** is a fresh virtual machine that is thrown away after one job. A **self-hosted runner** is your own machine. It can be bigger, cheaper, or close to a private database.

What you get with your own machine is memory of the past. A tool or a file that yesterday's job left in the home folder can make today's build pass. A database container that wasn't stopped blocks port 5432. And in the worst case, code from one job waits there for the secrets of the next.

So make your own runners **ephemeral** as well: one job, then the machine or container is destroyed. "It works only on runner-3" is the typical sign that yours are not.

### Artifacts and caches

Jobs share no disk, so files must travel. There are two ways, and mixing them up causes real bugs.

| | Artifact | Cache |
| --- | --- | --- |
| Purpose | A result: test report, binary | Speed: downloaded packages |
| If it's missing | The next job must fail | The job is slower, same result |
| Belongs to | Exactly one run | Many runs, found by a key |
| Example | `app.jar`, `report.xml` | `~/.npm`, image layers |

The test for a cache: **delete it, and the result must be the same.** If the build breaks or changes without the cache, you are using it as an artifact.

A cache is found by its **key**. The common key is a hash of the lock file, the file that lists the exact version of each dependency. Same lock file, same packages. If you leave something out of the key, such as the operating system or the compiler version, you will one day restore files that don't fit.

A cache can also be a way in for an attacker: code that may write to a cache can change what a later, trusted job restores. The Securing the Pipeline topic covers that.

### Build once

Build the image once, after the checks, and carry the same one through test, staging and production. The image is named by its **digest**, a hash of its content, so it can't be replaced by something else under the same name.

If each environment has its own build, a base image or a package can change between two of them, and production runs something that nobody tested. So the differences between environments must live outside the image: configuration, secrets, size.

This also gives you the rollback. Going back means deploying the digest from before, with no build.

### Environments and approvals

An **environment** is a named target, such as staging, with its own secrets and rules. It's where the pipeline stops being about code and starts being about access.

An **approval** is a pause until a person agrees. Ask what this person can see at that moment. If it is only a button, they will always press it. An approval has value when it carries information: the list of changes, the state of staging, a business reason to wait. Otherwise it adds hours, the changes pile up, and each release gets larger and riskier.

A good replacement in most services is automatic: deploy to a small part, compare error rates, continue or go back.

### The queue nobody measures

Back to the four runners. With random arrivals, waiting time doesn't grow in a straight line with load. It explodes near the end. A short simulation shows it: jobs take 9 minutes on average, and pushes arrive at random.

```python
import heapq, random

def waits(runners, per_hour, minutes, jobs=50_000):
    """Minutes that each job waits for a free runner."""
    rng = random.Random(1)
    free = [0.0] * runners            # when each runner is free again
    now, result = 0.0, []
    for _ in range(jobs):
        now += rng.expovariate(per_hour / 60)      # next push
        start = max(now, heapq.heappop(free))
        result.append(start - now)
        heapq.heappush(free, start + rng.expovariate(1 / minutes))
    return sorted(result)

for runners, per_hour in [(4, 12), (4, 20), (4, 24), (4, 25), (5, 25)]:
    w = waits(runners, per_hour, 9)
    busy = per_hour * 9 / 60 / runners
    print(f"{runners} runners, {per_hour}/h, busy {busy:.0%}: "
          f"mean {sum(w) / len(w):.0f} min, 95% {w[int(len(w) * .95)]:.0f} min")
```

```text
4 runners, 12/h, busy 45%: mean 1 min, 95% 4 min
4 runners, 20/h, busy 75%: mean 4 min, 95% 18 min
4 runners, 24/h, busy 90%: mean 14 min, 95% 48 min
4 runners, 25/h, busy 94%: mean 24 min, 95% 74 min
5 runners, 25/h, busy 75%: mean 3 min, 95% 14 min
```

These are long-run averages, so a single afternoon looks different. But the shape is real. **One more machine cut the average wait from 24 minutes to 3.** The finance view, "our runners are 94% used, very efficient", describes the disaster.

Measure from the push to the result, in two parts: waiting and running. Look at the 95th percentile, the value that 95 of 100 runs stay under, since people remember the bad days.

## In practice

### The step that was green with failing tests

Somebody wanted to keep the test output as a file:

```bash
python3 -m unittest discover 2>&1 | tee report.txt
echo "uploading report"
```

```text
Ran 1 test in 0.001s
FAILED (failures=1)
uploading report
```

The exit code is 0, even with `bash -e`, which stops at the first error. In a pipe, the shell reports the exit code of the **last** command, and `tee` worked fine. With `pipefail` the same script stops with 1:

```bash
#!/usr/bin/env bash
set -euo pipefail
python3 -m unittest discover 2>&1 | tee report.txt
```

GitHub Actions runs a step without a `shell:` line as `bash -e`, so without `pipefail`. Write `shell: bash` and you get it. The Jenkins `sh` step has the same gap.

The lesson is wider than one option: **test that your pipeline can fail.** Push a broken test on purpose once, and look at the colour.

### Keep the logic out of the YAML

```yaml
steps:
  - uses: actions/checkout@v7
  - run: ./ci/test.sh
```

`ci/test.sh` runs on a laptop, can be checked with ShellCheck, and moves to another CI system in an afternoon. A hundred lines of shell inside YAML can only be tested by pushing, and the history fills up with commits called "fix ci". Leave in the YAML what only the CI system can do: the graph, permissions, caches, machines.

### Split the tests by time

Four machines don't make tests four times faster if one of them gets the slow half. Tools often split by file name. Here is the difference with eight files:

```python
def split(times, shards):
    """Longest file first, always into the emptiest shard."""
    bins = [[0, []] for _ in range(shards)]
    for name, seconds in sorted(times.items(), key=lambda kv: -kv[1]):
        smallest = min(bins, key=lambda b: b[0])
        smallest[0] += seconds
        smallest[1].append(name)
    return bins
```

```text
by name: [280, 170, 190, 120] -> wait 280
by time: [240, 170, 180, 170] -> wait 240
```

Now one file with 240 seconds decides everything. More machines won't help, but cutting that file in two will. Save the test times of the last run on `main` and use them for the next split.

### What speed costs

Hosted machines are paid per minute, and each job is rounded up. Suppose lint takes 1 minute, types 2, tests 15.5, and each job needs 1.5 minutes to set up. With 120 runs a day, 22 working days a month and $0.006 a minute (GitHub, Linux with 2 cores, December 2026):

| Plan | Wait | Billed | A month |
| --- | --- | --- | --- |
| One job | 20 min | 20 min | $317 |
| Three jobs | 17 min | 24 min | $380 |
| Tests on 4 machines | 5.4 min | 31 min | $491 |
| Tests on 16 machines | 3.5 min | 55 min | $871 |

From one job to four test machines, almost 15 minutes per run cost $174 a month. That is the best purchase in the company. The step to sixteen saves two more minutes and costs $380, because most of each machine's time is now setup. The longest job isn't even a test job any more. It's the type check.

### Why a big suite is red without a bug

Suppose each test fails for no good reason once in 1,000 runs. That sounds harmless.

```python
for tests in (200, 1000, 2000):
    print(tests, f"{1 - 0.999 ** tests:.0%}")
# -> 200 18%
# -> 1000 63%
# -> 2000 86%
```

With 1,000 tests, two of three runs are red by chance. People learn to press "run again", and one day they press it on a real bug.

A retry of a single failed test keeps the work going, but only if you **record** each one that needed it. A test that passes on the second try is a finding, not a success. Give it an owner and a date. The Test Strategy, CI and Flaky Tests topic in the Python track shows how to find them in the history and what causes them.

## Pitfalls and interview traps

> [!TRAP]
> **Reporting run time and calling it pipeline time.** The wait for a free machine isn't in it. Measure from push to result, and show the 95th percentile next to the average.

> [!TRAP]
> **`npm test | tee report.txt` without `pipefail`.** The step takes the exit code of `tee`, so failed tests are green. Break a test on purpose and see if the pipeline notices.

> [!TRAP]
> **Passing a build result through the cache.** Caches are deleted when space runs out, and another run can fill the same key. What the next job needs is an artifact, or an image with a digest.

> [!TRAP]
> **Building again for production.** The second build can contain a newer base image or package than the one you tested. Build once, then promote the same digest.

> [!TRAP]
> **Buying more test machines before looking at the longest chain.** If the critical path is the image build, forty test machines change nothing. Setup time also limits it: when a machine tests for less time than it needs to set up, you mostly pay for setup.

## Interview questions

### Q1. Walk me through what happens between a push and production.

The push creates an event. The CI server reads the pipeline file from that commit and makes a graph of jobs. Runners pick up the jobs, each on a clean machine: clone the code, restore caches, run the commands, return an exit code.

On a pull request I run fast checks: formatting, types, tests, and a build without publishing. After the merge they run again, because `main` is a new combination. Then one image is built, scanned and pushed, named by its digest.

That digest is deployed to staging, a smoke test checks it, and the same digest goes to production in small steps, with error rate and latency compared at each step. If they get worse, the previous digest is deployed.

In continuous delivery a person starts that last step. In continuous deployment the checks decide alone. I choose by how quickly we notice a problem and go back, not by how brave the team is.

### Q2. What is the difference between a cache and an artifact?

An artifact is a result. It belongs to one run, and the next job needs it: a compiled app, a test report, an image. If it's missing, the job must fail.

A cache is only there to save time. It holds things that can be downloaded or computed again, such as packages, and many runs share it through a key. If it's missing, the job is slower and the result is the same.

My test is: delete all caches, and the pipeline must still be green with the same output. If not, somebody uses the cache to pass on a result, and one day it will be evicted or hold a file from another branch.

The key needs everything that changes the content: operating system, language version and a hash of the lock file.

### Q3. Developers say the pipeline takes 40 minutes. Your dashboard says 9. Who is right?

Probably both. Dashboards often count from the start of the job. The developer counts from the push. The difference is the time the job waits for a free runner, plus restarts after a random failure.

I'd take the event times of each run and split them: created, started, finished. Then I plot the wait by hour of the day. If the wait grows in the afternoon, we have too few runners for the peak, even if they look fine on average.

The effect is stronger than people expect. In a simulation with four runners and nine-minute jobs, the average wait goes from 4 minutes at 75% use to 24 minutes at 94%. One more runner brings it back to 3.

So I'd scale the runners on queue length, not on CPU, and report push to result at the 95th percentile.

### Q4. How would you make a 25-minute pipeline faster?

First I look at the longest chain of jobs, because only that decides the total. Then at the biggest block in it.

Usually the order is this. Cancel runs that a newer push made useless. Cache dependencies by lock file. Run independent jobs next to each other. Cache image layers and put the slow, rarely changed steps first in the Dockerfile. Then the tests: find the ten slowest, and split the rest over machines by measured time, not by file name.

In a large repository I'd also run only what the change can affect.

I'd keep an eye on two limits. Every parallel job pays the setup time again, so sixteen machines can cost twice as much as four and save two minutes. And a faster pipeline that is red at random isn't faster, since everybody runs it twice.

### Q5. Your tests fail randomly about once a day. What do you do?

I make it visible first: a list of tests that failed and then passed on the same commit. Usually a few tests cause most of it.

For each of these I create a ticket with an owner and take the test out of the required set until it's fixed, with a date. If nobody fixes it by then, I delete it or accept that we don't test this case. A permanent quarantine is a graveyard.

One automatic retry of the single failed test is fine as a bandage, as long as each retry is counted. A retry of the whole job hides too much.

The arithmetic explains why it matters: if each of 1,000 tests fails by chance once in 1,000 runs, 63% of all runs are red.

I'd also take the cause seriously. Some flaky tests are real race conditions, and users meet them too.

### Q6. What is wrong with this job?

```yaml
build:
  runs-on: self-hosted
  steps:
    - uses: actions/checkout@v7
    - uses: actions/cache@v6
      with:
        path: dist
        key: dist
    - run: npm run build
    - run: npm test | tee test.log
    - run: ./deploy.sh dist
```

Four things. The cache holds `dist`, which is a build result, under a key that never changes. So an old `dist` is restored, and files that were removed from the code can still be deployed.

`npm test | tee` returns the exit code of `tee`. The tests can fail and the deploy still runs.

It uses a self-hosted runner, and nothing says that it's clean. There is no `npm ci` either. So the build tools must come from something installed on that machine, in a version that nobody wrote down.

And build, test and deploy are one job, so the deploy secrets are present while the tests run code from every dependency.

I'd use clean runners, `npm ci`, a cache only for downloads, `shell: bash` for `pipefail`, and a separate deploy job that receives an artifact.

### Q7. Hosted or self-hosted runners: how do you decide?

I start with hosted. Each job gets a clean machine, somebody else patches it, and there is no queue that we must manage. For most teams the bill is small compared with the salaries of people waiting.

I go to our own when there's a concrete reason: jobs must reach a private network, we need special hardware or much more memory, or the bill at our size is really higher than machines plus the people who run them.

Then I run them as a product. One job per machine and then destroy it, scaling on the number of waiting jobs, images updated each week, and separate groups, so a job with production rights never shares a machine with an experiment.

And I never connect self-hosted runners to a public repository. A stranger's pull request would run code inside our network.

### Q8. When does a manual approval before production make sense?

When a person knows something that the pipeline can't: a sale starts in an hour, a partner must be told, the law demands two people. Or when a mistake can't be undone, such as deleting data.

It makes little sense as a general safety net. The person sees a button and a commit title, and presses it. We get hours of delay, several changes go out together, and if it breaks we have more suspects.

If someone asks for an approval after an incident, I ask what the approver would have seen that would have stopped it. Often that is something a check can test.

What I prefer is a small automatic step: 5% of the traffic, ten minutes of comparing errors, then more. And review before the merge, where the person looks at the code.

### Q9. A build is green on the pull request and red on main. The code is the same. How is that possible?

It is often not the same. The pull request was tested against an older `main`, and another merge changed something it depends on.

If the code really is identical, I compare the surroundings. Did a dependency change, because there is no lock file or the base image tag moved? Did `main` restore a different cache? Does the job on `main` run other steps, such as the push to the registry, with rights or secrets that the pull request doesn't have? Is it another runner? And it may simply be a flaky test.

I'd run the same commit again on a clean runner without caches. If it's green now, it was the cache, the machine or chance. If it's red, I look at what changed outside the repository in these hours.

The long-term fix is to pin the inputs: lock files, base images by digest, and tool versions in the repository.

### Q10. How do you find out if your pipeline is good?

I ask its users and measure four things.

- **Time to feedback:** push to first red or final green, 95th percentile.
- **Trust:** the share of red runs where nothing was wrong with the change.
- **Flow:** how long a merged change needs to reach production, and how many deployments need a repair. The DORA metrics call these lead time and change failure rate.
- **Cost:** money per run, and hours spent on repairing the pipeline itself.

The second one tells me most. If people say "just run it again", the pipeline has lost its job, whatever the speed is.

I'd be careful with targets. If a team is judged on the number of deployments, it will split deployments. I use the numbers to choose the next improvement, and I show them for the whole path, because a five-minute pipeline is worth little when the review waits for two days.

### Q11. Finance says CI costs $30,000 a month and wants half. What do you do?

I first look at where the minutes go: by repository, job and trigger. It's normally uneven, and a few jobs are most of the bill.

The easy savings hurt nobody. Cancel runs that a newer push replaced. Skip jobs that the change can't affect. Set a time limit, because a job that hangs can run for six hours by default. Reduce nightly runs of projects that nobody changed. Use Arm machines where possible, and check whether each macOS or Windows job is needed. In December 2026 a macOS minute costs about ten times a Linux minute on GitHub.

Then the slow jobs themselves, since faster is also cheaper.

What I don't do is reduce runners until people wait. Forty engineers who each lose 30 minutes a day cost far more than $15,000 a month. I'd show finance both numbers, and offer cost per merged change as the figure to watch.

> [!SENIOR]
> Say where you'd stop. "I can take out about a third without anyone noticing. The next third costs waiting time, and I'd want the engineering leads to decide that with the numbers in front of them."

### Q12. The CI system is down, and production has an urgent bug. What do you do?

If there's a way to reduce the damage without a deploy, I take it: turn off the flag, go back to the previous image. That should work without CI, because the image is already in the registry and the platform can deploy it with one command.

If we need new code, there must be a documented emergency path. A few people may build from a clean clone with the same script as the pipeline, a second person watches, the image is tagged with the commit, and everything is written down. When the CI is back, the same commit runs through the normal checks.

The time to prepare this is before. The build logic lives in scripts in the repository, not only in the YAML. The access is a special role that raises an alert when it's used. And we practise it twice a year.

### Q13. You take over a pipeline that nobody trusts. Where do you start?

I'd watch for a week without changing anything: every red run, sorted into real bug, flaky test, broken infrastructure, or outside service. Then I ask three teams what annoys them most. The list usually shows two or three causes for most of the pain.

First I repair trust, then speed. Take unstable tests out of the required checks, with owners. Move calls to outside services behind fakes or a mirror. Make runners clean. After this, red means something.

Then speed, along the longest chain. Then structure: scripts in the repository, a shared template for the common case, and one place where changes to it are announced.

I treat it as a product with users. Somebody owns it, breaking it has the same priority as breaking production, and changes to the shared part go to two teams first.

## Problem solving

### Problem 1: Which job should you speed up?

A pipeline has these jobs. Times are in minutes, and each starts as soon as the jobs it needs are done. There are enough runners.

| Job | Time | Needs |
| --- | --- | --- |
| lint | 2 | nothing |
| unit | 6 | nothing |
| image | 7 | nothing |
| api tests | 5 | image |
| browser tests | 9 | image |
| deploy | 3 | lint, unit, api tests, browser tests |

How long does it take? You have one day to improve it. What do you do, and what does each idea bring?

#### Solution

The longest chain is image, browser tests, deploy: 7 + 9 + 3 = **19 minutes**.

- Making the unit tests twice as fast brings **nothing**. They end at minute 6, long before the browser tests.
- Splitting the browser tests over two machines, 4.5 minutes each plus perhaps 1 for setup, takes them to 5.5. The chain becomes 7 + 5.5 + 3 = 15.5.
- With a layer cache the image takes 2 minutes when only code changed. Then the chain is 2 + 9 + 3 = 14.
- Both together: 2 + 5.5 + 3 = 10.5. The API tests end at 2 + 5 = 7, so they don't decide yet.

I'd do the layer cache first. It brings five minutes, needs a change in one file, and also makes local builds faster. After it, draw the chain again, because the next bottleneck has moved.

Also ask if all browser tests must block the deploy. If the ten most important ones block and the rest run afterwards, the chain gets shorter without a new machine. Some errors are then found after the deploy, so this fits only with a quick rollback.

### Problem 2: The build is green, the release is missing a file

A team moved the build into its own job. Since then, some releases contain old JavaScript files, and once the deploy failed because `dist` was empty. The build job saves `dist` with a cache, key `dist-${branch}`. The deploy job restores it. Explain both failures and fix them.

#### Solution

Both come from using a cache as a transport.

**Old files.** The key contains only the branch. In many systems an existing key is never overwritten: GitHub's cache keeps the first entry for a key. So the deploy job restores the `dist` of an earlier commit. In systems that do overwrite it, a second pipeline on the same branch can replace it between build and deploy.

**Empty folder.** Caches are removed when they are old or space is short. A missing cache is not an error, so the job continued with nothing.

The fix is an artifact of this run:

```yaml
  build:
    runs-on: ubuntu-26.04
    steps:
      - uses: actions/checkout@v7
      - run: npm ci && npm run build
      - uses: actions/upload-artifact@v7
        with:
          name: dist
          path: dist
          if-no-files-found: error
```

The deploy job downloads `dist` from the same run, and the download fails if it isn't there. Better still, put the files into an image and pass the digest, so that a rollback next month still finds them. Artifacts expire.

Then add one check that would have caught it: after the deploy, ask the site for its version and compare it with the commit.

## Recap

- The server only sees exit codes. Check that your pipeline really turns red.
- The total time is the longest chain of jobs that wait for each other. Improve only that chain.
- Measure from push to result, with the wait for a runner. Near 90% use, queues explode.
- A cache may be deleted at any time without changing the result. Results are artifacts.
- Build once, name it by digest, and promote the same thing everywhere.
- Clean, single-use machines remove a whole family of strange failures.
- Parallel jobs pay the setup time again. Split tests by measured time.
- Many slightly flaky tests make a pipeline that is mostly red. Count every retry.
- An approval needs information, not only a button.
- Keep the logic in scripts, so that you can build and roll back when the CI is down.
