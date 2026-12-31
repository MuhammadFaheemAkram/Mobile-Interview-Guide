---
title: Terraform in a Pipeline
summary: "Plan on the pull request, apply after the merge, and what happens between the two: stale plans, dangerous lines, drift, tests, and an apply that stops halfway."
level: core
tags: [terraform, ci-cd, plan, drift, policy]
checked: 2026-12-27
---

## Overview

What the reviewer approved, a small change that adds an internal DNS zone:

```text
Plan: 1 to add, 0 to change, 0 to destroy.
```

What the job did after the merge, two hours later:

```text
  # aws_instance.bastion must be replaced
      ~ ami = "ami-40157764f537dd331" -> "ami-e1e85f05d6e5e6199" # forces replacement
  # aws_route53_zone.internal will be created
Plan: 2 to add, 0 to change, 1 to destroy.
```

Nobody touched the server. Its file asks for "the newest base image", and a new image was published between the two runs. The job made its own fresh plan and applied it without asking. So what exactly had the reviewer approved?

A **pipeline** for Terraform runs the commands on a server and not on laptops. The usual shape: a pull request shows a plan, a person reads it, the merge starts the apply. It gives you one place with the powerful keys, a record of each change, and a second pair of eyes.

The hard part isn't the commands. It's the gap between the plan that people read and the plan that runs. Interviewers go there quickly. They also ask what you look for in a plan, how you notice drift, what you test, and what you do when an apply stops in the middle.

## How it works under the hood

### Two plans, two purposes

```mermaid
flowchart TB
  PR["Pull request"] --> P1["Plan to read"]
  P1 --> R["Review and merge"]
  R --> P2["Final plan, saved"]
  P2 --> C{"Dangerous?"}
  C -->|no| A["Apply the saved plan"]
  C -->|yes| H["A person decides"]
  H --> A
```

The plan on the pull request is **advice**. It's based on the branch and on the world at that minute. Others may merge first, or somebody may change something by hand.

The plan after the merge is the **contract**. It's made from `main`, saved to a file, checked, and exactly that file is applied. If the state changes before the apply starts, Terraform refuses:

```text
Error: Saved plan is stale
The given plan file can no longer be applied because the state was
changed by another operation after the plan was created.
```

This protects you from another Terraform run. It doesn't notice a change made in the console in the meantime, because that doesn't touch the state.

Some teams turn the order round and apply **before** the merge, from the pull request, with a tool such as Atlantis. Then `main` only has what really worked. The price is that a pull request holds a lock until it is applied, and that unmerged code changes production.

### Two roles, because a plan is not harmless

People call a plan "read-only". For the cloud, that's right. But look at what the job can do:

- It reads the state, so it can read every secret in there.
- It runs the code of the pull request. A `data "external"` block or an unknown provider runs a program during the plan.

So the plan job gets its own cloud role with read rights only, and the apply role is only available to jobs on `main`. Pull requests from people outside the company should get no role at all. How a job receives a role without stored keys is explained in the GitHub Actions in Depth topic.

### Reading a plan for danger

A useful order for the eyes, from the most expensive mistake to the cheapest:

1. The last line. Are the three numbers what the title promises?
2. Every `destroy` and `must be replaced`. Is there data in it? Who uses its id?
3. Changes in place on things that hold state or let people in: databases, disks, encryption keys, security groups, IAM policies, DNS.
4. Values that look like another environment.
5. `(known after apply)` in a place where you expected a fixed value.

A plan of 400 lines gets no real review. If yours are often that long, the state is too large or the pull request does two things.

### Let a machine catch the worst cases

A plan can be exported as JSON. Then a rule becomes a few lines of code, and it never gets tired:

```bash
terraform show -json orders.tfplan | jq -r '.resource_changes[]
  | select(.change.actions | index("delete")) | .address'
```

There are three layers of automatic checks, and they see different things:

| Check | Looks at | Finds, for example |
| --- | --- | --- |
| Scanner (Checkov, Trivy) | Code | Port 22 open to the world |
| Policy on the plan | Actions and final values | "Destroys a database" |
| Rules in the cloud | Each API call | Things done outside Terraform |

A scanner can't know that a harmless edit replaces a database, because that only shows in the plan. For policies on the plan, teams use Open Policy Agent, or Terraform's own policy feature, which left its experimental stage in version 1.17 (October 2026). A script with ten lines is a good start too.

### Drift: when reality moves

Drift means that somebody or something changed a resource outside Terraform. A nightly job looks for it:

```bash
terraform plan -detailed-exitcode -lock=false > plan.txt
```

The exit code tells the job what happened: `0` nothing to do, `1` error, `2` there are changes. Many CI shells stop at any code except 0, so catch the 2 and report it.

One detail surprises many experienced people. An ordinary plan answers "would I change something?", and that isn't the same question as "did something change?". Suppose that each firewall rule is a resource of its own, and somebody opens port 22 by hand. The two kinds of plan then disagree:

| Command | Exit code |
| --- | --- |
| `plan -detailed-exitcode` | 0 |
| `plan -refresh-only -detailed-exitcode` | 2 |

The new rule isn't in the state, so the ordinary plan has nothing to correct. The refresh-only plan compares the group's own attributes and finds one rule more. So run both in the nightly job. After a normal change, the second one can report harmless leftovers, such as rules that Terraform itself just added. `terraform apply -refresh-only` records them once, and then the check is quiet. For security groups you can go further and tell Terraform that no other rules may exist, with `aws_vpc_security_group_rules_exclusive`. The next apply then removes the port.

> [!SENIOR]
> Don't let a job repair drift automatically on the first day. A manual change is often tonight's fix for an incident. Report it to the owner with the name from the audit log, and count how often it happens. Many drifts in one place mean that your pipeline is too slow for the people who need it.

### An apply that stops halfway

Terraform has no rollback. If the seventh of twelve resources fails, the first six stay, everything that doesn't depend on the failed one is still attempted, and the state records what was done.

A typical case is a typing error in the name of a policy. `validate` can't see it, and neither can the plan, because only AWS knows which policies exist:

```text
aws_sqs_queue.print: Creation complete after 25s
Error: attaching IAM Policy (.../AmazonSQSReadOnlyAcess) to IAM Role:
NoSuchEntity: Policy ... does not exist or is not attachable.
```

You correct the name and plan again:

```text
  # aws_iam_role_policy_attachment.x will be created
Plan: 1 to add, 0 to change, 0 to destroy.
```

Only the missing piece is left. So the normal answer is **forward**: fix the cause, plan, apply. Going back means reverting the commit and applying that, and it's a new change with its own plan. For a deleted database, there is no way back in Terraform at all. That's a restore.

## In practice

### The pull request job

```yaml
on:
  pull_request:
    paths: ["live/prod/orders/**", "modules/**"]

permissions:
  contents: read
  id-token: write # short-lived cloud credentials

jobs:
  plan:
    runs-on: ubuntu-24.04
    defaults:
      run:
        working-directory: live/prod/orders
    steps:
      - uses: actions/checkout@v7
      - uses: hashicorp/setup-terraform@v4
        with:
          terraform_version: 1.17.3
          terraform_wrapper: false
      - uses: aws-actions/configure-aws-credentials@v6
        with:
          role-to-assume: arn:aws:iam::123456789012:role/tf-orders-plan
          aws-region: eu-west-1
      - run: terraform init -input=false -lockfile=readonly
      - run: terraform validate
      - run: terraform plan -input=false -lock=false -no-color > plan.txt
      - run: cat plan.txt >> "$GITHUB_STEP_SUMMARY"
```

`-lock=false` is right here and wrong in an apply. The plan is only for reading. It doesn't need write access for a lock, and ten open pull requests don't block the real apply. In a real repository, also pin the actions to commit hashes.

### After the merge

```yaml
concurrency: # for the whole run, plan and apply together
  group: tf-prod-orders
  cancel-in-progress: false

jobs:
  final-plan:
    runs-on: ubuntu-24.04
    steps:
      # same checkout, setup and init, with a read role that may write the lock
      - run: terraform plan -input=false -out=orders.tfplan
      - run: ./ci/check-plan.sh orders.tfplan
      # store orders.tfplan where only the apply job can read it

  apply:
    needs: final-plan
    runs-on: ubuntu-24.04
    environment: production # a person approves here
    steps:
      # same checkout, setup and init, with the role tf-orders-apply
      # fetch orders.tfplan
      - run: terraform apply -input=false orders.tfplan
```

Two things deserve a comment. The `concurrency` block covers the whole run. If it covered only the apply, two merges could plan side by side, and the second plan would be stale. `cancel-in-progress: false` means that a newer merge never kills a running apply. A run that waits for approval holds the queue, so reject what you don't want.

The plan file contains secrets in plain text, so don't store it as an ordinary build artifact, which everyone with read access to the repository can download. A path in the state bucket, with a short lifetime, has the right protection already.

### The check that says no

```bash
#!/usr/bin/env bash
set -euo pipefail

protected='^(aws_db_|aws_rds_|aws_s3_bucket$|aws_dynamodb_table$|aws_vpc$)'

lost=$(terraform show -json "$1" | jq -r --arg re "$protected" '
  .resource_changes[]?
  | select(.change.actions | index("delete"))
  | select(.type | test($re))
  | "\(.change.actions | join(" then "))  \(.address)"')

if [[ -n "$lost" ]]; then
  echo "This plan destroys protected resources:"
  echo "$lost"
  exit 1
fi
```

For a pull request that changes the address range of a network, it prints:

```text
This plan destroys protected resources:
delete then create  aws_vpc.main
```

There must be a way through for the rare case when it's meant. A label on the pull request that only two people may set is enough. Without it, someone will switch the check off for everybody.

### Testing a module without a cloud

`terraform test` reads files that end in `.tftest.hcl`. With a mock provider and `command = plan`, it needs no account and takes seconds:

```hcl
mock_provider "aws" {}

variables {
  name                    = "orders-emails"
  handler_timeout_seconds = 20
}

run "message_stays_hidden_while_the_worker_runs" {
  command = plan
  assert {
    condition     = aws_sqs_queue.main.visibility_timeout_seconds >= 120
    error_message = "Must be at least 6 times the handler timeout."
  }
}

run "rejects_a_name_with_spaces" {
  command = plan
  variables {
    name = "Orders Emails"
  }
  expect_failures = [var.name]
}
```

```text
  run "message_stays_hidden_while_the_worker_runs"... pass
  run "rejects_a_name_with_spaces"... pass
Success! 2 passed, 0 failed.
```

Test the decisions of your module: the calculation, the default, the refused value. A test that repeats "the name is the name" finds nothing. Note that a `run` block without `command` does a real apply and creates real resources for a short time. That's useful too, in a separate test account, once a night.

## Pitfalls and interview traps

> [!TRAP]
> **`terraform apply -auto-approve` after the merge.** It makes a new plan that nobody has seen and runs it. Save the final plan, check it and apply that file.

> [!TRAP]
> **Treating the plan job as harmless.** It can read all secrets in the state, and it runs code from the pull request. Give it a separate role, and nothing to strangers.

> [!TRAP]
> **Cancelling a running apply.** A pipeline setting that kills old runs is fine for tests. For Terraform, it leaves a lock and perhaps resources that the state doesn't know.

> [!TRAP]
> **"No changes, so there is no drift."** New things made by hand aren't in the state. Run `-refresh-only` as well, and look at the audit log for the rest.

> [!TRAP]
> **Counting on a rollback.** Terraform stops where it fails and keeps what it did. Reverting a commit is a new change, and it brings no data back.

## Interview questions

### Q1. Describe a pipeline for Terraform changes from pull request to production.

On the pull request: format, validate, a security scan, then a plan with a read-only role. The plan is shown in the pull request, and a colleague reads it, not only the code.

After the merge, the pipeline makes a new plan from `main` and saves it to a file. A small policy check reads it and stops if a database would be destroyed, for example. For production, a person approves. Then the job applies exactly that file, with a different role that only this job can take. Only one apply runs at a time for each state, and it's never cancelled.

At night, a separate job looks for drift.

Each stack has its own path and its own job, so a change to one service doesn't plan the whole company. The same version goes to staging first.

### Q2. Why isn't it enough to apply after the pull request was approved?

Because time passes. The approved plan was made from the branch at some minute. Before the apply, another pull request may be merged, someone may change something in the console, or a "newest image" lookup may return a new image. A plain `apply` in the pipeline makes a fresh plan and runs it, and it can contain a destroy that nobody has seen.

So I make the final plan after the merge, save it, compare or check it, and apply the saved file. If another run changed the state meanwhile, Terraform refuses the file as stale.

I also make surprises less likely. Branches must be up to date before they are merged. Image ids are fixed values that a bot raises in its own pull request. And pull requests are small, so the time between plan and apply is hours and not weeks.

### Q3. What do you look for when you review a plan?

I start with the numbers in the last line and compare them with the title. "Add a tag" with two destroys is already a no.

Then I go through every destroy and replace. For each, I ask if there's data inside and who uses its id. Then changes in place that can still hurt: a database class that means a restart, a shorter backup time, a wider security group, a broader IAM policy, a DNS record. The summary counts these as harmless changes, and they cause many of the incidents.

Next, values that look like the wrong environment.

If the plan is too long to do this honestly, I say so and ask to split it. Approving 400 lines that I haven't read helps nobody. A machine check for the worst cases runs before me, so my attention goes to what only a person can judge.

### Q4. An apply failed after 7 of 12 resources. What state are you in, and what do you do?

Nothing is rolled back. What was created exists and is in the state, and Terraform also finished the things that didn't depend on the failed one. So the system is in between, and my first question is whether users are affected.

I read the error. Often it's something that the plan can't know: a missing permission, a limit of the account, a name that's taken. I fix the cause and plan again. The new plan shows only what's left, and I apply it.

I'm careful with one case. If the process was killed, some resources may not have reached the state. Then I check for the lock and look for "will be created" on things that exist.

I'd only go back if the half-finished state hurts and the fix takes long. Then I revert the commit and read that plan too, because going back can also destroy things.

### Q5. What is drift, and how do you detect and handle it?

Drift is a difference between the real resources and what Terraform last recorded, because something changed outside of it. It can be a person in the console, a script, or the cloud provider itself.

I detect it with a scheduled job. `terraform plan -detailed-exitcode` returns 2 if there's something to change. I also run it with `-refresh-only`, because the ordinary plan misses some things: a firewall rule added by hand is a new object that no state knows. For things made completely outside, I use the cloud's audit log.

Handling is a decision, not an automatic repair. If the manual change was right, it goes into the code. If not, the next apply takes it back, at a safe time. I tell the person who did it, without blame, and ask what made the normal way too slow.

### Q6. What is wrong with this job?

```yaml
apply:
  concurrency:
    group: terraform
    cancel-in-progress: true
  steps:
    - run: terraform init -upgrade
    - run: terraform apply -auto-approve
```

Four things. `cancel-in-progress: true` kills a running apply when the next commit arrives. That leaves a lock behind, and perhaps resources that aren't in the state.

`-auto-approve` without a saved plan applies something that nobody has read.

`init -upgrade` takes the newest providers that fit the range and ignores the committed lock file. So a new provider version reaches production on its first day, in an unrelated change. I'd use `-lockfile=readonly`.

And the group `terraform` is one queue for every stack and environment. A slow change in staging blocks a fix for production. I'd name the group after the state, such as `tf-prod-orders`.

The fix: save the final plan, check it, get an approval for production, apply that file, and never cancel.

### Q7. How do you test Terraform code?

In layers, the cheap ones first. Format and `validate` catch typing errors. A linter and a scanner catch known bad patterns, such as a public bucket.

Then `terraform test` for modules. With a mock provider and `command = plan`, I can check the decisions without an account: this input gives this timeout, this wrong name is refused. It runs in seconds on each pull request.

A few tests do a real apply in a separate account at night, because only the real API knows limits, permissions and valid combinations. They cost a little money and need a clean-up for what fails halfway.

And the best test for a stack is staging with the same module version, followed by a check that the service answers. I don't aim for high coverage. Most Terraform code is values, and testing that a value equals itself finds no bug.

### Q8. Which permissions does the pipeline's role need, and how do you limit the damage?

I separate plan and apply. The plan role reads the cloud and the state. The apply role can write, and only the job on `main` in that repository can take it, through short-lived credentials and not a stored key.

A full administrator role for one pipeline is the common shortcut, and it makes that pipeline the best target in the company. I give each stack its own role with the services that it uses. For IAM itself, I add a permissions boundary, so that a role made by the pipeline can't be stronger than the limit. Above that, a rule for the whole account denies what no pipeline should do, like switching off the audit log.

Finding the exact permissions takes some time. I start with the services, watch the "access denied" errors and the access report, and narrow down over weeks. Perfect least privilege on day one mostly means that people ask for admin rights on day two.

### Q9. The pipeline is down, and production needs a change now. What is your plan?

This must exist before the night when we need it. I call it break-glass access: an emergency role that two or three people on call can take, with a second factor, for an hour, and each use sends a message to the team channel.

In the moment, I choose the smallest action. If the change is one setting, I make it in the console and write down exactly what I did. If it's larger, I run Terraform from a laptop with the same version, the same backend and a saved plan, with a colleague reading it. Not `-lock=false`, because the pipeline may come back in the middle.

Afterwards, the change goes into the code on the same day, and a plan must show no changes. And we test this way twice a year. An emergency role that nobody has used usually doesn't work when you need it.

### Q10. How do you roll out one module change to 60 stacks?

In waves, never all at once. The module gets a new version. A bot opens a pull request for each stack, so that there are 60 small plans, each with an owner.

First come my own team's staging stacks, then everyone's staging, then production in groups, starting with the least important. Between the waves I wait long enough to see problems, at least a day for something like a network change.

For plans without any change, or with only an added tag, I'd allow automatic merging. A policy check decides this from the plan's JSON and not from the title. Everything that replaces or destroys waits for a person.

I also keep a page that shows which stack runs which version. The last ten always need a conversation, and without the list, you find them years later during an incident.

### Q11. Security wants a scanner that blocks every pull request with a finding. How do you introduce it?

I agree with the goal and change the order. If I switch on blocking for all rules today, every team sees a hundred old findings in a pull request about something else. After a week, they ask for an exception, and the scanner is off.

So first it only reports, and we count. Then we choose a few rules that nobody argues about: public databases, open port 22, no encryption, a wildcard admin policy. These block, but only for new or changed resources. Old findings go into a list with an owner and a date.

An exception must be possible in the code, next to the resource, with a reason and an end date. Reviewers can then see it.

And I'd measure how many findings were real. If half of them are noise, I remove those rules. A check that people trust is worth more than one with 900 rules.

### Q12. When would you apply before merging, and when after?

After the merge is the simple default. `main` is what we want, and the pipeline makes it real. Every deployment looks the same, and access is easy to limit, because only jobs on `main` can write. The weak point: if the apply fails, `main` has code that isn't true yet, and we need a second pull request to repair it.

Before the merge, as Atlantis does it, turns that round. The apply runs from the pull request, and only what worked is merged. It's pleasant for infrastructure teams, because failed applies are common, and you correct them in the same place. But the pull request holds a lock on that stack until it's done, and code that isn't merged can write to production. So reviews must be enforced before the apply command works.

With many teams and strict audits, I choose after the merge. For one platform team with a lot of experiments, before can be better.

## Problem solving

### Problem 1: Should this run by itself?

You want to approve boring plans automatically. For each, decide: automatic, a person, or stop.

1. `0 to add, 14 to change, 0 to destroy`, only tags
2. `1 to add, 0 to change, 0 to destroy`, a rule for port 443 from `0.0.0.0/0`
3. `1 to add, 0 to change, 1 to destroy`, a DNS record is replaced
4. `0 to add, 1 to change, 0 to destroy`, a database class
5. `3 to add, 0 to change, 0 to destroy`, a queue, its dead-letter queue, an alarm

#### Solution

1. **Automatic**, if the check proves that nothing but tags changes. Compare `before` and `after` in the JSON. Watch for tags that other systems use, such as backup rules.
2. **A person.** Adding can be the most dangerous action. For a public load balancer, this rule is normal. For a database, it's a serious mistake.
3. **A person.** For a moment the name may not exist, and resolvers can remember the "not found" answer for a while.
4. **A person**, who also picks the time. The class changes with a restart.
5. **Automatic.** New, private, costs almost nothing, and nobody depends on it yet.

The lesson for the policy: the type of resource and the changed attribute decide. The numbers at the end don't.

### Problem 2: The plan is empty and the service is broken

At 14:00, users can't reach the clinic's booking service. The last apply was three days ago. The nightly drift job is green, `terraform plan` says "No changes". A colleague concludes that infrastructure can't be the cause. What do you check?

#### Solution

"No changes" only means that Terraform wouldn't change anything. That leaves plenty:

1. `terraform plan -refresh-only`: attributes that changed and that the configuration doesn't set, such as an extra rule in a group.
2. The audit log for the last hours, filtered on this account and on write actions. It also shows things that Terraform never knew.
3. Values with `ignore_changes`. Someone told Terraform to look away, so it does: a server count, a task version.
4. Things that expire or fill up by themselves: a certificate, a password, a disk, an account limit. No configuration changed in these cases.
5. Resources in another state: the shared network, DNS.

Then repair the nightly job, so that it runs both kinds of plan.

## Recap

- The plan on the pull request is advice. The saved plan after the merge is what runs.
- A saved plan is refused when the state has changed. It doesn't notice changes in the console.
- The plan job reads secrets and runs code, so it gets its own weak role.
- Read a plan from destroy and replace to in-place changes on data and access.
- Let a script stop plans that destroy databases, buckets and networks, with a known way through.
- `-detailed-exitcode` gives 2 for changes. Run it with and without `-refresh-only`.
- There is no rollback. After a failed apply, fix the cause and plan again.
- Never cancel a running apply, and queue applies for each state.
- Test the decisions in your modules with a mock provider. Leave the values alone.
