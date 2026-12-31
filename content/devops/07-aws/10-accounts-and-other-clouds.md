---
title: Accounts and Other Clouds
summary: "Why companies use many AWS accounts and how they stay in control of them, what is really different in Google Cloud and Azure, and an honest answer to \"one cloud or several?\"."
level: senior
tags: [aws, organizations, scp, google-cloud, azure, multi-cloud]
checked: 2026-12-27
---

## Overview

Friday afternoon, a tester starts a load test against the test environment. Test has its own functions, its own database, its own network. Two minutes later, customers can't pay:

```text
TooManyRequestsException: Rate Exceeded.
  function: checkout-production
```

The test functions had scaled to 1,000 parallel runs. Checkout got none. Nothing connects the two systems, except that they live in the same AWS account. An account has one limit for parallel Lambda runs in a Region, 1,000 by default, and **everything in the account shares it**. You can reserve a part of it for one function, but somebody has to think of that for each limit.

An AWS **account** is the box in which things live: its own resources, its own permissions, its own limits, its own bill. It's the strongest wall that AWS offers. That's why even small companies have several, and big ones have hundreds or thousands.

So the first half of this page is about many accounts: how to divide, how to set rules for all of them, how people log in, where the logs go. The second half is about other clouds: what an AWS person must learn anew in Google Cloud and Azure, and if a company should use more than one.

In senior interviews, both come as open questions. "How would you set up AWS for a new company?" "The board wants to be multi-cloud. What do you say?" There's no perfect answer. They want to hear your reasons and what each choice costs.

## How it works under the hood

### What an account separates

| Shared in one account | What can happen |
| --- | --- |
| Limits (quotas) | A test uses up what production needs |
| Permissions | One role with a `*` too many reaches production |
| Names and clean-up | A script deletes "all old disks", of everybody |
| The bill | Nobody knows who spent it |

With separate accounts, the wrong thing is **impossible** and not only forbidden. A role in the test account can't touch production unless production allows it.

The usual cut is by environment and by system: `shop-production`, `shop-test`, `data-production`. Not by person, and not one for each microservice.

### An organization holds them together

**AWS Organizations** joins accounts into a tree. At the top is the **management account**. It pays the bill and makes the rules. Below are **organizational units** (OUs), folders of accounts that get the same rules.

```mermaid
flowchart TD
  M["Management account"] --> S["Security"]
  M --> W["Workloads"]
  M --> X["Sandbox"]
  S --> S1["Log archive"]
  W --> W1["Shop prod, test"]
  X --> X1["Team"]
```

Build the tree by **which rules apply**, not by the company's departments. Departments change every year. "Production needs stricter rules than a sandbox" stays true.

Keep the management account empty. The rules that you set for others don't apply to it, so anything that runs there has no safety net. Security and network tools get their own accounts, and Organizations lets you delegate the administration of a service to them.

### A ceiling for everybody: SCPs

A **service control policy** (SCP) is a rule on an OU or an account. It says what is possible there **at most**, even for an administrator.

It never gives a permission. Somebody can do a thing only if the SCP allows it **and** their own IAM policy allows it. The IAM topic in this section explains the whole evaluation. Here, the picture of a ceiling is enough: IAM hands out ladders, the SCP is the height of the room.

A few rules are worth it for nearly everybody:

- Nobody can switch off the audit log or leave the organization.
- Nothing runs outside the Regions that we use.
- Nobody works as root in the member accounts.
- In sandboxes: no huge servers.

There's a counterpart, the **resource control policy** (RCP). An SCP limits what **our people** can do. An RCP limits what can be done **to our resources**, also by strangers. For example: no bucket in this organization can be read from outside of it, whatever its own policy says.

### One login for people

Forty accounts with a user for each person in each account would mean thousands of passwords. **IAM Identity Center** connects your company login (Google Workspace, Entra ID, Okta) with all accounts.

You define **permission sets**, such as "read only" or "developer", and say: this group gets this set in these accounts. A person logs in once, picks account and role, and gets credentials that expire after some hours. When somebody leaves the company, one switch closes all doors.

Two groups need special care. For production, let people have read access daily and ask for more when they need it. And keep an emergency way in, a **break-glass** role, for the day when the company login itself is down. Its use triggers an alarm.

### The landing zone

A **landing zone** is a prepared set-up where new accounts arrive with everything in place: logs, network, login, rules, budget alarm. AWS **Control Tower** builds a standard one for you. Many teams write their own in Terraform.

Its most important part is the **log archive account**. Every account sends its audit log (CloudTrail) there. Nearly nobody can log in, and nobody can delete. If an attacker takes over an account, the traces are somewhere else.

The test for a good landing zone: how long does a team wait for a new account? If the answer is three weeks, teams put new systems into old accounts, and all the separation was for nothing.

### Google Cloud for AWS people

The services are easy to translate. The frame is different:

| | AWS | Google Cloud |
| --- | --- | --- |
| The box | Account | Project |
| Folders | OUs | Folders |
| Network | VPC in one Region | VPC is **global** |
| Subnet | In one zone | In one Region, all zones |
| Permission for a program | Role | Service account |
| Rules for all | SCP | Organization policies |

**Projects are light.** Creating one takes seconds, and one for each service and environment is normal. An API must be switched on in each project before you use it. "Access denied" for a service that you've never used often only means that.

**Permissions flow down.** A role given on a folder counts in every project below it. It's comfortable and dangerous: you can't take it away with an ordinary role further down.

**A service account is an identity and a thing at once.** Who may **use** it is a permission too. Somebody who may act as a strong service account is as strong as that account.

### Azure for AWS people

| | AWS | Azure |
| --- | --- | --- |
| Identity | IAM in each account | One Entra tenant for all |
| The box | Account | Subscription |
| Folders | OUs | Management groups |
| Inside the box | Tags only | **Resource groups** |
| Permission for a program | Role | Managed identity |
| Firewall for servers | Security group, allow only | NSG, allow **and** deny, by priority |

Every resource sits in exactly one **resource group**. You can give permissions on the group, and deleting the group deletes everything in it. That's lovely for test systems, and it's the most dangerous button in Azure.

Identity is in the middle. A company that uses Microsoft 365 already has the tenant, the users and the groups. That's often the real reason why it's on Azure.

A virtual network is regional, as in AWS, but a subnet covers all zones, as in Google Cloud.

### One cloud or several?

First sort out which kind people mean, because the word covers four things:

1. **Different systems in different clouds.** The shop on AWS, analytics on Google Cloud. Common and reasonable, with a cost for each connection.
2. **The same system, able to move.** Everything on Kubernetes and Postgres, no special services. You pay every day for an exit that you may never take.
3. **The same system in two clouds at once.** For the day when one fails. The hardest and most expensive kind.
4. **It just happened.** By buying a company, or by teams that chose alone. The most common one.

The strong argument against kind 3 is simple: two clouds only help if **each one alone** can do everything, data included. If the system needs both, it fails when either one fails. With 99.9 percent each, you get 99.8.

Many outages come from a company's own changes. A second cloud doesn't help against a bad deploy. A second Region gives most of the protection for much less.

> [!SENIOR]
> Speak about exit costs, not about "lock-in". Leaving a Postgres takes a dump and a weekend. Leaving 200 Lambda functions with DynamoDB and Step Functions takes a year. That can still be a good deal, if those services saved more than a year of work. Say which parts you'd keep portable (data formats, containers, the login), and where you take the special service on purpose.

## In practice

### Two policies that do real work

Only our Regions:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "OnlyOurRegions",
    "Effect": "Deny",
    "NotAction": [
      "iam:*", "organizations:*", "account:*", "sts:*", "support:*",
      "route53:*", "cloudfront:*", "budgets:*", "ce:*", "health:*"
    ],
    "Resource": "*",
    "Condition": {
      "StringNotEquals": {
        "aws:RequestedRegion": ["eu-west-1", "eu-central-1"]
      }
    }
  }]
}
```

`NotAction` means "everything except these". The exceptions are mostly global services, whose calls go to one fixed Region, usually `us-east-1`, whatever you do. Without them, nobody could create a role any more.

This list has a gap that you'll meet. A certificate for CloudFront must be created in `us-east-1`, and ACM isn't in the list. So the team with the website gets a denial that it doesn't understand. That's typical for SCPs: the rule is right, and the exception appears later.

Protect the audit trail:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "KeepTheAuditTrail",
      "Effect": "Deny",
      "Action": [
        "cloudtrail:StopLogging", "cloudtrail:DeleteTrail",
        "guardduty:DeleteDetector", "organizations:LeaveOrganization"
      ],
      "Resource": "*"
    },
    {
      "Sid": "NobodyWorksAsRoot",
      "Effect": "Deny",
      "Action": "*",
      "Resource": "*",
      "Condition": { "ArnLike": { "aws:PrincipalArn": "arn:aws:iam::*:root" } }
    }
  ]
}
```

### Roll it out like a deploy

A wrong SCP on the root of the tree stops the whole company in a second. So:

```hcl
resource "aws_organizations_policy" "regions" {
  name    = "only-our-regions"
  type    = "SERVICE_CONTROL_POLICY"
  content = file("${path.module}/region.json")
}

resource "aws_organizations_policy_attachment" "regions_sandbox" {
  policy_id = aws_organizations_policy.regions.id
  target_id = var.sandbox_ou_id # first here, production last
}
```

1. Search the audit logs of the last months: who used these actions, and in which Region?
2. Attach it to a sandbox account, then to test, then to production, with days between.
3. Publish the list of rules for all teams, with a reason for each. A denial that nobody can explain costs hours. The error message names the kind of policy: "with an explicit deny in a service control policy".

### Working with many accounts from a laptop

One login, and a named profile for each account:

```ini
[sso-session company]
sso_start_url = https://example.awsapps.com/start
sso_region = eu-west-1

[profile shop-test]
sso_session = company
sso_account_id = 123456789012
sso_role_name = Developer
region = eu-west-1
```

```bash
aws sso login --sso-session company
AWS_PROFILE=shop-test aws sts get-caller-identity
```

The second command shows which account you're in. Run it before anything that you can't take back. And don't make a production profile the default.

### A checklist for a new company

You don't need Control Tower on day one. For ten people, this is an afternoon's work:

1. A management account with nothing in it. MFA for root, and an email address that belongs to a group and not to a person.
2. Three more accounts: `production`, `test`, `log-archive`. Remove their root passwords centrally: IAM can do that for the whole organization now.
3. Identity Center with the company login. No IAM users.
4. An organization-wide CloudTrail into the log archive.
5. The two policies from above.
6. A budget alarm for each account.

The fourth system gets the fifth account. It's easy to start with several. It's painful to split one later, because databases, addresses and names must move.

## Pitfalls and interview traps

> [!TRAP]
> **"We separate test and production with tags and naming."** Limits, network mistakes and broad roles ignore names. The account is the wall.

> [!TRAP]
> **"The SCP gives the team access to S3."** It never gives anything. It only limits what IAM may give.

> [!TRAP]
> **Workloads in the management account.** SCPs don't apply there. An attacker who gets in can change the rules for all accounts.

> [!TRAP]
> **Multi-cloud as a word for "safe".** Ask what fails and how the second cloud takes over, with which data. Without a tested switch, it's two clouds that both must work.

> [!TRAP]
> **"Kubernetes makes us portable."** The containers move. The identity, the load balancers, the storage, the network rules, the monitoring and the data don't. They are most of the work.

## Interview questions

### Q1. Why do companies use many AWS accounts and not one?

Because an account is the strongest separation that AWS has. Permissions, limits, resources and the bill all stop at its border.

A mistake in the test account can't delete production, because its roles don't exist there. A load test can't use up the production limits, such as the number of parallel Lambda runs. An attacker who gets into one account doesn't have the others. And each line in the bill has an owner.

The cost is management: many logins, networks and rule sets. Organizations, Identity Center and infrastructure as code take most of that away.

I'd start even a small company with separate accounts for production, test and logs, because splitting later means moving databases and addresses. I wouldn't create one for each microservice, since then the connections between them become the main work.

### Q2. What is a service control policy, and how is it different from an IAM policy?

An IAM policy gives a permission to a user or role. A service control policy is attached to an account or a group of accounts in an organization, and sets the maximum. It gives nothing by itself.

An action needs a yes from both. If a developer is an administrator in their account but the SCP denies stopping the audit log, they can't stop it.

It applies to all users and roles in the member accounts, root included. It doesn't apply to the management account.

I use it for a few hard rules: allowed Regions, protection of logs, no leaving the organization. I don't use it for fine permissions, because it's hard to debug and one mistake hits many teams. I always try it on a sandbox account first.

### Q3. How do you give 200 engineers access to 60 accounts?

With one login. IAM Identity Center is connected to the company's identity provider. Groups there, such as "team-shop", are mapped to permission sets in certain accounts. People get temporary credentials for some hours, in the browser and on the command line. No IAM users, no long-lived keys.

When somebody changes teams, we change the group, and all accounts follow. When somebody leaves, one deactivation is enough.

In production, the daily role reads only. More rights are requested for a limited time, with a reason, and it's logged. Deployments don't use people's access at all: the pipeline has its own role.

I'd keep a break-glass role for the case that the identity provider is down. It's tested twice a year, and its use wakes up the security team.

### Q4. An administrator in an account gets AccessDenied for creating a bucket in Frankfurt. Why could that be?

`AdministratorAccess` is only one part of the decision. Something else says no.

The first suspect is an SCP on the account or above it, such as a rule that allows only certain Regions. The error message usually says it: "with an explicit deny in a service control policy". The person can't change it from inside the account, and shouldn't.

Other candidates are a permissions boundary on the role, a session policy, or a resource control policy.

I'd read the full message first, then look at the CloudTrail event, and then at the policies attached to the OU. If the rule is intended, the answer is to use an allowed Region or to ask for an exception with a reason. If it isn't documented anywhere, that's the thing to fix, since the next person will lose the same hour.

### Q5. What is wrong with this set-up?

```text
Account 1 (management)
  production cluster, databases, CI server
  4 people with AdministratorAccess, 2 share the root password
Account 2
  test and staging
Account 3
  a team's experiments, not in the organization
CloudTrail: on in each account, stored in the same account
```

Production runs in the management account. No SCP can protect it, and whoever breaks the shop also controls the organization and the bill. I'd move the workloads out into a new production account and leave this one empty.

The root password is shared, so nobody can say who used it. It should have MFA, stored safely, and no daily use. Four permanent administrators should become roles with limited time.

The logs lie in the account that they watch. An attacker deletes both. They belong in a separate log account.

Account 3 is outside of all rules. I'd invite it into the organization, into a sandbox OU.

I'd begin with root and the logs, because these take a day. Moving production is a project.

### Q6. How would you organise the network between 30 accounts?

I start with the question of who must talk to whom. Often it's less than people think, and services can talk over HTTPS with a login, or over PrivateLink for a single service. That needs no shared network.

If many accounts need private connections, I'd use a Transit Gateway in a network account as the hub. Each VPC connects to it once, and route tables decide which groups see each other. Production and test don't. It costs about 5 cents an hour for each connection and 2 cents a GB.

Another good pattern is a shared VPC: the network team owns the network and shares subnets with other accounts. Then there are fewer networks and fewer NAT gateways.

The thing to do on day one is the address plan. If every account uses `10.0.0.0/16`, none of them can ever be connected directly.

### Q7. You know AWS well. What do you have to learn anew in Google Cloud?

Most services are easy to map. Three things in the frame are different.

The project is lighter than an account. You have many of them, and permissions come down from folders and the organization. I have to look at the levels above to know who has access.

The network is global. One VPC covers all Regions, and a subnet belongs to a Region and not to a zone. So I plan networks differently, and an instance in Belgium can reach one in Tokyo inside the same VPC, if the firewall rules allow it.

A service account isn't quite a role. It's an identity that other identities may be allowed to use, and that permission is easy to overlook in a review.

Some tools have their own strengths, such as BigQuery for analytics and GKE for Kubernetes. I'd say honestly that I'd need some weeks before I design something critical there.

### Q8. What should an AWS engineer know before working in Azure?

Identity comes first. There's one Entra tenant for the company, and all subscriptions trust it. Users, groups and programs are there and not in each account.

Then resource groups. Each resource is in one, and they share a life: I can give rights on the group and delete it with everything inside. So production gets a delete lock.

Network security groups can deny as well as allow, and rules have a priority. That's closer to a network ACL in AWS than to a security group, though they do remember connections.

For programs, a managed identity plays the part of an instance role: no keys in the code.

For many rules at once, there's Azure Policy on management groups, which can also check and correct resources. I'd compare that with SCPs plus AWS Config.

### Q9. The board wants to be "multi-cloud" to avoid depending on one provider. What do you answer?

I ask what they're afraid of. It's usually one of three: a long outage, a price increase, or a rule from a regulator or customer.

For outages, a second Region with the same provider covers most cases for much less. Running the same system in two clouds means two of everything: skills, pipelines, monitoring, security. And the data must be in both, which is the hard part.

For prices, I'd rather know our exit cost and lower it in the right places: standard databases, containers, open file formats. Then we have something to negotiate with.

For a regulator, we may need a documented and tested exit plan. That isn't the same as running in two places.

So my proposal would be one main cloud, a written exit plan, and a second provider for backups of the most important data. I'd put the cost of the full version next to it, so the board can choose with numbers.

> [!SENIOR]
> Offer a cheap first step instead of a no: keep a copy of the critical data and the infrastructure code outside the provider, and once a year restore it somewhere else. That tests the fear for a few hundred dollars a month.

### Q10. When does a second cloud make sense?

When there's a concrete service that is worth it. An analytics team that works much better with BigQuery, or a customer who demands Azure. Or when we buy a company that runs elsewhere, and moving would cost more than it brings.

Then I'd draw a clear border. One system lives completely in one cloud. Between them, there are few and slow connections: files once an hour, events, an API. No request of a user should need both clouds, or their failures add up.

I'd check the traffic. Sending 2 TB a day out of AWS over the internet costs about $5,000 a month at list prices. Private links between clouds are cheaper for large volumes.

And the basics must be the same on both sides: one login, one place for logs, one way to deploy. Otherwise, the second cloud becomes the one where nobody looks.

### Q11. How do you move from one big account to many, with production running?

I wouldn't split everything at once. First I create the organization, the log account, the login and the rules, and put the old account in as one member. Nothing moves, and we're already safer.

From then on, everything new gets its own account. That stops the growth.

Then I move systems one by one, starting with those that are easy: test environments, stateless services, batch jobs. For each, the infrastructure code runs again in the new account, and DNS moves the traffic.

Databases come last. A snapshot can be shared with another account, if it's encrypted with our own KMS key and not with the default AWS key. But for a short interruption I need replication and a planned switch. Buckets need a copy and new names, unless the names are the same in our code by configuration.

Some things will stay for ever, and that's fine. I'd set the goal by risk: production data must be out of the account where people experiment.

### Q12. Your central cloud team is a bottleneck: teams wait weeks for an account or a permission. What do you change?

I'd measure first: what are the requests, and how long does each step take? Usually, most of them are the same five things.

Those become self-service. A new account is a pull request with a name, an owner and a cost centre. A pipeline creates it with network, logs, login and budget. The review checks the entries, not the design.

For permissions, I'd draw the ceiling once, with SCPs and permissions boundaries, and give teams freedom below it. Then they create their own roles without asking, and can't get past the rules.

The central team changes its work: from doing tickets to owning a product. Its number is the time from request to a usable account, and the goal is an hour.

There's a risk to say aloud: more freedom means more variety. So the good defaults must be the easiest way. If our module is more work than a hand-made one, people won't use it.

## Problem solving

### Problem 1: Draw the accounts

A clinic group has a booking app with production, staging and test. A data team analyses anonymous data. Twelve developers want to try things. An auditor wants proof that nobody can change the audit logs. There are two people for operations. Draw the accounts and rules, and say what you leave out.

#### Solution

| OU | Accounts | Special rules |
| --- | --- | --- |
| (root) | Management | Empty, two people |
| Security | Log archive | Nobody deletes, auditor reads |
| Workloads, production | Booking, data | People read, pipelines write |
| Workloads, test | Booking test and staging | No real patient data |
| Sandbox | One for all developers | No connection, budget of $300, cleaned monthly |

That's six accounts for two operators, which is manageable.

The auditor gets a read-only role in the log archive. Object Lock on the bucket, in compliance mode, makes deleting impossible for the chosen time, and the SCP forbids stopping the trail. Those two together are the proof.

The data account gets anonymous files from the booking account through a job that runs on the **booking** side. The data team has no way into the patient database.

Left out on purpose: a Transit Gateway, because no two accounts need a private network. One sandbox for each developer, because two people can't look after twelve. A second Region. Each has a condition for when to add it: more than about five systems, more than one incident in the sandbox, or a promise to run through a regional failure.

### Problem 2: The rule that stopped the website

On Monday, the Region policy from this page goes live in production. On Thursday, the website team reports: the new domain can't get a certificate. The same Terraform worked last month. A colleague suggests to remove the policy. What do you do?

#### Solution

Read the message. It names `acm:RequestCertificate` and "an explicit deny in a service control policy". CloudFront takes certificates only from `us-east-1`, and the policy denies that Region for ACM.

Removing the policy would open all Regions for all services, for one certificate. The narrow exception is better. A second statement can't help, because a deny can't be overruled by an allow. So change the deny itself: take ACM out of the general rule and give it its own:

```json
{
  "Sid": "CertificatesAlsoInVirginia",
  "Effect": "Deny",
  "Action": "acm:*",
  "Resource": "*",
  "Condition": {
    "StringNotEquals": {
      "aws:RequestedRegion": ["eu-west-1", "eu-central-1", "us-east-1"]
    }
  }
}
```

Add `"acm:*"` to `NotAction` in the first statement at the same time.

Then look for the next victim before it calls. The firewall for CloudFront (WAF) is also managed in `us-east-1`. Search CloudTrail for calls to that Region in the last 90 days, and you have the list.

And the process: the policy went to production without that search. Put the search into the checklist, and add the reason for each exception as a comment in the code, next to the JSON.

## Recap

- An account separates limits, permissions, mistakes and the bill. Names and tags don't.
- Group accounts by the rules they need. Keep the management account empty.
- An SCP is a ceiling. It gives nothing, and it doesn't apply to the management account.
- One login for people, temporary credentials, a tested emergency way in.
- Logs go to an account where nobody can delete them.
- A new account must take an hour, or people will avoid it.
- Google Cloud: light projects, a global network, permissions that flow down.
- Azure: one tenant for identity, resource groups that live and die together.
- Two clouds help only if each one alone can do the whole job.
- Know what leaving would cost, and lower it where it's cheap.
