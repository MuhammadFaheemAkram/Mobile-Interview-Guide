---
title: State and Teamwork
summary: "Where the state file should live, what a lock really protects, why the state holds your passwords, and how to repair or split it without losing a resource."
level: core
tags: [terraform, state, locking, import, secrets]
checked: 2026-12-27
---

## Overview

A courier company has run its API since spring. A new colleague clones the repository, changes nothing, and asks for a plan.

```text
  # aws_iam_role.api will be created
  # aws_iam_role_policy_attachment.api will be created
  # aws_subnet.app will be created
  # aws_vpc.main will be created
Plan: 4 to add, 0 to change, 0 to destroy.
```

All four have existed for months. If the colleague applies this, the role fails with `EntityAlreadyExists`, because role names are unique. The network doesn't fail. AWS happily makes a second one with the same address range, and nobody notices until something is attached to the wrong one.

The code was in Git, but the **state** wasn't. The state is the file in which Terraform remembers which real resource belongs to which name in the code. It sat on one laptop.

So a team needs three things: one shared place for the state, a lock so that two people can't write it at once, and a way back when it breaks.

Interviewers like this topic because it separates people who have followed a tutorial from people who have worked in a team. Typical questions: what do you do about a lock that won't go away, how do secrets get into the state, and how do you move a resource from one state to another without touching it?

## How it works under the hood

### What is in the file

The state is JSON. Three fields at the top matter when something goes wrong:

- `lineage`: a random id, made when the state is first created. Two states with different lineages describe different systems.
- `serial`: a counter that goes up with each write. A higher number is newer.
- `resources`: one entry for each address, with the real id and **every attribute** the provider returned.

"Every attribute" is the important part. It includes the generated password, the private key and the connection string.

### One shared place: the backend

A **backend** is where Terraform reads and writes the state. Without one, it's a file in your folder. On AWS, the usual choice is an S3 bucket:

```hcl
terraform {
  backend "s3" {
    bucket       = "example-tfstate"
    key          = "prod/orders/terraform.tfstate"
    region       = "eu-west-1"
    encrypt      = true
    use_lockfile = true # the default is false
  }
}
```

The `key` is the path inside the bucket. One path is one state, so the path is also how you separate systems and environments.

Turn on **versioning** for the bucket. Each write then keeps the previous copy, and that is your backup.

The bucket itself must exist before Terraform can use it. Create it once with a small separate configuration, or with a script, and block public access. It's normal that this one piece is special.

### What the lock protects

Before a plan or an apply, Terraform creates a small object next to the state, `terraform.tfstate.tflock`. S3 is asked to create it only if it doesn't exist yet. If it does exist, S3 answers `412`, and the second person sees:

```text
Error: Error acquiring the state lock
Lock Info:
  ID:        a2d04a52-7567-ae3b-2b28-c600b3e61b6c
  Path:      example-tfstate/prod/orders/terraform.tfstate
  Operation: OperationTypeApply
  Who:       root@vm
  Created:   2026-12-27 05:55:07 +0000 UTC
```

Why does it matter? Without the lock, both runs read version 7, both do their work, and both write version 8. The later write wins, and the other person's new resources are missing from it. Try it with two folders and `use_lockfile` left out: both applies end with "Apply complete", and one of the new resources exists in AWS while no state knows about it.

> [!NOTE]
> Older articles add a DynamoDB table for the lock. That way is deprecated. S3 has done it alone since Terraform 1.11 (February 2025). During a change-over, you can set both, and both locks are taken.

### A lock that stays

If the process is killed in the middle, by a cancelled job or a closed laptop, nobody removes the lock object. Kill an apply with `kill -9` right after it created a queue, and you find this:

1. The lock is still there, with the id and the start time.
2. The queue exists in AWS.
3. The state doesn't contain it.

Point 3 surprises people. Terraform keeps the state in memory and saves it to the backend at intervals and at the end, not after each resource. A normal Ctrl+C is fine: it stops politely and saves. A hard kill can lose the last part.

So a stale lock is a small problem, and what may hide behind it is the bigger one:

```mermaid
flowchart TB
  A["Lock is still there"] --> B{"Is that run alive?"}
  B -->|yes| C["Wait"]
  B -->|no| D["force-unlock with the id"]
  D --> E["Plan"]
  E --> F{"Creates things that exist?"}
  F -->|yes| G["Import them"]
  F -->|no| H["Apply as usual"]
```

### Secrets in the state

Marking a variable as `sensitive` hides it on the screen:

```text
  + value = (sensitive value)
```

It doesn't hide it in the state. Anyone who may read the file sees the text:

```bash
terraform state pull | jq -r '.resources[]
  | select(.type == "aws_ssm_parameter") | .instances[0].attributes.value'
```

```text
winter-Rain-42
```

A saved plan file has the same problem. So reading the state means reading the passwords, and the bucket needs the same care as a password store: few readers, encryption with a key you control, and a log of access.

Better is a secret that never gets there. There are two ways:

- Let the service make the password. For RDS, `manage_master_user_password = true` puts it into Secrets Manager, and the state only holds the address of the secret.
- Use an **ephemeral** value with a **write-only** argument. The value exists during the run and is stored nowhere by Terraform.

```hcl
ephemeral "random_password" "db" {
  length = 24
}

resource "aws_ssm_parameter" "db" {
  name             = "/orders/db-password"
  type             = "SecureString"
  value_wo         = ephemeral.random_password.db.result
  value_wo_version = 1 # raise it to write a new value
}
```

After an apply, the state shows `"value_wo": null`. The other side of this is that Terraform can't notice a change to a value that it doesn't keep. That's why the version number exists: raise it to rotate the secret.

### How big should one state be?

Everything in one state is easy at first. Then each plan reads thousands of resources, everyone waits for one lock, and a mistake in a dashboard change can reach the database.

Split along two questions: **who changes it**, and **what breaks if it goes wrong**. A common result is network, data, and one state for each service, each for each environment. Networks change a few times a year. Services change every day.

The price is that states must hand values to each other. How to do that is part of the Modules and Environments topic.

> [!SENIOR]
> Name the limit of splitting too. With forty tiny states, one new subnet means four pull requests in the right order, and no plan shows the whole effect. A good size is what one team can own, plan in under a minute or two, and rebuild alone.

### Workspaces are only names for states

`terraform workspace new staging` makes a second, empty state for the same code and the same backend. In S3, it lands under `env:/staging/` in front of your key.

They suit short-lived copies, such as one environment for each pull request. For staging and production they are weak. Both share one backend and usually one set of rights, and nothing in the files shows which one you're in. You find out from `terraform workspace show`, if you think of asking.

## In practice

### Bring an existing resource in

The role from the opening exists, and the state doesn't know it. Say so in the code:

```hcl
import {
  to = aws_iam_role.api
  id = "courier-api"
}
```

```text
  # aws_iam_role.api will be imported
Plan: 1 to import, 0 to add, 0 to change, 0 to destroy.
```

That line is the goal: import 1, and three zeros. If the plan also wants to change something, your block doesn't describe the real thing yet. Correct the block.

What goes into `id` differs by type: a name for a role, `vpc-...` for a network, the address for a queue. The provider's page for each resource shows it at the end.

`terraform plan -generate-config-out=generated.tf` can write a first version of the block for you. Treat it as a draft. For a simple network, it listed calculated values such as the ARN, and the plan refused them until they were deleted.

### Let a resource go without deleting it

```hcl
removed {
  from = aws_sqs_queue.extra
  lifecycle {
    destroy = false
  }
}
```

```text
 # aws_sqs_queue.extra will no longer be managed by Terraform,
 # but will not be destroyed
```

If you only delete the `resource` block, Terraform destroys the queue. If you write `removed` and forget `destroy = false`, it does the same.

### Move a resource to another state

Put the two together. No tool and no copied file is needed.

1. In the new folder: add the `resource` block and an `import` block with the real id. Apply. The plan must say "1 to import" and nothing else.
2. In the old folder: replace the `resource` block with `removed` and `destroy = false`. Apply.

For a short time, both states know the resource. That's harmless as long as nobody changes it in between, so do both steps in one sitting. The other order leaves a gap in which nobody owns it.

### The old commands

| Command | Use it for | Danger |
| --- | --- | --- |
| `state list`, `state show` | Looking | None |
| `state pull` | A local copy | It holds secrets |
| `state mv`, `state rm` | Repair by hand | No review, no plan |
| `state push` | Last resort | Overwrites the state |
| `force-unlock ID` | A dead lock | Two writers if it lives |

`moved`, `import` and `removed` blocks do the same jobs as code. They appear in a plan, a colleague can review them, and they work for every environment that uses the code. Prefer them.

### Restore yesterday's state

Someone damaged the state, and the resources are fine. The bucket has the older versions. Terraform protects you from pushing one by mistake:

```text
Failed to write state: cannot import state with serial 3
over newer state with serial 5
```

Stop all pipelines first. Save the current file, because it may contain resources that the old one doesn't. Then take the good version, set its `serial` above the current one, and push it. Now run a plan. It shows exactly what the old copy doesn't know, and each of those needs an import.

## Pitfalls and interview traps

> [!TRAP]
> **Committing the state to Git.** Then everybody who can read the repository can read the passwords, for ever, because history stays. There's also no lock, and two branches give two different states.

> [!TRAP]
> **"It's marked sensitive, so it's safe."** That only changes what the terminal prints. The state and saved plans keep the plain value, unless the argument is write-only.

> [!TRAP]
> **`force-unlock` as the first reaction.** If the other run is still alive, you now have two writers. Look at `Who` and `Created`, and find that job first.

> [!TRAP]
> **Forgetting `use_lockfile = true`.** The S3 backend doesn't lock by default, and it doesn't warn you. It works for months, until two applies meet.

> [!TRAP]
> **Restoring an old state and calling it done.** The old file knows less than reality. The next apply creates second copies, unless you plan and import first.

## Interview questions

### Q1. Why do you keep Terraform state in a remote backend?

For three reasons. The team needs one truth: if the state is on my laptop, a colleague's plan wants to create everything again. We need a lock, so that two applies can't write at the same time. And we need backups and access control, because the state is hard to rebuild and usually contains secrets.

On AWS I use an S3 bucket with versioning, encryption, blocked public access and `use_lockfile = true`. HCP Terraform or GitLab can also hold the state.

The state then isn't tied to a person, so the pipeline can run the applies, and people mostly don't need write access. That is the real gain for me: fewer keys on laptops, and one place where changes happen.

### Q2. What does state locking protect against, and what does it not protect against?

It protects the state file from two writers. Without it, both runs start from the same version, and the later write drops what the first one recorded. The resources exist in the cloud, but Terraform has forgotten them.

It doesn't protect the cloud. Someone can still change things in the console. It doesn't protect against two different states that manage the same resource and keep undoing each other. And it doesn't stop an outdated decision: I plan at ten, someone applies at eleven, and I apply at twelve. A saved plan covers that last case, because Terraform refuses it as stale.

So a lock is about writing safely. Ownership and review need their own rules.

### Q3. The pipeline says "Error acquiring the state lock". What do you do?

I read the lock info first: who, which operation, since when. If another job is running, I wait. That's the lock doing its work, and `-lock-timeout=5m` makes the job wait by itself.

If the job was cancelled or its machine is gone, the lock is stale. I make sure that nothing is still running, then I use `terraform force-unlock` with the id from the message. The id makes sure that I remove the lock I looked at, and not a newer one.

After that I don't just press retry. The killed run may have created things that never reached the state. I run a plan and look for "will be created" on things that already exist. If I find some, I import them. Last, I ask why the job was killed. A timeout shorter than the apply will do it again next week.

### Q4. How do secrets end up in the state, and how do you prevent it?

Terraform stores every attribute of a resource, so that it can compare later. If I set a database password, it's an attribute, and it's in the file in plain text. The `sensitive` flag only hides it in the output. Saved plan files contain it too.

First I avoid creating the problem. For RDS, I let AWS generate the password into Secrets Manager. For other cases, I use an ephemeral value with a write-only argument, which Terraform never stores. It needs a version number that I raise to rotate, because Terraform can't compare a value that it doesn't have.

Then I treat the state as secret anyway: few readers, a KMS key, access logs, no copies in build artifacts. If a password was in there before, I rotate it. Cleaning the current file doesn't clean the older versions in the bucket.

### Q5. How do you move a resource into another state without downtime?

Nothing has to happen to the resource. Only the bookkeeping moves.

In the target, I add the resource block and an `import` block with the real id. The plan must show one import and no changes. I apply that. Then, in the source, I swap the resource block for a `removed` block with `destroy = false`, check that the plan says "will not be destroyed", and apply.

I do it in this order so that there's always an owner. I also pause other changes to both states for that hour. Before I start, I note the versions of both state files, as my way back.

I prefer this to `terraform state mv`, because each step has a plan that someone can review. With fifty resources, I write the blocks with a script, but the plan is still the check.

### Q6. When would you use Terraform workspaces?

For copies that are the same and don't live long: one environment for each pull request, or one for each developer. The code is identical, each needs its own state, and all may use the same account and rights.

I don't use them to separate staging from production. All workspaces share one backend, so whoever can write staging's state can usually write production's. Nothing in the files shows which one is selected. One wrong `workspace select`, or staging's variables with the production workspace, and the plan is for the wrong place.

For long-lived environments I use a folder for each, with its own backend path and its own role, best in its own AWS account. It repeats a few lines, and those lines are what makes a review honest.

### Q7. What is wrong with this setup?

```hcl
terraform {
  backend "s3" {
    bucket = "example-tfstate"
    key    = "terraform.tfstate"
    region = "eu-west-1"
  }
}
```

Two things will hurt. There is no `use_lockfile = true`, and S3 doesn't lock by default. The first time two applies overlap, one of them loses its new resources from the state.

And the key has no path. `terraform.tfstate` at the top of the bucket will be copied into the next project together with the rest of the block. Then two projects write the same state, and the second plan wants to destroy everything from the first. I use a path such as `prod/orders/terraform.tfstate`.

I'd also look at what the file can't show: versioning on the bucket, blocked public access, and who can read it. I would set `encrypt = true` with our own KMS key. S3 encrypts by default today, but with my own key I can decide who decrypts.

### Q8. The state file is gone and there is no backup. How do you recover?

First, nobody applies. The cloud is fine, and an apply is the thing that can hurt. I stop the pipelines.

Then I look for copies: old versions in the bucket, a `terraform.tfstate.backup` on a laptop, a job's working folder.

If there's really nothing, I rebuild it with imports. The code tells me which resources should exist, and tags tell me which real ones belong to it. I write an `import` block for each and plan until it shows only imports and zeros. Small resources without data I might delete and let Terraform make again. I go in order of danger: database, network, permissions, then the rest.

For a mid-size system, that's a day or two of boring work. So the lesson afterwards is short: versioning on the bucket, no right to delete versions, and smaller states.

### Q9. How do you decide how to split a large state?

By ownership and by damage. I ask who changes a part, how often, and what breaks if it goes wrong. Things that change together stay together. The network and the database change rarely and hurt a lot, so they leave the state that five developers apply every day.

Signs that it's too late already: a plan takes many minutes, people queue for the lock, and reviewers skip the plan because it always has noise from others.

I move one piece at a time with import and `removed`, starting with the easiest to test. The cost is that values cross borders, so I keep these few and stable: a network id, subnet ids, a zone. If two states need each other in both directions, the cut is in the wrong place.

### Q10. Who should be allowed to read and write the state?

Writing belongs to the pipeline role that applies that system, and to a small emergency group. Reading is the harder question, since the state often holds secrets and a full map of the system. Someone who only wants a plan needs to read it, too.

So I give each state its own path and each role only its paths. The role for a service can't read the state of the payments database. The apply role gets read and write on the state object, and read, write and delete on the lock object. It doesn't need to delete the state itself. Deleting old versions is denied to everyone in daily work.

If another team needs an id from us, I don't open our state to them. We publish that one value, for example in Parameter Store.

### Q11. During an incident, an engineer changed things in the console. How do you bring Terraform back in line?

First, stop any automatic apply, because the next run would undo the fix. That has turned one incident into two.

When it's calm, I run a plan, and `plan -refresh-only` to see the changes in detail. For each difference, someone decides: keep it or not. If we keep it, I put it into the code until the plan shows no change. If not, I let the apply revert it, at a time we choose.

New resources that were made by hand don't show in any plan. I ask the engineer, and I check the audit log, CloudTrail on AWS, for that time and user. Those get imported or deleted.

Then I make it easier next time: an emergency role that's logged, and an automatic ticket that says "bring this back into code by tomorrow".

### Q12. Would you store state with a hosted service or in your own bucket?

A bucket is cheap, simple and under my control, and it covers storage, lock and versions. For a few teams that's enough, together with a normal CI pipeline. I have to build the rest: approvals, drift checks, access for each project.

A hosted product such as HCP Terraform brings these ready: runs in one place, locks, policy checks, a history that an auditor can read. It costs money, often by the number of managed resources, and it's one more system that holds the keys to everything.

I'd decide by the number of teams and by audit needs, and not by taste. I'd also check the way out. State is a file that I can pull, so moving is possible, but pipelines and policies don't move with it. For most companies with fewer than about ten teams, I'd start with the bucket.

## Problem solving

### Problem 1: Two people, one missing queue

Ana and Ben apply at the same time. Both runs end with "Apply complete! Resources: 1 added". Later, `terraform state list` shows Ana's queue and not Ben's. AWS has both. Ben's code is merged. What happened, what does the next plan say, and how do you fix it?

#### Solution

Locking was off. Both runs read the same state. Ben finished first and wrote a version with his queue. Ana finished later and wrote her version, which was based on the old copy. Ben's entry was overwritten.

The next plan says that Ben's queue will be **created**. The apply may even look fine: SQS accepts a create call for a queue that exists with the same settings and simply returns it. For a bucket or a role, it fails with "already exists". For a network or a server, you get a second one. So don't rely on luck.

The fix: turn on `use_lockfile`, run `terraform init -reconfigure`, add an `import` block for Ben's queue, and check for "1 to import, 0 to add". Then compare the resources in AWS with the state for that whole day. If it happened once with two people watching, it has probably happened before.

### Problem 2: The apply job was cancelled

A pipeline has a limit of 10 minutes. It cancels an apply that is creating a database. The next run fails with a lock error. The team wants to unlock and press retry. What do you check first, and in which order?

#### Solution

1. **Is the old run really dead?** Look at the job and the runner. A cancelled job may still be shutting down.
2. **Unlock** with the id from the message.
3. **Plan and read it.** If the database is listed as "will be created", look in the console. RDS continues to build after the client has gone, so it probably exists or is being created.
4. **Import it** when it is available. A retry without that fails with `DBInstanceAlreadyExists`.
5. **Raise the limit** of the job well above the slowest resource, and stop cancelling apply jobs when a newer commit arrives.

If the state does contain the database, but marked as **tainted**, Terraform thinks that the creation didn't finish and wants to replace it. If the database is healthy and has data, `terraform untaint` takes the mark away.

## Recap

- The state links names in the code to real ids. Lose it, and Terraform wants to build everything again.
- Keep it in a shared backend with versioning, encryption and few readers.
- On S3, set `use_lockfile = true`. It's off by default, and DynamoDB is no longer needed.
- A lock protects the file from two writers. It doesn't protect the cloud from the console.
- After a killed run: check, unlock, plan, import what's missing, then apply.
- `sensitive` hides a value on the screen only. Use write-only arguments or let the service make the secret.
- Prefer `import`, `moved` and `removed` blocks to `state` commands, because they are reviewed.
- Split states by owner and by damage, not into as many pieces as possible.
- Workspaces suit short-lived copies, not production next to staging.
