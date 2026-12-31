---
title: GitHub Actions in Depth
summary: "How a workflow file becomes running jobs: events, expressions, skipped jobs that count as green, token permissions, OIDC to AWS, reusable workflows, matrix, concurrency and script injection."
level: advanced
tags: [github-actions, ci-cd, oidc, reusable-workflows, security]
checked: 2026-12-27
---

## Overview

The team grew tired of listing nine required checks in the settings, so somebody added one job that waits for all the others. Only this one is required for a merge. It looks tidy, and the review took a minute.

```yaml
  all-green:
    needs: [lint, test, build]
    runs-on: ubuntu-slim
    steps:
      - run: echo "All checks passed"
```

A week later a pull request is merged with failing tests. The page showed a red `test`, a grey `all-green`, and an active merge button.

When a job fails, the jobs that need it are **skipped**. For a required check, GitHub accepts three results: success, neutral and skipped. So the gate only blocks when everything is fine, and in the one case it was made for, it steps aside.

**GitHub Actions** is the CI/CD system built into GitHub. A **workflow** is a YAML file in `.github/workflows`, an **event** starts it, and **jobs** run on machines called runners. The file looks simple, but several systems read it, each at another moment, and most strange behaviour comes from there.

Interviewers often hand you a workflow and ask what it does when something goes wrong. They ask how a job gets into AWS without a stored key, how you share one pipeline between forty repositories, and how a pull request title can run a command.

## How it works under the hood

### Which file runs, on which commit

An event decides more than "when". It also decides which version of the workflow file is used, which commit is checked out, and which rights the run has.

| Event | Commit you test | Good to know |
| --- | --- | --- |
| `push` | The pushed commit | Can filter by branch, tag, path |
| `pull_request` | A test merge of the branch into the base | Forks get no secrets and a read-only token |
| `merge_group` | The queue's temporary branch | Needed for required checks in a merge queue |
| `schedule` | Latest commit of the default branch | Can be late, or dropped under high load |
| `workflow_dispatch` | The branch you choose | The start button, with up to 25 inputs |

In a `pull_request` run, `github.sha` is that **test merge**, not your last commit. It's useful, because you test the combination. But an image tagged with it belongs to a commit that will never be on `main`. And if the branch has a conflict, no test merge exists, so the workflow doesn't start at all.

There is also `pull_request_target`, which runs with the rights of the base repository. It's the most dangerous event, and the Securing the Pipeline topic explains why.

### Three readers of one line

```yaml
      - if: ${{ github.ref == 'refs/heads/main' }}
        run: echo "Hello $NAME from ${{ github.actor }}"
```

1. GitHub's server reads the file, plans the jobs, and checks `if` for whole jobs.
2. The runner replaces every `${{ }}` with **text**, before any command exists.
3. The shell receives the finished script and only now looks at `$NAME`.

This order explains three things. `env` and `secrets` can't be used in the `if` of a **job**, because at that moment there is no job yet. A `${{ }}` value isn't a shell variable, so quoting rules don't protect it. And a value that contains shell code *becomes* shell code, which is the script injection we come to below.

### Success is hidden in every if

Each `if` without a status function has an invisible `success() &&` in front. So a clean-up step with `if: github.ref == 'refs/heads/main'` doesn't run after a failure. You must say it: `failure()`, `always()` or `!cancelled()`.

The same rule works between jobs, and that is what broke the gate in the opening. A gate has to run always and look at the results itself:

```yaml
  all-green:
    if: ${{ always() }}
    needs: [lint, test, build]
    runs-on: ubuntu-slim
    timeout-minutes: 2
    steps:
      - env:
          RESULTS: ${{ toJSON(needs) }}
        run: jq -e 'all(.[]; .result == "success")' <<< "$RESULTS"
```

`jq -e` exits with 1 when the answer is false. So `failure`, `cancelled` and `skipped` all turn the gate red. If one of your jobs is skipped on purpose, allow that by name, not in general.

### The token of a job

Each job gets its own **`GITHUB_TOKEN`**, a short-lived key for this repository. It dies when the job ends. What it may do is set by `permissions`.

Two rules matter. If you name one permission, all the others become `none`. And a block on a job replaces the one of the workflow. So the safe pattern is: `contents: read` at the top, and more rights only in the job that needs them.

What this token does usually **starts no other workflow**. A job that pushes a tag with it will not trigger the release workflow that listens for tags. GitHub does this to prevent endless loops. You can call the release workflow directly, start it with `workflow_dispatch`, or use the token of a GitHub App.

### From a job to AWS without a key

With **OpenID Connect (OIDC)**, GitHub signs a small document that says who the job is. AWS checks the signature and hands out credentials for a short time. The CI/CD Pipelines topic in the Python track shows the exchange step by step. Here is what the decision is made of:

```json
{
  "iss": "https://token.actions.githubusercontent.com",
  "aud": "sts.amazonaws.com",
  "sub": "repo:example@1001/shop@2002:environment:production",
  "ref": "refs/heads/main",
  "event_name": "push"
}
```

The trust policy of the AWS role compares at least `aud` and `sub`:

```json
"Condition": {
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
    "token.actions.githubusercontent.com:sub":
      "repo:example@1001/shop@2002:environment:production"
  }
}
```

The `sub`, the **subject**, changes its shape with the job:

```mermaid
flowchart TD
  A["Does the job name an environment?"] -->|yes| B["ends in environment:production"]
  A -->|no| C["Pull request event?"]
  C -->|yes| D["ends in pull_request"]
  C -->|no| E["ends in ref:refs/heads/main"]
```

As soon as the job says `environment: production`, the branch is gone from the subject.

So a deploy can work for months and fail with "Not authorized to perform sts:AssumeRoleWithWebIdentity" on the day when somebody adds an environment. The numbers after `@` are fixed ids. Repositories created, renamed or transferred after 15 July 2026 have them, older ones don't unless they opt in.

> [!SENIOR]
> Once the subject names the environment, the branch check has moved. The environment's own rule, "only `main` may deploy here", is now part of your cloud security. Anybody with admin rights on the repository can remove that rule and reach production. Since early 2026 AWS can check more claims: add `ref` to the policy to demand `main` as well, or `job_workflow_ref` to accept only the platform team's deploy workflow.

### Reusable workflow or composite action

Two ways to share, and they work on different levels.

| | Composite action | Reusable workflow |
| --- | --- | --- |
| Shares | Some steps | Whole jobs |
| Runs | Inside your job, on your runner | As its own jobs |
| Secrets | Only what you pass as input | Passed, or `secrets: inherit` |
| Use it for | "Set up Node and install" | "Build, scan and deploy a service" |

A **composite action** saves typing. A **reusable workflow** can enforce something: the platform team owns the deploy job, with its environment, its permissions and its order of steps, and the product teams only pass an image. Permissions can only shrink on the way down. The caller must grant at least what the called workflow needs.

## In practice

### A checked start

```yaml
name: ci
on:
  pull_request:
  merge_group:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ci-${{ github.head_ref || github.run_id }}
  cancel-in-progress: true
defaults:
  run:
    shell: bash
jobs:
  test:
    runs-on: ubuntu-26.04
    timeout-minutes: 15
    strategy:
      fail-fast: false
      matrix:
        node: [24, 26]
        shard: [1, 2]
    steps:
      - uses: actions/checkout@v7
        with: { persist-credentials: false }
      - uses: actions/setup-node@v7
        with: { node-version: "${{ matrix.node }}", cache: npm }
      - run: npm ci
      - run: npm test -- --shard=${{ matrix.shard }}/2 | tee report.txt
```

- `shell: bash` as a default brings `pipefail`. Without it, the last line is green when the tests fail, because `tee` succeeded.
- The **matrix** makes four jobs, one per combination. By default one failure cancels the others. `fail-fast: false` shows whether it breaks on both Node versions or on one.
- `timeout-minutes`, since the default is six hours.
- `ubuntu-26.04` and not `ubuntu-latest`. The label `latest` moved to 26.04 in autumn 2026, in the middle of a normal week.

The samples on this page use version tags because they're readable. In a real repository, lock them to full commit hashes or with a lock file.

### One deploy workflow for every service

The file `deploy.yml` belongs to the platform team. `workflow_call` makes it callable:

```yaml
name: deploy
on:
  workflow_call:
    inputs:
      image: { type: string, required: true }
      environment: { type: string, required: true }
permissions:
  contents: read
  id-token: write
jobs:
  deploy:
    runs-on: ubuntu-26.04
    timeout-minutes: 20
    environment: ${{ inputs.environment }}
    concurrency:
      group: deploy-${{ inputs.environment }}
    steps:
      - uses: actions/checkout@v7
      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: ${{ vars.DEPLOY_ROLE }}
          aws-region: eu-west-1
      - run: ./ci/deploy.sh "$IMAGE"
        env:
          IMAGE: ${{ inputs.image }}
```

And this is what a service in another repository writes, after its build job:

```yaml
  production:
    needs: [build, staging]
    permissions: { contents: read, id-token: write }
    uses: example/platform/.github/workflows/deploy.yml@v3
    with:
      environment: production
      image: ${{ needs.build.outputs.image }}
```

`vars.DEPLOY_ROLE` is a variable of the environment, so staging and production get different roles from the same file. `id-token: write` only allows the job to ask for the signed document. It writes nothing.

The checkout brings the **service's** repository, so `ci/deploy.sh` is a file that the product team can change. If the platform team must own that step too, it ships it as an action.

The `concurrency` group without `cancel-in-progress` lets one deploy run at a time. By default one more may wait, and a newer one replaces the waiting one. That suits deployments of a whole version. If every run must happen, for example one per customer, `queue: max` lets up to 100 wait in order.

### A matrix that knows what changed

In a repository with several apps, a small first job makes the list for the matrix:

```yaml
      - id: find
        run: |
          apps=$(git diff --name-only "origin/$BASE...HEAD" -- apps/ |
            cut -d/ -f2 | sort -u | jq -Rnc '[inputs]')
          echo "apps=$apps" >> "$GITHUB_OUTPUT"
        env:
          BASE: ${{ github.base_ref }}
```

For a branch that touched two apps, `apps` is `["api","web"]`. `$GITHUB_OUTPUT` is a file: what a step writes there becomes an output. The job passes it on through its own `outputs`, and the next job uses it:

```yaml
  test:
    needs: changes
    if: ${{ needs.changes.outputs.apps != '[]' }}
    strategy:
      matrix:
        app: ${{ fromJSON(needs.changes.outputs.apps) }}
```

The `if` is needed because an empty matrix is an error. The checkout of the first job needs `fetch-depth: 0`, or Git can't find the merge base. And a shared folder, such as `libs/`, must select every app that uses it. That's the line people forget.

### The issue title that runs a command

```yaml
      - run: echo "New issue ${{ github.event.issue.title }}"
```

Anyone may choose the title of an issue. Take the harmless title `Menu"; echo SECOND COMMAND; echo "`. The runner pastes it in, and the shell gets this:

```text
echo "New issue Menu"; echo SECOND COMMAND; echo ""
```

It prints `SECOND COMMAND`. A stranger has run a command on your runner, next to the job's token and secrets. The same is true for branch names, commit messages, comments and pull request texts.

The fix is to hand the value over as data:

```yaml
      - env:
          TITLE: ${{ github.event.issue.title }}
        run: echo "New issue $TITLE"
```

Now the shell reads the variable after it has parsed the script, so the text stays text. The linter `actionlint` finds this mistake. Let it check every change to a workflow file. If it calls a new runner label unknown, list the label in `.github/actionlint.yaml`.

## Pitfalls and interview traps

> [!TRAP]
> **A gate job without `always()`.** It's skipped when a needed job fails, and a skipped required check doesn't block the merge. Run it always and check `needs.*.result` yourself.

> [!TRAP]
> **Path filters on a required workflow.** If the whole workflow is filtered out, its check stays "pending" for ever and the pull request can't be merged. If only a job is skipped by `if`, it counts as passed. So start the workflow always, and decide inside.

> [!TRAP]
> **Adding `environment:` breaks the AWS login.** The OIDC subject now ends in the environment, not in the branch. Change the trust policy together with the workflow.

> [!TRAP]
> **`${{ }}` with user text inside `run`.** It's pasted before the shell starts, so quotes don't help. Use `env:` and a quoted variable.

> [!TRAP]
> **Expecting a tag pushed by the workflow to start another workflow.** Events made with `GITHUB_TOKEN` normally start nothing. Call the second workflow directly or use a GitHub App token.

## Interview questions

### Q1. What are workflows, jobs, steps and actions in GitHub Actions?

A workflow is a YAML file in `.github/workflows`. An event starts it: a push, a pull request, a timer or a button.

It contains jobs. Each job gets its own machine, a runner, and jobs run at the same time unless one says that it `needs` another. They share no files. Data moves through outputs for short text, artifacts for files, and caches for things that can be downloaded again.

A job contains steps, which run in order on the same machine. A step is either a shell command or an action, which is a reusable step from a repository.

An action is somebody else's code that runs with the rights of my job. So I treat a new one like a new dependency: who maintains it, and which exact version runs.

### Q2. A pull request was merged although the tests failed. The only required check is a job that needs all the others. What happened?

The required job was skipped. When a needed job fails, jobs that depend on it don't run, and GitHub treats a skipped required check like a passed one. So the gate blocked nothing.

The gate must run in every case: `if: ${{ always() }}`. Then it has to look at the results of the jobs in `needs` and fail unless each one is `success`. I count `cancelled` and `skipped` as failure too, with a named exception if a job may be skipped on purpose.

To be sure, I'd open a pull request with a broken test and see the merge button turn off. A gate is code, and it should be seen failing once.

### Q3. How does a GitHub Actions workflow get access to AWS without stored keys?

The job asks GitHub for a signed identity token. For that it needs the permission `id-token: write`. The token says which repository and which branch or environment is running. The job sends it to AWS STS. AWS checks GitHub's signature, compares the claims with the trust policy of the role, and returns temporary credentials.

What matters is the condition on the subject. I name the exact repository and the environment and use `StringEquals`. With a wildcard like `repo:example/*`, every repository of the organisation could deploy.

Then I limit the role itself to what a deploy needs, and restrict the environment to the `main` branch.

If the login fails, I look at the real subject first. Its form changes when an environment is added, and newer repositories have numeric ids in it.

### Q4. When do you use a composite action, and when a reusable workflow?

A composite action groups steps. It runs inside my job, on the same machine and disk, so it's right for setup: install the language, restore the cache, install packages.

A reusable workflow contains whole jobs. It chooses its own runner, permissions and environment. I use it when the order or the rules matter, for example a deploy that always checks a signature, runs in the production environment, and does one deployment at a time.

For a platform team the second one is the stronger tool, since the product team can't leave a step out or change one.

Both need versions. If forty repositories call `deploy.yml@main`, each of my changes reaches all of them at once.

### Q5. What is wrong with this workflow?

```yaml
name: release
on:
  push:
    tags: ["v*"]
permissions: write-all
jobs:
  notes:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: ./build.sh && ./publish.sh
      - run: |
          curl -s -X POST https://chat.example.com/hook \
            -d "Released: ${{ github.event.head_commit.message }}"
```

The worst part is the commit message inside `run`. It's pasted into the script, so a message with quotes can break the command or add another one. It belongs in `env:`, and the body should be built with `jq`, so that it's valid JSON as well.

`write-all` gives the token every right in the repository, to code from the checkout, the build and all its dependencies. Publishing needs one or two rights.

`curl -s` returns 0 even when the server answers 500, so a failed message looks fine. `--fail` changes that. There is no `timeout-minutes`, and `ubuntu-latest` changes its operating system without asking.

Building and publishing in one job means the publishing rights are there while the build runs. I'd split them. And if a workflow with the default token creates the tag, this one never starts.

### Q6. How do you control what happens when two runs start at the same time?

With `concurrency`. Runs or jobs with the same group name don't run together.

For pull requests I use the branch name as group and set `cancel-in-progress: true`. A new push makes the old result worthless, so cancelling saves money and time.

For a deployment I use one group per environment and don't cancel. A deployment that is stopped halfway can leave a mix of versions or a half-done migration. The next run waits. By default only one can wait, and a newer one replaces it, which is right if each version contains the ones before it.

If each run does different work, that replacement would lose work without any error. Then I use `queue: max`, or a real queue outside of the pipeline.

One trap: if a workflow and the reusable workflow it calls build the same group name, they wait for each other, and GitHub cancels the run as a deadlock.

### Q7. How does caching work in GitHub Actions, and what are its limits?

`actions/cache` or a setup action saves a folder under a key at the end of a successful job, and restores it at the start of a later one. The key normally has the operating system and a hash of the lock file. An entry is never changed. For new content you need a new key. `restore-keys` finds the newest entry with a similar name, so after one changed package I don't start from zero.

There's a scope. A run can read caches of its own branch, the default branch, and for a pull request the base branch. It can't read those of a sibling branch. So `main` should fill the cache, or each new branch starts cold.

The default size is 10 GB per repository, and entries that nobody used for seven days are removed.

Because it can disappear at any time, I never use it to pass results between jobs. And I keep in mind that a cache is input from an earlier run, so a release build doesn't restore one from less trusted runs.

### Q8. What do environments add, compared with repository secrets?

A repository secret is available to every workflow in the repository, on any branch. Someone with write access can push a branch with a changed workflow and print or send it.

An environment has its own secrets and variables and its own rules: which branches may use it, how long to wait, who has to approve. A job gets the secrets only after the rules pass. So a feature branch can't read the production credentials, even if it changes the workflow.

It also appears in the OIDC subject, so the cloud can demand it, and it gives a history of what was deployed where.

The limits: required reviewers in private repositories need the Enterprise plan. And repository admins can change the rules, so for strict separation the deployment has to live where product teams have no admin rights.

### Q9. A deployment to AWS worked for a year. Today it fails with "Not authorized to perform sts:AssumeRoleWithWebIdentity". Nobody touched AWS. How do you investigate?

This message means that AWS got a token but the trust policy of the role didn't accept it. It's not about the permissions of the role.

So something on the GitHub side changed. I compare the workflow file with the last good run. Typical causes: someone added `environment: production`, so the subject ends in the environment instead of the branch. The job moved to a tag or a manual start on another branch. Or the repository was renamed or transferred. Then the subject has a new name, and since July 2026 also numeric ids.

I look at the real subject instead of guessing. CloudTrail records the failed call with the identity it saw, and the job can print the decoded subject of its token, never the token itself.

Then I correct the trust policy with the exact value. I would not "fix" it with a wildcard in the evening, because that stays for ever.

### Q10. How would you give forty repositories the same good pipeline?

I'd offer reusable workflows from one repository: one for tests per language, one for building an image, one for deploying. A service then has about twenty lines that say what is special about it.

Versions are the key decision. Teams call a fixed version, and a bot proposes updates. Security fixes must be quick, so I need to know which repository uses which version, with a simple report.

Rules that must hold everywhere don't belong in a template that people may copy and change. I put them in organisation rulesets: required checks, allowed actions, locked versions. And the cloud side accepts deployments only from the production environment.

I'd leave a way out. A team with special needs may write its own jobs, as long as the required checks pass. If many take that way, my template is wrong.

> [!SENIOR]
> A change to a shared workflow is a production change for forty teams. Say how you roll it out: a test repository that uses every feature, two friendly teams, then the rest within a week, and a tag to go back to.

### Q11. A nightly workflow should run at 02:00. Some mornings the report is missing. What are the possible reasons?

A schedule in GitHub Actions is a wish, not a guarantee. Runs can start late when the service is busy, and under high load some are dropped. Full hours are the busiest, so I would first move it to something like 02:17.

Other causes: scheduled runs only exist for the default branch, so a change on another branch does nothing. In a public repository, schedules are switched off after 60 days without activity. Times are UTC unless a time zone is set, so "02:00" may be another hour than expected.

If the report matters, I don't rely on the timer. The job tells a monitor that it finished, and the monitor alerts when this message is missing by 04:00. A failed run can report itself. A run that never started can't.

### Q12. How do you review a change to a workflow file?

I read it as code that has production rights. My questions, in order:

- **Who can start it?** Which event, and can a stranger choose any of the input?
- **What can it reach?** Permissions, environment, secrets, runner.
- **What code does it run?** New actions, their versions, install scripts.
- **How does it fail?** `pipefail`, the timeout, the conditions, and whether a skipped job can look green.
- **What if it runs twice, or two at once?**

A tool does the simple part. `actionlint` finds wrong contexts and untrusted text in scripts, and it runs as a check on every change in `.github/`.

I also want an owner. A `CODEOWNERS` rule sends these files to people who know them.

And I ask for proof: a link to a run where the new check was red.

## Problem solving

### Problem 1: Which jobs run, and can it be merged?

```yaml
jobs:
  lint:
    runs-on: ubuntu-26.04
    steps: [{ run: ./ci/lint.sh }]
  test:
    runs-on: ubuntu-26.04
    steps: [{ run: ./ci/test.sh }]
  report:
    needs: [lint, test]
    if: ${{ github.event_name == 'pull_request' }}
    runs-on: ubuntu-26.04
    steps: [{ run: ./ci/report.sh }]
  clean:
    needs: test
    if: ${{ always() }}
    runs-on: ubuntu-26.04
    steps: [{ run: ./ci/clean.sh }]
```

On a pull request, `lint` passes and `test` fails. `lint`, `report` and `clean` are the required checks. What runs, what does the page show, and can it be merged?

#### Solution

| Job | Result | Why |
| --- | --- | --- |
| lint | success | It ran |
| test | failure | It ran |
| report | skipped | Its `if` has a hidden `success()`, and `test` failed |
| clean | success | `always()` runs it, and its own script worked |

All three required checks are fine for GitHub: success, skipped, success. So **the pull request can be merged with failing tests**. The one job that failed isn't in the list.

The smallest fix is to require `test`. The better one is a single gate job that needs all of them, runs with `always()`, and checks each result. Then a job that somebody adds next month must be put into `needs`, and the settings stay the same.

A note on `report`: if it should post the results of failed tests, which is when people want it, its condition must be `${{ !cancelled() && github.event_name == 'pull_request' }}`.

### Problem 2: Give only main the right to deploy

A repository has a role for AWS with the condition `StringLike`, `repo:example/shop:*`. Every engineer has write access. Show how a branch could deploy to production today, then close it without slowing anybody down.

#### Solution

Anyone can push a branch with a changed workflow that asks for a token and assumes the role. The subject is then `repo:example/shop:ref:refs/heads/any-name`, and the star accepts it. No review is needed, because the workflow runs from the branch.

Close it in three places:

1. **GitHub:** create the environment `production`, allow only the branch `main`, and protect `main` with a review and required checks.
2. **Workflow:** the deploy job says `environment: production`.
3. **AWS:** change the condition to `StringEquals` with exactly `repo:example/shop:environment:production` (a new repository has ids in it).

Do it in an order that doesn't stop deployments. First add the new subject to the trust policy next to the old one. Then merge the workflow change and deploy once. Then remove the old line.

Test the closed door as well: push a branch whose workflow tries to assume the role, and see it refused. A branch that names `environment: production` is stopped by GitHub before the job starts. One that doesn't is refused by AWS.

## Recap

- The event decides the commit, the file version and the rights, not only the time.
- `${{ }}` is replaced by text before the shell starts. User text goes through `env:`.
- Every `if` contains a hidden `success()`. Skipped required checks count as passed, so a gate needs `always()` and its own check of the results.
- Name permissions explicitly: read at the top, more only in one job.
- In OIDC, the subject is the security. It changes when you add an environment.
- Composite actions share steps. Reusable workflows share jobs with their rules.
- Cancel old pull request runs, never a running deployment.
- `shell: bash` gives you `pipefail`. Set a timeout on every job.
- Events made with `GITHUB_TOKEN` normally start no other workflow.
- Monitor scheduled jobs from outside. A run that didn't start can't complain.
