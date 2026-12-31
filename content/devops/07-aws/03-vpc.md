---
title: VPC
summary: "Your private network in AWS: what makes a subnet public, who may talk to whom, the ways out that cost money and the one that doesn't, and how to find why two things can't connect."
level: core
tags: [aws, vpc, networking, security-groups, nat]
checked: 2026-12-27
---

## Overview

A container starts on Fargate, in a public subnet. The route table sends everything unknown to the internet gateway. The security group lets all traffic out. After some minutes the task stops:

```text
CannotPullContainerError: ... net/http: request canceled while
waiting for connection
```

Route, gateway, firewall: all correct. What's missing is one setting on the task, `assignPublicIp`. It has only a private address, `10.40.48.17`. The internet gateway passes packets for things that **own** a public address. It doesn't lend one. The packet is dropped, and the task waits for an answer that can't come.

A **VPC** (virtual private cloud) is your own network inside an AWS Region. You choose the address range, cut it into subnets, and decide what can reach what. Your databases have no public address in it, and other customers can't see it.

The basics of addresses, routes and stateful firewalls are in the topic Addresses, Subnets and Routing in this track. This page is about what AWS makes out of them.

In interviews you'll draw a network with three layers on a whiteboard. Then come the questions: what makes a subnet public, security group or NACL, why is the NAT bill so high, and why can't A connect to B.

## How it works under the hood

### The parts, from outside to inside

| Part | What it is | Where it lives |
| --- | --- | --- |
| VPC | One address range, such as `10.40.0.0/18` | Region |
| Subnet | A piece of that range | **One zone** |
| Route table | "For this range, go there" | Attached to subnets |
| Internet gateway | The door to the internet | VPC |
| Security group | Firewall around one network card | VPC |

Every server, task or database gets a virtual network card with a private address from its subnet. AWS calls this card an **ENI**, elastic network interface. When you ask "who is 10.40.0.21?", you search for its ENI.

A subnet lives in exactly one zone. So "we run in three zones" means three subnets for each layer.

### Public is only a route

There's no switch called "public" on a subnet. A subnet is **public** if its route table has a route to the internet gateway. It's **private** if it doesn't. That's all.

To reach the internet through that gateway, a thing needs three things together:

1. the route `0.0.0.0/0` to the internet gateway,
2. its own public address,
3. a security group that allows the traffic.

The opening had 1 and 3. A Lambda function in your VPC has the same problem and can't be repaired this way, because it never gets a public address. It needs a private subnet with NAT.

### The standard drawing

```mermaid
flowchart TD
  I["Internet"] --> L["Public: load balancer"]
  L --> A["App: containers"]
  A --> D["Data layer"]
  A -->|internet| N["NAT"]
  A -->|S3| E["Endpoint"]
```

Three layers, each in every zone:

- **Public** holds only what must be reached from outside: the load balancer.
- **App** has no way in from the internet. It can go out through NAT, to call a payment partner for example.
- **Data** has no route out at all. A database never needs to call anybody.

This is the route table of each layer. The first line is always there and can't be removed:

```text
public   10.40.0.0/18 -> local   0.0.0.0/0 -> internet gateway
app      10.40.0.0/18 -> local   0.0.0.0/0 -> NAT     S3 -> endpoint
data     10.40.0.0/18 -> local
```

`local` means that every subnet can reach every other one, public or not. **Routes don't separate your layers. Security groups do.**

### Security groups: name the caller, not the address

A **security group** is a firewall around an ENI. It's stateful: answers pass by themselves. It has only allow rules, and what isn't allowed is dropped.

Its best feature is that a rule can name **another group** as the source:

```text
lb    allows 443   from everywhere
api   allows 8080  from group lb
db    allows 5432  from group api
```

No address appears. When autoscaling adds ten containers, they carry the group `api` and can use the database at once. When they disappear, nothing must be cleaned.

There's a second firewall at the border of each subnet, the **network ACL** (NACL):

| | Security group | NACL |
| --- | --- | --- |
| Around | One network card | A whole subnet |
| Remembers connections | Yes | **No** |
| Rules | Allow only | Allow and deny, by number |
| Default | Nothing in, all out | Open (one you create: closed) |
| Use it for | All normal rules | A broad block, rarely |

Leave NACLs open unless you have a clear reason, such as blocking one hostile range. A half-correct NACL gives you errors that look random, because it also needs a rule for the answers on high ports.

### Four ways out of a private subnet

| Way | For | Price in Virginia, Dec 2026 |
| --- | --- | --- |
| NAT gateway | Anything on the internet | $0.045 an hour and $0.045 per GB |
| Gateway endpoint | S3 and DynamoDB only | Free |
| Interface endpoint | One AWS or partner service | From $0.01 an hour per zone, $0.01 per GB |
| Egress-only gateway | IPv6 | No hourly price |

A **gateway endpoint** is a line in the route table: "S3 is over there". Traffic to S3 in the same Region then avoids the NAT. It's free and takes five minutes, so it should be in every VPC on the first day.

An **interface endpoint** (AWS PrivateLink) is an ENI in your subnet that stands for a service, for example Secrets Manager. With private DNS switched on, the normal name of the service resolves to this private address. Your code doesn't change.

A classic NAT gateway lives in one zone, in a public subnet, so you need one per zone. Since November 2025 there's a **regional NAT gateway**: one object and one route target for all zones, and it needs no public subnet. The price per zone is the same. When you start using a new zone, it can take up to an hour to arrive there, and until then traffic crosses zones.

### Connecting networks

| Tool | Connects | Remember |
| --- | --- | --- |
| Peering | Two VPCs, directly | Not transitive |
| Transit Gateway | Many VPCs and offices | Price per attachment and per GB |
| PrivateLink | One service, one direction | Overlapping ranges are fine |
| Site-to-Site VPN | An office, over the internet | Quick to start |
| Direct Connect | An office, over a private line | Weeks to months |

**Not transitive** means: A is connected to B, and B to C, but A can't reach C through B. With ten VPCs you'd need 45 connections, and that's when a Transit Gateway, a central router, starts to pay.

Often nobody needs two whole networks connected. They need one API. Then PrivateLink is smaller and safer.

> [!NOTE]
> **Coming from mobile or backend:** your API on one rented server had a public address, and a local firewall protected the database port. In a VPC the database has no address that the internet knows. A mistake in one firewall rule then isn't enough to expose it.

## In practice

### The network in Terraform

One map drives all the subnets. `cidrsubnet` cuts the ranges, so nobody types them:

```hcl
locals {
  zones = { a = 0, b = 1, c = 2 }
}

resource "aws_vpc" "main" {
  cidr_block           = "10.40.0.0/18"
  enable_dns_support   = true
  enable_dns_hostnames = true
}

resource "aws_subnet" "app" {
  for_each          = local.zones
  vpc_id            = aws_vpc.main.id
  availability_zone = "eu-west-1${each.key}"
  cidr_block        = cidrsubnet("10.40.0.0/18", 2, each.value)
}

resource "aws_subnet" "public" {
  for_each          = local.zones
  vpc_id            = aws_vpc.main.id
  availability_zone = "eu-west-1${each.key}"
  cidr_block        = cidrsubnet("10.40.48.0/22", 2, each.value)
}
```

The app layer gets a `/20` in each zone, because each container takes an address. The public layer gets `/24`. Load balancers need little.

The way out, with the regional NAT and the free path to S3:

```hcl
resource "aws_nat_gateway" "main" {
  vpc_id            = aws_vpc.main.id
  availability_mode = "regional"
  depends_on        = [aws_internet_gateway.main]
}

resource "aws_vpc_endpoint" "s3" {
  vpc_id          = aws_vpc.main.id
  service_name    = "com.amazonaws.eu-west-1.s3"
  route_table_ids = [aws_route_table.app.id]
}
```

And the rule that lets only the API reach the database:

```hcl
resource "aws_vpc_security_group_ingress_rule" "db_from_api" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.api.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
```

### Which of my subnets are public?

Names lie. A subnet called `private-b` with a route to the internet gateway is public. This script reads the routes:

```python
import sys
import boto3

ec2 = boto3.client("ec2")
vpc = [{"Name": "vpc-id", "Values": [sys.argv[1]]}]
tables = ec2.describe_route_tables(Filters=vpc)["RouteTables"]
main = next(t for t in tables
            if any(a.get("Main") for a in t["Associations"]))
used = {a["SubnetId"]: t for t in tables for a in t["Associations"]
        if "SubnetId" in a}

for s in ec2.describe_subnets(Filters=vpc)["Subnets"]:
    table = used.get(s["SubnetId"], main)
    way = next((r.get("GatewayId") or r.get("NatGatewayId")
                or "other" for r in table["Routes"]
                if r.get("DestinationCidrBlock") == "0.0.0.0/0"), "none")
    print(s["CidrBlock"], s["AvailabilityZone"], way[:5])
```

```text
10.40.52.0/24 eu-west-1a none
10.40.48.0/24 eu-west-1a igw-0
10.40.0.0/20 eu-west-1a nat-0
...
```

`other` stands for a third way out, such as a Transit Gateway.

Look at the line with `main`. A subnet without its own route table silently uses the **main** table of the VPC. If somebody once added an internet route there, every forgotten subnet is public. Keep the main table empty.

### Why can't A connect to B?

Collect the facts from the client first: refused, or timeout? Refused means the network is fine and nobody listens. A timeout means that packets disappear. Then go through this list. The first two lines explain most cases:

| Check | Typical mistake |
| --- | --- |
| Security group of the **target** | Names the wrong group or port |
| Address the client uses | Public name instead of private |
| Route **both** ways | Peering has a route on one side only |
| Public address, NAT or endpoint | The opening of this page |
| NACL | Answers on high ports blocked |
| Security group of an endpoint | Port 443 from the apps is missing |

**Reachability Analyzer** checks the configuration between two ENIs and names the part that blocks. It sends no packet, so it also works at night without tools on the server.

**VPC Flow Logs** show what really happened. Each line is one direction of one conversation. In the default format it looks like this, cut to the important fields:

```text
srcaddr      dstaddr       srcport dstport protocol action
10.40.0.21   10.40.52.10   49152   5432    6        ACCEPT
10.40.52.10  10.40.0.21    5432    49152   6        REJECT
```

The question was accepted and the answer rejected. A security group remembers and would let the answer pass. So this is a NACL. Only one line with `REJECT` would point to either of the two, usually the security group.

Flow logs arrive some minutes late, and they leave out a few things, such as queries to Amazon's own DNS server and calls to the metadata address.

> [!SENIOR]
> Flow logs of everything are expensive in a busy network. A good compromise: rejected traffic always, all traffic for the data subnets, and the rest switched on during an investigation. Store them in S3 rather than CloudWatch if you mostly keep them for later. Say who reads them, otherwise they're only a cost.

## Pitfalls and interview traps

> [!TRAP]
> **"The subnet is private, so the service is safe."** Every subnet reaches every other through the `local` route. A hacked web container can try the database port. Only the security group stops it.

> [!TRAP]
> **One NAT gateway for three zones, to save 66 dollars a month.** If its zone fails, the servers in the other two lose the way out. Traffic from other zones also pays for crossing. That's fine for a test environment. In production it's a hidden single point of failure.

> [!TRAP]
> **Opening the database to `10.0.0.0/8` "because it's internal".** Internal contains every laptop on the VPN and every other team. Name the group that needs it.

> [!TRAP]
> **Subnets that are too small.** Each container and each function network card takes an address. When a subnet is full, new tasks don't start, in the middle of a peak. You can't enlarge a subnet. You can add a second range to the VPC and new subnets.

> [!TRAP]
> **SSH open to the world for maintenance.** Session Manager gives you a shell through the AWS API: no open port, no key files, and a record of who opened a session. Turn on session logging if you also want what was typed.

## Interview questions

### Q1. What makes a subnet public?

Its route table. If it has a route to an internet gateway, the subnet is public. Without that route it's private, whatever its name says.

But a public subnet alone doesn't put a server on the internet. The server also needs a public address, and its security group must allow the traffic. If one of the three is missing, there's no connection.

That explains a common error: a container in a public subnet without a public address can't pull its image. The route is there, but the gateway only translates for things that own a public address.

In my designs only load balancers are in public subnets. Everything else is private and goes out through NAT or endpoints.

### Q2. Security group or network ACL: what is the difference?

A security group surrounds one network card, is stateful and has only allow rules. An ACL stands at the border of a subnet, is stateless, and has allow and deny rules that are read by number, lowest first.

Stateful means that answers pass automatically. With an ACL I must allow them myself, on the high ports of the client.

I do all normal control in security groups. A rule can name another group as the source, so it says "the API may use the database" and stays true when servers come and go. Addresses in rules get old.

ACLs I leave at the default, which is open. I'd use one to block a hostile range quickly, or as a coarse second wall around data subnets if a rule in the company asks for it.

### Q3. How does a server in a private subnet download updates?

Through a NAT gateway. The route table of the private subnet sends `0.0.0.0/0` to it, it replaces the private address with its public one and remembers the connection for the answer. Nobody outside can start a connection to the server.

For AWS services I try to avoid NAT. S3 and DynamoDB have gateway endpoints, which are free. Others have interface endpoints with an hourly price, which can be worth it for much traffic or for security.

And I'd question the update itself. If servers are replaced from a new image instead of patched in place, they don't need to download much from the internet. Then I can limit the way out to a few destinations, which also makes it harder for an attacker to send data away.

### Q4. A task on Fargate can't pull its image from ECR. What do you check?

I look at the stopped reason first. `AccessDenied` means the execution role. A timeout means the network, even if the text begins with "unable to pull registry auth". Then the subnet decides.

In a public subnet, the task needs `assignPublicIp` enabled. In a private one, it needs a route to a NAT gateway, or endpoints.

If the network has no NAT, three endpoints are needed: `ecr.api` and `ecr.dkr` as interface endpoints, and the S3 gateway endpoint, because the image layers are stored in S3. That third one is what people forget. With the usual log driver, CloudWatch Logs needs one too. The interface endpoints have their own security group, and it must allow port 443 from the tasks.

Then I'd check that the image exists for that architecture, although that gives a different error.

### Q5. What is wrong with these rules?

```text
sg-db   inbound   5432   0.0.0.0/0          "temporary, for migration"
sg-api  inbound   8080   10.40.0.0/18
sg-api  inbound   22     0.0.0.0/0
sg-lb   inbound   443    0.0.0.0/0
```

The database accepts connections from any address. If it sits in a private subnet, the internet still can't reach it, so today only the network layout protects it. But every machine inside can, and one day somebody makes the instance public. The word temporary is the real finding. It should name the group of the API.

The API accepts port 8080 from the whole VPC. Then callers can go round the load balancer, together with its TLS and its logs. I'd name the group of the load balancer.

SSH is open to the world. I'd remove it and use Session Manager.

The load balancer rule is right: 443 from everywhere is its job.

I'd also add a policy check, so that `0.0.0.0/0` on any port other than 443 stops the pipeline.

### Q6. The NAT gateway is the third largest line on your bill. What do you do?

NAT charges per hour and per gigabyte, so I first want to know which traffic it is. Flow logs of the VPC, grouped by destination, answer that.

Very often it's traffic to AWS itself: S3, container images, logs. For S3 and DynamoDB I add the free gateway endpoints, and that part disappears the same day. For images from ECR, the layers come from S3, so they are covered as well. For logs and other services I compare an interface endpoint, with its price per hour and zone, with what NAT costs for that traffic.

If it's traffic to the internet, I look at the application: missing compression, a service that polls every second, the same file downloaded by each container at start.

I'd also check if servers use a NAT in another zone, because then we pay twice.

### Q7. VPC peering, Transit Gateway or PrivateLink?

It depends on what must talk to what.

Peering connects two VPCs directly. It has no hourly price and it's simple, but it isn't transitive, and each side has to maintain routes. For two or three networks it's fine.

Transit Gateway is a central router. With many VPCs, or an office connection that everybody uses, it keeps the number of connections small, and I can separate test from production in its route tables. I pay for each attachment and each gigabyte.

PrivateLink exposes one service, not a network. The consumer gets a local address for it, in one direction, and overlapping ranges don't matter. For a partner, or for one shared API, it's my first choice, because it opens the least.

I'd ask "networks or a service?" before drawing anything. Most requests to connect networks are about one API.

### Q8. A has a route to B and the security groups are open, but the connection times out. What could be left?

The way back. A connection needs both directions, so I check the route table of B's subnet for A's range. With peering and Transit Gateway this is the most common mistake, since each side configures its own.

Then the network ACLs of both subnets, for the port and for the answers on high ports.

Then the address. Does A use the private address of B? If DNS returns the public one, the traffic leaves the VPC and arrives from the NAT gateway's address, and the rule that names A's group doesn't match any more.

Then B itself: a local firewall, or Docker using the same address range as the peer network, so the answers never leave the machine.

I'd use Reachability Analyzer for the AWS part, and flow logs to see whether the request arrives and the answer leaves. That splits the problem in half.

### Q9. How do you size a VPC and its subnets for a Kubernetes cluster?

I start from addresses per pod, because on EKS every pod normally gets a real VPC address. 200 nodes with 30 pods are 6,000 addresses, plus spare ones for rolling updates, and the network plugin keeps some ready on each node.

So a `/24` per zone, with 251 usable addresses, is far too small. I'd give the pods a `/19` or `/18` per zone if the company's address plan allows it. If private addresses are scarce, I'd put pods in a second range such as `100.64.0.0/10` that isn't routed to the office, or plan for IPv6.

The other subnets stay small: `/24` for load balancers and data.

And I take the range from the company's list, so that it doesn't collide with another VPC. Changing the size later means new subnets and moving the nodes, which is possible, but nobody enjoys it.

### Q10. How do you reach a private database from a laptop, safely?

Not by giving it a public address. My usual way is Session Manager with port forwarding: a small instance or container inside the VPC, no open ports, and `aws ssm start-session` connects local port 5432 with the database. IAM controls the access, and CloudTrail records who opened a session. It doesn't record the queries, so those I log in the database.

A company VPN is the other way, good if many people need several internal systems. The database's security group then allows the group of the VPN, not a whole range.

For production I'd ask why it's needed. Reading for support can go to a replica with a read-only user, or to a small internal tool. Changes should go through a migration. If someone needs direct write access in an incident, they get it for an hour with a named user, so that we can see afterwards who did what.

### Q11. Your security team wants no internet access at all for the production network. What breaks, and how do you plan it?

First I'd find out what goes out today, with flow logs and DNS query logs over two weeks. Without this list, the change is a series of outages.

Then I sort it. AWS services move to endpoints: S3 and DynamoDB for free, the rest as interface endpoints. With ten services in three zones, that's a real monthly cost, so I'd share them between VPCs. Container images and packages come from our own registry or a cache. Partners, such as payment or e-mail, really are on the internet. For these a firewall or proxy allows named destinations only.

Things that people forget: certificate checks, time servers, licence servers, the monitoring vendor, feature flags.

I'd first run it in "log only" mode, then block in staging, then production. At the end, VPC Block Public Access can enforce it for a whole Region: it blocks the internet gateways, with exclusions for named subnets.

And I'd ask what the goal is. If it's stopping stolen data from leaving, a list of allowed destinations gives most of the benefit with a part of the work.

### Q12. How do you separate production from the rest: VPCs or accounts?

Accounts. A second VPC in the same account separates packets, but not people. Whoever has wide rights in the account can change both. Limits and quotas are shared too, so a load test can use up what production needs.

A separate account has its own permissions, its own quotas and its own line on the bill. A mistake with an administrator role in the test account can't delete a production database.

Inside production I'd use one VPC for services that belong together, and separate them with security groups. Many small VPCs create a network puzzle, and each needs its own way out.

What connects the accounts is small and deliberate: a pipeline role, a log bucket, perhaps a shared network account that owns the VPN and the Transit Gateway. Test never gets a route to production.

> [!SENIOR]
> A company with a central network team can share subnets from one account into others. Teams then deploy into a network that they can't change, and there are fewer NAT gateways and endpoints to pay for. The price is that one team becomes a queue for everybody. Name both sides.

## Problem solving

### Problem 1: Cut the NAT bill

A service runs in three zones with a NAT gateway in each. In a month, 9,000 GB pass through them: 6,500 GB to S3 in the same Region, 1,500 GB to CloudWatch Logs, 1,000 GB to a partner on the internet. What does it cost, and what would you change? Use the prices from the table above and 730 hours, and leave out the normal charge for data to the internet.

#### Solution

```text
NAT hours     3 x 730 x 0.045                 98.55
NAT data      9,000 x 0.045                  405.00
today                                        503.55 dollars

S3 through a gateway endpoint                  0.00
NAT data      2,500 x 0.045                  112.50
with the first change                        211.05 dollars
```

The first change is free, needs one resource and saves 292 dollars a month.

Now the logs. An interface endpoint in three zones costs 3 x 730 x 0.01 = 21.90, plus 1,500 x 0.01 = 15.00. Together 36.90. Through NAT, the same data costs 67.50. So it saves about 31 dollars a month: worth doing, though not urgent.

A better question for the logs: does anybody need 1,500 GB of them? Taking them in costs far more than sending them, about 750 dollars at 50 cents per gigabyte. The network was only the visible part.

### Problem 2: Read the three route tables

A colleague says: "The report job in subnet C can't reach the internet, and the reviewer says that the database subnet B is public." Is that right?

```text
rtb-1 (main)   10.60.0.0/16 local    0.0.0.0/0 igw-7
rtb-2          10.60.0.0/16 local    0.0.0.0/0 nat-3
rtb-3          10.60.0.0/16 local    pl-6da54004 vpce-9

subnet A   rtb-2
subnet B   (no association)
subnet C   rtb-3
```

#### Solution

Both are right.

**Subnet B** has no association, so it uses the main table. That one has a route to the internet gateway, so B is public. Whether the database can be reached depends now only on its public address setting and its security group. Give B its own table without a default route, and remove the internet route from the main table.

**Subnet C** has only the local route and `pl-6da54004`, a **prefix list**: a named set of address ranges, here those of S3. So the job can read and write S3 through the endpoint, and nothing else. If it needs a partner on the internet, attach `rtb-2`, or better, make a table with both the NAT and the endpoint. If it only needs S3, then C is correct as it is, and the job's design should be asked about first.

## Recap

- A subnet is public if its route table leads to an internet gateway. The name proves nothing.
- For internet access: route, public address, security group. All three.
- `local` connects all subnets. Security groups separate the layers.
- Let rules name groups, not addresses. Leave NACLs open unless you need a broad block.
- The S3 gateway endpoint is free. Put it into every VPC.
- NAT costs per hour and per gigabyte. Look at the destinations before you optimise.
- Private containers pull from ECR through two interface endpoints and the S3 one.
- Peering isn't transitive. PrivateLink shares a service, not a network.
- A subnet without a table uses the main one. Keep that one empty.
- Request accepted and answer rejected in the flow log: it's a NACL.
