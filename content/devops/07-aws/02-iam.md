---
title: IAM
summary: "Who is asking, what a policy says, how AWS decides when several policies disagree, why roles replace keys, and how to read an access denied error instead of adding a star."
level: core
tags: [aws, iam, security, roles, least-privilege]
checked: 2026-12-27
---

## Overview

A deploy fails with `AccessDenied`. To find out if it's really a permission problem, an engineer gives the role `AdministratorAccess`, the policy that allows everything. The deploy fails again, with the same error:

```text
User: arn:aws:sts::123456789012:assumed-role/deploy/run-812 is not
authorized to perform: rds:CreateDBInstance on resource:
arn:aws:rds:eu-central-1:123456789012:db:reports with an explicit deny
in a service control policy
```

The answer is in the last line. The company allows only `eu-west-1`, and the file said `eu-central-1`. No permission on the role can win against that rule. A typing mistake in a Region now costs an hour, and an administrator role stays behind that nobody will remember to remove.

**IAM**, Identity and Access Management, is the part of AWS that answers one question for each API call: may **this caller** do **this action** on **this thing** now? Everything goes through it, a click in the console, a Terraform run, a photo that your API saves.

The rules are JSON documents called **policies**. There are several kinds, and they can disagree.

Interviewers ask how the decision is made, why roles are better than keys, and how you debug an access denied. The senior question is about people: how do forty teams get what they need without everybody being an administrator?

## How it works under the hood

### Who is asking

The caller is called the **principal**. There are four kinds you meet:

| Principal | What it is | Credentials |
| --- | --- | --- |
| Root user | The owner of the account | Password, keep it locked away |
| IAM user | A permanent identity in the account | Password, permanent keys |
| Role | A set of permissions to borrow | Temporary, minutes to hours |
| AWS service | For example Lambda, acting for you | Handled by AWS |

A **role** has no password and no owner. Someone who is allowed to **assumes** it, and AWS STS (the token service) returns three values: a key id, a secret and a session token. They stop working by themselves, after one hour by default and twelve at most.

That's the whole reason for roles. A permanent key works until somebody notices the theft. A stolen role session is worthless soon.

You can see the difference in the name: a permanent key id begins with `AKIA`, a temporary one with `ASIA`.

### What a policy says

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::menus/published/*",
    "Condition": { "Bool": { "aws:SecureTransport": "true" } }
  }]
}
```

Read it as a sentence: allow reading objects under `published/` in the bucket `menus`, if the call uses TLS. `Version` is the version of the policy language, always this date, not the date of your file.

Where the document hangs decides what it means:

- An **identity-based policy** hangs on a user or role: "I may do this". It has no `Principal`, because the owner is the principal.
- A **resource-based policy** hangs on a thing, such as a bucket, a queue or a key: "these callers may use me". It names them in `Principal`.

### A role has two sides

This confuses people for months, and it's simple once you see it. Each role has a **trust policy**, which says who may borrow it, and permission policies, which say what the borrower can do.

```mermaid
sequenceDiagram
  participant A as API
  participant T as STS
  participant S as S3
  A->>T: AssumeRole
  Note over T: trust policy
  T-->>A: temporary keys
  A->>S: GetObject
  Note over S: permissions
  S-->>A: the file
```

If the first step fails, the error names `sts:AssumeRole`, and the trust policy or the caller's own rights are wrong. If the second fails, the trust is fine and a permission is missing. Look at the action in the error, and you know which document to open.

### How AWS decides

The starting answer is no. Then:

```mermaid
flowchart TD
  A["Any policy with an explicit deny?"] -->|yes| N["Denied"]
  A -->|no| B["Does every limit allow it?"]
  B -->|no| N
  B -->|yes| C["Does a policy grant it?"]
  C -->|no| N
  C -->|yes| Y["Allowed"]
```

**An explicit deny wins, always.** It doesn't matter which document it's in or how many others allow the action.

The **limits** never give a permission. They only say how far permissions can go:

| Limit | Set on | Typical use |
| --- | --- | --- |
| SCP, service control policy | Accounts of an organisation | "Only these Regions" |
| RCP, resource control policy | Resources of those accounts | "Nobody outside the company" |
| Permissions boundary | One role or user | "Teams may create roles, up to here" |
| Session policy | One borrowed session | "Only this customer's folder" |

A **grant** comes from an identity policy or a resource policy. Inside one account, one of the two is usually enough. **Between accounts, both sides must agree**: my role must be allowed to call, and your bucket must let my role in. It's like a visit: my boss lets me go, and you open the door.

Two services are stricter inside an account too. A KMS key must allow use through its own key policy, and a role can only be assumed if its trust policy says so.

### Roles for things that run

No server, container or function should have a key in its settings. The platform gives it a role:

- **EC2**: an **instance profile**. The machine fetches credentials from the metadata address `169.254.169.254`. Require version 2 of that service (IMDSv2), because with version 1 a web app that can be tricked into fetching a URL gives them away.
- **ECS** has two roles. The **execution role** is for the platform: pull the image, write logs, read secrets at start. The **task role** is for your code. Permissions in the wrong one are the most common ECS error.
- **Lambda**: one execution role for the function.
- **A pod on EKS**: a role through its service account, with EKS Pod Identity or the older IRSA.
- **A pipeline**: a role that trusts GitHub or GitLab through OIDC, a signed note that says which job is running. The topic GitHub Actions in Depth in this track shows the condition.
- **A machine outside AWS**: IAM Roles Anywhere exchanges a certificate for a session.

The SDK finds these credentials by itself and renews them. Your code just creates a client.

> [!NOTE]
> **Coming from mobile or backend:** a role session is an access token with a short life, and the SDK does the refresh. The permanent key is what you'd never ship in an app: a secret that is the same on every device and can't be taken back quietly.

### The helper that is too helpful

Suppose a monitoring company reads metrics from many customers. Each customer creates a role that trusts the company's account. If I guess the ARN of **your** role and enter it on my page, the company would read your data and show it to me. This is the **confused deputy**: a trusted helper used by the wrong person.

The fix is a condition. For another company it's `sts:ExternalId`, a value that the company makes for each customer and always sends along. For AWS services, use `aws:SourceArn` or `aws:SourceAccount`: S3 may write to this queue only for **my** bucket.

## In practice

### Get works, list doesn't

A role may read a bucket, says this policy:

```json
{
  "Effect": "Allow",
  "Action": ["s3:ListBucket", "s3:GetObject"],
  "Resource": "arn:aws:s3:::menus/*"
}
```

With a local AWS stand-in that checks policies, two calls give two answers (the real S3 adds who asked and which policy is missing):

```text
GetObject      ok
ListObjectsV2  An error occurred (AccessDenied) when calling the
               ListObjectsV2 operation: Access Denied
```

`s3:GetObject` works on **objects**, `menus/*`. `s3:ListBucket` works on the **bucket**, `menus`, without the slash. The second action in this policy never matches anything. AWS doesn't warn you, because the document is valid. Two statements repair it:

```json
[
  { "Effect": "Allow", "Action": "s3:ListBucket",
    "Resource": "arn:aws:s3:::menus" },
  { "Effect": "Allow", "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::menus/*" }
]
```

The same mistake has a nasty side effect. Without `ListBucket`, S3 answers a request for a **missing** object with 403, not 404. It doesn't want to tell you what exists. So "access denied" for one single file often means that the file isn't there.

### A role for a container, in Terraform

First who may use it. Only ECS, and only for this account:

```hcl
data "aws_iam_policy_document" "ecs_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = ["123456789012"]
    }
  }
}

resource "aws_iam_role" "menu_api" {
  name               = "menu-api"
  assume_role_policy = data.aws_iam_policy_document.ecs_trust.json
}
```

Then what it may do. The condition limits **listing** to one folder:

```hcl
data "aws_iam_policy_document" "menu_api" {
  statement {
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::menus"]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["published/*"]
    }
  }
  statement {
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::menus/published/*"]
  }
}

resource "aws_iam_role_policy" "menu_api" {
  role   = aws_iam_role.menu_api.id
  policy = data.aws_iam_policy_document.menu_api.json
}
```

### The decision in twenty lines

If you can write the rule down, you've understood it. This version ignores conditions and resource policies:

```python
from fnmatch import fnmatchcase

def matches(statement, action, resource):
    return (any(fnmatchcase(action, a) for a in statement["Action"])
            and any(fnmatchcase(resource, r) for r in statement["Resource"]))

def decide(layers, action, resource):
    """layers: name -> list of statements, or None if it isn't used"""
    active = {n: s for n, s in layers.items() if s is not None}
    for name, statements in active.items():
        for s in statements:
            if s["Effect"] == "Deny" and matches(s, action, resource):
                return f"explicit deny in {name}"
    for name, statements in active.items():
        if not any(s["Effect"] == "Allow" and matches(s, action, resource)
                   for s in statements):
            return f"no {name} allows it"
    return "allowed"
```

Three calls, all with `Allow *` on the role itself:

```text
SCP denies rds:CreateDBInstance     explicit deny in service control policy
Boundary allows only s3 and logs    no permissions boundary allows it
Same boundary, s3:GetObject         allowed
```

The two sentences that it returns are the two forms of AWS's own error messages: "with an explicit deny in a ..." and "because no ... allows the ... action".

### Debug an access denied

1. **Read the whole message.** It names the caller, the action, the resource and mostly the kind of policy that said no. Since 2026, many services add the ARN of that policy.
2. **Check the caller** with `aws sts get-caller-identity`. Often it's another role than you believe, because a variable or an old profile was used.
3. **Explicit deny or missing allow?** For a deny, find that document. Adding permissions can't help.
4. **Check the resource name.** Wrong Region, wrong account, bucket instead of object.
5. **Look in CloudTrail**, the record of all API calls. It shows the exact request.

Some errors name an action that you never called. `kms:Decrypt` appears when you read an object that is encrypted with a customer's key: you need the right on the object **and** on the key. `iam:PassRole` appears when you start something that gets a role.

### Least privilege without guessing

**Least privilege** means: only what is needed. Nobody can write that list from memory. So measure:

1. Start in a test account with wider rights, for example all actions of the two services that you use.
2. Run the real work, the deploy and the delete too.
3. Let **IAM Access Analyzer** build a policy from the CloudTrail record, then correct the resources by hand.
4. For old roles, read **last accessed**: which services were never used in months? Remove them.

It isn't perfect. Rare jobs, such as the yearly report, don't show up in a month of records.

> [!SENIOR]
> Know where precision pays. For a role that a public API uses, name each bucket and table. For a team in its own test account, give wide rights and put the limit outside: an SCP, a budget, no production data. A hundred exact policies that block people every day end in one big exception. The strongest wall is a separate account, and it needs no clever JSON.

## Pitfalls and interview traps

> [!TRAP]
> **"Add a star until it works."** The star stays for years. If you must widen a policy during an incident, do it with a ticket and a date, in code, and write down which exact action the error named.

> [!TRAP]
> **`iam:PassRole` on `*`.** Someone who may start a server or a function **and** pass any role to it can use an administrator role through that machine. Name the roles that may be passed, and the service that receives them. The same holds for the right to create roles or change policies.

> [!TRAP]
> **`"Principal": {"AWS": "arn:aws:iam::123456789012:root"}` means the root user.** It means the whole account: every identity there that its own administrators allow. It's a normal line in trust policies between accounts, but it's wider than it looks.

> [!TRAP]
> **`"Principal": "*"` with a promise in a comment.** On a bucket or a queue it means everybody, in every account. Only a strict condition, such as the id of your organisation, makes it acceptable.

> [!TRAP]
> **Waiting for a change that isn't there yet.** IAM is copied around the world, so a new role or policy can need some seconds. A script that creates a role and uses it in the next line fails sometimes. Retry for a short time instead of adding rights.

## Interview questions

### Q1. What is the difference between an IAM user and a role?

A user is a permanent identity with its own credentials: a password, or access keys that never expire by themselves. A role is a set of permissions without credentials. Someone who is trusted assumes it and gets temporary ones, valid for an hour by default.

I use roles for almost everything. Servers, containers and functions get one from the platform. Pipelines get one through OIDC. People sign in with the company login through Identity Center, and that ends in a role too.

Users remain for exceptions, for example an old external tool that can only store a key. Then the user has one narrow permission, the key has an owner and a date for replacement.

The reason is the leak. A permanent key in a repository is useful to an attacker for years. A role session is dead by the evening.

### Q2. How does AWS decide if a call is allowed?

The default is no. AWS collects all policies that apply. If any of them contains an explicit deny that matches, the answer is no, and nothing can change that.

Then the limits must all allow it: the organisation's service control policies, the resource control policies, a permissions boundary and a session policy, if they exist. They only limit, they never grant.

Then something must grant it. In the same account that's an identity policy or a resource policy. Across accounts I need both.

So for a denied call I ask which of the three it is: an explicit deny, a limit that doesn't include it, or simply no allow. The error message usually says it, and each has another owner. The first two are often with a platform team, the third is mine.

### Q3. A role has a trust policy and a permission policy. What is each for?

The trust policy says who may assume the role: a service such as Lambda, another account, or an identity provider like GitHub. The permission policy says what the session can do afterwards.

They fail differently. If the trust is wrong, the error is about `sts:AssumeRole`, and nothing has started. If the permission is wrong, the assume step works and the later call to S3 fails.

In a review I look at the trust policy first. A role with small permissions and a wide trust is a small problem. A deploy role that trusts every branch of every repository is a large one, whatever its permissions look like on paper. Conditions belong there: the exact repository, an external id, the organisation.

### Q4. What is wrong with this policy? The app can read files but can't list the folder.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["s3:ListBucket", "s3:GetObject", "s3:*Acl"],
    "Resource": "arn:aws:s3:::menus/*"
  }]
}
```

`s3:ListBucket` is an action on the bucket, so its resource must be `arn:aws:s3:::menus`. With `menus/*` it matches only objects, and the action never applies. AWS accepts the document without a warning.

I'd split it into two statements, listing on the bucket and reading on the objects. If the app needs one folder, I'd add the condition `s3:prefix` for listing.

There's a second problem: `s3:*Acl`. It lets the app change who can read objects. A reader never needs that, and in the worst case it makes a file public. New buckets have access lists switched off, but I'd remove it anyway.

Then I'd add a check of policies to the pipeline. IAM Access Analyzer can validate a policy before it's deployed.

### Q5. How does an app on ECS or EC2 get AWS credentials?

From its platform, never from a setting. On EC2 I attach an instance profile, and the SDK asks the metadata service of the machine for temporary credentials. On ECS the task has a task role, and the agent offers the credentials on a local address. On Lambda they arrive in the environment.

In all cases the SDK finds and renews them. So the code contains nothing: I create a client and use it. On a laptop the same code picks up the developer's own session.

Two details. On EC2 I require IMDSv2, so that a server-side request forgery can't simply read the credentials. And on ECS I don't mix up the two roles: the execution role pulls the image and reads secrets at start, the task role is what my code uses. If the app can't read S3, the task role is the place.

### Q6. How do you give another AWS account access to one of your buckets?

Two ways. Either the bucket policy names the role of the other account and the actions, and that account allows its role to use my bucket. Both sides are needed. Or I create a role in my account that trusts theirs, and they assume it.

For a bucket with simple reading I take the bucket policy, because their code doesn't need to change identity. If they need several services, a role is cleaner, since I see all rights in one place.

Encryption is the usual surprise. If the objects use a KMS key, the key policy must let the other account decrypt too. AWS's own managed key can't be shared, so I need my own key.

For a company outside mine, I'd add an external id to the role, and an end date in my calendar.

### Q7. What is a permissions boundary, and when is it useful?

It's an upper limit attached to a role or user. The effective rights are what both the boundary and the normal policies allow. The boundary alone gives nothing.

It solves one problem well: letting teams create their own roles. Without it, a team that may create roles can create an administrator and use it. With it, I allow `iam:CreateRole` only if the new role carries our boundary. The condition key is `iam:PermissionsBoundary`. I also forbid changing or removing it.

Then a team can work without tickets, and nothing they create goes beyond the line.

The cost is confusion. People see an allow in their policy and still get denied. So I'd explain it once, and make sure that the error message is known: "no permissions boundary allows the action".

### Q8. A production deploy fails with AccessDenied on Friday afternoon. Walk me through it.

First I read the complete message: who, which action, on what, and which kind of policy refused. That answers it half of the time.

I compare the caller with what I expect. A wrong role is common after a change in the pipeline.

Then I ask what changed. If the deploy worked yesterday, it's a new resource type in our change, a changed policy, or a new rule from the organisation. CloudTrail shows the failed call and recent changes in IAM.

If an allow is missing, I add exactly that action on that resource, through code and review, which takes minutes. If it's an explicit deny in an SCP, I call the owner. I don't look for a way around, because somebody wrote it for a reason.

I'd avoid attaching the administrator policy "just to see". It proves little, and on Monday it's still there.

### Q9. How would you replace the permanent access keys in a company with 200 of them?

I'd start with facts. The credential report lists every key, its age and its last use. Usually many haven't been used for months. Those I deactivate, wait two weeks, then delete. Deactivating is reversible, so I can be quick.

The rest I group by user. Keys on servers and containers become roles, which needs a change in the settings and no code. Pipelines move to OIDC. People move to Identity Center and `aws sso login`. Machines outside AWS can use Roles Anywhere with a certificate.

A few remain, for tools that only understand a key. They get one narrow permission, an owner, and a rotation that has been tried.

Then I close the door: an organisation rule that denies `iam:CreateAccessKey`, with a small list of exceptions. Without that step the number grows back in a year.

### Q10. How do you let forty teams work in AWS without making everybody an administrator?

I use accounts as the main border. Each team gets its own accounts for production and testing. Inside them they have wide rights, so most requests disappear.

Around the accounts I put a few rules with service control policies: allowed Regions, no switching off of audit logs, no public buckets, no permanent keys. Few and stable, because each of them is a surprise for somebody.

If teams create roles, they do it with a permissions boundary.

In production, people normally read. Changes come through the pipeline, whose role trusts one repository and one environment. For emergencies there's a stronger role with a time limit, an alarm and a short note afterwards.

I'd measure it: how long does a team wait for a permission? If the answer is days, they build ways around us, and we've lost more security than we gained.

### Q11. What is the confused deputy problem?

A trusted service is used by the wrong person. Suppose I let a cost-analysis company assume a role in my account. Another customer of that company enters my role's ARN as if it were theirs. The company has the right to assume it, so it would show my data to them.

The company can't tell the difference unless there's something more. That's the external id: a unique value per customer that the company generates and sends with each `AssumeRole`. My trust policy requires it. The other customer's sessions carry another value, and the call fails.

The external id isn't a secret like a password. What matters is that the company chooses it, and a customer can't.

Inside AWS the same thing exists with services. If S3 or SNS writes to my queue, I add `aws:SourceArn` or `aws:SourceAccount`, so that only my bucket can do it through them.

### Q12. An auditor asks: "Who can delete the customer database?" How do you find the answer?

It's harder than it sounds, because rights come from many documents. I'd answer in layers.

First direct rights: every role and user with `rds:DeleteDBInstance` on that resource, stars included. The policy simulator or Access Analyzer helps, since reading by eye misses wildcards.

Then the indirect ones. Who can assume those roles? Who can change policies or create roles? Who can edit the pipeline that has the deploy role, meaning everyone who can merge into that repository, or change its rules? This list is usually longer than the first.

Then what stops them: deletion protection, a boundary, an SCP, a second approval.

I'd give the auditor names, not policy files, and say how we keep it true: a report each month and an alert on changes. And I'd mention the backups in another account, because the honest question is what happens if someone does it.

> [!SENIOR]
> The indirect list is the answer that stands out. Write access to a Terraform repository is often the most powerful permission in the company, and no IAM report shows it.

## Problem solving

### Problem 1: Allowed or denied?

The role `report-job` in account A has these policies:

- Its own policy: allow `s3:*` on all buckets, allow `sqs:SendMessage` on all queues.
- A permissions boundary: allow `s3:GetObject`, `s3:PutObject` and `logs:*`.
- The organisation's SCP: allow everything, deny `s3:DeleteBucket`.
- A bucket `invoices` in account **B**, whose policy allows `report-job` to do `s3:GetObject`.

Decide: 1) `PutObject` to a bucket in A. 2) `SendMessage` to a queue in A. 3) `GetObject` from `invoices`. 4) `PutObject` to `invoices`. 5) `DeleteBucket` in A.

#### Solution

1. **Allowed.** No deny, the boundary contains it, the role's policy grants it.
2. **Denied.** The boundary doesn't mention SQS. The allow in the policy is useless.
3. **Allowed.** Across accounts both sides are needed, and both say yes.
4. **Denied.** Account A says yes. The bucket in B allows only `GetObject`.
5. **Denied.** Twice: an explicit deny in the SCP, and the boundary doesn't contain it either.

Which reason would the error of number 5 show? The explicit deny, since denies are checked first. If you "fix" the SCP, the next error is about the boundary. One access denied can hide another.

### Problem 2: Write the Region rule

Your company works only in `eu-west-1`. Write an SCP that denies everything else, without breaking the global services.

#### Solution

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "OnlyIreland",
    "Effect": "Deny",
    "NotAction": [
      "iam:*", "sts:*", "organizations:*", "route53:*",
      "cloudfront:*", "support:*", "budgets:*", "ce:*"
    ],
    "Resource": "*",
    "Condition": {
      "StringNotEquals": { "aws:RequestedRegion": "eu-west-1" }
    }
  }]
}
```

It reads: deny every action **except** these, if the requested Region isn't Ireland. The exceptions are services with one global address, whose calls count as `us-east-1`.

The list is never complete at the first try. A certificate for CloudFront must be made in `us-east-1`, so `acm:*` may have to join. That's why you don't attach the rule to the whole company on a Monday morning. Put it on one test account, use CloudTrail to see which Regions are in use today, then widen it.

Two things to say aloud: the SCP doesn't touch the management account. And it stops **new** calls. Servers that already run in Frankfurt go on running, and nobody can delete them any more. Clean up first.

## Recap

- Each call is a question: who, what action, which resource, under which conditions.
- The default is no. An explicit deny wins over everything. Limits must include it, and something must grant it.
- SCPs, RCPs, boundaries and session policies limit. They never give.
- Same account: identity or resource policy. Two accounts: both.
- A role has a trust policy (who may borrow it) and permissions (what the borrower may do).
- Roles for machines, tasks, functions and pipelines. Permanent keys only as an exception with an owner.
- `s3:ListBucket` belongs to the bucket, `s3:GetObject` to the objects. A 403 can mean that the file is missing.
- Read the whole error. "Explicit deny" means that more permissions won't help.
- `iam:PassRole` and the right to edit roles are close to administrator rights.
- Separate accounts protect better than clever policies.
