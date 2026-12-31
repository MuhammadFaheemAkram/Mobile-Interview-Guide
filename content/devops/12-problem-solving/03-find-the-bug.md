---
title: Find the Bug
summary: "Fifteen short files with one real bug each: Dockerfiles, Compose, workflows, manifests, Helm, Terraform, IAM, Nginx, bash and an alert rule, each with its symptom and its fix."
level: advanced
tags: [debugging, code-review, puzzles, configuration, interview-practice]
checked: 2026-12-27
---

## Overview

Every hour, a small script warns the team about a full disk:

```text
disk almost full: 52%
```

Someone raises the limit from 90 to 95. An hour later: `disk almost full: 52%`. The script has one condition, and three people have read it.

```bash
if [ $used > 90 ]; then
  echo "disk almost full: ${used}%"
fi
```

The hint lies in the folder where the script runs: two empty files with the names `90` and `95`. Inside `[ ]`, the sign `>` isn't a comparison. It's the shell's normal redirection. The line means "test that `$used` isn't empty, and write the output to a file called 90". It's always true. The number comparison is `-gt`.

This is what the round "find the bug" is made of. The interviewer shows a file of 10 to 20 lines and one sentence about what goes wrong. Configuration is a good subject for it, because it rarely crashes. It's valid, it's accepted, and it does something else.

Each question below has a **symptom**, a file and **one** real bug. The files are shortened, so a missing log or limit isn't the answer. I ran each of them with the bug and without it, except where the text says otherwise. Decide on your answer before you open mine.

## How to look

### Read the symptom twice, the file once

```mermaid
flowchart TD
  A["What did the author want?"] --> B["What does each tool really do with it?"]
  B --> C["Follow one value from start to end"]
  C --> D["Name the line and the proof"]
  D --> E["Fix it, then say which check finds it"]
```

The second box is where most bugs are. A file passes through several readers: YAML, a template, a shell, the program itself. Each one changes something and hands it on.

### Six questions that find most of them

| Ask | It finds |
| --- | --- |
| Who replaces this `$`, and when? | Compose, shell, workflow and Dockerfile variables |
| Is it a string, a number or true/false? | `"false"`, `128m`, conditions that are always true |
| Where does this value stop being visible? | Build stages, subshells, jobs |
| What happens if the key isn't there? | IAM conditions, `try`, new metrics |
| Does a second block add or replace? | Nginx headers, S3 lifecycle rules |
| Which path does this name end up at? | Copied environments, `alias` |

> [!TIP]
> If you see something else that worries you, say it in one sentence and go on. "The image isn't pinned, but that doesn't explain the symptom" is a strong sentence. It shows that you can tell a finding from the cause.

> [!NOTE]
> **Coming from mobile or backend:** these are the bugs that a compiler finds for you at home. Here there's often none, so each answer names the tool that comes closest: a linter, a schema, a test.

### Where to start

| Area | Questions |
| --- | --- |
| Containers | Q1 to Q3 |
| Pipelines | Q4 and Q5 |
| Kubernetes and Helm | Q6 to Q8 |
| Terraform and AWS | Q9 to Q11 |
| Nginx, bash, alerts | Q12 to Q15 |

## Interview questions

### Q1. The build gets a version number, but the running container shows an empty one. Where is it lost?

```dockerfile
ARG NODE_VERSION=24
ARG APP_VERSION=dev
FROM node:${NODE_VERSION}-slim
ENV APP_VERSION=${APP_VERSION}
CMD ["node", "-p", "'version: [' + process.env.APP_VERSION + ']'"]
```

```text
$ docker build --build-arg APP_VERSION=4.2.0 -t shop . && docker run shop
version: []
```

#### Answer

An `ARG` before the first `FROM` belongs to no stage. Only the `FROM` lines can read it. That's why `NODE_VERSION` works. Inside the stage, `APP_VERSION` doesn't exist, and an unknown variable becomes an empty text.

Not even the default `dev` arrives, which is a good hint: the value isn't wrong, the variable is missing.

```diff
 FROM node:${NODE_VERSION}-slim
+ARG APP_VERSION
 ENV APP_VERSION=${APP_VERSION}
```

`ARG` without a value means "take the one from above". Every stage that needs it must repeat this line. With it, the container prints `version: [4.2.0]`.

BuildKit warned about it: `UndefinedVar: Usage of undefined variable '$APP_VERSION'`. Nobody reads warnings of a green build. `docker build --check` in the pipeline shows them without building. A smoke test that compares the version of the running container with the commit catches it too.

### Q2. The file is in the image and executable, but the container says "no such file or directory". Why?

```dockerfile
FROM python:3.14-slim AS build
WORKDIR /build
RUN python -m venv venv
RUN venv/bin/pip install gunicorn==23.0.0

FROM python:3.14-slim
WORKDIR /app
COPY --from=build /build/venv ./venv
COPY app.py ./
USER 1000
CMD ["venv/bin/gunicorn", "-b", "0.0.0.0:8000", "app:app"]
```

#### Answer

A Python virtual environment isn't made to be moved. The programs in its `bin` folder are small scripts, and their first line has the **absolute** path of the interpreter from the time of the installation:

```text
$ docker run --rm shop head -1 venv/bin/gunicorn
#!/build/venv/bin/python
```

There is no `/build` in the final image. The kernel can't find the interpreter and reports "no such file", which sounds as if gunicorn were missing.

The fix is to build the environment at the path where it will live: `WORKDIR /app` in the first stage, and `COPY --from=build /app/venv ./venv`. With this change the server started.

`CMD ["venv/bin/python", "-m", "gunicorn", ...]` works too, because it doesn't use the script. But the next tool in the folder would have the same problem.

The pipeline should start each image once before it's pushed. This image builds without any warning and can never run.

### Q3. Redis refuses the password from the Compose file, although it was copied exactly. What happened to it?

```yaml
services:
  cache:
    image: redis:8
    command: ["redis-server", "--requirepass", "winter$harbour9"]
```

```text
$ redis-cli -a 'winter$harbour9' ping
AUTH failed: WRONGPASS invalid username-password pair or user is disabled.
```

#### Answer

Compose replaces variables in the file before it starts anything. `$harbour9` looks like one. It isn't set, so it becomes empty, and the password is `winter`.

It said so, in one line that's easy to miss:

```text
level=warning msg="The \"harbour9\" variable is not set.
Defaulting to a blank string."
```

`docker compose config` prints the file as Compose understands it. That's the fastest check for this whole class of bugs.

A literal dollar sign is written `$$`. But a password doesn't belong in this file anyway. I'd put it into an `.env` file that isn't committed, in single quotes, so that nothing is replaced there:

```text
REDIS_PASSWORD='winter$harbour9'
```

Then `"${REDIS_PASSWORD:?missing}"` in the Compose file, which also refuses to start without a value.

The dangerous part is that the service runs. The password is only weaker than everybody thinks. Generated passwords for such places should use letters and digits only, and be longer.

### Q4. A deploy job should run only for pushes to main. It also runs for pull requests. What is wrong with the condition?

```yaml
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-26.04
    steps:
      - uses: actions/checkout@v7
      - run: make test
  deploy:
    needs: test
    if: ${{ github.event_name == 'push' }} && github.ref == 'refs/heads/main'
    runs-on: ubuntu-26.04
    steps:
      - uses: actions/checkout@v7
      - run: ./deploy.sh staging
```

#### Answer

Only the part inside `${{ }}` is calculated. Its result is pasted into the rest of the line. So GitHub gets the **text** `false && github.ref == 'refs/heads/main'`. A text that isn't empty counts as true. The condition can never be false.

```diff
-    if: ${{ github.event_name == 'push' }} && github.ref == 'refs/heads/main'
+    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
```

An `if` is an expression already, so it needs no `${{ }}` at all. If you use them, they must enclose the complete condition.

I checked this one with a linter and not on GitHub. `actionlint` says it clearly:

```text
condition "..." is always evaluated to true because extra characters
are around ${{ }}
```

That linter belongs in the pipeline of each repository with workflows. And I'd want a second barrier. A deploy job uses an environment, and the environment allows only `main`. Then a wrong `if` ends in a refusal, not in a deploy.

### Q5. The build job prints the image digest, but the deploy job receives an empty text. What is missing?

```yaml
jobs:
  build:
    runs-on: ubuntu-26.04
    steps:
      - uses: actions/checkout@v7
      - id: image
        run: echo "digest=$(./build-and-push.sh)" >> "$GITHUB_OUTPUT"
  deploy:
    needs: build
    runs-on: ubuntu-26.04
    steps:
      - uses: actions/checkout@v7
      - run: ./deploy.sh "$DIGEST"
        env:
          DIGEST: ${{ needs.build.outputs.digest }}
```

#### Answer

`$GITHUB_OUTPUT` creates an output of the **step**. Another job sees only outputs of the **job**, and this job declares none. A property that doesn't exist gives an empty text, not an error.

```diff
   build:
     runs-on: ubuntu-26.04
+    outputs:
+      digest: ${{ steps.image.outputs.digest }}
     steps:
```

I checked this one with `actionlint` too, not on GitHub. It reports `property "digest" is not defined in object type {}`, and that's gone after the fix.

The more interesting question is what `deploy.sh` does with an empty argument. If it deploys `shop@`, it fails, and that's lucky. If it falls back to `latest`, it's green and wrong. So the script begins with a check:

```bash
digest=${1:?usage: deploy.sh DIGEST}
```

The line `echo "digest=$(./build-and-push.sh)"` has a quiet weakness of its own: if the build script fails, `echo` still succeeds. It isn't the cause here, but I'd mention it.

### Q6. A pod hangs in ContainerCreating with "no space left on device". The disk of the node is half empty. Which line is it?

```yaml
containers:
  - name: api
    image: registry.example.com/lamp-api:3.1
    resources:
      requests: { cpu: 100m, memory: 64m }
      limits: { memory: 128m }
```

```text
Warning  FailedMount  MountVolume.SetUp failed for volume
"kube-api-access-c8mch": write .../ca.crt: no space left on device
```

#### Answer

The small `m` means **milli**, a thousandth. For CPU that's right: 100m is a tenth of a core. For memory, `128m` is 0.128 **bytes**. The author meant `128Mi`.

The message is misleading because of a detail. The files for the service account live in a small filesystem in memory, and the kubelet makes it no larger than the pod's memory limit. With a limit of a fraction of a byte, not even a certificate fits. So a memory mistake looks like a full disk.

```diff
-      requests: { cpu: 100m, memory: 64m }
-      limits: { memory: 128m }
+      requests: { cpu: 100m, memory: 64Mi }
+      limits: { memory: 128Mi }
```

The API server accepts the file and only warns: `fractional byte value "128m" is invalid, must be an integer`. In a pipeline, this warning scrolls past.

I'd turn it into an error with an admission rule on memory values, or with a test on the rendered manifests. `kubectl get pod -o yaml` shows the value as written, so say the unit aloud when you review it.

### Q7. A report pod ends after a second with exit code 0 and an empty log. No report exists. What is wrong with the command?

```yaml
containers:
  - name: reports
    image: busybox:1
    command: ["sh", "-c", "echo", "building report for", "2026-12"]
```

#### Answer

`sh -c` takes exactly **one** argument as its script: the text right after `-c`. Here that's `echo`, without anything to print. The other two arguments aren't part of the script. They become `$0` and `$1` inside it, and nobody uses them.

So the shell runs `echo`, prints an empty line, and ends happily. For Kubernetes it's `Completed`.

```diff
-    command: ["sh", "-c", "echo", "building report for", "2026-12"]
+    command: ["sh", "-c", "echo building report for 2026-12"]
```

With the correct form the log has its line. If no shell feature is needed, leave the shell out: `["/app/report", "--month", "2026-12"]`. Then each list entry is one argument, and nothing is interpreted.

The nasty variation is `["sh", "-c", "/app/migrate", "--dry-run"]`. The program runs, but without `--dry-run`, and it doesn't complain.

Exit code 0 isn't proof of work. The job should write what it did, for example the number of rows. An alert should ask "is there a report for this month?" and not "did the pod succeed?".

### Q8. The production values say `debug: "false"`, and production logs at debug level. Why does Helm do that?

```yaml
# templates/config.yaml
data:
  {{- if .Values.debug }}
  LOG_LEVEL: debug
  {{- else }}
  LOG_LEVEL: info
  {{- end }}
```

```yaml
# prod.yaml
debug: "false"
```

#### Answer

With quotes, `"false"` is a text of five characters. In Helm's templates, a text is true when it isn't empty. So the value that says "false" switches debugging on.

```text
$ helm template shop . -f prod.yaml | grep LOG_LEVEL
  LOG_LEVEL: debug
$ helm template shop . --set debug=false | grep LOG_LEVEL
  LOG_LEVEL: info
```

`--set-string debug=false` has the same effect as the quotes. Tools that generate values from environment variables often write everything as text, so this bug usually arrives with automation.

The quick fix is to remove the quotes. The lasting one is a schema next to the chart, because then nobody has to know this:

```json
{ "type": "object", "properties": { "debug": { "type": "boolean" } } }
```

As `values.schema.json`, it stops the install:

```text
- at '/debug': got string, want boolean
```

`helm lint` without the schema found nothing. I'd also render the chart with the real production values in the pipeline and compare the output with the last release. `LOG_LEVEL: debug` in that diff is hard to overlook.

### Q9. Every Terraform plan shows a change on a bucket that nobody touched, and old files are deleted only in some weeks. What is the conflict?

```hcl
resource "aws_s3_bucket_lifecycle_configuration" "tmp" {
  bucket = aws_s3_bucket.scans.id
  rule {
    id     = "delete-tmp"
    status = "Enabled"
    filter { prefix = "tmp/" }
    expiration { days = 7 }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "archive" {
  bucket = aws_s3_bucket.scans.id
  rule {
    id     = "archive-originals"
    status = "Enabled"
    filter { prefix = "originals/" }
    transition {
      days          = 90
      storage_class = "GLACIER_IR"
    }
  }
}
```

#### Answer

A bucket has **one** lifecycle configuration with a list of rules. Each of these resources writes the complete list. The second one replaces the first, and the next plan wants to change it back:

```text
  # aws_s3_bucket_lifecycle_configuration.tmp will be updated in-place
      ~ rule {
          ~ id     = "archive-originals" -> "delete-tmp"
```

The next apply writes the first list again, and then the other resource is missing its rule. So the two take turns, and the files in `tmp/` are cleaned only while the first one is active. I tested this against a local stand-in for S3, not in a real account: each plan after an apply wanted to change the other resource.

The fix is one resource with two `rule` blocks. After that, the plan said "No changes".

Be careful on the way: removing the second block from the code makes Terraform delete the bucket's configuration, and that's the shared one. A `removed` block with `destroy = false` in its `lifecycle` makes Terraform only forget the second resource. And look at the plan again after the apply, don't stop at "Apply complete".

A plan that is never empty is a bug report. People get used to it, and then they miss the day it shows something real. When a second resource points to the same object, always ask: does it add, or does it replace?

### Q10. The audit log should be kept for 365 days. The plan says 7, without any error. Which line hides the mistake?

```hcl
variable "settings" {
  type    = any
  default = {}
}

resource "aws_cloudwatch_log_group" "audit" {
  name              = "/clinic/audit"
  retention_in_days = try(var.settings.retention_day, 7)
}
```

```hcl
# prod.tfvars
settings = { retention_days = 365 }
```

#### Answer

The resource asks for `retention_day`, the file has `retention_days`. That's the typo. But `try` is the reason why nobody hears about it. It takes the first expression that doesn't fail, and a wrong name is a failure like any other. So the default wins, for ever.

I'd declare the shape and let Terraform supply the default:

```hcl
variable "settings" {
  type = object({
    retention_days = optional(number, 7)
  })
  default = {}
}
```

Now the resource says `var.settings.retention_days`, and the typo from above is an error in `terraform validate`: "This object does not have an attribute named "retention_day"".

One gap stays. If the mistake is in the `.tfvars` file, Terraform drops the unknown attribute silently, and the plan shows 7 again. I tried it. So for a value with legal weight I'd write `retention_days = number` and leave out both defaults. Then a missing or misspelled value stops the plan.

`try` is right for data that really varies, such as a decoded JSON file from somewhere else. Around our own variables, it turns errors into wrong values.

### Q11. Deleting servers needs a second factor. Still, a user deleted one with an access key and no second factor. What is wrong with the policy?

```json
{
  "Effect": "Deny",
  "Action": ["ec2:TerminateInstances", "rds:DeleteDBInstance"],
  "Resource": "*",
  "Condition": {
    "Bool": { "aws:MultiFactorAuthPresent": "false" }
  }
}
```

#### Answer

The condition compares a value. With a long-lived access key, there's **no value**: AWS puts `aws:MultiFactorAuthPresent` into the request only for temporary credentials, such as a console session. If the key is missing, `Bool` doesn't match, so the `Deny` doesn't apply, and the user's normal rights decide.

That's why the test passed. In the console, without a second factor, the delete was refused. The way that matters most was open.

```diff
-    "Bool": { "aws:MultiFactorAuthPresent": "false" }
+    "BoolIfExists": { "aws:MultiFactorAuthPresent": "false" }
```

`IfExists` means: if the key isn't there, treat the condition as met. For a `Deny`, that's the safe direction. I haven't run this against a real account. The AWS documentation describes exactly this case and marks the first form as "not recommended".

It belongs on IAM users, not on the roles of services, which never have a second factor. Users with access keys then need a temporary session with a code.

Better is a login through Identity Center, without any long-lived key. But such sessions don't carry this key at all, so this statement would refuse them **always**, even after a second factor. There you demand the second factor at the login itself.

> [!SENIOR]
> The general lesson: for every condition, ask what happens when the key is absent, and test the refusal with each kind of login. A policy is proven by the requests it stops.

### Q12. A web server shows only its folder with static files. A security test reads a file next to that folder. How is that possible?

```nginx
server {
    listen 80;
    root /srv/site;

    location /static {
        alias /srv/data/static/;
    }
}
```

*In `/srv/data` there's also a file `deploy.env`.*

#### Answer

Two slashes don't match. `location /static` has none at the end, `alias` has one. Nginx cuts `/static` from the address and appends the rest to the alias. For `/static/app.css`, that gives a harmless double slash.

But `/static` as a prefix also matches `/static..`. An address that continues with `../` after it is appended to `/srv/data/static/`, and the result is one folder higher. In my test, `deploy.env` was readable.

```diff
-    location /static {
+    location /static/ {
         alias /srv/data/static/;
     }
```

With the slash, the same request got a 404, and the normal files still worked.

Often `root` is simpler. `location /static/ { root /srv/data; }` serves the same folder, and there's nothing to cut.

I'd check all `alias` lines for this, since it's copied from file to file. The linter gixy knows the pattern. A test for it is one request in the pipeline that must return 404. And a file with secrets has no place next to public files. Rotate what was in it, and look in the access log for `/static..` to see if somebody was faster.

### Q13. A security header appears on all pages except the start page. Who removes it?

```nginx
server {
    listen 80;
    root /srv/site;
    add_header X-Frame-Options DENY always;
    add_header Content-Security-Policy "default-src 'self'" always;

    location = /index.html {
        add_header Cache-Control "no-cache" always;
    }
    location / { }
}
```

#### Answer

The third `add_header` does. In Nginx, a block inherits these lines from the level above only if it has **none of its own**. One `add_header` in the `location`, and both security headers are gone for it:

```text
$ curl -sI http://127.0.0.1/ | grep -iE '^(x-frame|content-sec|cache)'
Cache-Control: no-cache
```

The start page is the one page that needs them most. It happened when somebody fixed a caching problem, and no test looked at the other headers.

The old fix is to repeat the lines, usually with an `include` of a small file in each block that adds a header. Since version 1.29.3 there's a direct way:

```nginx
location = /index.html {
    add_header_inherit merge;
    add_header Cache-Control "no-cache" always;
}
```

I tested it on 1.31, and all three headers were there.

`proxy_set_header` has the same rule. One new line in a `location`, and `Host` and `X-Forwarded-For` from the level above are no longer sent. So the review question for Nginx is always: does this line add to the outer ones, or does it replace them? And a test asks for the headers of three or four real addresses, not only of one.

### Q14. A script lists two hosts without a backup and then says "0 hosts without a backup". Why doesn't it count?

```bash
#!/usr/bin/env bash
set -euo pipefail
failed=0
cat hosts.txt | while read -r host; do
  if ! grep -q "^$host ok" results.txt; then
    echo "$host: backup missing"
    failed=$((failed + 1))
  fi
done
echo "$failed hosts without a backup"
(( failed == 0 ))
```

```text
db-2: backup missing
files-1: backup missing
0 hosts without a backup
```

#### Answer

Bash runs each part of a pipe in its own process, a **subshell**. The loop is a part of a pipe. It counts correctly, in a copy of the variable, and that copy ends with the loop. The main script still has its 0.

The last line makes it serious. `(( failed == 0 ))` is the exit code, so the job is green while two backups are missing.

The fix is to remove the pipe and give the loop the file directly:

```diff
-cat hosts.txt | while read -r host; do
+while read -r host; do
   ...
-done
+done < hosts.txt
```

Now it says "2 hosts without a backup" and ends with 1.

If the input comes from a command, use `done < <(command)`. There, the exit code of `command` is lost, so I'd rather write its output to a file first and check it.

ShellCheck reports this as SC2030 and SC2031, but only as information. If your pipeline fails only on errors, it lets the script pass. Check a script like this with one known bad case. A monitor that has never been red hasn't been tested.

### Q15. An alert should fire when an invoice run fails. The first failure of the year came, and the alert stayed silent. What does the rule miss?

```yaml
- alert: InvoiceRunFailed
  expr: increase(invoice_runs_total{result="failed"}[1h]) > 0
```

*The program counts with a label: `runs.labels(result="failed").inc()`.*

#### Answer

`increase` needs two samples to see a difference. A labelled series doesn't exist until the program uses that label for the first time. So before the first failure there is nothing, not a 0. Then the series appears with the value **1** and stays at 1. From 1 to 1 the increase is 0.

The second failure would fire. For a job that fails once a year, that's no use.

The fix is in the program: create all label values at the start, so that the series begins at 0.

```python
for result in ("ok", "failed"):
    runs.labels(result=result)          # exists now, with the value 0
```

I played both cases against the rule with `promtool test rules`:

```text
series appears with 1:      got: []        no alert
series was 0, then 1:       alert fires
```

After a restart, the program also begins at 0 again, so this must run at each start.

For a job that runs once a day, another metric is more reliable: the time of the last **success**. The alert says "no success for 26 hours". It also finds the runs that never started, and those have no failure to count.

## Recap

- The bug is rarely a wrong word. It's a right word that another reader understands differently.
- Dockerfile: an `ARG` above `FROM` must be repeated in the stage. A virtual environment can't be moved.
- Compose replaces `$name`. `docker compose config` shows the result.
- Workflow: `${{ }}` around half a condition makes it always true. Step outputs aren't job outputs.
- Kubernetes: memory is `Mi`, never `m`. After `sh -c` comes one single text.
- Helm: the text `"false"` is true. A schema stops it.
- Terraform: two resources for one configuration replace each other. `try` hides typing errors.
- IAM: ask what a condition does when the key is missing.
- Nginx: an own `add_header` drops the inherited ones. `location` and `alias` both end with a slash.
- Bash: a loop behind a pipe can't change your variables. `[ a > b ]` writes a file.
- Metrics: a series that starts at 1 has no increase.
- Finish each answer with the check that finds the next one: a linter, a schema or one real request.
