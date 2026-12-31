---
title: The Other Tools Compared
summary: "OpenTofu, CloudFormation, CDK, Pulumi, Ansible and Crossplane by the three questions that separate them, with Ansible in a page and an honest way to choose."
level: advanced
tags: [opentofu, cloudformation, cdk, pulumi, ansible, crossplane]
checked: 2026-12-27
---

## Overview

Patients can't upload scans larger than 1 MB. The limit is one line of Nginx configuration, written by a Terraform **provisioner**, a small command that runs next to a resource. Someone changes `1m` to `20m`, the pull request is merged, and the pipeline is green:

```text
No changes. Your infrastructure matches the configuration.
```

The file on the server still says:

```text
client_max_body_size 1m;
```

A provisioner runs when its resource is **created**, and never again. Terraform doesn't know what the command did, so it can't compare it. To Terraform, the change was a comment.

The mistake wasn't in the line. It was the choice of tool. Terraform is good at making things through a cloud's API. The inside of a running server is a different job, and other tools are made for it.

"Infrastructure as code" is a family. **OpenTofu** is Terraform's open twin. **CloudFormation** and **CDK** belong to AWS. **Pulumi** uses normal programming languages. **Ansible** configures servers. **Crossplane** turns Kubernetes into the tool.

Interviewers rarely want all of them in detail. They ask which one you'd choose for a certain team and why, what Ansible does that Terraform doesn't, and whether you would migrate. They notice quickly if you only defend the tool that you know.

## How it works under the hood

### Three questions that separate them

**1. Who remembers what was made?** A tool with a state can delete what you removed from the code. A tool without one can't.

**2. When does it look?** Most tools compare only when you run them. A **controller** compares all the time and repairs.

**3. In which language do you write?** A limited one that shows its result at a glance, or a full one with loops, types and tests.

| Tool | Memory | Compares |
| --- | --- | --- |
| Terraform, OpenTofu | State file, yours | When you run it |
| CloudFormation, CDK | Stack, kept by AWS | When you run it |
| Pulumi | State, hosted or yours | When you run it |
| Ansible | None | When you run it |
| Crossplane | Kubernetes objects | All the time |

### OpenTofu

In August 2023, HashiCorp moved Terraform from an open-source licence to the Business Source License. You may use it for your own production, but you may not build a competing product with it. The licence owner is IBM today.

OpenTofu began as a copy of the last open version. It belongs to a foundation, the CNCF, and keeps the open MPL licence. The command is `tofu`, and most files work unchanged.

The two have grown apart since then:

- OpenTofu can **encrypt the state on your side**, with a key from a key service, before it's written anywhere. Terraform relies on the backend for encryption.
- Terraform has features that OpenTofu may lack or build differently, and the other way round. Each release adds a few.

So the word "compatible" needs a date. OpenTofu reads Terraform's state. The way back starts from a backup of the state, so make one first. It gets harder once you use a feature that only OpenTofu has.

### CloudFormation and CDK

**CloudFormation** is AWS's own service. You upload a template in YAML or JSON, and AWS creates a **stack** from it. There's no state file to protect, because AWS keeps the memory.

The other big difference is failure. If an update fails, CloudFormation tries to take the whole stack back to where it was. That's comfortable until the way back fails too. Then the stack stands in `UPDATE_ROLLBACK_FAILED`, and you have to repair the cause before you can continue.

The limits: AWS only, and 500 resources in one template.

**CDK** lets you write the same in TypeScript, Python, Java and other languages. It produces a CloudFormation template and deploys that. So the limits, the rollback and the error messages of CloudFormation stay, and you debug two layers. Its strength is that good defaults come as ready classes, with permissions made by one method call.

A related project, CDK for Terraform, was ended in December 2025. If you meet it in an old repository, its files can be exported to ordinary Terraform.

### Pulumi

Pulumi also uses normal languages, but talks to the clouds itself, with a state of its own, for many providers. A loop is a loop, and a unit test is a unit test.

The strength and the risk are the same thing: it's a real program. A team of backend engineers feels at home. After two years, it can also have base classes, helper packages and clever loops, and nobody can say what production looks like without running it.

### Crossplane

Crossplane runs inside a Kubernetes cluster. A cloud database becomes a Kubernetes object, and a controller makes sure that it exists and stays as described. If someone changes it in the console, it's changed back within minutes, without a pipeline.

The interesting part is that you can define your own kinds:

```yaml
apiVersion: platform.example.com/v1alpha1
kind: Database
metadata:
  name: orders
  namespace: orders-team
spec:
  size: small
  keepBackupsDays: 14
```

A team writes these lines next to its Deployment. The platform team decides behind it what "small" means. That's a product for developers, and it needs people who run it. You also need a cluster that is healthy before you can repair anything else. If the cluster is gone, so is the tool that builds it, so the cluster itself is usually made with Terraform.

### Ansible in a page

Ansible connects to servers over SSH and runs tasks in order. Nothing has to be installed on them except Python. A **playbook** is the list of tasks, an **inventory** is the list of servers.

Each task uses a **module** that checks first and acts only if needed. That makes a good playbook idempotent. Here is the upload limit, done with the right tool:

```yaml
- name: Upload limit on the clinic web servers
  hosts: clinic_web
  become: true # root, through sudo
  vars:
    max_upload: 20m
  tasks:
    - name: Upload limit
      ansible.builtin.template:
        src: upload.conf.j2
        dest: /etc/nginx/conf.d/upload.conf
        mode: "0644"
      notify: Reload Nginx

  handlers:
    - name: Reload Nginx
      ansible.builtin.service:
        name: nginx
        state: reloaded
```

A **handler** runs at the end, and only if a task changed something. So Nginx reloads when the file is new and stays untouched otherwise.

What Ansible doesn't have is memory. Delete the task from the playbook, and the file stays on every server. To remove it, you write a task with `state: absent`, run it everywhere, and delete the task later.

> [!SENIOR]
> Say where this kind of tool is no longer needed. With containers or ready-made machine images, you don't change a running server. You build a new image and replace the server. Ansible then moves into the image build, or stays for the machines that can't be replaced: a database on its own server, network devices, a factory's computers.

## In practice

### The same queue in CloudFormation

A queue with a second one for messages that keep failing:

```yaml
AWSTemplateFormatVersion: "2010-09-09"
Parameters:
  Name:
    Type: String
Resources:
  DeadLetters:
    Type: AWS::SQS::Queue
    Properties:
      QueueName: !Sub "${Name}-dead"
  Queue:
    Type: AWS::SQS::Queue
    Properties:
      QueueName: !Ref Name
      VisibilityTimeout: 120
      RedrivePolicy:
        deadLetterTargetArn: !GetAtt DeadLetters.Arn
        maxReceiveCount: 5
```

You recognise everything: parameters are variables, `!GetAtt` is a reference, and the references give the order. The counterpart of a plan is a **change set**. For data, add `DeletionPolicy: Retain` to the resource, so that it stays when the stack is deleted. `UpdateReplacePolicy: Retain` does the same for the old one when an update replaces it.

### And in CDK

```python
dead = sqs.Queue(self, "DeadLetters", queue_name=f"{name}-dead")

emails = sqs.Queue(
    self, "Queue",
    queue_name=name,
    visibility_timeout=Duration.seconds(120),
    dead_letter_queue=sqs.DeadLetterQueue(max_receive_count=5, queue=dead),
)
emails.grants.send_messages(api_task_role)
```

The last line is the attraction. It writes an IAM policy with the few actions that sending needs. The text `"Queue"` is the danger: it's part of the resource's identity. Change it, or move the code into another class, and CloudFormation sees a new resource. It creates the new one first and deletes the old one last. With a fixed name, as here, the deployment fails, because the name is taken. Without one, you get an empty queue and lose the messages in the old one.

That's the same trap as renaming a Terraform block. The counterpart of `moved` is `cdk refactor`, still a preview in December 2026.

### Two runs of a playbook

The first run changes things. The second one proves that the playbook is idempotent:

```text
PLAY RECAP
127.0.0.1 : ok=3  changed=2  unreachable=0  failed=0
...
PLAY RECAP
127.0.0.1 : ok=2  changed=0  unreachable=0  failed=0
```

Before a change, `--check --diff` is Ansible's plan:

```bash
ansible-playbook -i inventory.ini web.yml --check --diff
```

```text
TASK [Upload limit] ****************************************
-client_max_body_size 20m;
+client_max_body_size 25m;
changed: [127.0.0.1]
```

It's weaker than a Terraform plan. A task whose input comes from an earlier task that didn't really run can't be predicted.

### A choice you can defend

```mermaid
flowchart TB
  A{"In a server?"} -->|yes| B["Image or Ansible"]
  A -->|no| C{"Only AWS?"}
  C -->|yes| D["CDK, Terraform"]
  C -->|no| E["Terraform, OpenTofu"]
```

If you build a product for many teams, start with good modules, and look at Crossplane later. The strongest argument is usually not in the picture: what the team can already run at three in the morning. A tool that five people know beats a better one that only its fan knows.

And **click-ops**, the console with a mouse? It's fine for looking, for learning, and for a trial that you delete the same day. It's bad for anything that must exist twice, or that someone must understand next year.

> [!NOTE]
> **Coming from mobile or backend:** the choice between Terraform and Pulumi or CDK feels like the one between declarative UI and building views in code. The question isn't which can do more. It's what a reviewer can see in a diff without running it.

## Pitfalls and interview traps

> [!TRAP]
> **Provisioners for server configuration.** They run once, at creation. Later edits do nothing, and the plan says so with "No changes". Use an image or Ansible.

> [!TRAP]
> **"Ansible and Terraform do the same."** Terraform makes and deletes resources and remembers them. Ansible brings existing machines into a state and forgets. Many teams use both, one after the other.

> [!TRAP]
> **`shell` tasks in Ansible.** They report "changed" every time and run every time. Use a real module, or say when it counts as a change with `changed_when` or `creates`.

> [!TRAP]
> **"CDK is an alternative to CloudFormation."** It's a way to write CloudFormation. The limits and the rollback behaviour stay.

> [!TRAP]
> **Two tools for one resource.** If CloudFormation and Terraform both manage a security group, each undoes the other. Draw the border by resource, and write it down.

## Interview questions

### Q1. What is the difference between Terraform and Ansible?

They answer different questions. Terraform asks which resources should exist: networks, databases, permissions. It talks to a cloud's API, keeps a state, and can therefore delete what I remove from the code. Ansible asks how the inside of a machine should look: packages, files, services. It connects over SSH, runs tasks in order and keeps no memory.

The overlap is there. Ansible has cloud modules, and Terraform has provisioners. Both are weak in the other's field. Ansible doesn't delete a server because its task disappeared, and a provisioner runs only at creation.

A common pair: Terraform makes the server and Ansible configures it. In newer systems with containers, the second part is often an image build, and Ansible is only needed for the machines that can't be replaced.

### Q2. What is OpenTofu, and would you move to it?

It's a fork of Terraform, started in 2023 when HashiCorp changed the licence from open source to the Business Source License. It's run by a foundation and stays under the MPL. The language and most files are the same.

Whether I'd move depends on the reason. If we sell a product that competes with IBM's Terraform business, or company policy demands an open licence, there's a clear case. State encryption on our side is a good technical reason. If neither applies, the move brings little, since using Terraform for our own infrastructure is allowed.

I'd test it on a copy first: `tofu init`, `tofu plan`, and expect no changes. Then I'd decide for all stacks within a few weeks and not run both for years. The two differ more with each release. I'd also keep a backup of each state from before the move, because that is the documented way back.

### Q3. When would you choose CloudFormation or CDK over Terraform?

When everything is on AWS and stays there, and the team wants as few moving parts as possible. AWS keeps the state, so there's no bucket or lock to look after. AWS support helps with it. A failed update rolls back by itself. Some AWS features and partner products come only as CloudFormation templates.

CDK adds a real language. A team of TypeScript or Python developers that owns its own services can be fast with it, and helper methods write small IAM policies for them.

What I'd miss: other providers. DNS at one company, monitoring at another, GitHub settings: Terraform handles them all in one way. And a rollback that fails is hard work, often at a bad time.

For a platform team with several vendors, I'd take Terraform. For a product team that's only on AWS, I wouldn't argue against CDK.

### Q4. What are the risks of using a general programming language for infrastructure?

The main one is that you can't see the result by reading. In a plain template, what's written is what you get. In a program, the reviewer must follow loops, base classes and helper packages in their head. So I review the generated plan or template and not only the code.

The second is that people build frameworks. A class `CompanyService` with 40 options is a second cloud that only one person understands.

The third is identity. In CDK, moving a piece of code into another class can change the resource's logical id. Then the database is replaced, though nothing visible changed.

What you gain is real: types, an editor that helps, unit tests, normal packages. I'd use it with a few rules. Little inheritance, stateful resources in their own stack with a retain policy, and a snapshot test of the generated template, so that unexpected changes show in the pull request.

### Q5. What is wrong with this resource?

```hcl
resource "aws_instance" "web" {
  ami           = var.ami_id
  instance_type = "t4g.small"
  provisioner "remote-exec" {
    inline = [
      "sudo apt-get install -y nginx",
      "echo 'client_max_body_size 20m;' | sudo tee /etc/nginx/conf.d/upload.conf",
    ]
  }
}
```

The commands run only once, when the server is created. If I change the limit later, the plan says "No changes", and the server keeps the old value.

There's more. As written, it can't even log in, because there is no `connection` block. With one, the pipeline needs a network path and an SSH key to the server. If the second command fails, the whole server is marked as tainted and is replaced at the next apply. And the package version is whatever is newest on that day, so two servers can differ.

Better: build an image with Nginx and its configuration and pass the image id. A change is then a new image and a visible replacement. For small things, `user_data` does it at first start. It has the same trap: a later edit normally doesn't run again, unless I set `user_data_replace_on_change = true` and accept a new server. For servers that live for years, use Ansible.

### Q6. How does Ansible stay idempotent, and where does that break?

Each module describes a wanted state and checks before it acts. "This file has this content", "this package is installed", "this service is running". If it's already true, the task reports `ok`. If not, it acts and reports `changed`. So a second run should show `changed=0`, and that's the test I'd put into the pipeline.

It breaks with `shell` and `command`. Ansible can't know what they do, so they run each time and always say changed. I replace them with modules, or I add `creates` or `changed_when`.

It also breaks with values that differ on every run, such as a date in a template, and with "latest" for packages.

And there's a limit that isn't a bug. Ansible doesn't remove what I delete from the playbook. Two servers that saw different versions of the playbook can differ, although today's run is green on both.

### Q7. An Ansible run failed halfway. You fixed the cause and ran it again. Everything is green, but Nginx still uses the old configuration. Why?

Because of the handler. In the first run, the template task changed the file and told the handler "reload Nginx". Handlers run at the end of the play. A later task failed, the play stopped, and the reload never happened.

In the second run, the file was already right, so the task reported `ok` and not `changed`. Nobody notified the handler, and again there was no reload. The file is new and the running process is old.

I can confirm it by comparing the start time of the Nginx workers with the time of the file. The quick fix is a reload by hand on those servers.

For the future, `meta: flush_handlers` right after the configuration tasks makes the reload happen early. `--force-handlers` runs notified handlers even after a failure. I'd also end the play with a check that asks the service itself and not the file.

### Q8. What does Crossplane do differently from Terraform, and when is it worth it?

It runs all the time. Cloud resources are Kubernetes objects, and controllers compare them with reality in a loop. Drift is repaired within minutes without a pipeline. And I can define my own kinds, so that a developer asks for a `Database` with two fields and never sees the thirty settings behind it.

It's worth it when a platform team already runs Kubernetes well and wants to offer self-service to many teams through the same interface as their deployments.

The costs are easy to underrate. There's no plan as clear as Terraform's, so a wrong change in a shared definition can reach many teams quickly. The cluster holds strong cloud permissions. A broken cluster means that infrastructure can't be changed until it's back. And automatic repair fights against people during an incident.

For fewer than ten or so teams, I'd use Terraform modules and a good pipeline.

### Q9. Your company uses Terraform, CDK and some click-ops. Would you standardise?

I'd standardise the rules before the tools. Every change is reviewed, a plan is visible, one owner for each resource, no long-lived keys, the same tags. Each tool can meet these. Hand-made production resources can't, so that's the first thing I'd end.

For the tools, I look at the borders. Two product teams that are happy with CDK for their own services cost little. Two tools that manage parts of the same network cost a lot. So the shared layer, accounts, network, permissions, gets one tool. Teams choose above that, from a list of two.

A big migration of working code brings no user anything and carries risk for the data. I'd only move a stack when it has to change a lot anyway. New stacks use the preferred tool.

I'd also count people. If the CDK experts leave, the tool question gets decided by itself, so I'd plan before that.

### Q10. How would you migrate from CloudFormation to Terraform without downtime?

The resources stay, only the ownership moves. First I set `DeletionPolicy: Retain` on everything in the stack and deploy that. It's the safety net, because from then on, deleting the stack deletes nothing.

Then I write the Terraform code, with an `import` block for each resource, and work until the plan shows only imports and no changes. I apply it. For a short time both tools know the resources, so there's a freeze on changes.

Next, I take the resources out of the template or delete the stack. They stay because of the retain policy. I check that nothing disappeared, and plan again in Terraform.

I start with a stack without data, such as a queue, to test the way. The database comes last. Before all that I'd ask why we do it. If the only reason is taste, the honest answer is to leave it.

### Q11. Is it still useful to learn Ansible when everything runs in containers?

Yes, though less of it than ten years ago. In a pure cloud setup with managed Kubernetes, you can work for a year without it. The machine images come ready, and the applications come as containers.

But many companies have more than that: databases on their own servers, machines in shops or factories, network devices, a data centre with thousands of virtual machines. You can't replace these with a new image each time. Ansible is common there, because it needs only SSH and Python.

It's also handy for building images and for one-time jobs across a hundred servers, such as "find out who still has the old library, and update it in groups of ten".

So I'd learn the basics in a weekend: inventory, playbook, templates, handlers, roles, and the vault for secrets. The ideas, idempotence and a check before a change, are the same ones as everywhere.

### Q12. A manager asks which infrastructure tool is the best. What do you answer?

I'd turn it into three questions. What do we have to manage: one cloud, several vendors, or servers of our own? Who will work with it: a central team or every developer? And what do people here already know?

Then I give a clear recommendation, because "it depends" alone doesn't help. For most companies I'd say Terraform or OpenTofu: it covers nearly every vendor, there's a large market of people who know it, and the plan makes reviews possible. I'd name when I'd decide differently, such as a small team that's only on AWS and writes TypeScript all day.

I'd add that the tool decides less than people think. State handling, small stacks, reviews and a good pipeline prevent most incidents. A team that lacks these has the same problems with any tool. If we have budget for one thing, I'd put it there and not into a change of tools.

## Problem solving

### Problem 1: Which tool for which job?

Choose for each, and give one reason.

1. Forty shop computers need a new printer driver and a changed settings file.
2. A start-up of four TypeScript developers builds an API on AWS.
3. A team needs its DNS at one vendor, a database at a cloud, and alerts at a third company, all from one repository.
4. Sixty product teams want databases without writing a ticket. A platform team of eight runs Kubernetes.
5. A trial of a new AWS service for one afternoon.

#### Solution

1. **Ansible.** Existing machines, reached over SSH, that can't be replaced by a new image. Run it in small groups, so that a bad driver stops four shops and not forty.
2. **CDK**, or Terraform if someone knows it well. One cloud, one language, no state to look after.
3. **Terraform or OpenTofu.** It has providers for all three, and a value from one can be used in the next.
4. **Terraform modules behind a simple request form first.** Crossplane is a good second step for this team, because they already run Kubernetes and have enough people. Starting with it would mean learning two things at once.
5. **The console**, in a test account, with a reminder to delete everything the same day.

### Problem 2: The playbook that forgot

A year ago, a playbook opened a debug port on all web servers with a small configuration file. Later, somebody deleted that task from the playbook. A security scan finds the port open on 11 of 30 servers. Explain it, and fix it for good.

#### Solution

Ansible has no memory. Deleting the task only means that nobody writes the file any more. On old servers, it's still there. The 19 clean servers are newer. They were built after the task was gone.

The fix has three steps:

1. A task that removes the file, with `ansible.builtin.file` and `state: absent`, and that notifies the reload. Try it with `--check --diff`. It should report 11 changes.
2. Run it everywhere, a few servers at a time, and scan again. The scan is the proof. The playbook's word isn't.
3. Keep the task for some months, for servers that were switched off today.

For good: files in such a folder should all come from one place. Let the playbook own the whole folder and remove what it doesn't know, or replace servers from an image regularly. A server that is never older than 30 days can't keep a year-old setting.

## Recap

- Three questions separate the tools: who remembers, when does it compare, which language.
- Terraform makes resources. Ansible configures machines. Provisioners are a poor bridge between them.
- OpenTofu is Terraform's open fork. It adds state encryption, and the two drift apart with each release.
- CloudFormation keeps the state for you and rolls back by itself. CDK writes CloudFormation.
- Pulumi and CDK give you a real language, so review the result and not only the code.
- Crossplane compares all the time and suits platform teams that already run Kubernetes well.
- Ansible doesn't remove what you delete from a playbook, and a failed run can skip a handler.
- Choose by what you manage, who works with it and what they know. Migrate only for a reason.
