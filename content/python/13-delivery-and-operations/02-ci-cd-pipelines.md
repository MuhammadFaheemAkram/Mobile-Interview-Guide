---
title: CI/CD Pipelines
summary: "How to build a GitHub Actions pipeline for a FastAPI service: checks, tests with a real Postgres, one image, keyless cloud access, safe database steps, and a rollback you trust."
level: advanced
tags: [ci-cd, github-actions, deployment, oidc, security]
checked: 2026-12-23
---

## Overview

A **pipeline** is a script that runs on a clean machine for every change. It answers two questions: is this change good, and how does it reach users?

- **Continuous integration (CI):** everyone merges small changes into one branch often, and automatic checks run on each of them.
- **Continuous delivery:** every change that passes is ready to go to production. A person decides when.
- **Continuous deployment:** the same, but without the person. Passing the checks is the decision.

Interviewers ask about it because it shows how you think about risk. Anyone can write a YAML file. The interesting parts are: what must block a merge, how the pipeline gets access to production, what happens to the database, and how you go back at 2 a.m.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you know Fastlane, Codemagic or Xcode Cloud, and there the build ends in a store review. A bad mobile release stays on phones for weeks. A backend can go back in a minute, so the goal is different: not "test for two weeks, then release", but "release small changes often, notice quickly, go back quickly".

## How it works under the hood

### The parts of GitHub Actions

| Word | Meaning |
| --- | --- |
| Workflow | One YAML file in `.github/workflows`, started by an event |
| Job | A list of steps on one fresh machine. Jobs run in parallel by default |
| Step | One shell command, or one **action** (a reusable step from a repository) |
| Runner | The machine that runs a job |

Two consequences matter. Jobs share nothing: files must be uploaded, cached or put in a registry to reach the next job. And an action is code from a stranger that runs with your permissions.

### The shape of the pipeline

```mermaid
flowchart TD
  A["Pull request"] --> B["Lint and types"]
  A --> C["Tests with Postgres"]
  B --> D["Merge to main"]
  C --> D
  D --> E["Build one image, scan it"]
  E --> F["Migrate the database"]
  F --> G["Deploy and smoke test"]
  G -->|bad| H["Deploy the previous image"]
```

Three rules explain most of it:

1. **Cheap checks first or in parallel.** A formatting mistake should be reported in 30 seconds.
2. **Build once.** The image that passed the checks is the image that goes to staging and then to production. Only the configuration changes.
3. **Every step can run twice.** Pipelines are retried, so a second run must not do harm.

### Trunk-based development

In **trunk-based development** there is one long-lived branch, `main`. Work happens in branches that live a day or two, and `main` can be deployed at any moment.

The problem with long feature branches is not git. Two weeks of separate work meet on one day, and so do their bugs.

Small merges mean unfinished features reach production. So they stay behind a **feature flag**: the code is there, but nobody sees it yet. Then deploying code and releasing a feature are two separate decisions.

### Access without stored keys: OIDC

The old way to deploy to AWS is an access key saved as a repository secret. It works from anywhere, never expires on its own, and is hard to notice when stolen.

**OpenID Connect (OIDC)** replaces it. GitHub signs a short token that says which repository, branch or environment is running. The cloud checks the signature, compares the claims with your rule, and returns credentials for about an hour.

```mermaid
sequenceDiagram
  participant J as Deploy job
  participant G as GitHub token issuer
  participant A as AWS STS
  J->>G: Ask for an identity token
  G-->>J: Signed token with repo and environment
  J->>A: Assume the role with this token
  A->>A: Check signature, audience and subject
  A-->>J: Credentials for one hour
```

Nothing is stored, so nothing can leak from storage. The security moves to one place: the rule about the **subject** (`sub`) of the token. If the rule is too wide, any branch can deploy.

### Environments

A GitHub **environment**, such as `production`, is a named target with its own secrets and rules: which branches may deploy, and who has to approve. A job that names the environment gets its secrets only after the rules pass.

Check your plan before you promise an approval step. For private repositories, required reviewers need GitHub Enterprise.

### The database is the hard part

Code can go back in a minute. Data can't. During a rolling deploy, old and new code also use the same database at the same time.

So the order is fixed: run the migration first, as one separate step, and make every migration work with the code that is **still running**. Removing or renaming something takes several deploys. This is called expand and contract, and the Migrations with Alembic topic shows it in detail.

It also makes rollback simple. If the new schema works with the old code, you deploy the old image and leave the database alone.

## Code examples

The examples use version tags, because they are easy to read. How to lock them comes after the examples.

### Start of the workflow

```yaml
name: ci
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: ci-${{ github.head_ref || github.run_id }}
  cancel-in-progress: true
```

- `permissions` limits the token that every job gets. Start with read-only and add rights in the one job that needs them.
- `concurrency` stops the old run when someone pushes again to the same pull request. On `main` the group is unique, so nothing is cancelled there.

### Lint and types

```yaml
jobs:
  check:
    runs-on: ubuntu-26.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10.4.2
        with:
          version: "0.14.0"
      - run: uv sync --locked
      - run: uv run --locked ruff format --check .
      - run: uv run --locked ruff check --output-format=github .
      - run: uv run --locked mypy src
```

`setup-uv` saves uv's download cache between runs on GitHub's own runners, with a key made from `uv.lock`. `--locked` stops the job if somebody forgot to commit the lock file. `timeout-minutes` matters because the default limit is six hours.

### Tests with a real Postgres

```yaml
  test:
    runs-on: ubuntu-26.04
    timeout-minutes: 15
    services:
      postgres:
        image: postgres:19
        env:
          POSTGRES_PASSWORD: ci-only
          POSTGRES_DB: shop_test
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 2s --health-timeout 3s --health-retries 15
    env:
      DATABASE_URL: postgresql+asyncpg://postgres:ci-only@localhost/shop_test
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10.4.2
        with: { version: "0.14.0" }
      - run: uv sync --locked
      - run: uv run --locked alembic upgrade head
      - run: uv run --locked alembic check
      - run: uv run --locked pytest --maxfail=5 --durations=10
```

A **service container** starts next to the job, and the steps wait until its health check passes. Use the same major version as production. SQLite here would hide the problems you want to find: locks, types, constraints.

The two Alembic lines are cheap and find a lot. `upgrade head` proves that the migrations run on an empty database. `check` fails if a model changed and nobody wrote a migration.

### Build once, then scan

```yaml
  build:
    needs: [check, test]
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-26.04
    timeout-minutes: 15
    permissions: { contents: read, packages: write }
    outputs:
      image: ghcr.io/acme/shop@${{ steps.push.outputs.digest }}
    steps:
      - uses: actions/checkout@v7
      - uses: docker/setup-buildx-action@v4
      - uses: docker/login-action@v4
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - id: push
        uses: docker/build-push-action@v7
        with:
          push: true
          tags: ghcr.io/acme/shop:${{ github.sha }}
          build-args: GIT_SHA=${{ github.sha }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
```

- The job passes the **digest** on, not the tag. A digest is a hash of the content, so it can't point to something else later.
- `cache-from` and `cache-to` keep the image layers between runs. `mode=max` includes the layers of the build stage, where the slow install happens.
- `GIT_SHA` goes into an environment variable of the image, so the app can say which version it is. Put that `ARG` near the end of the Dockerfile, because its value changes in every commit and breaks the cache below it.

The next step in the same job scans what was pushed. It fails only for serious problems that already have a fix:

```yaml
      - name: Scan the image
        uses: aquasecurity/trivy-action@v0.36.0
        with:
          image-ref: ghcr.io/acme/shop@${{ steps.push.outputs.digest }}
          severity: CRITICAL,HIGH
          ignore-unfixed: true
          exit-code: "1"
```

### Deploy without a stored key

```yaml
  deploy:
    needs: build
    runs-on: ubuntu-26.04
    timeout-minutes: 20
    environment: production
    concurrency: { group: deploy-production }
    permissions: { contents: read, id-token: write }
    env:
      IMAGE: ${{ needs.build.outputs.image }}
    steps:
      - uses: actions/checkout@v7
      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: ${{ vars.AWS_DEPLOY_ROLE }}
          aws-region: eu-central-1
      - run: ./ops/migrate.sh "$IMAGE"
      - run: ./ops/deploy.sh "$IMAGE"
      - uses: astral-sh/setup-uv@v10.4.2
      - run: uv run --locked ops/smoke.py https://api.example.com "$GITHUB_SHA"
```

- `id-token: write` lets the job ask for the OIDC token. It gives no right to write to anything.
- `concurrency` without `cancel-in-progress` lets only one deploy run at a time. A second one waits. If a third arrives, it replaces the waiting one, which is fine: the newest contains all changes.
- The two scripts hide the platform. They may call ECS, Kubernetes, or a server through AWS Systems Manager. Keep such logic out of the YAML. Then it runs on a laptop too, and you don't need twenty commits called "fix ci" to debug it.

### Who may assume the role?

The rule in AWS compares the subject of the token. `StringLike` allows `*`, and here is what a small difference does. `fnmatchcase` treats `*` in the same way:

```python
from fnmatch import fnmatchcase

subjects = {
    "production job": "repo:acme/shop:environment:production",
    "any pull request": "repo:acme/shop:pull_request",
    "some branch": "repo:acme/shop:ref:refs/heads/try-something",
    "another repo": "repo:acme/playground:ref:refs/heads/main",
}
rules = ["repo:acme/*", "repo:acme/shop:*", "repo:acme/shop:environment:production"]

for rule in rules:
    print(rule)
    print("  ", [who for who, sub in subjects.items() if fnmatchcase(sub, rule)])
```

```text
repo:acme/*
   ['production job', 'any pull request', 'some branch', 'another repo']
repo:acme/shop:*
   ['production job', 'any pull request', 'some branch']
repo:acme/shop:environment:production
   ['production job']
```

Use the last form with `StringEquals`. Then the environment's own rules decide which branch may deploy.

> [!WARNING]
> Repositories created after 15 July 2026 have a new subject format with fixed ids: `repo:acme@123456/shop@456789:environment:production`. A rule copied from an older project doesn't match it, and the deploy fails with "not authorized". The ids protect you when a deleted organisation name is registered again by somebody else.

### A smoke test that checks the version

After a deploy, "it answers 200" is not enough. The old version answers 200 too. So ask for the version, several times:

```python
import time
import httpx


def wait_for_version(client: httpx.Client, sha: str, tries=30, pause=2.0) -> bool:
    """True after three good answers in a row from the new version."""
    good = 0
    for _ in range(tries):
        try:
            reply = client.get("/healthz", timeout=3)
            ok = reply.status_code == 200 and reply.json()["version"] == sha
        except (httpx.HTTPError, ValueError, KeyError):
            ok = False  # restarting, or not our app answering
        good = good + 1 if ok else 0
        if good == 3:
            return True
        time.sleep(pause)
    return False
```

Three answers in a row matter, because during a rolling deploy the load balancer mixes old and new servers. Test it with a fake server:

```python
answers = iter([
    httpx.Response(502),
    httpx.Response(200, json={"version": "old"}),
    httpx.Response(200, json={"version": "new"}),
    httpx.Response(200, json={"version": "old"}),
    *[httpx.Response(200, json={"version": "new"})] * 3,
])
fake = httpx.MockTransport(lambda request: next(answers))

with httpx.Client(transport=fake, base_url="https://api.example.com") as client:
    print(wait_for_version(client, "new", pause=0))  # -> True
print("answers left:", len(list(answers)))  # -> answers left: 0
```

### Locking the actions

A tag like `v0.36.0` is only a name that the owner can move. In March 2026 attackers moved 76 of the 77 version tags of `trivy-action`, the scanner used above, to code that stole secrets. For about half a day, everyone who used one of those tags ran it.

There are two protections:

```yaml
# 1. the full commit hash, with the version as a comment
- uses: astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2
```

```bash
# 2. a lock file for all workflows, also for actions used by other actions
gh extension install github/gh-actions-lock
gh actions-lock   # writes .github/workflows/actions.lock
```

The lock file is newer, and GitHub now recommends it over hashes by hand. It works like `uv.lock`: people read the tag, and the machine runs the recorded commit. In both cases let Dependabot or Renovate propose the updates.

## Pitfalls and interview traps

> [!TRAP]
> **Building the image again for production.** Between the two builds a base image or a system package can change. Then production runs something that nobody tested. Build once and move the same digest forward.

> [!TRAP]
> **Untrusted text inside `run`.** `run: echo "${{ github.event.pull_request.title }}"` pastes the title into the script before the shell sees it. A title with a quote and a command is executed. Put it in `env:` and use `"$TITLE"`.

> [!TRAP]
> **Secrets in pull request jobs.** The tests run code from the branch and from every dependency. With production secrets in that job, one bad package is enough. Pull requests get no secrets, and deploy rights exist only in the deploy job.

> [!TRAP]
> **"Rollback" that includes `alembic downgrade`.** A downgrade drops the new column with the data that users have just written. Roll back the code. Repair the schema later, with a new migration.

> [!TRAP]
> **Retrying red tests until they are green.** Automatic retries hide real race conditions. Mark the flaky test, give it an owner and a date, and keep the signal of the pipeline clean.

## Interview questions

### Q1. What is the difference between CI, continuous delivery and continuous deployment?

CI means that everyone merges small changes often, and automatic checks run on every change. Its goal is to find conflicts and bugs while they are small.

Continuous delivery adds that every change on the main branch is built, tested and ready for production. The release is a button and a business decision.

Continuous deployment removes the button. When the checks pass, the change goes live.

I would choose by how good the safety net is. Without solid tests, monitoring and a quick rollback, automatic deployment only makes accidents faster. For a payment system or a regulated product I may keep an approval. But I'd still deploy often, because ten small deploys are safer than one big one.

### Q2. What should run on a pull request, and what only after the merge?

On a pull request: everything that tells if the change is correct and that finishes in about ten minutes. Formatting, lint, types, unit and API tests with a real Postgres, and the migration check. These are required for merging.

After the merge: the image build with push, the scan, the deploy, and the smoke test. They need write permissions, so they shouldn't run for code that nobody has reviewed.

Slow things, such as load tests or a full end-to-end suite, run at night or before a large release. They inform us, but they don't block each change.

If the Dockerfile changed, I also build the image on the pull request, without pushing it.

### Q3. Why test against real Postgres and not SQLite?

Because the bugs I care about are in the differences. SQLite has other types, weaker checks, one writer at a time and no row locks like `FOR UPDATE`. JSONB operators, `ON CONFLICT` details, time zones and isolation behave differently. Tests would be green and production would fail.

The old argument was speed. A Postgres container starts in a few seconds, and with a transaction rollback after each test, hundreds of tests stay fast.

So the pipeline starts Postgres as a service container with the same major version as production, runs the real migrations on it, and then the tests. That also tests the migrations on every pull request for free.

### Q4. How do you make a slow pipeline faster?

I measure first. GitHub shows the time of each step, and usually one or two steps take most of it.

The common fixes, in order: cache downloads with a key from the lock file, run independent jobs in parallel, cache image layers, and cancel old runs when someone pushes again. Then the tests: `--durations=10` shows the slow ones, and they often wait in a `sleep` or create too much data. After that I run them in parallel with pytest-xdist, one database per worker.

Ten minutes is my limit for a pull request. Above that, people start other work while they wait, collect changes into bigger pull requests, and the reviews get worse.

### Q5. How does the pipeline get access to AWS?

With OIDC and no stored key. The job asks GitHub for a signed token that describes it: repository, branch or environment. AWS trusts GitHub as an identity provider, checks the token, and returns temporary credentials for one role.

I set it up with three limits. The trust rule names the exact repository and the `production` environment, without a wildcard. The environment allows only `main`. And the role itself can only do what the deploy needs, not everything in the account.

The advantage over an access key is that nothing long-lived exists. A copied token is useless after a short time, there is nothing to rotate, and the cloud's audit log shows which repository and run used the role.

### Q6. What is wrong with this workflow?

```yaml
on: pull_request_target
jobs:
  greet:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          allow-unsafe-pr-checkout: true
      - run: pip install -r requirements.txt && pytest
      - run: echo "Thanks for ${{ github.event.pull_request.title }}"
```

It gives a stranger my secrets. `pull_request_target` runs with the rights of the base repository, including secrets, even for a pull request from a fork. Then it checks out the code of that fork and runs it. Whoever opens the pull request controls `requirements.txt` and the tests. Version 7 of `checkout` refuses this by default, and here someone has switched the protection off.

The last line has a second hole. The title is pasted into the shell script, so a title can contain a command.

The fix is the normal `pull_request` event, which gives a fork no secrets and a read-only token. The title goes through an environment variable. If I really need the powerful event, for example to add a label, that workflow must never run code from the pull request.

### Q7. A deploy went wrong. Roll back or fix forward?

Roll back first, almost always. It is quick, and it returns to a state that we know worked. A fix written under pressure is untested and can add a second problem. When users are safe, we have time to understand.

For this, rollback has to be boring: run the deploy job again with the previous digest. No new build, no special script that nobody has used for months. I like to practise it on a normal day.

I fix forward when going back is worse. For example, the new version already wrote data that the old version can't read, or the change was a security fix.

If the feature is behind a flag, I need neither. I turn it off.

### Q8. Where do database migrations fit in the pipeline?

Between the build and the rollout, as one separate step that runs once. If it fails, the deploy stops, and the old version continues with a schema it understands.

I don't run them when the app starts. With several servers they would start together, a slow migration would look like a failing health check, and the app would need rights to change tables. The migration step gets its own database user.

The condition is that each migration works with the old code, because it is still running at that moment. So I add things first and remove them in a later deploy.

I also set a `lock_timeout`, so a migration that can't get its lock gives up after a few seconds instead of stopping all queries. The pipeline can then try again.

### Q9. Two people merge within one minute. What can go wrong in the deploy?

Two deploys could run together: two migrations at once, and servers with a mix of three versions. The slower run could even finish last and put the older code in production.

I give the deploy job a concurrency group, so only one runs. The next one waits. GitHub keeps one waiting run by default and replaces it with a newer one. That fits here, since the newest commit contains the others.

I would not cancel a running deploy, because it could stop in the middle of a migration or a rollout.

There is a second problem that is not in the deploy: both pull requests were green alone, but they break together. A merge queue solves it. It tests each change on top of the ones before it, before they reach `main`. I'd add it when this really happens, not for a team of three.

### Q10. How do you protect the pipeline itself?

I treat it as a production system, because it can write to production.

- **Least privilege.** The default token is read-only. Only the build job can write images, only the deploy job can ask for cloud access.
- **Locked actions.** A lock file or full commit hashes, updated by a bot, and a short list of allowed publishers.
- **No long-lived keys.** OIDC wherever the target supports it.
- **Untrusted input.** No pull request text in shell scripts, no secrets for forks.
- **Review.** Changes in `.github/` need approval from the owners of the pipeline.

If I hear that an action we used was compromised, I don't discuss whether it touched us. I list the runs in that time, count every secret they could see as leaked, and rotate them.

> [!SENIOR]
> Name the trade-off of cooling-off periods. Waiting a few days before you accept a new version of an action or package avoids most attacks, since most are found within hours or days. But security fixes must have a way around the wait.

### Q11. How would you release a risky change to an API that millions of phones use?

I separate the deploy from the release. The code goes out behind a flag, switched off, in small pull requests. That deploy should change nothing.

Then I turn it on for our own accounts, then 1%, 10%, 50%, with a pause at each step. At every step I compare error rate, latency and one business number, such as completed orders, between users with and without the flag. I decide before I start which numbers mean stop.

If the risk is in the code that everyone runs, such as a new framework version, a flag doesn't help. There I use a **canary**: a few servers get the new version and a small part of the traffic.

With phones there is one more rule. Old app versions call the API for months, so the response must stay compatible for them. A contract test with recorded requests of old versions belongs in the pipeline.

### Q12. The team deploys once every two weeks, on a fixed day, and it is always stressful. What would you change?

The stress comes from the size. Two weeks of changes arrive together, so nobody knows which one broke something. More careful testing makes it slower and the pile bigger.

I'd start with trust, not with speed. First, make rollback one button, and use it once when nothing is burning. Second, a smoke test after the deploy and alerts on error rate, so we notice before the customers do. Third, find what is done by hand on release day and automate that.

Then I increase the frequency step by step: every week, twice a week, then each merge. Branches get smaller at the same time, with flags for unfinished work.

I would show progress with a few numbers: how often we deploy, how many deploys need a repair, and how long the repair takes. And I'd listen to the people who fear it. They usually know about the one fragile job that nobody wrote down.

> [!SENIOR]
> Interviewers listen for the order: recover quickly first, then go faster. A team that deploys daily without monitoring has not improved.

### Q13. CI is green, but production breaks. How do you react as a lead?

After the rollback I ask which difference between CI and production let it through. Usually it is one of four: configuration, data, load, or another system.

Configuration problems are found by validating all settings at start-up, so a missing variable stops the deploy before traffic arrives. Data problems need tests with realistic rows, or a migration test on a recent copy. Load problems appear in a load test or a canary. For another system I add a contract test or a better timeout.

I would not answer with "more tests" in general. Each incident gives one precise check, at the cheapest level that would have found it. What can't be found before production needs small steps and quick detection.

## Problem solving

### Problem 1: Deploy with automatic rollback

Write a function that deploys a new image, checks it, and goes back to the old one if the check fails. It must be clear at the end which image is running. What should happen if the rollback fails too?

#### Solution

Keep the platform behind two small functions, so that the logic can be tested without a cloud:

```python
from collections.abc import Callable


class RollbackFailed(Exception):
    """Production is in an unknown state: wake a person."""


def release(
    new: str,
    old: str,
    deploy: Callable[[str], None],
    healthy: Callable[[str], bool],
) -> str:
    """Deploy `new`. Return the image that is live at the end."""
    try:
        deploy(new)
        if healthy(new):
            return new
        reason = "health check failed"
    except Exception as e:
        reason = f"deploy failed: {e}"

    print(f"rolling back to {old}: {reason}")
    deploy(old)
    if not healthy(old):
        raise RollbackFailed(reason)
    return old
```

```python
running = []
print(release("v2", "v1", running.append, healthy=lambda image: True))
print(release("v3", "v2", running.append, healthy=lambda image: image == "v2"))
print(running)

try:
    release("v4", "v2", running.append, healthy=lambda image: False)
except RollbackFailed as e:
    print("page someone:", e)
```

```text
v2
rolling back to v2: health check failed
v2
['v2', 'v3', 'v2']
rolling back to v2: health check failed
page someone: health check failed
```

Points to say aloud:

- The pipeline must still end **red** after a successful rollback. The change is not live, and somebody has to look.
- If the rollback fails, stop. The cause is probably outside the image: the database, a secret, a provider. More automatic attempts add noise.
- `old` must be the image that was **really** running, read from the platform before the deploy, not "the commit before this one".
- The database was already migrated. This works only because the migration is compatible with the old code.

### Problem 2: From 24 minutes to under 10

A pull request pipeline runs in one job: install 3 min, lint 1, types 2, tests 12, image build 6. Total 24 minutes. The team wants less than 10. What do you change, and what do you expect?

#### Solution

Write the numbers down first, then attack the longest path:

| Change | Before | After |
| --- | --- | --- |
| Cache uv downloads by lock file | 3 min | about 0.5 min |
| Split into three parallel jobs | sum of all | the longest job |
| Tests on 4 processes | 12 min | about 4 min |
| Image build: layer cache, own job | 6 min | 1 to 2 min |

With parallel jobs only the longest one counts. That is the test job: about 0.5 for the install, 0.5 to start Postgres and migrate, and 4 for the tests. So about 5 to 6 minutes in total.

These are estimates, and two of them often disappoint. Four processes rarely give a factor of four, because a few slow tests decide the end. And the cache helps only when the lock file didn't change.

The order I would do it in: parallel jobs and caches first, since it is an hour of work in one file. Then `pytest --durations=20`. If ten tests take half the time, fixing them beats every other idea. Parallel tests come last, because they need one database per process and show hidden dependencies between tests.

Mention the cost as well: parallel jobs use more runner minutes, since each one installs again.

## Recap

- CI proves that a small change is good. Delivery keeps `main` ready. Deployment sends it to users.
- Run lint, types, tests with real Postgres and the migration check on every pull request, in about ten minutes.
- Build one image, scan it, and move the same digest through all environments.
- Use OIDC with an exact subject and an environment rule. Store no cloud keys.
- Lock third-party actions, give each job only the rights it needs, and give pull requests no secrets.
- Migrate once, before the new code, and always compatible with the old code.
- Let one deploy run at a time. Check the version after it, not only the status code.
- Roll back code with the previous digest. Don't roll back data.
- Recover quickly first, then deploy more often.
