---
title: GitLab CI and Jenkins
summary: "One pipeline written for GitLab and for Jenkins: how each decides what runs, where they differ from GitHub Actions, the traps in both, and how to leave Jenkins without stopping releases."
level: core
tags: [gitlab-ci, jenkins, ci-cd, migration, runners]
checked: 2026-12-27
---

## Overview

Since the last change to `.gitlab-ci.yml`, every push to an open merge request starts two pipelines. Both run the same tests on the same commit. The runners are busy, the merge request shows two results, and sometimes one is green and one is red.

```yaml
test:
  script: ./ci/test.sh
  rules:
    - if: $CI_COMMIT_TAG
      when: never
    - when: always
```

The author wanted "always, except for tags". GitLab reads something wider. A push to a branch with an open merge request is **two events**: a branch was pushed, and a merge request was updated. `when: always` agrees to both, so there are two pipelines.

GitHub Actions, GitLab CI and Jenkins do the same work: run commands on machines after a change. They disagree about who decides what runs, where it's written, and who keeps the machines alive. **GitLab CI** is part of GitLab and reads one YAML file. **Jenkins** is a server that you run yourself, extended with plugins, and its pipelines are code in the Groovy language.

Interviewers don't expect you to know all three by heart. They want to see that you can carry your knowledge over: "you know GitHub Actions, here is a Jenkinsfile, what does it do?" In many larger companies the honest version of this question is "we have 300 Jenkins jobs, what would you do with them?"

## How it works under the hood

### The same words, mapped

| GitHub Actions | GitLab CI | Jenkins |
| --- | --- | --- |
| Workflow file | `.gitlab-ci.yml` | `Jenkinsfile` |
| Job, `needs` | Job, `stage`, `needs` | `stage`, `parallel` |
| Runner | Runner | Agent |
| Action, reusable workflow | `include`, component | Plugin, shared library |
| `if` | `rules` | `when` |
| Environment | Environment | `input`, credentials folder |
| Secret | CI/CD variable | Credential |
| `concurrency` | `resource_group`, `interruptible` | `disableConcurrentBuilds` |
| `id-token: write` | `id_tokens` | A plugin |

Most of a pipeline moves over without thinking. The rows that cause work are the reuse, the secrets, and everything that Jenkins solves with a plugin.

### GitLab decides before anything runs

When something happens, the GitLab server reads the whole file once and decides two things: is there a pipeline at all (`workflow: rules`), and which jobs are in it (`rules` in each job). Only then do runners start.

`rules` are read from top to bottom, and **the first match wins**. No match means that the job isn't in the pipeline. It isn't skipped or grey, it doesn't exist.

This has a consequence that surprises people. If `deploy` needs `build`, and the rules removed `build`, GitLab refuses to create the pipeline at all. `needs` with `optional: true` is for this case.

The clean way to prevent double pipelines is one decision at the top:

```yaml
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
```

Now a pipeline exists for merge requests and for `main`, and for nothing else. A job without rules runs in every pipeline that this block allows.

### Stages and needs together

GitLab has classic **stages**: all jobs of one stage run side by side, and the next stage starts when all have passed. With `needs`, a job starts as soon as the jobs it names are done, in whatever stage they are.

`needs` also changes which files arrive. By default a job downloads the artifacts of all earlier stages. With `needs`, it gets only those of the jobs it names. A missing file after adding `needs` is almost always this.

### Jenkins: one controller, many agents

```mermaid
flowchart TD
  W["Push event"] --> C["Controller: jobs, plugins, secrets"]
  C --> A["Agent: linux"]
  C --> B["Agent: docker"]
  C --> D["Agent: macOS"]
```

The **controller** holds the configuration, the history, the credentials and the plugins, and it steers each pipeline step by step. **Agents** are the machines that run the commands.

So the controller is one server with everything on it, and with the power to deploy everywhere. Keep builds away from it: set its own number of executors (slots for jobs) to zero. A build that runs on the controller can read the secrets of all other jobs from the disk.

**Plugins** are the strength and the burden. Even Git and pipelines come as plugins. The words you may use in a `Jenkinsfile` depend on what is installed, and each plugin has its own maintainer, its own release dates and its own security notices.

### What upgrades look like

Jenkins needs a current Java. Since the long-term version 2.555.1 of April 2026, controller and agents need Java 21 or 25. Start a current version on the old Java, and it stops with this:

```text
Running with Java 17 from /opt/java/openjdk, which is older than
the minimum required version (Java 21).
Supported Java versions are: [21, 25]
...
```

The container image of the controller brings the right Java. The forgotten part is the **agents**, above all the Mac in a cupboard and the Windows machine that nobody has a password for.

An upgrade that you can trust looks like this: a copy of the controller, the same plugins with fixed versions, ten typical pipelines run on it, and a way back. If nobody dares to upgrade, that isn't a reason to wait. It is the finding.

> [!NOTE]
> **Coming from mobile or backend:** if you know Jenkins from app builds, you probably met "the Mac under the desk". It's the same pattern at any size: a machine configured by hand over years, which works, and which nobody can rebuild.

## In practice

### The pipeline in GitLab

Check, build once, then deploy with a button. First the parts that all jobs share:

```yaml
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH

stages: [check, build, deploy]

default:
  image: node:24-slim
  interruptible: true

test:
  stage: check
  timeout: 15 minutes
  parallel: 4
  cache:
    key: { files: [package-lock.json] }
    paths: [.npm/]
  script:
    - npm ci --cache .npm --prefer-offline
    - ./ci/test.sh "$CI_NODE_INDEX/$CI_NODE_TOTAL"
  artifacts:
    when: always
    reports: { junit: report.xml }
```

- `parallel: 4` starts four copies and gives each one its number. GitHub needs a matrix for that.
- `artifacts: when: always` uploads the report for failed tests too. By default only successful jobs upload, which is the wrong way round for a test report.
- `interruptible: true` lets GitLab stop this job when a newer commit arrives.
- `timeout` stands in the job on purpose. Under `default` GitLab accepts it without an error, but it has no effect: support came in 19.6 behind a feature flag that is off by default (December 2026).

Then the two jobs that exist only on `main`:

```yaml
build:
  stage: build
  image: docker:29
  services: ["docker:29-dind"]
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script: ./ci/build.sh "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA"
  artifacts:
    reports: { dotenv: image.env }

deploy:
  stage: deploy
  needs: [build]
  interruptible: false
  resource_group: production
  environment: { name: production, url: "https://shop.example.com" }
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
      when: manual
  id_tokens:
    AWS_TOKEN: { aud: sts.amazonaws.com }
  script: ./ci/deploy.sh "$IMAGE"
```

`build.sh` writes one line into `image.env`: `IMAGE=...@sha256:...`. The `dotenv` report turns it into a variable of the next job. So the deploy receives the digest, not a tag.

`resource_group` lets one deployment run at a time. `id_tokens` creates the signed identity for AWS, like OIDC in GitHub. Its subject looks like `project_path:shop/api:ref_type:branch:ref:main`.

The service `docker:dind` is a Docker daemon inside the job, and it needs a runner in privileged mode. Such a job can take over the runner machine. Use separate runners for it, or a builder that works without this right.

> [!TIP]
> `when: manual` behaves differently in two places. Inside `rules` it blocks: later stages wait, and the pipeline shows "blocked". Directly on the job it's optional, and the pipeline goes on and turns green without it.

### The pipeline in Jenkins

A **declarative** pipeline has a fixed structure and is the right default. **Scripted** pipelines are free Groovy code and hard to maintain.

```groovy
pipeline {
  agent none
  environment { IMAGE = 'registry.example.com/shop/api' }
  options { disableConcurrentBuilds() }
  stages {
    stage('Checks') {
      failFast true
      parallel {
        stage('Lint') {
          agent { label 'linux' }
          steps { sh './ci/lint.sh' }
        }
        stage('Tests') {
          agent { label 'linux' }
          options { timeout(time: 15, unit: 'MINUTES') }
          steps { sh './ci/test.sh' }
          post { always { junit 'report.xml' } }
        }
      }
    }
```

`agent none` at the top means that each stage asks for its own machine. `post` runs after the stage, whatever happened. The second half builds and deploys:

```groovy
    stage('Build') {
      agent { label 'linux && docker' }
      when { beforeAgent true; branch 'main' }
      steps {
        sh './ci/build.sh "$IMAGE:$GIT_COMMIT"'
        stash name: 'digest', includes: 'image.txt'
      }
    }
    stage('Deploy') {
      agent { label 'deploy' }
      when { beforeInput true; branch 'main' }
      input { message 'Deploy to production?' }
      steps {
        unstash 'digest'
        withCredentials([string(credentialsId: 'deploy-token',
                                variable: 'DEPLOY_TOKEN')]) {
          sh './ci/deploy.sh "$(cat image.txt)"'
        }
      }
    }
  }
}
```

`stash` carries small files from one agent to the next within this run. `beforeAgent true` checks the branch first. Without it, a feature branch takes a Docker agent only to skip the stage. The `input` belongs to the **stage**, so Jenkins asks before it takes an agent. With `beforeInput true` it doesn't ask at all on other branches. Without that line, every feature branch would stop and wait for an answer.

Notice how little of this is about building. Both files call the same scripts in `ci/`. That's what makes a change of system possible.

### Two quotes, two programs

This pipeline has a text parameter, and somebody types `spring sale; echo SECOND COMMAND` into it:

```groovy
environment { NOTE_TEXT = "${params.NOTE}" }
...
sh "echo ${params.NOTE}"
sh 'echo "$NOTE_TEXT"'
```

```text
+ echo spring sale
spring sale
+ echo SECOND COMMAND
SECOND COMMAND
+ echo spring sale; echo SECOND COMMAND
spring sale; echo SECOND COMMAND
```

In **double quotes**, Groovy puts the value into the script before the shell sees it, so the text became a second command. In **single quotes**, the shell gets the name of a variable and reads it itself. It's the same trap as `${{ }}` in GitHub Actions.

The rule for credentials is the same. `sh "deploy --token=${TOKEN}"` writes the secret into the command line, where every process on that machine can see it. Use single quotes, and let the script read the variable.

### Pipes again

The `sh` step runs your line with `-xe`: print each command, stop at an error. It doesn't set `pipefail`, so `make test | tee test.log` is green when the tests fail. Put the pipe into a bash script that starts with `set -euo pipefail`.

## Pitfalls and interview traps

> [!TRAP]
> **`when: always` as the last GitLab rule.** It accepts branch pipelines and merge request pipelines, so each push runs twice. GitLab shows only a warning. Decide once in `workflow: rules` which pipelines exist.

> [!TRAP]
> **`agent any` at the top and `input` inside a step.** The pipeline holds a machine while it waits for a person. Five waiting releases, and nobody can build. Use `agent none` and put `input` on the stage.

> [!TRAP]
> **Double quotes around a Jenkins `sh` command with a secret or user text.** Groovy pastes the value in. Use single quotes.

> [!TRAP]
> **A GitLab secret variable that isn't protected.** Then a job on any branch can read it, and any developer can push a branch that prints it. Mark it protected, so only protected branches and tags get it. "Masked" only hides it in logs.

> [!TRAP]
> **Copying Jenkins jobs one by one into the new system.** You move ten years of workarounds. Move the purpose: scripts first, then two or three templates.

## Interview questions

### Q1. You know GitHub Actions. How is GitLab CI different?

The ideas are the same: a YAML file, jobs on runners, artifacts, caches, environments. Four differences matter in daily work.

GitLab has stages as the default order, and `needs` to go faster than the stages. The server decides at the start which jobs exist, using `rules` with "first match wins". A job without a match isn't in the pipeline.

Reuse works with `include` and components, which merge YAML into my file, while GitHub has actions as separate programs. So in GitLab I can override parts of a template, which is flexible and also a risk for rules that should hold.

And jobs normally run in a container image that I name per job, so I need fewer "install Node" steps.

GitLab also brings registry, packages and environments in one product. That's comfortable, and it makes leaving harder.

### Q2. Every push in GitLab starts two pipelines. Why, and how do you fix it?

A push to a branch with an open merge request can create a branch pipeline and a merge request pipeline. If the rules of the jobs match both, for example with `when: always` at the end, both are created.

I fix it with `workflow: rules`, which decides if a pipeline exists. A common choice is: merge request pipelines, plus branch pipelines on the default branch. If people also want a result before they open the merge request, I allow branch pipelines and block them when `CI_OPEN_MERGE_REQUESTS` is set.

I prefer merge request pipelines as the main ones, because they know the target branch. So "what changed" compares with the right place. And on the paid tiers they can test the merged result.

Afterwards I check that schedules, tags and manual starts still work. A strict `workflow` block removes those too, without an error message.

### Q3. What is wrong with this Jenkinsfile?

```groovy
pipeline {
  agent any
  stages {
    stage('Release') {
      steps {
        sh 'make test | tee test.log'
        input 'Release to production?'
        withCredentials([string(credentialsId: 'api-key', variable: 'KEY')]) {
          sh "./release.sh --key=${KEY} --note='${params.NOTE}'"
        }
      }
    }
  }
}
```

First, failed tests don't stop it. The `sh` step returns the exit code of `tee`.

Second, `input` runs while the job holds an agent. If nobody answers over the weekend, the machine is blocked, because there is no timeout either.

Third, the last line uses double quotes. Groovy writes the key into the command line, where other processes can see it, and the note is pasted into the script. A note with a quote in it can run a command, next to that key.

Fourth, `agent any` may even choose the controller, if builds are allowed there.

I'd use `agent none` with a labelled agent per stage, `input` on its own stage, a bash script with `pipefail`, and single quotes, so that `release.sh` reads both values from its environment.

### Q4. How do you keep secrets safe in GitLab CI?

I try to have none. With `id_tokens` a job gets a signed identity, and AWS or Vault gives short-lived access for it. The condition in the cloud names the project and the branch.

Where a stored secret is needed, I mark the variable as **protected**, so only jobs on protected branches and tags receive it. I limit it to an environment, so a staging job can't see the production value. And I mask it, knowing that this only hides it in logs: a script can still encode and print it.

Then I look at who can reach the protected branch. If everyone can push to `main`, a protected variable protects nothing.

Shared runners are part of it as well. A job in privileged mode can read what other jobs on the same machine have. So production jobs get their own runners.

### Q5. What are controller and agents in Jenkins, and why should no builds run on the controller?

The controller is the server with the web interface, the configuration, the job history, the plugins and the credentials. It plans the work and steers it. Agents are machines that connect to it and run the commands.

A build runs code from the repository and its dependencies. On the controller this code could read Jenkins' own files, including stored credentials and the key that decrypts them. It could also change other jobs. A single bad package would then own every deployment.

There's a practical reason too. A build that fills the disk or the memory stops Jenkins for everyone.

So the controller gets zero executors. Agents are best created per build, as containers or cloud machines, and thrown away. They connect with labels like `linux` or `docker`, and the ones that may deploy are separate from the ones that run tests.

### Q6. What are the good reasons to keep Jenkins?

It runs anywhere, also in a closed network without internet access. It can talk to almost everything: old version control, special hardware, test benches, mainframes. There is no price per minute. And a company may have hundreds of pipelines that work.

A new system wouldn't make those pipelines better by itself. If the pain is slow builds, moving slow builds changes nothing.

The costs are hidden in people: upgrades, plugins, security notices, agents, and one or two colleagues who know why job 212 has a sleep in it. I'd count those hours honestly before I compare it with a bill from GitHub.

If we keep it, I'd run it properly: configuration as code, pipelines in the repositories, temporary agents, a tested upgrade each month, and a small list of allowed plugins. My limit is this: if we can't rebuild the controller from Git in a day, it's a risk, whatever we decide later.

### Q7. How would you move 300 Jenkins jobs to GitHub Actions or GitLab?

I'd start by finding out what they are. In such a list, many haven't run for a year. I'd switch those off, wait a month, and delete them. Often a third of the work disappears here.

The rest I sort by pattern, not by team. Usually a few patterns cover most: build a Java service, build a frontend, run a nightly job. For each pattern I write one good template and prove it with two teams.

Before moving, the logic goes into scripts in each repository, still called by Jenkins. That step is useful even if the migration stops.

Then the move in waves. For a while both systems run the checks, but **only one deploys**. When the new one has been right for two weeks, the deployment moves, and the Jenkins job is locked.

The strange 10% come last. Some get rewritten, some stay on a small Jenkins with an owner and an end date. There are import tools, and they help with simple declarative pipelines, but secrets, scripted pipelines and unusual plugins stay manual work.

### Q8. The Jenkins controller died, and the disk is gone. What now?

First, can we still deploy? The build and deploy scripts are in the repositories, so two trusted people can release an urgent fix by hand, with a second person watching. I'd announce that and stop everything else that can wait.

Then I rebuild. In the good case the configuration is code: an image with fixed plugin versions, the settings in YAML, jobs found by scanning the repositories. A new controller is up in an hour, and only the build history is missing.

In the bad case I restore the backup of the Jenkins home folder on the same version, with the same Java. It contains the key that decrypts the credentials, so a copy without the `secrets` folder is useless.

If neither exists, all credentials must be created again. I'd make new ones and not search for old values in chats.

Afterwards I'd test the rebuild twice a year. If the disk was stolen or accessed and not only broken, every credential on it counts as leaked.

### Q9. How do you share pipeline code between teams in GitLab and in Jenkins?

In GitLab with `include`: a file from another project or a versioned component with inputs. I pin it to a version. A project that includes a template from the `main` branch changes its behaviour without a commit of its own, and nobody understands why the pipeline broke overnight.

In Jenkins with a **shared library**: Groovy code in its own repository that adds new steps. It's powerful, since it's a real language, and that's the danger. Such a library easily grows into a program with 5,000 lines that only one person can change. So I keep it thin: a few steps that call scripts.

In both I separate convenience from rules. A template is an offer, and teams can override it. What must hold everywhere has to be enforced outside: protected environments, required checks, and a cloud role that only accepts the right pipeline.

### Q10. A GitLab deploy job says a file is missing, but the build job created it. What do you check?

First, is it an artifact at all? Jobs run in separate containers, so a file that isn't listed under `artifacts: paths` is gone. If it was in the `cache`, that's a mistake: a cache may be missing or old.

Second, `needs`. A job with `needs` receives only the artifacts of the jobs that it names. If somebody added `needs: [test]` to speed it up, the files of `build` don't arrive any more. The same happens with `dependencies: []`.

Third, time. Artifacts expire. If someone presses the manual deploy after two weeks, the files may be gone, although the pipeline still shows the button.

Fourth, did `build` run in this pipeline? A rule may have removed it.

For releases I avoid the whole group of problems: the build publishes an image, and only its digest travels as a small variable.

### Q11. Your company bought another one. You have GitHub Actions, they have GitLab and Jenkins. Management wants one system. What do you advise?

I'd ask what "one" should bring: lower licence cost, one security standard, or people who can move between teams. Each leads to another plan.

The security standard doesn't need one tool. I can demand the same rules in all three at once: no long-lived cloud keys, clean runners, protected production, signed images. That's quick and lowers the real risk.

Then I'd look at Jenkins first, because it costs the most hours to keep safe. Its pipelines have to move anyway, so they go straight to the target.

GitLab and GitHub are both fine. Moving from one to the other means repositories, issues, access rights and habits, not only pipelines. I would do it only if the licence savings pay for it within about two years, counting the engineering time.

I'd give management a table with cost, risk and duration per option, and a recommendation: common rules now, Jenkins out within a year, the GitLab decision after that with real numbers.

> [!SENIOR]
> Name the cost on the other side. While two systems run, the platform team supports both, and new features wait. A migration without an end date is the most expensive option of all.

### Q12. How do you test a change to a pipeline before it reaches everybody?

The file of one repository is the easy case. I change it on a branch and look at the run. GitLab has a lint that shows the merged file after all includes, and it can simulate a pipeline. For GitHub I run `actionlint`. Jenkins has a check for declarative pipelines and a replay with a changed script.

Deploy steps are harder, since I don't want to deploy to test them. So the script has a dry-run mode, and there's a small demo service that nobody uses, with a real path to a real environment.

For a shared template I keep a test repository that uses every option. Each version runs there, including a case that **must fail**, for example a broken test. Then two teams try it, then everyone.

I also keep the logic in scripts, because a script can be tested with ShellCheck and on a laptop. The less there is in the YAML or Groovy, the less I have to test by pushing.

## Problem solving

### Problem 1: Which jobs are in the pipeline?

```yaml
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == "main"

test:
  script: ./ci/test.sh

docs:
  script: ./ci/docs.sh
  rules:
    - if: $CI_COMMIT_BRANCH == "main"
    - changes: [docs/**/*]

release:
  needs: [docs]
  script: ./ci/release.sh
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
      when: manual
    - if: $CI_COMMIT_BRANCH == "main"
```

What happens for (a) a push to a branch without a merge request, (b) a merge request that changes only `src/`, (c) a merge request that changes `docs/`, (d) a merge to `main`?

#### Solution

- **(a) Nothing.** No rule of `workflow` matches, so there is no pipeline and no message in the project.
- **(b) An error.** `docs` isn't added, because nothing under `docs/` changed. `release` is added and needs `docs`, which doesn't exist. GitLab refuses to create the whole pipeline, so even `test` doesn't run.
- **(c)** `test` and `docs` run, and `release` waits for a click.
- **(d)** `test`, `docs` and `release` run, and `release` starts without a click.

`test` has no rules of its own. It runs in every pipeline that `workflow` allows. Now suppose somebody deletes the `workflow` block to tidy up. Then a job without rules is left out of merge request pipelines. `test` runs only in the separate branch pipeline, and the merge request pipeline can be green without it. Nobody sees a job that isn't there.

For (b), write `needs: [{ job: docs, optional: true }]`. And ask whether a release button belongs in a merge request at all.

### Problem 2: Plan the first month of leaving Jenkins

You have one controller, 120 pipelines, 40 engineers, and two releases a day. Management asks for a plan for the first month. What do you do, and what do you not do?

#### Solution

**Week 1: look.** List all jobs with last run, owner, plugins and credentials. Turn off what hasn't run for a year. Take a backup and restore it on another machine once, because from now on you'll change things.

**Week 2: reduce the risk of staying.** Zero executors on the controller, current version, unused plugins removed. You'll live with it for months.

**Weeks 3 and 4: one pattern, two teams.** Choose the most common type, for example a backend service. Move its logic into scripts, write the template, and run both systems side by side. Only Jenkins deploys.

What you don't do: promise a date for all 120 now. After two teams you know how many days one takes, and then you can multiply.

| Measure | Why |
| --- | --- |
| Pipelines moved, and pipelines deleted | Both are progress |
| Difference in results, old and new | Shows if the new one can be trusted |
| Time from push to result | Must not get worse |

Say early what would stop the project: if the template needs exceptions for each of the first two teams, the pattern is wrong. Then look again before you copy it 40 times.

## Recap

- The ideas are the same in all three. The differences are who decides what runs, how you share, and who keeps the machines alive.
- GitLab decides at the start which jobs exist. First matching rule wins, no match means no job.
- One `workflow: rules` block prevents double pipelines.
- With `needs`, a GitLab job gets only the artifacts of the jobs it names.
- Jenkins has one controller with all secrets. No builds on it, and make it possible to rebuild it from Git.
- Single quotes in the Jenkins `sh` step: the shell reads the value, not Groovy.
- Ask for approval before you take a machine, not while you hold one.
- Keep the logic in scripts. Then a move is mostly a new graph around them.
- When you leave Jenkins: delete first, move by pattern, and let only one system deploy.
