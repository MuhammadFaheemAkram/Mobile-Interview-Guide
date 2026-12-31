---
title: Helm and Kustomize
summary: "How one set of manifests becomes staging and production, what Helm really remembers between two deploys, why a rollback can bring back a broken version, and when plain overlays are enough."
level: core
tags: [kubernetes, helm, kustomize, deployment, configuration]
checked: 2026-12-27
---

## Overview

The shop runs with six copies. A new version is ready, so somebody types the shortest command that works:

```text
$ helm upgrade shop ./shop --set image.tag=1.4.1
STATUS: deployed
REVISION: 2

$ kubectl get deploy shop
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
shop   1/1     1            1           11s
```

The version is right. Five of the six copies are gone, and the log level is back at its default too. Nobody asked for that.

The first deploy had used `--set replicas=6`. The second one gave Helm a new value, so Helm started again from the chart's defaults and forgot the old ones.

Both tools on this page solve the same problem. An application is ten or more YAML files, and you need them several times: staging with one copy, production with six. Copying the folder works for a month, until the copies differ and nobody knows why.

- **Helm** puts placeholders into the YAML, fills them from a list of values, and remembers what it installed. A package is called a **chart**, an installed copy is a **release**.
- **Kustomize** has no placeholders. You keep plain YAML as a base, and small files that say what's different in each environment.

Interviewers ask how you'd manage many environments, what happens during a failed upgrade, and what is wrong with a chart. They want to hear that you know what these tools don't do.

## How it works under the hood

### What `helm upgrade` does

```mermaid
flowchart TD
  V["Values"] --> R["Fill the templates"]
  C["Chart"] --> R
  R --> S["Save revision as pending"]
  S --> H["Run pre-upgrade hooks"]
  H --> A["Apply the YAML"]
  A --> D["Mark revision as deployed"]
```

The first step happens on your machine or in the pipeline: text in, text out. No server part of Helm runs in the cluster.

Before it changes anything, Helm stores the whole result (chart, values and finished YAML) in a Secret in the same namespace. That's its only memory:

```text
$ kubectl get secret -l owner=helm
NAME                         TYPE                 DATA   AGE
sh.helm.release.v1.shop.v1   helm.sh/release.v1   1      1s
sh.helm.release.v1.shop.v2   helm.sh/release.v1   1      1s
```

The last ten revisions are kept. This explains several things you'll meet: who can read Secrets can read every value you ever passed, and who deletes these Secrets makes Helm forget the release while the pods keep running.

### Where a value comes from

From weakest to strongest:

1. `values.yaml` inside the chart.
2. Files given with `-f`, in order. The last one wins.
3. `--set` and `--set-string` on the command line.

Maps are merged key by key. **Lists are replaced as a whole.** If the default has three environment variables in a list and your file has one, you end up with one.

Between two upgrades, the rule from the opening applies. New values given: the old ones are dropped. No values given at all: the old ones are used again. There's a flag, `--reuse-values`, but it also keeps old values when the chart's defaults changed, which causes a different surprise.

The habit that avoids all of it: **one values file per environment in Git, passed on every deploy.** Then it doesn't matter what Helm remembers.

### Templates are text, not YAML

Helm fills text with a Go template and only then reads it as YAML. It doesn't know what a Deployment is. Two problems follow.

**Indentation.** A block must be moved to the right depth by hand, with `nindent`.

**Types.** YAML guesses types from how a value looks. Git hashes and version numbers are the classic victims. These are real results for `image.tag` in a values file:

| In the file | In the rendered image |
| --- | --- |
| `tag: 1.10` | `shop:1.1` |
| `tag: 4190e12` | `shop:4.19e+15` |
| `tag: 1234567` | `shop:1.234567e+06` |
| `tag: "1234567"` | `shop:1234567` |

About one in 27 commit hashes of seven characters has only digits, so a busy team meets this every few weeks, and the error is just "image not found". Always quote tags, and use `--set-string` in the pipeline.

### Hooks

A **hook** is a normal object, usually a Job, with an annotation that says when to run it: before an install, before an upgrade, after it. Helm waits for the Job to finish and stops the upgrade if it fails. A database migration is the common use.

Hooks aren't part of the release. A rollback doesn't undo them, and `helm uninstall` leaves behind the ones that weren't cleaned by their delete policy.

### Success, failure and going back

By default, `helm upgrade` returns when the API server has **accepted** the objects. That's all "deployed" means. Here is a release with a tag that doesn't exist:

```text
STATUS: deployed

$ kubectl get pods
shop-56c99bdbcb-28skw   1/1     Running        0          5s
shop-56c99bdbcb-xk67m   1/1     Running        0          14s
shop-858fd94485-jx6st   0/1     ErrImagePull   0          5s
```

With `--wait`, Helm waits until the pods are ready or a timeout ends. With `--rollback-on-failure` (called `--atomic` in Helm 3) it also goes back to the last successful revision.

Read "successful" in Helm's sense. The next upgrade fails and rolls back:

```text
3  deployed   Upgrade complete
4  failed     Upgrade "shop" failed: resource Deployment/...
5  failed     Release "shop" failed: resource Deployment/...
```

Revision 3 was the broken one from before, deployed without waiting. Helm had it down as a success, went back to it, and the image was `1.4.2` again, which nobody can pull. So use `--wait` or `--rollback-on-failure` on **every** deploy. One without it spoils the safety of the next.

A rollback restores YAML. It doesn't restore data, run migrations backwards, or bring back a Secret that was changed by hand.

### Helm 4: who owns a field

Helm 4 arrived in November 2025. Helm 3 gets its last security fixes in February 2027. Charts work unchanged, but one behaviour is new: fresh installs use **server-side apply**, where the API server records which tool set each field. Releases that were first installed with Helm 3 keep the old way, unless you pass `--server-side=true`.

Suppose somebody changed the image by hand during an incident. The next deploy says:

```text
Error: UPGRADE FAILED: ... Apply failed with 1 conflict: conflict with
"kubectl-set": .spec.template.spec.containers[name="web"].image
```

That's useful: Helm 3 would have overwritten or kept the change in silence. The same error appears when an autoscaler changes `replicas` and the chart sets it too. There the right fix is in the chart: don't render `replicas` when autoscaling is on. `--force-conflicts` only hides it, and moves your copies back to the chart's number at each deploy.

### Kustomize: a base and its differences

A **base** is a folder of plain, valid YAML. An **overlay** points at the base and lists changes. `kubectl apply -k folder` builds and applies it, so there's nothing to install.

Kustomize knows the structure of Kubernetes objects. It can set a namespace on all of them, change an image, or patch one field. It has no loops and no conditions, and that's on purpose: what you read is almost what you get.

Its best trick is the generated ConfigMap. The name gets a hash of the content, and every place that uses it is updated:

```text
LOG_LEVEL=warn   ->  shop-settings-dfk4bdbtkk
LOG_LEVEL=error  ->  shop-settings-68d5cgcdf4
```

A new name means a changed pod template, so the pods restart and read the new settings. A rollback finds the old ConfigMap still there. Helm users copy this with a checksum annotation.

The cost: old ConfigMaps pile up, because `kubectl apply -k` never deletes anything. A GitOps tool with pruning cleans them.

### Which one?

| Question | Helm | Kustomize |
| --- | --- | --- |
| Give software to strangers | Made for this | Awkward |
| Your own app, 3 environments | Works | Simpler |
| Loops, optional parts | Yes | No |
| History and rollback | Built in | Git or the GitOps tool |
| Reading the result | Render first | Close to plain YAML |

You don't have to choose once. A common setup: Helm for other people's software (cert-manager, Prometheus), Kustomize or one small shared chart for your own services.

With a GitOps tool such as Argo CD, Helm is only a template engine. Argo renders the chart and applies the result, so `helm list` shows nothing and `helm rollback` doesn't exist.

## In practice

### A small chart

The useful part of a chart is short. `values.yaml` is its public interface:

```yaml
replicas: 1
image:
  repository: registry.example.com/shop
  tag: "1.4.0"
settings:
  LOG_LEVEL: info
resources:
  requests: { cpu: 50m, memory: 32Mi }
  limits: { memory: 64Mi }
```

And the Deployment template, shortened:

```yaml
spec:
  replicas: {{ .Values.replicas }}
  selector:
    matchLabels: {{- include "shop.selector" . | nindent 6 }}
  template:
    metadata:
      labels: {{- include "shop.selector" . | nindent 8 }}
      annotations:
        checksum/config: {{ .Values.settings | toYaml | sha256sum }}
    spec:
      containers:
        - name: web
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          envFrom: [{ configMapRef: { name: {{ .Release.Name }} } }]
          resources: {{- toYaml .Values.resources | nindent 12 }}
```

- `include "shop.selector"` calls a small named block, so the labels are the same everywhere.
- `{{-` removes the space and line break before it.
- The `checksum/config` line restarts the pods when a setting changes. Without it, a new ConfigMap arrives and the old pods never read it.

### Refuse wrong values early

A typo such as `replicaz: 3` is silently ignored: a chart can't know what you meant. A `values.schema.json` file catches wrong types. With `additionalProperties: false` it also catches unknown names. This short one checks types and required values:

```json
{
  "type": "object",
  "required": ["replicas", "image"],
  "properties": {
    "replicas": { "type": "integer", "minimum": 1 },
    "image": {
      "type": "object",
      "properties": { "tag": { "type": "string", "minLength": 1 } }
    }
  }
}
```

Now the hash problem stops at the start of the pipeline, with a clear line:

```text
Error: values don't meet the specifications of the schema(s) ...
shop:
- at '/image/tag': got number, want string
```

### A deploy command for the pipeline

```bash
helm upgrade --install shop ./shop \
  --namespace shop \
  -f environments/production.yaml \
  --set-string image.tag="$GIT_SHA" \
  --rollback-on-failure --timeout 5m
```

`--install` makes the first deploy and the hundredth the same command. The timeout must be longer than a healthy rollout: six pods that start one after the other in 40 seconds each need more than four minutes.

### Look before you apply

```bash
helm template shop ./shop -f environments/production.yaml \
  --no-hooks | kubectl diff -n shop -f -
```

```diff
 spec:
   progressDeadlineSeconds: 600
-  replicas: 1
+  replicas: 2
   revisionHistoryLimit: 10
```

Post this in the pull request. A reviewer can't see from a changed value what it does in twenty templates.

### A Kustomize overlay

`base/kustomization.yaml` lists the plain files:

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources: [deployment.yaml]
configMapGenerator:
  - name: shop-settings
    literals: [LOG_LEVEL=info]
```

`overlays/production/kustomization.yaml` holds only the differences:

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: shop-production
resources: [../../base]
images:
  - name: registry.example.com/shop
    newTag: 1.4.1
replicas:
  - { name: shop, count: 6 }
configMapGenerator:
  - name: shop-settings
    behavior: merge
    literals: [LOG_LEVEL=warn]
patches:
  - target: { kind: Deployment, name: shop }
    patch: |
      - op: add
        path: /spec/template/spec/containers/0/resources
        value: { requests: { cpu: 250m, memory: 256Mi } }
```

Build it with `kubectl kustomize overlays/production` and read the result. The whole difference between staging and production fits on one screen, and that's the reason to use it.

### Get out of a stuck release

A pipeline was cancelled while Helm was waiting. Every later deploy fails:

```text
Error: UPGRADE FAILED: another operation (install/upgrade/rollback)
is in progress
```

No other operation is running. The process died before it could write the end, so the newest revision still says `pending-upgrade`:

```bash
helm history shop          # find the last good revision, here 8
helm rollback shop 8 --wait
```

First make sure that no other pipeline is really still working. Then let the pipeline queue deploys of one environment instead of cancelling them.

## Pitfalls and interview traps

> [!TRAP]
> **"STATUS: deployed" means it works.** It means that the API server accepted the YAML. Without `--wait`, a release with an image that doesn't exist is "deployed", and it becomes the target of the next automatic rollback.

> [!TRAP]
> **`--set` for one value.** All values from earlier `--set` flags and files are dropped. Pass the full values file each time.

> [!TRAP]
> **Changing the labels in a selector.** `spec.selector` of a Deployment can't be changed, so the upgrade fails with "field is immutable". It often happens when somebody adds a label to a shared helper that the selector also uses. Keep two helpers: one for the selector, never touched, one for all labels.

> [!TRAP]
> **CRDs in a chart's `crds/` folder.** Helm installs them the first time and never updates them, and it doesn't warn you. After an upgrade, the new controller works with old definitions. Read the release notes, and apply new CRDs yourself before the chart.

> [!TRAP]
> **A Kustomize name that matches nothing.** With a typo in the `name` under `images`, or in a patch target, the build succeeds and changes nothing. The image then has no tag, which means `latest`. Check the built output for the tag you expect.

## Interview questions

### Q1. What does Helm do that `kubectl apply` doesn't?

Three things. It fills templates from values, so one chart serves many environments. It packages the files with a version, so others can install them. And it keeps a history of releases, so it can remove what a new version no longer contains, and go back to an older revision.

`kubectl apply` only sends the files you give it. If I delete a file from the folder, the object stays in the cluster.

What Helm doesn't do: it doesn't watch the cluster. It works only while the command runs. If somebody deletes a Deployment by hand, Helm won't put it back. For that I need a GitOps controller.

### Q2. Explain chart, release, revision and values.

A chart is the package: templates, default values and a version number. Values are the settings that fill the templates.

A release is one installation of a chart in a namespace, with a name. I can install the same Postgres chart twice, as `orders-db` and `users-db`, and they're two releases.

A revision is one state of a release. Each install, upgrade and rollback adds one. A rollback from 5 to 3 doesn't return to number 3, it creates revision 6 with the content of 3.

Helm stores each revision in a Secret in the namespace. So a person who may read Secrets there can read all values, also passwords that were passed with `--set`.

### Q3. Helm or Kustomize: which would you use, and why?

It depends on who uses the result.

For software that others install, I use Helm. They need optional parts, versions, and one file with settings. Most open source projects ship a chart anyway.

For our own services in three environments I prefer Kustomize. The base is normal YAML that any engineer can read, and an overlay shows only what differs. There's no template language to debug.

With fifty similar services my answer changes again. Then one shared chart, owned by the platform team, saves a lot of copying, and each service has a short values file.

What I avoid is a chart with an option for every field of a Deployment. That's a second Kubernetes API with worse documentation.

### Q4. What is wrong with this template?

```yaml
apiVersion: v1
kind: ConfigMap
metadata: { name: shop }
data:
  LOG_LEVEL: {{ .Values.logLevel }}
  PORT: {{ .Values.port }}
```

With `port: 8080` it renders `PORT: 8080`, a number. Values in a ConfigMap must be strings, so the API server refuses it: "cannot unmarshal number into Go struct field ConfigMap.data of type string". `helm lint` and `helm template` don't notice, because they don't check against the API.

The log level works by luck. With the value `off`, it's rendered as `false`, and refused in the same way.

I write `{{ .Values.port | quote }}` for every string value. And I add a check to the pipeline that knows the Kubernetes types: `kubeconform` on the rendered output, or `kubectl apply --dry-run=server` against a test cluster.

### Q5. You change a ConfigMap and deploy. The app still uses the old setting. Why, and how do you fix it for good?

The pods didn't restart. A Deployment starts new pods only when its pod template changes, and the ConfigMap is a different object. Environment variables are read once, at the start of the container. A mounted file is updated after about a minute, but most apps read it only once.

The quick fix is `kubectl rollout restart`.

The lasting fix is to make the settings part of the pod template. In Helm, I add an annotation with a checksum of the settings. In Kustomize, the ConfigMap generator puts a hash into the name. In both cases a changed setting causes a normal rolling update, with readiness checks and a way back.

That's also safer: a wrong setting stops at the first new pod instead of reaching all of them at once.

### Q6. An upgrade fails halfway. What state is the cluster in?

A mixed one. Helm sends the objects one after another, and there's no transaction around them. A few may be new, others old. Helm marks the revision as failed and doesn't undo anything, unless I asked it to with `--rollback-on-failure`.

The old pods usually still serve, because a rolling update keeps them until new ones are ready.

I look at `helm history` for the error, then at the events of the pods. If the cause is a wrong value, I fix it and upgrade again. Otherwise I roll back to a revision of which I know that it worked, not simply the last one marked as deployed.

If the failed upgrade ran a migration in a hook, I check the database before going back. The YAML can return, the schema doesn't.

### Q7. How do you run database migrations with Helm?

The common way is a Job as a `pre-upgrade` hook. Helm waits for it, and a failed migration stops the deploy before any new code starts.

The details matter:

- `backoffLimit: 0` or a migration that can safely run twice.
- A deadline, so that a lock in the database doesn't block for hours.
- A delete policy that keeps failed Jobs, because I need their logs.
- On the first install, objects such as the ServiceAccount don't exist yet when a pre-install hook runs.

The migration must work with the old code, because old pods run during and after it. So I only add in the first deploy, and remove columns in a later one.

For long backfills I don't use a hook. A deploy that waits two hours is a deploy that gets cancelled.

### Q8. How do you test a Helm chart?

In layers, cheap ones first.

1. `helm lint` and a values schema: syntax and wrong types, in a second.
2. Render the chart with the values of **every** environment and check the result with `kubeconform`. This finds the block that only production switches on.
3. Policy checks on the same output: no `latest`, limits set, not root.
4. Unit tests with the helm-unittest plugin for charts with real logic.
5. Install it in a small throwaway cluster, for example kind, run `helm test`, then upgrade from the previous version to the new one.

People forget the upgrade in step 5. A new chart that installs perfectly may still fail as an upgrade, because of a changed selector. That's the case that production will meet.

### Q9. After moving to Helm 4, deploys of one service fail with a conflict on `.spec.replicas`. Explain.

The service has an autoscaler, and the chart also sets `replicas`. Only this service fails because it was probably installed fresh with Helm 4, which then uses server-side apply. Older releases keep client-side apply. With server-side apply, the API server records who set each field: Helm set it at the install, then the autoscaler changed it. Now Helm wants to set it again, and the server refuses to take it away from the other owner.

The error shows an old mistake. With client-side apply, each deploy silently set the count back to the chart's number, for example from 12 to 3 at noon, and the autoscaler had to climb again.

The fix is in the template: render `replicas` only if autoscaling is off. I wouldn't use `--force-conflicts`, because it brings the old behaviour back. After the change I watch the number of pods during the first deploy.

### Q10. Where do secrets go when you deploy with Helm or Kustomize?

Not into values files in Git, and not on the command line. A value passed to Helm is stored in the release Secret, for ten revisions, and often printed in the pipeline log too.

My first choice is a reference: the chart contains only the name of a Secret, and something else creates it, for example the External Secrets Operator, which copies it from AWS Secrets Manager. The password never passes through the deploy.

The second choice is encrypted files in Git with SOPS, decrypted in the cluster or at the last step.

With references, one thing changes: a new password doesn't change the pod template, so pods don't restart by themselves. I need a plan for rotation, such as a reload controller or an app that reads the file again.

### Q11. Your company has 60 services, each with its own copied chart. How do you improve that?

First I measure the pain: how long does a change take that all need, for example a new security setting? If it's sixty pull requests, that's the argument.

Then I build one shared chart with a small interface: image, port, resources, scaling, settings. It has safe defaults for probes, security context and spreading over zones. It's versioned, and each service pins a version.

I move five services with their teams, compare the rendered YAML before and after so that nothing changes by accident, and only then the rest. An update bot opens the pull request for each new chart version.

The risk is that one bad chart version breaks sixty services. So new versions go to test services first. And there must be an exit: a service with special needs may patch the output or use its own YAML.

> [!SENIOR]
> Say how you keep the shared chart small. Each new option needs a second team that wants it. Otherwise after two years it has 300 options, and nobody dares to change it.

### Q12. During an incident you run `helm rollback`, and the errors don't stop. What could be the reason?

I would check these, in this order:

- Did it really go back? The revision before may have been broken or failed too. I look at the running image, not at Helm's status.
- Is it the code at all? If the cause is a setting in a Secret, a dependency or the traffic, the old version fails in the same way.
- Did the new version change data? A migration removed a column, or wrote messages that the old code can't read.
- Are the old pods starting? They may wait for an image, a node or a quota.
- Does a GitOps tool put the new version back? With Argo CD, a manual change is undone within minutes, so the rollback must happen in Git.

While I check, I reduce the damage in another way: switch off the feature flag, or send traffic to a healthy region.

## Problem solving

### Problem 1: The same chart, different results

Staging and production use the same chart and version. In production, the pods have no memory limit, although `values.yaml` has one. The production file contains:

```yaml
resources:
  requests: { cpu: 500m }
  limits:
```

What happens? How do you find such cases in all services?

#### Solution

The key `limits:` with nothing after it is `null` in YAML. In Helm, a null value **removes** the default from the chart. So production has no limits. The author probably deleted a line and left the key.

`requests` is a map, so it's merged: the memory request from the defaults stays. That makes the result harder to guess.

To find them all:

1. Render every service with every environment file in a scheduled pipeline.
2. Check the output, not the input: each container needs a memory limit. A policy tool or a small `jq` script can do this.
3. Add the rule to the cluster as an admission policy, first as a warning.
4. In the shared chart, let the schema require `limits.memory`.

The lesson for reviews: a values file shows what somebody typed, and only the rendered YAML shows what will run.

### Problem 2: From copied folders to one base

You inherit `k8s-staging/` and `k8s-prod/`, twelve files each, copied two years ago. How do you move to Kustomize without changing production?

#### Solution

1. Get the truth: `kubectl diff -f k8s-prod/`. If the cluster differs from Git, fix that first.
2. Copy production into `base/`. Make an overlay for production with nothing in it, except the base.
3. Build it and compare with the old folder: `kubectl kustomize overlays/production | kubectl diff -f -`. The goal is an empty diff.
4. Now compare the staging files with the base. Sort each difference: wanted (copies, address, log level) goes into the staging overlay. Forgotten (a probe that only production has) is fixed by using the base.
5. Switch the pipeline for staging, then for production, again with an empty diff.
6. Only then use the generator for ConfigMaps. It changes names and restarts pods, so it's a separate, visible step.
7. Delete the old folders in the same pull request that switches the pipeline.

The work is step 4. Many of the differences were never meant to exist.

## Recap

- Helm fills templates and keeps a history. Kustomize patches plain YAML and keeps nothing.
- New values on an upgrade replace all earlier ones. Pass one full file per environment, every time.
- "Deployed" means accepted, not healthy. Use `--rollback-on-failure`, or at least `--wait`, on every deploy.
- A rollback goes to the last revision that Helm calls successful, and restores YAML only, never data.
- Quote tags and string values. `1.10` becomes `1.1`, and a hash can become a number.
- With Helm 4, a conflict means that two owners set one field. Leave `replicas` out when an autoscaler owns it.
- A setting must be part of the pod template, by checksum or by hashed name, or pods won't see it.
- Helm doesn't update CRDs in the `crds/` folder. Selectors can't be changed.
- Review and test the rendered YAML, for every environment.
