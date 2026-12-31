---
title: Cloud Identity and Privilege Paths
summary: "How a harmless role ends as an administrator in two steps, how to find such paths in your own account with a small script, and how to close them without stopping the teams."
level: advanced
tags: [cloud, iam, privilege-escalation, roles, aws]
checked: 2026-12-30
---

## Overview

A pull request on the documentation website changes one line of its build file. A technical writer approves it, because the texts are fine. Nobody from the platform team is asked. It's only the documentation.

The build runs with an AWS role of its own. A small script that reads all roles and policies of the account prints this about it:

```text
role/docs-site-ci assumes role/deploy-shop may call iam:AttachRolePolicy
```

The build of the website may borrow every role named `deploy-*`. One of them may attach policies to roles, so it can attach the administrator policy to itself. Whoever can merge into the documentation is **two calls away from owning the account**.

Each half looked harmless in its own review. "The docs role can assume deploy roles" was a leftover from a shared template. "The deploy role can attach policies" was needed once, for a new service.

Such a chain is a **privilege path**: a series of allowed steps from a small identity to a powerful one. Nothing is hacked. Every call is permitted. That's why no firewall and no virus scanner sees it, and why the list of administrators in your report is shorter than the true one.

Interviewers ask: "is `iam:PassRole` dangerous, and why?" Senior rounds ask you to find and close such paths in 40 accounts. The IAM topic in the DevOps & Cloud track explains policies and how AWS decides, and this page builds on it.

## How it works under the hood

### Three ways to get more than you were given

Almost every path is built from three kinds of steps:

| Step | Permission that allows it | What you get |
| --- | --- | --- |
| **Borrow** another role | `sts:AssumeRole`, and its trust policy says yes | All its rights, for a session |
| **Lend** a role to a machine you start | `iam:PassRole` plus "start a function" | The machine acts with that role, and you wrote its code |
| **Change** the rules | Attach a policy, edit a policy or a trust, make a key for someone | Whatever you write |

There's a fourth that people forget: **take over something that already runs** with a strong role. Whoever can replace the code of a function, or run a command on a server, acts with the role of that function or server. No right on IAM is involved.

So don't ask only "what may this role do?" Ask **"what can it become?"**

### PassRole in plain words

When you start a server or a function, you name the role it shall have. AWS checks that **you** may hand over this role. That check is `iam:PassRole`. It isn't an API call, and it never appears in the log under its own name.

If you may pass every role and may create functions, you write a function, give it the strongest role around, and let it do what you can't. So limit both halves: which roles may be passed (`Resource`), and to which service (the condition `iam:PassedToService`). The boundary example below shows both.

### The trust policy is the front door

The permissions of a role say how much damage it can do. Its trust policy says who gets to do it. Read these lines first:

| Principal in the trust | Who can come in |
| --- | --- |
| `lambda.amazonaws.com` | Whoever may create functions and pass this role |
| `...:role/deploy` | Exactly that role, no other right needed in the same account |
| `...123456789012:root` | Everybody in that account whose own policy allows it |
| Another company's account | Everybody that company lets in. Demand an external id |
| GitHub's identity provider | Every workflow that fits the condition |

The line with `root` is the usual surprise. It doesn't mean the root user. It means "I leave the decision to the policies of that account", and one wide `sts:AssumeRole` there is enough.

For GitHub, AWS refuses a new trust policy that checks neither `sub` nor `job_workflow_ref`. That doesn't make the condition a good one. With `repo:example/*`, the forgotten repositories of the company can use the role too. Name one repository and one branch or environment.

### Keys, or proof from where you run

An access key is a **secret you must keep**. Federation is a **fresh proof from somebody else**: GitHub says "this is the job of repository X". AWS checks it and gives a session.

| Runs on | Instead of a key |
| --- | --- |
| EC2, ECS, Lambda | The role of the machine, task or function |
| A pod in EKS | A role for its service account |
| GitHub, GitLab | OIDC, with a condition on the job |
| A server in your building | IAM Roles Anywhere, with a certificate |
| A person | Company login through Identity Center |

It removes the leaked key. It doesn't shorten a path. A pipeline with perfect federation and wide rights is still a way in, and now the way starts at a merge button. That's why **write access to a repository belongs on the map** next to roles and users.

### The server that gives its role away

A server gets its role's credentials from the metadata address `169.254.169.254`. Anything on the machine can ask, also a web app that an attacker has tricked into fetching an address. The SSRF topic in the App & API Security track shows how. Version 2 of the service (IMDSv2) wants a token first, which stops the simple form of that trick.

It doesn't stop somebody who runs commands on the server. They read the credentials and use them from home until they expire, some hours at most. As a defender you have two signals and one wall:

- GuardDuty reports a server's credentials seen outside AWS: `InstanceCredentialExfiltration.OutsideAWS`, high severity. A second kind reports use from a strange AWS account.
- CloudTrail notes with `ec2RoleDelivery` whether they were fetched with version 1 or 2.
- A condition can refuse them outside your network. AWS puts the server's VPC into its session (`aws:EC2InstanceSourceVPC`), and a policy can compare it with the VPC the call came from. That only works if the calls go through VPC endpoints, so it needs preparation.

The best limit is a small role.

### A path is a graph

```mermaid
flowchart TD
  A["Merge right on docs repo"] --> B["Role docs-site-ci"]
  B -->|assume| C["Role deploy-shop"]
  C -->|attach a policy| D["Administrator"]
  E["Role support-tools"] -->|start a function| F["Role nightly-jobs"]
  F -->|allows all| D
```

You don't have to fix each role: **cutting one edge** ends all paths over it. A few nodes are in many paths, such as a deploy role that everybody may borrow. Fix those first.

### The same idea elsewhere

| | Azure and Entra ID | Google Cloud |
| --- | --- | --- |
| Borrow | Use a managed identity of a machine you control | Create tokens for a service account |
| Lend | Attach an identity to a new resource | `actAs` on a service account, then start a machine |
| Change | Owner, User Access Administrator, RBAC Administrator | `setIamPolicy` on a project or a service account |
| Special | Owner of an app registration can add a login secret to it | Rights on a folder flow to all projects below |

In Azure, look at the bridge between the two systems: a Global Administrator of the directory can give themselves access to all subscriptions with one switch ("elevate access"). In 2025, Microsoft described a ransomware group that did this. So directory admins belong on your cloud map.

## In practice

### Export your own account

One read-only call returns all users, groups, roles and their policies:

```bash
aws iam get-account-authorization-details > account.json
```

The file shows an attacker every way through your account. Keep it private and delete it afterwards.

### Read who may do what

The first part of the script loads the file and answers one question: could a policy of this identity allow that action?

```python
import json
from collections import deque
from fnmatch import fnmatchcase

data = json.load(open("account.json"))
managed = {p["Arn"]: v["Document"] for p in data["Policies"]
           for v in p["PolicyVersionList"] if v["IsDefaultVersion"]}
groups = {g["GroupName"]: g for g in data["GroupDetailList"]}

def many(x):
    return x if isinstance(x, list) else [x]

def documents(e):
    for key in ("UserPolicyList", "RolePolicyList", "GroupPolicyList"):
        yield from (p["PolicyDocument"] for p in e.get(key, []))
    yield from (managed[p["PolicyArn"]] for p in e["AttachedManagedPolicies"])
    for name in e.get("GroupList", []):
        yield from documents(groups[name])

def can(e, action, resource=None):
    """Could a policy allow this? Reads Allow only, NotAction counts as *."""
    return any(
        s["Effect"] == "Allow"
        and any(fnmatchcase(action.lower(), a.lower())
                for a in many(s.get("Action", "*")))
        and (resource is None or any(fnmatchcase(resource, r)
                                     for r in many(s.get("Resource", "*"))))
        for doc in documents(e) for s in many(doc["Statement"]))
```

It ignores denies and conditions on purpose, so it says "could" and not "can". A false finding costs you a look, a missed one costs more.

### Build the steps

Now the three kinds of steps. `CHANGE` holds the calls that rewrite rights. Whoever has one of them counts as an administrator until a person has looked at it:

```python
CHANGE = ["AttachRolePolicy", "PutRolePolicy", "AttachUserPolicy",
          "PutUserPolicy", "AttachGroupPolicy", "PutGroupPolicy",
          "AddUserToGroup", "CreatePolicyVersion", "SetDefaultPolicyVersion",
          "UpdateAssumeRolePolicy", "CreateAccessKey", "CreateLoginProfile",
          "UpdateLoginProfile"]
START = {"lambda.amazonaws.com": "lambda:CreateFunction",
         "ec2.amazonaws.com": "ec2:RunInstances",
         "ecs-tasks.amazonaws.com": "ecs:RunTask"}

roles = {r["Arn"]: r for r in data["RoleDetailList"]}
everyone = roles | {u["Arn"]: u for u in data["UserDetailList"]}

def is_admin(e):
    if can(e, "any:Action", "any-resource"):
        return "allows everything"
    for name in CHANGE:
        if can(e, "iam:" + name):
            return f"may call iam:{name}"

def steps(arn, e):
    account = arn.split(":")[4]
    for target, role in roles.items():
        for s in many(role["AssumeRolePolicyDocument"]["Statement"]):
            if s["Effect"] != "Allow" or s["Principal"] == "*":
                continue                    # list open trusts separately
            aws = many(s["Principal"].get("AWS", []))
            whole = {account, f"arn:aws:iam::{account}:root", "*"} & set(aws)
            if arn in aws or whole and can(e, "sts:AssumeRole", target):
                yield "assumes", target
            for service in many(s["Principal"].get("Service", [])):
                if (service in START and can(e, START[service])
                        and can(e, "iam:PassRole", target)):
                    yield f"starts {service.split('.')[0]} as", target
```

### Walk the graph

The rest is a breadth-first search, so each identity gets its shortest path:

```python
def path(start):
    queue, seen = deque([(start, [start])]), {start}
    while queue:
        arn, trail = queue.popleft()
        if reason := is_admin(everyone[arn]):
            return trail + [reason]
        for how, target in steps(arn, everyone[arn]):
            if target not in seen:
                seen.add(target)
                queue.append((target, trail + [how, target]))

for arn in everyone:
    found = path(arn)
    if found:
        print(" ".join(x.split(":")[-1] if x.startswith("arn:") else x
                       for x in found))
```

On a small account in a local AWS stand-in, with seven roles and two users:

```text
role/docs-site-ci assumes role/deploy-shop may call iam:AttachRolePolicy
role/deploy-shop may call iam:AttachRolePolicy
role/support-tools starts lambda as role/nightly-jobs allows everything
role/nightly-jobs allows everything
role/Admin allows everything
user/backup-2021 may call iam:CreatePolicyVersion
```

One role is called Admin. Six identities have its power or can get it.

### Close them

For each line, ask which part nobody needs:

- `docs-site-ci`: remove `sts:AssumeRole`. A leftover.
- `deploy-shop`: remove `iam:AttachRolePolicy`. Roles are made by the platform pipeline.
- `support-tools`: pass only `support-fn-*`, only to Lambda.
- `nightly-jobs`: it deletes files in one bucket, so allow that and nothing else.
- `backup-2021`: last used three years ago. Deactivate the key, wait two weeks, delete the user.

After these changes the script prints one line: `role/Admin allows everything`.

Look at the last use before you cut. `aws iam generate-service-last-accessed-details` and the CloudTrail record show whether a right was needed in the past months. Yearly jobs hide in that data, so ask the owner too.

### What this script doesn't see

Say so in your report:

- code of existing functions, commands on servers, shells in containers,
- rights that a bucket or key policy gives directly,
- deny rules, conditions, boundaries and SCPs. They make some findings false,
- other accounts. The bridge between accounts is often the best path,
- everything before AWS: who can merge, who can edit the pipeline, who administers the company login.

Posture products and open source tools such as PMapper cover more of this. Access Analyzer can also list who **inside** your organisation reaches a chosen resource, for $9 a month per resource (December 2026).

### Let teams create roles, without a path

If teams may never create roles, they'll wait for you or reuse old ones. A **permissions boundary** solves it. It's a ceiling that must hang on each role they make. These two statements go into the team's policy:

```json
[
  { "Effect": "Allow",
    "Action": ["iam:CreateRole", "iam:AttachRolePolicy", "iam:PutRolePolicy"],
    "Resource": "arn:aws:iam::123456789012:role/app-*",
    "Condition": { "StringEquals": {
      "iam:PermissionsBoundary":
        "arn:aws:iam::123456789012:policy/app-boundary" } } },
  { "Effect": "Allow",
    "Action": "iam:PassRole",
    "Resource": "arn:aws:iam::123456789012:role/app-*",
    "Condition": { "StringEquals": {
      "iam:PassedToService": "ecs-tasks.amazonaws.com" } } }
]
```

It has three parts, and each is a hole if it's missing. New roles must carry the boundary. Changing the boundary, or removing it from a role, isn't granted anywhere, and best denied outright. And the boundary itself must not contain rights on IAM, or a role below it starts the game again.

### Catch the next one in the pull request

Access Analyzer can compare the old and the new policy, before anything is deployed:

```bash
aws accessanalyzer check-no-new-access \
  --policy-type IDENTITY_POLICY \
  --existing-policy-document file://main.json \
  --new-policy-document file://pull-request.json

aws accessanalyzer check-access-not-granted \
  --policy-type IDENTITY_POLICY \
  --policy-document file://pull-request.json \
  --access actions=iam:AttachRolePolicy,iam:PutRolePolicy
```

Each answers `PASS` or `FAIL` with a reason, for $0.002 a call in December 2026. Unlike a text search, it understands wildcards: `iam:*` fails the second check. Let a failure add a reviewer who knows IAM, and not forbid the merge for ever.

> [!SENIOR]
> Count edges, not findings. In a big company you'll get thousands of paths, and most run over a handful of nodes: the shared deploy role, the old CI server, one automation account. Show the owner the picture, cut that edge, run the script again and show how many paths are gone.

## Pitfalls and interview traps

> [!TRAP]
> **"Only three people are administrators."** That's the list of those who have the policy. The question is who can reach it: through a role, a function, a server, a repository. Give both numbers.

> [!TRAP]
> **"It's read-only, so it's harmless."** AWS's `ReadOnlyAccess` policy includes the content of buckets and the environment variables of functions. If a secret lies there, reading is a step on the path. Use a policy for viewing settings without data where that's enough.

> [!TRAP]
> **Deny one action and call it closed.** You forbid `AttachRolePolicy`, and `PutRolePolicy` does the same with an inline policy. Forbid the goal: no role may change IAM except the one pipeline that does.

## Interview questions

### Q1. What is a privilege path in the cloud?

It's a chain of permitted steps that leads from a small identity to a powerful one. For example, a build role may assume a deploy role, and the deploy role may attach policies. So whoever controls the build can become an administrator, although no document says "administrator" next to its name.

The steps are of a few kinds: borrow a role, start a machine with a stronger role, change the rules, or take over something that already runs with strong rights.

What makes it hard is that each step passes its own review. You only see the path if you look at all policies together, as a graph.

The calls succeed and look normal. So I prevent it by cutting edges, and I detect it by alerting on the few calls that change rights.

### Q2. Why is `iam:PassRole` sensitive?

Because it lets me give a role to a machine that I control. If I can start a function with any role and write its code, I have the rights of the strongest role that the function service may use. My own policy can look small.

The permission alone does nothing. It becomes a path together with a right to create something: a function, a server, a container task.

I limit it on three sides. The resource names the roles that may be passed, never a star. The condition `iam:PassedToService` names the service. And strong roles don't trust services that ordinary teams can use.

When I read logs, I remember that PassRole doesn't show up as an event. I look at the event that used it, for example `CreateFunction20150331` (Lambda's names carry a date), and read which role it named.

### Q3. Why is federation better than access keys for a pipeline, and what does it not solve?

A key is a secret that must be stored, copied and rotated, and it works from anywhere until somebody disables it. With federation, the pipeline shows a signed token that says which repository and branch is running. The cloud checks it and returns a session of an hour or so. There's nothing to steal from the settings.

What it doesn't solve is the size of the rights and who can trigger the job. If the deploy role is an administrator and thirty people can merge, thirty people are administrators.

A loose condition is the usual mistake. If it accepts every repository of the company, then the weakest repository opens the door.

So I'd check three things: the exact subject in the trust policy, a small set of rights, and protection on the branch or environment that may use it.

### Q4. What is wrong with this trust policy of a production deploy role?

```json
{
  "Effect": "Allow",
  "Principal": { "Federated": "arn:aws:iam::123456789012:oidc-provider/..." },
  "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": {
    "StringLike": {
      "token.actions.githubusercontent.com:sub": "repo:example/*"
    }
  }
}
```

It trusts workflows in any repository of the organisation `example`, on every branch. A forgotten test repository can deploy to production. Whoever can push a branch there can add a workflow that takes this role.

There's also no check of `aud`, the audience. I'd add it with the value `sts.amazonaws.com`, so that a token made for another service isn't accepted.

The repair is `StringEquals` with one repository and one environment, for example `repo:example/shop:environment:production`, and rules on that environment: who approves, which branch.

Repositories created, renamed or transferred after 15 July 2026 have numeric ids in the subject, as in `repo:example@1001/shop@2002:...`. They don't match this pattern at all, so I'd copy the value from a real run.

Then I'd look in CloudTrail at who has used the role so far. The subject is in the event.

### Q5. A role trusts `arn:aws:iam::123456789012:root`. Is that a problem?

It's not the root user. It means that the role trusts the whole account and leaves the decision to the policies inside it. Everybody there who is allowed `sts:AssumeRole` on this role can take it.

If it's my own account and `sts:AssumeRole` is given out narrowly, it's normal. It becomes a problem when some other role has `sts:AssumeRole` on `*`, or on a name pattern that fits by accident.

If it's another company's account, I trust all of their administrators, and also their future mistakes. Then I'd name their exact role, ask for an external id, and keep my role small.

For a strong role in my own account I'd rather list the few roles that may assume it. Then the answer to "who can use this?" stands in one document. The price is that a new user needs a change there, and for a production role I want that change.

### Q6. How would you find out who can become administrator in 40 accounts?

I'd treat it as a graph. From each account I export the IAM data with a read-only role. Nodes are users, roles and groups. Edges are: may assume, may start a machine with, may change. Then I search for ways to a node that allows everything.

I join the accounts, because trust between them is an edge too. Often a role in a weak test account may assume something in production.

Then I add what the cloud doesn't know: who can merge into the repositories whose pipelines have roles, and who administers the company login.

A tool finds the paths. I remove the false ones that a boundary or an organisation rule stops, and look for the nodes that sit in many.

The result is a picture and a list of ten changes, each with an owner. I'd run it every week and alert when a new path appears.

### Q7. An attacker runs commands on one of your servers. What can they do in the cloud, and what limits it?

They can ask the metadata service for the credentials of the server's role and then call the API with its rights, from the server or from their own machine. IMDSv2 doesn't stop that, because they can request the token like the app does. It helps against a tricked web app.

So the limit is the role. If it may read one bucket and write to one queue, that's what I must investigate. If it may start machines and pass roles, I must assume that the account is at risk.

I'd see it in two ways. GuardDuty reports server credentials that are used from outside AWS. And the role suddenly makes calls that the app never makes, such as listing users.

As an extra wall, a policy can refuse a server's credentials outside its own network. It needs VPC endpoints for the services it calls.

### Q8. How do you let teams create their own roles without opening a way to administrator rights?

With a permissions boundary and a naming rule. The team may create roles that begin with `app-`, but only if the role carries our boundary. The boundary is a ceiling: whatever policy they attach, the role can't do more than the ceiling allows.

I check four details. They can't remove or edit the boundary. They can pass only their own roles, and only to the services they use. The boundary contains no rights on IAM. And stronger existing roles don't fit the pattern `app-*`.

The alternative is a pull request that the platform team reviews. It's simpler to understand, and slow with many teams. I'd combine them: boundary for the everyday, review for exceptions.

And I'd explain the error message "no permissions boundary allows the action" once to everybody, or it costs each team half a day.

### Q9. You find that the shared deploy role of 60 services is one step away from administrator. It deploys all day. How do you fix it?

First I judge if it's urgent. Who can use the role? If 200 people can merge into some repository that uses it, I'd treat it as serious, and I'd put an alert today on the calls that change rights, whoever makes them.

Then I look at what the role has really used in the last 90 days. The dangerous rights are usually needed by a few services that create their own roles.

I split instead of cutting. The normal deploy role loses the IAM rights. A second role for creating roles gets a boundary and is used by one pipeline. I'd move five services first, watch a week, then the rest in groups.

The way back is the old policy version, one command away for my team only. Afterwards each service gets its own role from a template.

### Q10. The log shows a role session that created a new access key at night. How do you find the person behind it?

The event names the role and a session name. I look for the `AssumeRole` event that created the session: its response contains the temporary key id, and that id is in the suspicious event. The caller of `AssumeRole` is the previous link. I repeat this until I reach a person, a pipeline or a machine.

If it's the company login, I continue in its sign-in log. If it's a pipeline, I look at the run, the commit and who approved it. If it's a server, the question becomes who was on it.

It works well only if it was prepared. Pipelines should set a session name with the run number. For people, AWS has a source identity, a value that's set at the first step and stays through all following roles.

I deactivate the new key before all this. I don't need the name for that.

### Q11. A software vendor asks for a role with administrator rights in your production account "for the installation". What do you answer?

I'd say no to that form and offer a way to the same goal. What does the installation create? If they have a template, I run it with our own pipeline, and they need no access.

If the product must work in our account afterwards, it gets a role with exactly the listed rights, an external id, and no rights on IAM. I read their policy myself. A right to create roles or pass any role is administrator access in another form.

If they really must do something by hand, they get a session with a time limit, in a separate account if possible, while one of us watches, and we remove it the same day.

I also ask what happens if they are attacked: who tells me, how fast, and how I cut the connection. That belongs in the contract.

## Problem solving

### Problem 1: Find the path without a tool

A museum's ticket system has four roles. Nobody else is relevant.

- `analyst`: read the bucket `reports`. Run commands on servers with the tag `team=data` (`ssm:SendCommand`).
- `data-loader`: attached to the server `loader-1`, tagged `team=data`. May assume `backup`, and write to `reports`.
- `backup`: trusts the whole account. May copy and share snapshots, and write to all buckets.
- `web`: read the bucket `images`. May change the tags of servers (`ec2:CreateTags` on all).

What can `analyst` reach? What can `web` reach? Which single change helps most?

#### Solution

`analyst` runs a command on `loader-1`. The command acts as `data-loader`, and that role may assume `backup`. So an analyst can copy and share every disk of the account. Nobody planned that. The step that a search for `iam:` and `sts:` rights misses is the command on the server.

`web` can put the tag `team=data` on any server. Alone that gives `web` nothing, since it can't run commands. But together with an analyst it widens the path: every server becomes reachable, each with its own role. A tag that decides about rights is itself a right. Protect who may change it.

The best single cut is between `data-loader` and `backup`. Let the `backup` role trust only the backup service, and not the whole account. That stops this path and all others that end there.

Next, limit `ec2:CreateTags`. And ask whether analysts need commands on a server at all, or only a daily file.

## Recap

- A privilege path is a chain of allowed steps from a small identity to a strong one.
- The steps: borrow a role, lend a role to a machine you start, change the rules, take over what already runs.
- `iam:PassRole` plus "create something that runs" equals the rights of the passed role.
- Read the trust policy first. `root` there means the whole account.
- Federation removes stored keys. The rights and the merge button stay part of the path.
- IMDSv2 protects against a tricked web app, not against someone with a shell. A small role limits both.
- See the account as a graph and cut the edge that most paths use.
- A boundary lets teams create roles. Nobody may edit or remove it, and it holds no IAM rights.
- Check new policies in the pull request, and alert on the few calls that change rights.
