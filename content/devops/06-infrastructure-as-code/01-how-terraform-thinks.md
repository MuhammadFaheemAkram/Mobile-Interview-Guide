---
title: How Terraform Thinks
summary: "How a plan is made from three sources, what decides the order and the word destroy, and why count and for_each behave so differently."
level: core
tags: [terraform, iac, plan, state, for-each]
checked: 2026-12-27
---

## Overview

A shop no longer sends e-mails through its own queue, so a pull request deletes one word from a list. The reviewer sees one red word and approves.

```diff
- default = ["orders", "emails", "invoices", "refunds"]
+ default = ["orders", "invoices", "refunds"]
```

The plan, which nobody opened, ends like this:

```text
  # aws_sqs_queue.work[1] must be replaced
      ~ name = "j-shop-emails" -> "j-shop-invoices" # forces replacement
  # aws_sqs_queue.work[2] must be replaced
      ~ name = "j-shop-invoices" -> "j-shop-refunds" # forces replacement
  # aws_sqs_queue.work[3] will be destroyed
Plan: 2 to add, 0 to change, 3 to destroy.
```

Two queues that nobody wanted to touch are deleted and made again, with every waiting message gone. Terraform did exactly what the files said. The files named the queues by their position in a list, and the positions had moved.

**Terraform** is a program that reads files describing the cloud resources you want, compares them with what exists, and makes the difference disappear. You don't write steps ("create this, then that"). You write the end result, and Terraform works out the steps.

Interviewers ask about this comparison more than about syntax: what the state file is for, what happens when somebody changes a resource by hand, why a plan says "replace", and what you'd look for before you type `yes`.

## How it works under the hood

### Three pictures of the same system

Terraform always works with three descriptions of your system:

| Picture | Where it lives | Says |
| --- | --- | --- |
| Configuration | Your `.tf` files | What you want |
| State | A JSON file | What Terraform made, with real ids |
| Reality | The cloud's API | What exists now |

The **state** is needed because the cloud doesn't know your names. In the file, a network is called `aws_vpc.main`. In AWS, it is `vpc-0a1b2c3d`. The state holds the link between the two. Without it, Terraform would believe that nothing exists and create everything again.

`terraform plan` then does three things:

1. **Refresh.** It asks the API for the current values of everything in the state.
2. **Compare.** It puts those values next to the configuration.
3. **Propose.** It prints the smallest list of actions that makes them equal.

`terraform apply` carries out the actions and writes the new ids and values into the state. If you plan again right after, you should read `No changes`. That is **idempotence**: running the same thing twice has the same result as running it once.

> [!NOTE]
> The comparison only covers what is in the state. A server that somebody made in the console isn't in the state, so no plan will ever mention it.

### Providers know the cloud, Terraform doesn't

Terraform itself knows nothing about AWS. A **provider** is a plugin that knows one API: which resource types exist, which arguments they take, and which calls create, read, update and delete them.

The provider also knows which changes an API can do in place. AWS can add a tag to a network, but it can't change the main address range of one. So the provider marks `cidr_block` with "a new value needs a new resource". That mark is where every `# forces replacement` comes from.

`terraform init` downloads the providers and writes the chosen versions into `.terraform.lock.hcl`. Commit that file. It gives your colleague and the pipeline the same provider that you tested.

### The graph decides the order

Terraform draws a **graph**: which resource needs which other. You rarely state it. A reference is enough. Here the subnet reads the id of the network, so the network must exist first.

```mermaid
flowchart TB
  SUB["aws_subnet.app"] -->|needs| VPC["aws_vpc.main"]
  SG["aws_security_group.api"] -->|needs| VPC
```

Three things follow from the graph:

- Resources that don't depend on each other are handled in parallel, ten at a time by default.
- Destroying goes the other way round: first the subnet and the security group, then the network.
- Two resources that need each other are an error, `Error: Cycle`. Problem 1 below fixes one.

Sometimes a real dependency has no reference. For example, a server reads a bucket at start, so its permission must exist before it boots, but nothing in the server block mentions the permission. For that there is `depends_on`. Use it rarely: it makes Terraform careful in a broad way, and more values in the plan become "known after apply".

### Reading the signs in a plan

| Sign | Means | Ask yourself |
| --- | --- | --- |
| `+` | Create | Does it exist already? |
| `~` | Change in place | Does it restart something? |
| `-` | Destroy | Is there data in it? |
| `-/+` | Destroy, then create | What is down in between? |
| `+/-` | Create, then destroy | Can two exist at once? |
| `<=` | Read later | Which value is still unknown? |

`(known after apply)` means that only the API can give the value, such as the id of a new network.

A replacement often starts small and spreads. This plan came from changing one description on a security group:

```text
  # aws_security_group.api must be replaced
      ~ description       = "API" -> "HTTPS from the VPC" # forces replacement
  # aws_vpc_security_group_ingress_rule.https must be replaced
      ~ security_group_id = "sg-1f51..." -> (known after apply) # forces replacement
Plan: 2 to add, 0 to change, 2 to destroy.
```

The group gets a new id, so everything that holds the old id has to follow. When you see a long list of replacements, look for the one that started it. It is the block where the old **and** new values are both visible.

### Names in the code are addresses

`aws_security_group.api` is the **address** of a resource. The state is a list of such addresses, each with a real id. So a harmless-looking rename in the code removes one address and adds another:

```text
  # aws_security_group.api will be destroyed
  # (because aws_security_group.api is not in configuration)
  # aws_security_group.web will be created
```

You tell Terraform that it's the same thing with a `moved` block. There is an example below.

### count and for_each

Both make several copies of one resource. They differ in the address.

| | `count` | `for_each` |
| --- | --- | --- |
| Address | `work[1]` | `work["emails"]` |
| Identity | Position | A key you choose |
| Remove one | Later ones shift | Only that one goes |
| Good for | "One or none" | Everything else |

With `for_each`, the same pull request gives the plan that everybody expected:

```text
  # aws_sqs_queue.work["emails"] will be destroyed
  # (because key ["emails"] is not in for_each map)
Plan: 0 to add, 0 to change, 1 to destroy.
```

`count = var.enabled ? 1 : 0` is still a fine use of `count`: there is only one position, so nothing can shift.

> [!SENIOR]
> Say what the key should be: something that is stable, human and known before the apply. A queue name or a zone letter is good. The index of a list is `count` with extra steps, and a generated id isn't known in time.

### Data sources read, resources own

A `data` block looks something up and changes nothing: the newest system image, the id of a network that another team owns. A `resource` block says "this is mine: create it, change it, and delete it when I remove these lines".

That difference matters in reviews. If a team copies a `resource` block for a network that already exists, Terraform makes a second one or fails with "already exists". If they use a `data` block, they can never delete it by accident. The price is that the answer may change between two plans, because somebody else controls it.

## In practice

### A small complete file

```hcl
terraform {
  required_version = ">= 1.17"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "eu-west-1"
}

resource "aws_vpc" "main" {
  cidr_block = "10.20.0.0/16"
  tags       = { Name = "clinic" }
}

resource "aws_subnet" "app" {
  vpc_id     = aws_vpc.main.id
  cidr_block = "10.20.1.0/24"
}
```

`~> 6.0` means "6.0 or any later 6.x, but not 7". The daily loop is five commands:

```bash
terraform init                 # providers and modules
terraform fmt -check           # layout
terraform validate             # types and names, no cloud call
terraform plan -out=tf.plan    # compare and save the plan
terraform apply tf.plan        # do exactly that plan
```

Applying a saved plan matters. Without the file, `apply` makes a new plan, and the world may have moved since you read the old one.

### Somebody changes a tag in the console

Suppose that somebody renames the network by hand. The next plan says:

```text
  # aws_vpc.main will be updated in-place
  ~ resource "aws_vpc" "main" {
        id   = "vpc-4d86dac957a830afd"
      ~ tags = {
          ~ "Name" = "renamed-by-hand" -> "clinic"
        }
    }
Plan: 0 to add, 1 to change, 0 to destroy.
```

This is **drift**: reality has moved away from the files. The arrow points from reality to the configuration, so an apply would undo the manual change. If the manual change was right, put it into the file first.

### From count to for_each without losing anything

Changing the word alone would destroy all four queues and create four new ones. One `moved` block per queue connects the old address to the new one:

```hcl
resource "aws_sqs_queue" "work" {
  for_each = var.queues # set(string) instead of list(string)
  name     = "j-shop-${each.key}"
}

moved {
  from = aws_sqs_queue.work[1]
  to   = aws_sqs_queue.work["emails"]
}
```

```text
  # aws_sqs_queue.work[1] has moved to aws_sqs_queue.work["emails"]
  ...
Plan: 0 to add, 0 to change, 0 to destroy.
```

Do the conversion in its own pull request, with a plan of zeros. Remove the queue in the next one.

### Four lines that change how a resource lives

```hcl
resource "aws_db_instance" "main" {
  # ...
  lifecycle {
    prevent_destroy = true
  }
}
```

Now a plan that would destroy or replace the database stops with `Error: Instance cannot be destroyed`. The other options in `lifecycle` are `create_before_destroy`, to have the new one ready first, and `ignore_changes`, for a value that something else controls. A common example is the number of servers when autoscaling sets it.

`prevent_destroy` has a hole. It's part of the block. If someone deletes the whole block, the protection goes with it and the plan destroys the database. So also set the cloud's own switch, `deletion_protection = true`, which the API checks.

> [!NOTE]
> **Coming from mobile or backend:** a plan is close to what SwiftUI, Compose or Flutter do with your screen. You describe the result, the framework compares it with what is there, and it changes the difference. `for_each` keys play the same role as the ids in a list: identify rows by index, delete one, and the wrong row keeps the state.

## Pitfalls and interview traps

> [!TRAP]
> **"Zero to destroy, so it's safe."** A change in place can restart a database, shrink it or open a port. The summary line counts actions. It doesn't weigh them.

> [!TRAP]
> **Reviewing the diff of the code instead of the plan.** One deleted word can replace two other resources, as in the example at the top. The plan is what will happen. The code is only the request.

> [!TRAP]
> **`count` over a list of names.** Positions shift when something in the middle goes. Use `for_each` with a set or a map, and keep `count` for "one or none".

> [!TRAP]
> **"Terraform will find everything in the account."** It only knows what is in its state. Things made by hand are invisible to it, and stay so until you import them.

> [!TRAP]
> **Trusting `validate`.** It checks types and names without asking the cloud. A wrong policy name or a taken bucket name still fails in the middle of the apply.

## Interview questions

### Q1. What does declarative mean in Terraform, and how is it different from a script?

You describe the end result and not the steps. A script says "create a queue". Run it twice and you get an error or a second queue, unless you wrote the checks yourself. A Terraform file says "there is a queue with this name and this timeout". Terraform compares that with what exists and does only what is missing.

So the same file works for the first creation, for a small change and for a rebuild. It also shows the difference before it acts, which a script can't do.

The cost is less control over the order and the way of doing things. Moving data from an old database to a new one is a list of steps, and a declarative file is a poor place for it. I keep such work in a script or a pipeline job.

### Q2. What happens between `terraform plan` and `terraform apply`?

Plan reads the state, asks the API for the current values of everything in it, compares them with the configuration, and prints the actions that would make them equal. It changes nothing in the cloud.

Apply carries out those actions in the order of the dependency graph, several at once where nothing depends on each other. It updates the state as resources finish.

The gap between them is the interesting part. If I run `apply` without a saved plan, Terraform plans again, and the result can differ from what I reviewed. So in a team I use `plan -out=tf.plan` and `apply tf.plan`. If the state has changed since, Terraform refuses the old plan as stale.

### Q3. Why does Terraform need a state file? Couldn't it just ask AWS?

AWS doesn't know my names. It can list two hundred networks, but not say which one is `aws_vpc.main` in my code. The state holds that link: address in the code, real id in the cloud.

It has other jobs too. It remembers what Terraform created, so that it can delete a resource when I remove the block. It stores the dependencies, so a delete goes in the right order even when the code is gone. And it stores values that other resources need.

Tags could do a part of this, but many resource types have no tags. The price is that the state becomes a thing to protect: it needs one shared place, a lock and a backup, and it often contains secrets.

### Q4. When do you use `count` and when `for_each`?

I use `for_each` for almost everything, and `count` only for "one or none".

The difference is the identity. With `count`, copies are numbered by position. If I remove the second of four names, the third becomes the second, and Terraform changes or replaces everything after the gap. With queues or disks, that loses data. With `for_each`, each copy has a key, so removing one touches only that one.

The keys must be known during the plan. A set of names from a variable works. A list of ids that are only created during this apply fails with "Invalid for_each argument".

To move an existing resource from one to the other, I add `moved` blocks and expect a plan with zero changes.

### Q5. A plan says that a resource "must be replaced". What do you do?

First I find the line marked `# forces replacement`. It names the argument that the API can't change in place. Then I ask what the resource holds. A security group rule can go and come back. A database or a disk can't.

Next I look at how far it spreads. A new id forces everything that uses the old id to change too, so one line can replace ten things. I search for the first cause.

Then I choose. I can take the change back. I can accept it with `create_before_destroy`, if two may exist at the same time and the name isn't fixed. Or, for data, I do it outside a simple apply: make a copy, switch over, then bring the new one under Terraform. What I never do is approve because the summary line is short.

### Q6. How does Terraform decide the order of operations?

From references. If a subnet uses `aws_vpc.main.id`, Terraform knows that the network comes first. It builds a graph of all these links, and walks it. Independent resources run in parallel, ten at a time by default. Destroying walks the graph backwards.

If there's a dependency that no reference shows, I add `depends_on`. A typical case is a server that needs a permission at start. I use it sparingly, because everything behind it becomes "known after apply" more often, and the plan says less.

Two resources that refer to each other give a cycle error. The usual fix is to take the link out into a third resource. For two security groups, that means separate rule resources in place of rules written inside the groups.

### Q7. Somebody opened a port by hand in the AWS console. What will the next plan show?

It depends on whether Terraform manages that detail. If a managed value was edited, for example a tag, the refresh sees it and the plan proposes to set it back.

But if the group's rules are separate rule resources, a new hand-made rule is a separate object that isn't in the state. An ordinary plan then says "No changes", although port 22 is open. `terraform plan -refresh-only` does show it, because the group itself lists its rules.

So "the plan is empty" isn't proof that nothing was changed by hand. For security groups on AWS there's a resource that claims all rules of a group, `aws_vpc_security_group_rules_exclusive`. For the account as a whole, I also want AWS Config or an audit log query, because Terraform can't see what it never owned.

### Q8. What is wrong with this file?

```hcl
resource "aws_subnet" "app" {
  count      = 2
  vpc_id     = aws_vpc.main.id
  cidr_block = "10.21.${count.index}.0/24"
}

resource "aws_route_table_association" "app" {
  for_each       = toset(aws_subnet.app[*].id)
  subnet_id      = each.value
  route_table_id = aws_route_table.app.id
}
```

On an empty account, the plan fails with "Invalid for_each argument". The keys are subnet ids, and these ids don't exist until the apply. Terraform can't list the copies, so it can't plan them.

It's a nasty one, because it works for whoever added the second block later, when the subnets already existed. It fails on the day you build a new environment.

The fix is to use keys that I know. I make the subnets with `for_each` over a map such as `a` and `b`, and then write `for_each = aws_subnet.app` in the second block with `subnet_id = each.value.id`. The keys are `a` and `b`, and only the values wait for the apply. That also removes `count` from the subnets.

### Q9. What is a data source, and when can it surprise you?

A data source reads something that my configuration doesn't own: an image, a zone, another team's network. It never creates or deletes.

The surprise is that the answer can change without any change in my code. The classic is "give me the newest image". The day a new image is published, a plan for an unrelated change also wants to replace my servers.

The second surprise is timing. If a data source depends on a resource with pending changes, it's read during the apply, and the plan shows unknown values. Then small changes look bigger than they are.

So I pin what matters. An image id goes into a variable that a pull request raises. That gives a visible change, with its own plan, at a time we choose.

### Q10. How do you protect a production database from a bad Terraform change?

In layers, because each one has a gap. `prevent_destroy` stops a plan that would destroy or replace it, but it disappears when someone deletes the block. `deletion_protection` is checked by the AWS API, so it holds against Terraform, the console and scripts. Backups with a tested restore cover the rest, and a final snapshot should be on.

I also keep databases in their own state, apart from the services that change daily. Then most plans can't even reach the database.

In the pipeline, a small check reads the plan as JSON and stops when a database or a bucket would be destroyed. A person who really means it has to go through a second step. And the role that applies ordinary changes doesn't need the permission to delete databases at all.

### Q11. You take over an account where everything was made by hand. How do you bring it under Terraform?

Slowly, and with an empty plan as the proof at each step. First I make a list of what exists and who depends on it. Then I choose by risk and by how often it changes. Networks, permissions and DNS come first, because mistakes there hurt most. A forgotten test server may just be deleted.

For each piece I write the resource and an `import` block, and run plan. It should say "1 to import, 0 to add, 0 to change". Any proposed change means that my file doesn't describe reality yet, so I fix the file and not the cloud.

Meanwhile I stop new hand-made things: people get read-only access in the console, and there's a quick way to get a change reviewed. Without that, the list grows faster than I import. I don't aim for 100 percent. I aim for everything that we'd need to rebuild.

### Q12. A plan takes nine minutes. Why, and what would you do about it?

Most of the time is the refresh: at least one API call for each resource in the state, sometimes several, and the provider slows down when AWS limits the rate. So the time grows with the size of the state.

The real answer is smaller states. Split by who changes it and how often: network, data, each service. Most plans then touch fifty resources and not three thousand. It also shrinks the damage of a mistake.

In the short term, `-refresh=false` skips the reads, but then the plan trusts old values, so I'd only use it for a quick look. Since version 1.17 there's also `-minimal-refresh`, which refreshes only resources with proposed changes. I wouldn't use `-target` as a habit. It leaves the rest unplanned, and Terraform itself warns that it's for exceptional situations.

## Problem solving

### Problem 1: Two groups that need each other

The API may talk to the database on port 5432, and the database accepts only the API. A colleague writes each rule inside its security group, and `terraform validate` answers:

```text
Error: Cycle:
  aws_security_group.db
  aws_security_group.api
```

Fix it without opening the port to a whole address range.

#### Solution

The group `api` needs the id of `db`, and `db` needs the id of `api`, so neither can be first. Create both groups empty. Then add the rules as resources of their own, which need both ids:

```hcl
resource "aws_security_group" "api" {
  name   = "api"
  vpc_id = aws_vpc.main.id
}

resource "aws_security_group" "db" {
  name   = "db"
  vpc_id = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_api" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.api.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
```

The egress rule on `api` looks the same with the two ids swapped. Don't mix this style with rules written inside the group. The two styles overwrite each other's rules.

### Problem 2: Would you approve this?

The pull request is called "Bigger database, encrypted disk". It changes `instance_class` and sets `storage_encrypted = true`. The plan, shortened:

```text
  # aws_db_instance.main must be replaced
      ~ instance_class    = "db.t4g.medium" -> "db.t4g.large"
      ~ storage_encrypted = false -> true # forces replacement
Plan: 1 to add, 0 to change, 1 to destroy.
```

#### Solution

No. It deletes the database and creates an empty one. Only one of the two wishes causes that: RDS can change the size in place, but it can't switch on encryption for an existing instance.

Split it:

1. A pull request with only `instance_class`. It is a change in place with a restart, so agree a time. By default, RDS waits for the maintenance window, unless you set `apply_immediately = true`.
2. A planned move for the encryption, because it always means a new instance. With an RDS blue/green deployment you can give the green copy a key. It stays in sync until you switch, so the interruption is short. An encrypted read replica that you promote works too. Restoring a snapshot with a key is the simplest way, but writes that arrive after the snapshot are missing.
3. Bring the new instance under Terraform and let go of the old one with a `removed` block that doesn't destroy it. Delete it by hand after a week.

Then add `prevent_destroy` and `deletion_protection`, so that the next such plan stops by itself.

## Recap

- Terraform compares your files with the state and the real world, and proposes the difference.
- The state links a name in your code to a real id. What isn't in the state is invisible.
- References make the graph, and the graph makes the order.
- Read the plan and not only the diff. Look for `# forces replacement` and find the first cause.
- `for_each` identifies copies by key, `count` by position. Use `count` for "one or none".
- Renaming a block means destroy and create, unless a `moved` block connects the two names.
- A data source reads something you don't control, so its answer can change your plan.
- Save the plan and apply that file.
- Protect data twice: `prevent_destroy` in the code, `deletion_protection` in the cloud.
