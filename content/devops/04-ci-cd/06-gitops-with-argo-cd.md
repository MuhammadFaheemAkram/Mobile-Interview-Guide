---
title: GitOps with Argo CD
summary: "Git holds the wanted state and an agent in the cluster keeps making it true. Sync, drift, many clusters, promotion, rollback, and the cases where it gets in the way."
level: advanced
tags: [gitops, argo-cd, kubernetes, ci-cd, deployment]
checked: 2026-12-27
---

## Overview

The menu service of a food delivery app is broken by version 1.8.3. An engineer with cluster access does the obvious thing:

```text
06:36:18  menu:1.8.3
$ kubectl set image deploy/menu menu=registry.example.com/menu:1.8.2
deployment.apps/menu image updated
06:36:19  menu:1.8.2
06:36:23  menu:1.8.3
```

Four seconds later the broken version is back. The engineer sets it again, and it comes back again. Nobody is working against them. A program in the cluster compares the Deployment with a file in Git, sees a difference, and repairs it. The file still says 1.8.3.

That is **GitOps**: the wanted state of a system is written in a Git repository, and a program keeps making the real system match it. To change production, you change the file. **Argo CD** is the best-known program for this on Kubernetes. **Flux** is the main alternative.

Interviewers ask what it gives you over `kubectl apply` in a pipeline, how a rollback works, where the secrets go, and how a change moves from staging to production. The senior question is when you'd leave it out.

## How it works under the hood

### Push and pull

In a **push** pipeline, the CI job holds the rights to change the cluster and runs `kubectl` or `helm` against it. In a **pull** setup, the CI job only builds an image and writes a line in Git. An agent inside the cluster reads Git and applies.

```mermaid
flowchart TD
  A["App repo: code"] --> B["CI: test, build image"]
  B --> C["Registry"]
  B -->|new tag| D["Deploy repo: YAML"]
  D -->|agent reads| E["Argo CD in the cluster"]
  E -->|compare and apply| F["Kubernetes"]
  C -->|nodes pull| F
```

What changes with pull:

- **CI no longer needs cluster credentials.** A stolen CI token can't call the cluster. It may still be able to write to the deploy repository, so protect that one.
- **The check never stops.** A push pipeline knows the state at the moment it ran. The agent compares every few minutes.
- **Git answers "who changed what, and when".** So does `git revert`.
- **A new cluster can rebuild itself** from the repository.

### An agent in twenty lines

There is no magic in it, and a toy makes that clear:

```bash
#!/usr/bin/env bash
# a toy GitOps agent: make the cluster look like the folder prod/
cd "$1" || exit 1
while sleep 10; do
  git pull -q || continue               # Git is down: keep the last state
  rev=$(git rev-parse --short HEAD)
  kubectl diff -f prod/ > /tmp/diff.txt
  case $? in
    0) echo "$(date +%T) Synced to $rev" ;;
    1) echo "$(date +%T) OutOfSync, applying $rev"
       kubectl apply -f prod/ ;;
    *) echo "$(date +%T) could not compare" ;;
  esac
done
```

This is the script that undid the engineer's fix in the Overview. Its log, shortened, shows the repair, and then what happened when the change was made in Git:

```text
06:36:23 OutOfSync, applying 5cbfeb9
deployment.apps/menu configured
06:36:33 Synced to 5cbfeb9
06:36:43 OutOfSync, applying 9fb190d
deployment.apps/menu configured
```

`9fb190d` is the commit that reverts 1.8.3. That change stayed.

The toy also shows a gap. When `configmap.yaml` was removed from Git, the ConfigMap stayed in the cluster, and the log still said "Synced". `kubectl apply` creates and changes. It doesn't delete what is no longer in the folder. Real agents need an answer to that, and it's called pruning.

### The words of Argo CD

The central object is the **Application**. It connects one source (a repository, a revision, a folder) with one destination (a cluster and a namespace).

| Word | Meaning |
| --- | --- |
| Refresh | Read Git and compare |
| Sync status | Does the cluster match Git? `Synced` or `OutOfSync` |
| Health | Does it work? `Healthy`, `Progressing`, `Degraded` |
| Sync | Apply the manifests from Git |
| Self-heal | Repair changes that were made in the cluster |
| Prune | Delete what is gone from Git |

Sync status and health are two different questions. `Synced` and `Degraded` together are common: the cluster runs exactly what you asked for, and what you asked for is broken.

Argo CD asks Git every 120 seconds, plus up to 60 seconds of random delay. A webhook from the Git host makes it start at once. Self-heal reacts to a change in the cluster within seconds.

### What automatic does, and what it doesn't

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: menu-prod
  namespace: argocd
spec:
  project: delivery
  source:
    repoURL: https://git.example.com/delivery/deploy.git
    targetRevision: main
    path: menu/overlays/prod
  destination:
    server: https://kubernetes.default.svc
    namespace: menu
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions: [CreateNamespace=true]
```

With only `automated: {}`, a new commit is applied, and that's all. Pruning and self-heal are both **off** by default. Without pruning, deleted things live on. Without self-heal, a manual change is shown as `OutOfSync` and stays.

One guard is worth knowing. If the source suddenly contains no manifests at all, for example a folder where only a README is left, Argo CD refuses to prune everything, unless you set `allowEmpty`.

> [!WARNING]
> Pruning a Namespace or a volume claim deletes what's inside. Mark such objects with the annotation `argocd.argoproj.io/sync-options: Prune=false`, so that a bad commit can't remove them.

### Order inside one sync

Some things must come first: a migration before the new pods, a custom resource type before the objects that use it. Argo CD has two tools for it.

- **Hooks:** a Job with the annotation `argocd.argoproj.io/hook: PreSync` runs before the rest. If it fails, the sync stops and the old version keeps running. This is a good place for a database migration.
- **Waves:** a number in `argocd.argoproj.io/sync-wave`. Lower numbers go first, and the next wave waits until this one is healthy.

A hook runs at **every** full sync, also after a small change in a label. So the migration job must be safe to run twice.

### Many apps, many clusters

Writing 200 Applications by hand doesn't scale. Two patterns exist.

**App of apps:** one Application points to a folder that contains other Application files. It's simple, and a good way to start a new cluster from one object.

**ApplicationSet:** a template plus a generator. The generator lists folders, clusters or pull requests, and each result becomes an Application:

```yaml
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata: { name: delivery-prod, namespace: argocd }
spec:
  goTemplate: true
  goTemplateOptions: ["missingkey=error"]
  generators:
    - git:
        repoURL: https://git.example.com/delivery/deploy.git
        revision: main
        directories: [{ path: "*/overlays/prod" }]
  template:
    metadata: { name: "{{ index .path.segments 0 }}-prod" }
    spec:
      project: delivery
      source:
        repoURL: https://git.example.com/delivery/deploy.git
        targetRevision: main
        path: "{{ .path.path }}"
      destination:
        server: https://kubernetes.default.svc
        namespace: "{{ index .path.segments 0 }}"
```

A new folder is now a new application. (Add a `syncPolicy` to the template if it should also sync by itself.) The reverse is dangerous: when the folder goes away, the application is deleted, and by default everything it runs goes with it. `preserveResourcesOnDeletion: true` stops that. And one wrong line in the template changes every application at once, so review it like a database migration.

The **project** (`delivery`) is the fence. It says which repositories, clusters, namespaces and kinds these Applications may use. If you don't set one, everything lands in `default`, which allows everything.

## In practice

### Two repositories, one folder per environment

Keep the deploy files apart from the code. Otherwise each new image tag is a commit that starts the build again, and everyone who can merge code can also change production.

```text
deploy/
  menu/
    base/                 what is the same everywhere
      deployment.yaml
      kustomization.yaml
    overlays/
      staging/kustomization.yaml     image tag, 1 replica
      prod/kustomization.yaml        image tag, 6 replicas
```

Use **folders, not branches**, for environments. With branches, staging and production drift apart, and a promotion becomes a merge with conflicts. With folders you can compare them in one command, and a promotion changes one line.

### Promotion is a pull request

CI finishes with the image and changes one value in the staging folder:

```bash
cd deploy/menu/overlays/staging
kustomize edit set image registry.example.com/menu@"$DIGEST"
git commit -am "menu: $GIT_SHA to staging"
git push
```

When staging looks good, the same digest moves to `prod/` through a pull request, opened by a bot and approved by a person or by a check. The diff in that pull request is the whole release:

```diff
 images:
   - name: registry.example.com/menu
-    digest: sha256:9b1c...
+    digest: sha256:4e07...
```

Use the digest, the fingerprint of the image, and not a tag that can move. If a tag is overwritten, Git doesn't change, so the agent sees no difference and does nothing.

### Rollback

The rollback is a commit:

```bash
git revert --no-edit 7c1e0fa
git push
```

Argo CD also has a rollback button and `argocd app rollback`. They point the application to an earlier revision, and they don't work while automated sync is on. That makes sense, because Git would win a few seconds later.

If a review takes ten minutes at night, you've built a slow rollback. Decide it before the incident: a revert may be merged by one on-call engineer, with a review afterwards.

### Canary with Argo Rollouts

Argo CD doesn't know canaries. It applies files. A separate controller, **Argo Rollouts**, replaces the Deployment with a `Rollout` that has steps:

```yaml
strategy:
  canary:
    canaryService: menu-canary
    stableService: menu-stable
    trafficRouting:
      plugins:
        argoproj-labs/gatewayAPI: { httpRoute: menu, namespace: menu }
    steps:
      - setWeight: 5
      - pause: { duration: 5m }
      - analysis:
          templates: [{ templateName: success-rate }]
      - setWeight: 50
      - pause: { duration: 5m }
```

The analysis is a query to your metrics with a condition, for example `result[0] >= 0.99`. If it fails, traffic goes back to the old version and the Rollout is marked `Degraded`.

Now a detail that people miss: **nobody writes that to Git.** The deploy repository still asks for the bad version. The cluster is safe, but the next person who reads the file gets a wrong picture. So finish the job with a revert.

Without a traffic router, the weight is only approximated by the number of pods. With four pods, "5%" can't exist: the smallest step is one pod, so 20 to 25%.

### Secrets

A plain Kubernetes Secret in Git is a leak, because base64 is not encryption. There are three honest ways:

| Way | In Git | Good for |
| --- | --- | --- |
| External Secrets | The name of the secret in a manager | Teams with a cloud secret manager |
| Sealed Secrets | Text that only the cluster can open | One or two clusters, no manager |
| SOPS | Values encrypted with a cloud key | Flux, or files outside Kubernetes |

Prefer a way in which the secret is resolved **in the target cluster**. The Argo CD documentation warns against plugins that insert secrets while manifests are generated, because Argo CD stores the generated manifests in its Redis cache as plain text.

### Fields that somebody else owns

An autoscaler changes `replicas`. Self-heal sets it back to the number in Git. The two then fight, and your capacity goes up and down.

The clean answer is to leave `replicas` out of the file when an autoscaler owns it. For fields that a controller or a webhook fills in later, tell Argo CD to ignore them in the comparison (`ignoreDifferences`), and set the sync option `RespectIgnoreDifferences=true`, so that a sync doesn't overwrite them either.

> [!SENIOR]
> An application that is always `OutOfSync` is an alert that is always red. People stop looking, and real drift hides behind it. Treat "zero unexplained OutOfSync" as a number that the platform team watches.

## Pitfalls and interview traps

> [!TRAP]
> **"GitOps means that our YAML is in Git."** A pipeline that runs `kubectl apply` from Git isn't GitOps yet. The missing part is the loop: something must keep comparing after the pipeline has finished.

> [!TRAP]
> **A manual fix during an incident.** With self-heal on, `kubectl edit` works for seconds. Pause the automated sync for that one application, fix, put the fix in Git, and turn it on again. Write down that you paused it. If an ApplicationSet made the application, your pause has no effect, because the set writes its own value back. Allow it beforehand, with `ignoreApplicationDifferences` for the field `/spec/syncPolicy/automated`.

> [!TRAP]
> **Synced is not healthy, and healthy is not correct.** Argo CD tells you that the pods run what the file says. It has no idea that the prices are wrong.

> [!TRAP]
> **Forgetting that prune is off.** A deleted CronJob keeps sending e-mails for months, because it was only removed from Git.

> [!TRAP]
> **One Argo CD with admin rights on all clusters.** It's the most powerful account you have. Limit its projects, put it behind single sign-on, and don't let every developer create Applications in the `default` project.

## Interview questions

### Q1. What is GitOps, in your own words?

The wanted state of the system is described in Git, and a program keeps making the real system match that description. People change the description, never the system directly.

It has two halves. The first is declarative files under version control, so that each change has an author, a review and a history. The second is the loop: an agent compares the real state with the files all the time, and repairs or reports the difference. Without the loop you only have deployment scripts in Git.

What I get is an audit trail for free, a rollback that is a `git revert`, and a cluster that I can rebuild from a repository. CI also loses its cluster credentials.

The price is one more system to run, and a slower path for small urgent changes, so the emergency path has to be designed as well.

### Q2. What is the difference between push and pull deployment, and which is safer?

In push, the pipeline connects to the cluster and applies the change. In pull, an agent inside the cluster reads Git and applies it.

Pull is safer in one clear way: the CI system holds no key to the cluster, and the cluster needs no door that is open for CI. CI systems run a lot of foreign code, so that matters.

It isn't safe by itself. Whoever can write to the deploy repository can now change production. So the protection moves there: protected branch, required review, and a CI token that can write only to the staging folder or only open pull requests. And the agent has wide rights in the cluster, so its login and its projects need care.

Push is still fine for a small team with short-lived cloud credentials. It's easier to follow, and the pipeline shows directly if the rollout worked.

### Q3. An engineer changed the number of replicas with kubectl, and a few seconds later it was back. What happened, and what should they do?

The application is managed by Argo CD with self-heal. It compared the Deployment with Git, saw a different number, and applied the file again. It watches the cluster, so that takes seconds, not the minutes of the Git poll.

The right way is a commit that changes the number. If the Git host is down or it's too slow for the incident, they can pause automated sync for this one application, make the change, and turn it on again after the same change is in Git.

If the replica number changes often, it shouldn't be in Git at all. I'd remove the field and let an autoscaler own it.

I'd also ask why they needed `kubectl`. If the Git path takes 20 minutes, the tool isn't the problem, and people will keep going around it.

### Q4. How do you roll back with Argo CD?

I revert the commit that brought the bad version, and the agent applies the old state. The history then shows both the change and the way back.

There is also a rollback command that goes to an earlier revision of the application. It's blocked while automated sync is on, because Git would overwrite it at once. I'd use it only when auto-sync is off.

Two limits matter. The revert brings back manifests, not data. If a database migration ran as a hook, the revert doesn't undo it, so migrations must work with the previous version. And the time to roll back now includes a pull request. I make sure that an on-call engineer can merge a revert alone, and that a webhook starts the sync, so that nobody waits up to three minutes for the next poll.

### Q5. How does a new image get from CI to production in a GitOps setup?

CI tests and builds the image, pushes it to the registry and notes its digest. Then it changes one line in the deploy repository, in the staging folder. Argo CD sees the commit and syncs staging.

After the checks on staging, a pull request puts the same digest in the production folder. A bot can open it, and a person or an automatic check approves it. Nothing is rebuilt.

Some teams use a tool that watches the registry and writes the new tag to Git, such as Argo CD Image Updater. It saves the CI step, but "newest tag wins" gives me less control over what goes where, so I'd use it for test environments first.

I always use the digest or a tag that can't be overwritten. If someone pushes a different image under the same tag, Git doesn't change, and no sync happens.

### Q6. What is wrong with this Application?

```yaml
spec:
  project: default
  source:
    repoURL: https://git.example.com/pay/deploy.git
    targetRevision: HEAD
    path: overlays/prod
  destination: { server: https://kubernetes.default.svc, namespace: pay }
  syncPolicy:
    automated: { prune: true, selfHeal: true, allowEmpty: true }
```

It runs, but three things worry me for a payment service.

`allowEmpty: true` removes the last guard. If a bad commit leaves this folder without any manifests, Argo CD is now allowed to delete everything in the application.

`project: default` has no fence. By default that project allows every repository, cluster and kind, so a commit here could create a cluster-wide role. I'd make a project for this team with its own repository, its namespace and a list of allowed kinds.

`HEAD` follows the default branch, whatever that is. It's a common choice, and it's fine if that branch needs a review. I'd write `main` to make it clear, and check that the branch is protected.

I'd also add `Prune=false` on the volume claims, so that a bad commit can't take the data with it.

### Q7. Where do secrets go if everything is in Git?

Not in Git as they are. A Kubernetes Secret is only base64 text, so anyone who can read the repository can read it, for ever, because of the history.

My first choice is a reference. Git holds an ExternalSecret that says "take `prod/menu/db` from the secret manager", and an operator in the cluster fetches the value. Rotation happens in the manager, without a commit.

If there is no manager, the values can be encrypted in Git with SOPS or Sealed Secrets. That works well for small setups. Then I must protect and back up the decryption key, and a rotation is a commit.

I avoid plugins that put the secret into the manifest inside Argo CD. The values then pass through Argo CD and lie in its cache as plain text, so one more system has to be guarded like a vault.

### Q8. The database migration must run before the new pods start. How do you do that with Argo CD?

I use a PreSync hook: a Kubernetes Job with an annotation, which runs before the other manifests are applied. If the job fails, the sync stops and the old pods continue on the old version.

The job has to be safe to repeat, because hooks run at every full sync, not only when the image changes. A migration tool with a version table handles that, since it does nothing when it's up to date. I set a time limit on the job and a lock timeout in the database.

A revert in Git runs the hook again with the old image, and an old migration tool may complain about a version it doesn't know. I test that case once.

For long data changes I wouldn't use a hook at all. A sync that hangs for an hour blocks every other change. That belongs in a separate job.

### Q9. Application X is OutOfSync all the time, although nobody changes anything. How do you find the cause?

I look at the diff that Argo CD shows, because it names the exact field.

Usually another controller writes to the object. An autoscaler sets the replicas, a webhook adds a sidecar or a label, or a cloud controller fills in an address. A second cause is a difference in form: in a custom resource the file says `1000m`, and its controller writes it back as `1`. A third is a chart that creates a random password or a timestamp at each render, so every comparison gives something new.

Then I fix the owner question. If the autoscaler owns the replicas, the field leaves Git. If a webhook adds a field, I ignore exactly this field for this kind, not the whole object. If a chart is random, I give it a fixed value.

I wouldn't solve it by switching self-heal off. That hides the next real drift.

### Q10. Git is down for an hour. What still works?

Everything that runs keeps running. The agent isn't in the path of any request. Argo CD can't see new commits, so there are no new deploys, and it reports a comparison error for the applications.

If a node dies, Kubernetes starts the pods again without Git, because the Deployment is stored in the cluster. Autoscaling works too.

What we lose is the normal way to change production. So I need a written emergency path: a few people with rights to pause sync and change the cluster directly, logged and time-limited, and a rule that the change goes into Git afterwards.

The registry is the more dangerous outage. If a new node can't pull an image, pods don't start, and then we lose capacity. Interviewers often ask about Git and forget that one, so I mention it.

### Q11. You run 30 clusters. How would you organise Argo CD?

I'd decide between one central Argo CD that manages all clusters and one in each cluster.

Central gives one screen, one login and one place to upgrade. But it holds the keys to 30 clusters, it's one thing that can fail, and it has to be scaled: the application controller must be split over several copies when there are thousands of applications.

One per cluster keeps the keys local and a failure small. The price is 30 installs to upgrade, and no common view without extra work.

I'd often choose the middle: one per environment or region, and never the same one for test and production. The definitions come from ApplicationSets with a cluster list, and a change goes to one test cluster first, then to a small production group, then to the rest. A template that changes 30 clusters in the same minute is the outage I'm most afraid of.

> [!SENIOR]
> Name the blast radius: how much breaks if this one thing is wrong? "One wrong line in the shared template" is a better risk to discuss than "Argo CD could crash", because existing workloads survive the crash.

### Q12. When would you not use GitOps?

When the loop has little to repair, or the change isn't a state.

A team with two services on a managed container platform gets most of the benefit from a pipeline with short-lived credentials. Adding a cluster agent, a second repository and new words costs more than it returns.

It's also a bad fit for things that are actions: a one-time data repair, a restore, a load test. You can force them into Git as Jobs, but the history then says little.

Preview environments that live for an hour can work with a pull request generator, but many short commits to a deploy repository are noise.

And I'd wait if the organisation can't review quickly. If each production change needs two days for approval, GitOps makes that delay part of every deploy. I'd fix the review rule first. GitOps makes a good process visible and a bad process unavoidable.

## Problem solving

### Problem 1: Move a live service under Argo CD without downtime

A service was always deployed with `kubectl apply` from laptops. Nobody knows if the YAML in the repository matches the cluster. How do you bring it under Argo CD safely?

#### Solution

1. **Export the truth.** Read the live objects with `kubectl get ... -o yaml`, remove status and generated fields, and commit them. The cluster is right for now, not the old file.
2. **Create the Application with sync set to manual.** Argo CD only compares. Read the diff until each line is explained.
3. **Fix the file, not the cluster,** until the diff is empty. Look closely at the selector labels of the Deployment. They can't be changed later, and a different name creates a second copy.
4. **Sync by hand once,** at a quiet time. With an empty diff, no pod should restart. Check that.
5. **Turn on automated sync,** then self-heal some days later, then prune last. Before prune, read the list of what would be deleted.
6. **Take away write access** for people, and keep one logged emergency role.

If the team skips step 6, there are two ways to deploy, and the old one wins on a stressful day.

### Problem 2: The canary failed, but the file says otherwise

A canary of version 2.4 was stopped by its analysis at 02:10. Traffic is on 2.3 and users are fine. At 09:00 somebody merges a change of a memory limit for the same service. What happens, and how do you prevent a surprise?

#### Solution

The deploy repository still says 2.4, because the rollout tool never writes to Git. The new commit changes the pod template, so the controller starts a **new** rollout, with the memory change **and** version 2.4. The bad version gets 5% of the users again. If the analysis is good, it's stopped again. If the problem only shows at night, it may pass.

Prevention:

- An aborted canary creates an alert and, better, opens a revert pull request by itself.
- The pull request check shows when the live version differs from the one in Git, so that the reviewer sees it.
- A `Degraded` application blocks further merges to its folder.

The rule behind it: an automatic rollback saves the users, and a commit saves the next engineer.

## Recap

- GitOps is the wanted state in Git plus a loop that keeps making it true.
- Pull removes cluster credentials from CI. The deploy repository becomes the thing to protect.
- Prune and self-heal are off by default in Argo CD. Know what each one does before you turn it on.
- Sync status says "same as Git". Health says "it runs". Neither says "it's correct".
- Use a separate deploy repository and one folder per environment. A promotion is a one-line pull request with a digest.
- Rollback is a revert. Data and migrations don't come back with it.
- Store references to secrets in Git, and let the target cluster fetch the values.
- If an autoscaler or webhook owns a field, take it out of Git or ignore exactly that field.
- A failed canary goes back in the cluster but not in Git. Finish with a revert.
