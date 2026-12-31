---
title: Modules and Environments
summary: "What a good module hides and what it shows, one folder per environment, how separate stacks hand values to each other, and which versions to pin where."
level: core
tags: [terraform, modules, environments, versioning, dry]
checked: 2026-12-27
---

## Overview

"Nothing gets destroyed, looks fine to me." The plan under that comment was for a school's database in staging:

```text
Workspace "prod", -var-file=staging.tfvars

  # aws_db_instance.main will be updated in-place
      ~ backup_retention_period = 14 -> 1
      ~ deletion_protection     = true -> false
      ~ instance_class          = "db.m8g.xlarge" -> "db.t4g.medium"
Plan: 0 to add, 1 to change, 0 to destroy.
```

It wasn't staging. Yesterday someone had selected the production workspace and never changed back. Today they passed staging's values. The small database, one day of backups and no protection were on their way to production, and every line of the plan was correct.

Two questions are hidden in this. How do you use the same code for several environments, without a mix-up like this one? And how do you share code between teams, so that a change for one doesn't surprise the others?

The tool for both is the **module**: a folder of Terraform files that other configurations can call, with inputs and outputs, like a function. An **environment** is one running copy of your system, such as staging or production.

Interviewers ask how you lay out the folders, what makes a module good or bad, how you version it, and how one stack gets the network id from another. Listen for the real question behind these: how far does one mistake reach?

## How it works under the hood

### A module is a function for resources

Every folder with `.tf` files is a module. The folder in which you run Terraform is the **root module**. It can call others:

```hcl
module "emails" {
  source = "../../modules/worker-queue"

  name                    = "staging-emails"
  handler_timeout_seconds = 20
}
```

The parts map to a function. `variable` blocks are the parameters, `output` blocks are the return values, and everything else is private. The resource inside then has the address `module.emails.aws_sqs_queue.main`.

A module has no state of its own. Its resources live in the state of the root module that called it. So a module splits the code, and it doesn't split the risk. For that you need separate root modules.

### What a good module does

A module earns its place when it holds a **decision**, not only a resource. The `worker-queue` module above is used by people who want background work. It decides for them that:

- there is always a second queue for messages that fail again and again, a **dead-letter queue**;
- there is an alarm when something lands in it;
- a message stays hidden for six times the handler's time limit, so that it isn't delivered twice while work is running.

The caller gives two values and can't forget the rest.

Compare that with a module that wraps one queue and passes 25 arguments through. It adds a layer, hides the provider's documentation, and each new provider option needs a new release. If a module would have almost as many inputs as the resource, use the resource.

| Question | Good sign | Bad sign |
| --- | --- | --- |
| Inputs | A few, about the task | A copy of the provider's list |
| Defaults | Safe and cheap | "Open to all" for convenience |
| Outputs | Ids and names others need | Whole resources |
| Name | `worker-queue` | `aws-common` |

### No provider block in a shared module

The caller decides which account and region are used, so `provider` blocks belong in the root module. A shared module only states which provider versions it can work with. If it has its own `provider` block, callers can't use `for_each` with it:

```text
Error: Module is incompatible with count, for_each, and depends_on
The module at module.q is a legacy module which contains its own
local provider configurations ...
```

It has a second problem. When you delete such a module call, the provider settings go with it, and Terraform no longer knows how to reach the resources that it should destroy.

### One folder for each environment

```text
infra/
  modules/
    worker-queue/
  live/
    staging/
      network/main.tf
      orders/main.tf
    prod/
      network/main.tf
      orders/main.tf
```

Each folder under `live` is a root module with its own backend path, its own state and its own cloud role. It has little code: a few module calls with values.

The rules that come from it:

- **The path says where you are.** A pull request that touches `live/prod/orders` can only change that.
- **Access follows the folder.** The staging job gets a role that can't enter the production account.
- **A difference is visible.** `diff live/staging/orders/main.tf live/prod/orders/main.tf` shows exactly how they differ.

```diff
-  name                    = "staging-emails"
-  handler_timeout_seconds = 20
+  name                    = "prod-emails"
+  handler_timeout_seconds = 60
```

The price is repetition. People call the opposite **DRY**, "don't repeat yourself", and try to remove these lines too. Go carefully. Twenty repeated lines that a reviewer understands at once are cheaper than one clever file with `var.env == "prod" ? ... : ...` in thirty places, because nobody can see what production gets.

### Values from one stack to another

The service needs the subnet ids that the network stack created. There are three ways, and each ties the two together differently.

| Way | Reader needs | Good when |
| --- | --- | --- |
| `terraform_remote_state` | Access to the whole other state | One team owns both |
| Parameter Store | Access to one parameter | Teams are separate |
| Data source by tag | Read rights in the cloud | You didn't create it |

I'd choose the middle one between teams. The owner publishes a value on purpose, under a name that is a contract. The reader can't see anything else.

```mermaid
flowchart TB
  NET["Network stack"] -->|writes ids| PS["Parameter Store"]
  PS -->|read| ORD["Orders stack"]
  PS -->|read| PAY["Payments stack"]
```

There is a trap in all three. The reader sees the new value only at its **own** next plan. If the network team replaces a subnet, nothing tells the services. So treat published ids like an API: add the new one, let readers move, and remove the old one last.

### Which version goes where

Four things have versions, and they need different care:

- **Terraform itself**: `required_version`, plus the exact version in the pipeline. A newer version may write something into the state that an older one can't read.
- **Providers in a root module**: `~> 6.0`, together with the lock file `.terraform.lock.hcl` in Git. The range says what's allowed. The lock file says what's used.
- **Providers in a shared module**: a wide range such as `>= 6.0, < 7.0`. The ranges of all modules must overlap.
- **Modules**: an exact version or a Git tag in every environment.

If one module insists on `~> 5.0` and another needs 6, `init` stops:

```text
no available releases match the given constraints
~> 5.0, >= 6.0.0, < 7.0.0
```

> [!SENIOR]
> A module change reaches production through the version in `live/prod`. So the upgrade is a pull request of its own, with its own plan, first in staging and then in production. If production points at a branch, whoever merges into the module repository has deployed to production, on the day somebody next runs an apply for a different reason.

## In practice

### The module, file by file

The inputs carry the documentation and the first check:

```hcl
variable "name" {
  description = "Service and purpose, for example orders-emails."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,40}$", var.name))
    error_message = "Use 3 to 41 lower case letters, digits and hyphens."
  }
}

variable "handler_timeout_seconds" {
  description = "Longest time one message may take in the worker."
  type        = number
}
```

The decisions are in `main.tf`:

```hcl
resource "aws_sqs_queue" "dead" {
  name                      = "${var.name}-dead"
  message_retention_seconds = 14 * 24 * 3600
}

resource "aws_sqs_queue" "main" {
  name                       = var.name
  visibility_timeout_seconds = var.handler_timeout_seconds * 6
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dead.arn
    maxReceiveCount     = 5
  })
}
```

The alarm on the second queue is left out here to keep the file short. The outputs are what the caller needs next: the address for the application and the ARN for the permission.

```hcl
output "url" {
  description = "Queue address for the application."
  value       = aws_sqs_queue.main.url
}

output "arn" {
  description = "For IAM policies."
  value       = aws_sqs_queue.main.arn
}
```

A wrong name fails in seconds, before any call to AWS:

```text
Error: Invalid value for variable
  var.name is "Staging Emails"
Use 3 to 41 lower case letters, digits and hyphens.
```

### Calling a fixed version

From another repository, the version is a Git tag. The double slash separates the repository from the folder inside it:

```hcl
module "emails" {
  source = "git::https://git.example.com/infra.git//worker-queue?ref=v1.4.0"

  name                    = "prod-emails"
  handler_timeout_seconds = 60
}
```

With a registry, public or private, you write `source` and `version = "1.4.0"`. The `version` argument works only for registries.

Since Terraform 1.15, `source` may contain a variable, if that variable is marked `const = true` and so known during `init`. It's useful for a shared address. It isn't a reason to choose a different module for each environment.

### Publishing an id

The network stack writes, and the service reads:

```hcl
# live/prod/network
resource "aws_ssm_parameter" "private_subnets" {
  name  = "/platform/network/private-subnet-ids"
  type  = "StringList"
  value = join(",", [for s in aws_subnet.private : s.id])
}
```

```hcl
# live/prod/orders
data "aws_ssm_parameter" "private_subnets" {
  name = "/platform/network/private-subnet-ids"
}

locals {
  subnet_ids = split(",", data.aws_ssm_parameter.private_subnets.insecure_value)
}
```

`insecure_value` sounds bad and is right here: it means "this isn't a secret". The normal `value` is always treated as sensitive, and then your plans would hide the subnet ids.

### Renaming inside a module that others use

You rename `dead` to `dlq` inside the module. For you it's a cosmetic change. For each caller, the plan says:

```text
  # module.emails.aws_sqs_queue.dead will be destroyed
  # module.emails.aws_sqs_queue.dlq will be created
```

That deletes the failed messages of twelve teams. Ship a `moved` block with the module:

```hcl
moved {
  from = aws_sqs_queue.dead
  to   = aws_sqs_queue.dlq
}
```

```text
  # module.emails.aws_sqs_queue.dead has moved to module.emails.aws_sqs_queue.dlq
```

Keep these blocks for a long time. A team that skips three versions needs all of them.

### A guard against the wrong account

One line in each root module would have stopped the mix-up from the opening, if production had its own AWS account:

```hcl
provider "aws" {
  region              = "eu-west-1"
  allowed_account_ids = ["123456789012"]
}
```

With credentials for another account, every plan ends with `Error: AWS account ID not allowed`.

## Pitfalls and interview traps

> [!TRAP]
> **Using workspaces for production and staging.** The files don't show where you are, and both share one backend. The selected workspace is hidden state on a laptop.

> [!TRAP]
> **`?ref=main` in a module source.** The same commit of your configuration then gives different results on different days. Use a tag or an exact version.

> [!TRAP]
> **A module around every resource.** It adds a layer to read and to release, and decides nothing. Start with plain resources, and extract a module when the third copy appears.

> [!TRAP]
> **`~>` misread.** `~> 6.0` allows 6.75 and not 7.0. `~> 6.0.0` allows only 6.0.x. One more number changes the meaning.

> [!TRAP]
> **Not committing `.terraform.lock.hcl`.** Then the pipeline may use a newer provider than the one you tested, and a plan shows changes that nobody wrote.

## Interview questions

### Q1. What is a Terraform module, and when do you write one?

A module is a folder of Terraform files with inputs and outputs, which other configurations can call. It works like a function: variables go in, outputs come out, and the resources inside are its private part.

I write one when it can carry a decision that people would otherwise forget or repeat. For example, a queue with a dead-letter queue and an alarm, or a bucket that's always private and encrypted. The caller says what they need, and the module brings our standards.

I don't write one around a single resource only to pass its arguments through. That hides the documentation and needs a release for every option. My habit is to write plain resources first and to extract a module when I see the same group for the third time. By then I know which values really differ.

### Q2. How do you organise Terraform for development, staging and production?

One folder for each environment, and inside it one folder for each stack, such as network, data and each service. Each of these has its own state, its own role and, best, its own cloud account per environment. The shared parts are modules, so an environment folder has only module calls and values.

What I gain is clarity. The path in a pull request shows what can be affected. A plan for staging can't touch production, because its role can't get in. And a simple `diff` shows how the environments differ.

It repeats some lines. I accept that. A tool such as Terragrunt can generate the backend and provider blocks when there are many folders. I'd add it when the repetition starts to cause mistakes, and not on the first day.

### Q3. What is wrong with this module call?

```hcl
module "database" {
  source = "git::https://git.example.com/infra.git//postgres?ref=main"
  name   = "orders"
}
```

It follows a branch. Each `terraform init` in a fresh folder, and a pipeline always has a fresh folder, downloads whatever is on `main` at that moment. So my configuration didn't change, and the plan did. Someone fixes a small thing in the module, and my next unrelated pull request wants to restart the database.

It also breaks the way back. If I revert my commit, I don't get the old module.

I'd use a tag, `?ref=v2.3.1`, or a commit hash if I don't trust that tags stay in place. A bot can then open a pull request for each new version, and that pull request has a plan. Staging gets it first. For a database, I'd also want the release notes to say whether an upgrade restarts it.

### Q4. How does one Terraform stack get values from another?

There are three common ways. `terraform_remote_state` reads the outputs of another state. It's simple, but the reader needs access to that whole state file, secrets included. A data source looks the thing up in the cloud, for example a network by its tag. It works for things Terraform didn't create, but it depends on tags being right. Or the owner publishes the value in a neutral place such as Parameter Store, and others read it.

Between teams I prefer publishing. It's a small contract with a name, and access can be given for one value.

In all three cases the reader only learns of a change at its next plan. So I never replace a published resource in one step. I publish the new one next to it, wait until the readers have moved, and then remove the old one.

### Q5. Which versions do you pin, and how tightly?

Terraform's own version exactly, in the pipeline, because the state format can move forward and not back. Modules exactly, in each environment, because that number is how a change is rolled out.

For providers, it depends on where. In a root module I allow a range such as `~> 6.0` and commit the lock file, which holds the exact version and checksums. In a shared module I give a wide range, since all modules in a configuration must agree on one version. A module that demands an exact provider version blocks everyone who uses it.

Pinning without updating is a trap of its own. After two years you jump over a major version with many breaking changes at once. So a bot raises the versions each week or month, and a plan with no changes is the test.

### Q6. What does the file .terraform.lock.hcl do?

It records which version of each provider was selected, and the checksums of the packages. The next `terraform init` takes exactly these versions, even if newer ones fit the range. If a downloaded package doesn't match the checksum, init stops, so it also protects against a changed package.

I commit it. In the pipeline I run `terraform init -lockfile=readonly`, so that a missing entry fails and isn't silently added.

Two practical points. It covers providers and not modules, so module versions must be exact in the code. And a file made on a Mac can have checksums for macOS only, for example when it was made through a plugin cache or an internal mirror. Then `init` on the Linux runner fails. `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64` adds both. To upgrade on purpose, I use `terraform init -upgrade` and review the change of the file.

### Q7. Your team's network module is used by 30 services. You need a breaking change. How do you roll it out?

First I try to make it not breaking. A new input gets a default that keeps today's behaviour. A renamed resource gets a `moved` block. Many breaking changes disappear this way.

If it stays breaking, it's a new major version with a short upgrade note: what changes in the plan, whether anything restarts, what to type. The old version stays supported for a fixed time, with security fixes.

I upgrade two services of my own first, in staging and production, because the note is always wrong somewhere. Then a script opens the pull requests for the others, each with its plan, and the owning team merges. I track how many are still on the old version, and I talk to the last few.

What I avoid is a big day on which everything moves. Thirty small plans can be reviewed. One plan with a thousand lines can't.

### Q8. Developers complain that the platform team's modules are too limited. What do you do?

I look at what they asked for in the last months. Often it's one of three things. An option is missing that many need: we add it. The module decides something that's wrong for a certain kind of service: then we need a second module, not a switch with ten branches. Or they have a rare case: then they should use plain resources, and our policy checks still apply.

That last way out matters. If a module is the only allowed path, the team that owns it becomes a queue, and people work around it. I'd rather enforce the few hard rules, such as encryption and no public access, by a check on the plan. Then the modules can be the easy way and don't have to be the only way.

I'd also accept their pull requests in our module, with tests and a clear owner.

### Q9. How do you keep staging and production similar without paying twice?

I keep the shape the same and change the sizes. Both use the same modules in the same versions, with the same network layout, permissions and kinds of services. Staging has smaller machines, fewer copies, one zone where production has three, and shorter backups. The values file shows these differences, and there should be few.

Some differences hide bugs, so I name them. With one copy of a service, you never see problems of two copies. So I run two small ones and not one. With a tiny database, you don't see slow queries, so load tests need a temporary larger one.

Staging can also be switched off at night if nobody tests then. The thing I don't change is the order: a module version goes to staging first, always. Otherwise the similar environment has no use.

### Q10. When is it right to repeat code in Terraform?

When the copies may need to differ later, or when the reader has to see the result at once. Two environments are the best example. The same twenty lines appear in both folders, and a reviewer sees what production gets without calculating anything.

Removing the repetition has a price. The one shared file fills with conditions such as `var.env == "prod"`, and a change meant for staging can change production. A visible copy has become a hidden connection.

I do remove repetition where a difference would be a bug. All buckets must be private, all queues need a dead-letter queue. That belongs in a module, because there I want one change to reach everyone, step by step through versions.

So my test is: if one copy changes and the other doesn't, is that a mistake or a decision?

### Q11. How would you deploy the same stack to three regions?

With separate states for each region, if the regions exist for resilience. One folder or one pipeline run for each region, the same module, the same version. Then a broken change can go to one region first, and an outage of one region doesn't block the plan for the others. A single state would need all three regions' APIs to answer.

If it's only a few small things, such as a parameter or a certificate in a second region, one state is fine. Since version 6 of the AWS provider, most resources have a `region` argument, so I can write `for_each` over regions with one provider block. Before that, you needed one provider alias for each region.

Global resources need an owner. IAM roles and DNS exist once, so they go into their own stack. Otherwise three regional stacks fight over them.

### Q12. How do you start when there is one state with 2,000 resources and no modules?

I don't begin with modules. The size of the state is the bigger risk, so I split first and make it pretty later.

I look at the Git history: which parts change weekly, and which are touched twice a year. I start with a service that's easy to test and take it out with `import` in the new folder and `removed` in the old one. Each step must show zero changes to real resources. After two or three, the team knows how it works, and we take the network and the database, with more care.

New work goes into the new layout from the first day, so that the old state only shrinks.

Modules come when the pieces show what they share. I'd tell the team lead honestly that this takes months next to other work, and what we get after each step: faster plans, and mistakes that stay small.

## Problem solving

### Problem 1: Review this module

A colleague proposes a `bucket` module. Its inputs, shortened:

```hcl
variable "bucket_name" { type = string }
variable "acl" { default = "public-read" }
variable "versioning" { default = false }
variable "tags" { default = {} }
variable "force_destroy" { default = true }
# ... 19 more, named like the provider's arguments
```

What do you say?

#### Solution

Three things, the most serious first.

1. **The defaults are dangerous.** Whoever gives only a name asks for a public bucket without versions, and `force_destroy = true` lets Terraform delete it with all files in it. AWS blocks public access on new buckets by default, so the apply will probably fail first. Then somebody switches the block off to make the module work. A default is what most callers will get. It must be private, versioned and hard to delete.
2. **It decides nothing.** Twenty-four inputs that repeat the provider's arguments are the provider again, with worse documentation. Ask what kinds of buckets we need. Perhaps `private-files` with three inputs and `public-site` as a second module.
3. **Types and descriptions are missing.** `variable "acl" { default = ... }` takes any value. Add types, and a validation where a wrong value is expensive.

A friendly end: offer to write the first version of `private-files` together, with only name, how long files are kept, and who may read.

### Problem 2: A subnet has to go

The network team wants to replace private subnet `b` with a larger one. The ids are published in Parameter Store, and nine services use them. Plan the change so that nothing stops.

#### Solution

1. **Add** the new subnet `d` in the same zone. Nothing is removed. Publish the list as `a, d, c`, so that new plans use `d`. Subnet `b` still exists.
2. **Find the users.** The network interfaces in subnet `b` show who is really there. That's better than a list of repositories.
3. **Let the services plan and apply**, one after the other. Load balancers and server groups move to the new subnets. A few things can't move so easily, such as a database subnet group, so look at them early.
4. **Check that `b` is empty.** No interfaces left.
5. **Remove** it from the network stack. If something is still inside, AWS refuses the delete, which is a useful last check.

The slow part is step 3. Agree a date, and have a list of the services that haven't applied since step 1.

## Recap

- A module is a function: inputs, outputs, private resources. It should carry a decision.
- A module splits code. Only separate root modules with separate states split the risk.
- One folder for each environment and stack, each with its own state and role.
- Repeat what may differ. Share what must never differ.
- Publish single values between teams, and change them like an API: add, move, remove.
- Pin modules and Terraform exactly. Give providers a range, and commit the lock file.
- Ship `moved` blocks with a module when you rename something inside it.
- `allowed_account_ids` stops a run in the wrong account.
