---
title: Firewalls, Segmentation and Remote Access
summary: "How a rule set is really read, why a new block can leave the attacker connected, how to cut a flat network into pieces, what servers may send out, and when a VPN should give way to zero trust access."
level: core
tags: [firewall, segmentation, nftables, vpn, zero-trust, egress]
checked: 2026-12-30
---

## Overview

A partner calls: one of their servers has been taken over. It has a file transfer connection into your network. You block its address on the firewall within two minutes, and the ticket says "contained". Then somebody looks at the counters:

```text
ct state established,related   counter packets 33 bytes 1784 accept
ip saddr 198.51.100.77         counter packets 0  bytes 0    drop
ip saddr 198.51.100.77 ... 22  counter packets 1  bytes 60   accept
```

The block has matched nothing. Meanwhile, the connection answers once a second, as before. The first line accepts every packet of a connection that already exists, so the packets never reach the second line. The block only stops the **next** connection.

A **firewall** is a list of rules that decides which connections may cross a border. **Segmentation** means having more than one border, so that one broken machine doesn't open the whole company. **Remote access** is the door you build through these borders for your own people.

The work is hard for human reasons: rules pile up for ten years, and nobody dares to remove one.

Interviewers put a rule set in front of you and ask what gets through. Then they ask how you'd split a flat network without stopping the business, and whether you'd still buy a VPN.

## How it works under the hood

### A rule set is a program

Most firewalls read a list from top to bottom, and the first rule that matches decides. At the end stands the **default**: what happens to everything else. It should be "drop". (AWS security groups differ: they have only allow rules, and order doesn't matter.)

Every rule answers the same questions: from where, to where, which port, allow or not. A good one has three more: who owns it, why it exists, and when it was last needed.

This is a small company with four zones, written for Linux `nftables`. Read it slowly once. The first half deals with connections in general:

```text
table inet fw {
  set blocked { type ipv4_addr; flags timeout; }

  chain forward {
    type filter hook forward priority filter; policy drop;

    ip saddr @blocked counter drop comment "block list, in"
    ip daddr @blocked counter drop comment "block list, out"
    ct state invalid drop
    ct state established,related accept
    ...
```

`policy drop` is the default. `inet` covers IPv4 and IPv6 together. The block list stands **above** the line for existing connections, so it repairs the problem from the opening.

The second half says who may start a connection. Each `iifname` is the network card where the packet came in:

```text
    iifname "wan0"    ip daddr 10.30.3.10 tcp dport 443 counter accept
    iifname "dmz0"    ip saddr 10.30.3.10 ip daddr 10.30.2.20 \
                      tcp dport 5432 counter accept
    iifname "office0" ip daddr 10.30.3.10 tcp dport 443 counter accept
    iifname "office0" oifname "wan0" tcp dport 443 counter accept
    iifname "data0"   ip daddr 198.51.100.80 tcp dport 443 counter accept

    limit rate 10/second log prefix "fw-drop "
    counter comment "everything else"
  }
}
```

In words: the internet reaches the web server on 443. The web server reaches the database. The office reaches the web server and the web. The database server may call one backup service. Nothing else happens. (The address translation for the way out is a separate table.)

### Stateful: what the table of connections changes

A **stateful** firewall remembers connections, so answers pass without a rule of their own. The topic on addresses, subnets and routing in the DevOps track shows that table. For a defender, it has a side that few people think of: **a decision, once made, stays**.

An idle TCP connection stays in the Linux table for five days by default. During this time, no new rule touches it, if "established" comes first.

So a block has two parts: stop new connections, and end the existing ones. Cloud firewalls keep state as well, and their documentation says what happens to tracked connections when you remove a rule. Read it before the incident.

### Zones: who may start a conversation with whom

A **flat network** is one where every machine can reach every other. One hacked laptop can then talk to the printer, the payroll database and the backup server.

A **segment** or **zone** is a group of machines with the same purpose and the same risk. Between zones stands a firewall.

```mermaid
flowchart TD
  I["Internet"] -->|443| W["Public zone: web server"]
  O["Office: laptops"] -->|443| W
  W -->|5432| D["Data zone: databases"]
  A["Admin zone"] -->|22, with MFA| D
  D -->|443, one address| B["Backup service"]
```

The arrows show who **starts** a connection. The picture adds an admin zone, which the rules above don't have yet. There is no arrow from the office to the data zone, so a hacked laptop has to find another way first. That costs the attacker time and makes noise.

The public zone has an old name, **DMZ**. It holds what the internet may touch. It has no way back into the office: if the web server falls, the attacker is in a small room.

| Way to cut | How fine | Price |
| --- | --- | --- |
| VLANs and a firewall | Groups of machines | New addresses, work on every switch |
| Cloud security groups | Every server or service | Easy, if defined as code |
| Host firewall or agent | Every machine, every program | An agent on each machine |

The last two are often called **micro-segmentation**. A **VLAN** splits one switch into several networks. Alone it's no wall: the router connects them again, unless a rule between them says no.

> [!NOTE]
> **Coming from mobile or backend:** this is dependency direction, as in a clean architecture. The data layer never calls the screen. If a new import points the wrong way, a reviewer stops it. Firewall rules deserve the same review, and they can live in the same Git repository.

### What goes out matters as much

Many companies filter carefully what comes in and let everything out. But an attacker who gets code to run on a server nearly always needs a way out: to fetch tools, to receive orders and to send data away.

**Egress control** means that servers may only call what they need. For most servers that's a short list: a package mirror, a payment provider, a log service. Everything else is dropped and logged, and the log is one of the best alarms you can own. A database server that suddenly wants to reach an unknown address deserves a look the same day.

Laptops are different: people need the whole web. There the filter is the DNS resolver, the web proxy or an agent, and the goal is to know and to block categories, not to list every site.

The weak point is addresses. Large services change theirs all the time, so "allow this name" needs a proxy that reads names. The guidance of CISA and its partners on **living off the land** (attackers who use only the tools already on a machine) asks for this limit on servers, and also for one approved remote access tool plus one spare, with the rest denied.

### The web application firewall

A **WAF** reads HTTP requests and blocks those that look like an attack. It sits in front of a website, often at the CDN. A network firewall sees "443 is allowed", the WAF sees the path and the body.

It buys time: when a hole in a library becomes public on Friday, a WAF rule can cover you until the update is out. It can't know that customer 7 must not read order 8, and it blocks real customers if you switch it on without a test phase.

It also has to be the only way in. If your origin server answers strangers directly, the WAF is optional for them.

### VPN, and what zero trust access changes

A **VPN** makes a laptop part of the company network, through an encrypted tunnel. The idea: inside is trusted, outside isn't.

Two things went wrong with it. The VPN box itself faces the internet and became a favourite target. And after the login, a stolen account often reaches far too much. Government advisories on the ransomware group Akira name VPN logins without MFA as its usual door.

**Zero trust access** (often ZTNA) turns it around. The user never joins the network. Each request for one application goes to a broker, which asks: who is it, is the device healthy, may this person use this app now? In many products, a small connector beside the application calls out to the broker, so the company needs no open door. Cloudflare Access, Zscaler Private Access and Microsoft Entra Private Access are examples.

| | VPN | Zero trust access |
| --- | --- | --- |
| You get | A place in a network | One application |
| Checked | Mostly at login | At each session, often again |
| Stolen account reaches | What the network allows | What that person may use |
| Weak point | The exposed box | Identity system, broker |
| Hard part | Rules nobody maintains | Old apps that aren't web apps |

In June 2024, CISA, the FBI and partners in New Zealand and Canada advised moving from broad VPN access to this model. It's advice, not a ban. A VPN with phishing-resistant login, quick updates and narrow rules is far better than a half-finished zero trust project.

## In practice

### Block somebody who is already inside

With the block list on top, containment is one command, and it ends by itself after a day:

```bash
nft add element inet fw blocked '{ 198.51.100.77 timeout 24h }'
```

In a test, one line a second went through a connection from this address. It died with the next packet:

```text
15:35:47 answer
15:35:48 answer
15:35:51 timed out

ip saddr @blocked counter packets 10 bytes 550 drop comment "block list, in"
```

If you can't change the order in a hurry, add the block and then remove the connection from the table. Use `-s` for connections that the address opened, and `-d` for those that your machines opened to it. The next packet then counts as new and meets your rule:

```text
$ conntrack -D -s 198.51.100.77
tcp 6 431999 ESTABLISHED src=198.51.100.77 dst=10.30.3.10 sport=37510 dport=22
...
conntrack v1.4.9 (conntrack-tools): 1 flow entries have been deleted.
```

`431999` is the number of seconds that this entry had left: five days. On a commercial firewall, the same step is called "clear sessions". Write the exact command into your playbook now.

> [!WARNING]
> A block warns the attacker. If they have other ways in, they'll switch. In a serious case, agree with the incident lead whether you cut one path now or all of them at the same moment.

### Test the walls, not the document

A diagram says what somebody meant. A test says what's true. Write the expectations as a file. (From the internet, test your public address instead of the inside one.)

```text
internet 10.30.3.10    443  open
internet 10.30.3.10    22   closed
web      10.30.2.20    5432 open
web      198.51.100.80 443  closed
office   10.30.2.20    5432 closed
db       198.51.100.80 443  open
```

Then run this script from a small machine in each zone, every night, with the name of the zone as its argument:

```bash
while read -r from host port expect; do
  [ "$from" = "$1" ] || continue
  if nc -z -w 2 "$host" "$port" </dev/null; then got=open; else got=closed; fi
  [ "$got" = "$expect" ] && r=ok || r=WRONG
  echo "$r  $from -> $host:$port expected $expect, got $got"
done < reach.txt
```

```text
ok  web -> 10.30.2.20:5432 expected open, got open
ok  web -> 198.51.100.80:443 expected closed, got closed
```

One caution: "closed" also appears when nothing listens on that port. For the lines that matter, make sure a service is running there, or read the drop counter of the firewall.

### Clean an old rule set

Nobody can review 1,400 rules in a meeting. Let the counters do the first pass.

1. Export all rules with their hit counters, and wait long enough to include a month end and a yearly job.
2. Sort into three groups: never hit, `any` in source, destination or port, and the rest.
3. For each never-hit rule, look for an owner. No owner: disable it, don't delete it, and note the date.
4. For each `any` rule, take the real traffic from the logs and write narrow rules above it. When its counter stops, remove it.
5. From now on, every rule gets an owner, a reason and an end date.

A rule can also be **shadowed**: an earlier, wider rule already decides, so this one never matters. A shadowed "deny" is the dangerous kind, because somebody believes in it.

> [!SENIOR]
> The firewall is itself a computer with holes, and it faces the internet. In 2025 and 2026, attackers broke into VPN gateways and firewalls of several large vendors. Keep a list of these boxes with their end-of-support dates, never show the admin page to the internet, and send their logs away from the box. After an exploited hole, the update is only the first step: end all sessions, change the secrets that the box knew, and look for signs of a visit.

## Pitfalls and interview traps

> [!TRAP]
> **"The rule is in place, so the attacker is out."** A stateful firewall usually lets known connections continue. Put emergency blocks above the "established" rule, or clear the sessions, and then look at the counter.

> [!TRAP]
> **A temporary "any to any".** It's added at night to find out whether the firewall is the problem. The problem gets solved, the rule stays. Give such a rule an automatic end, and an alert when it still exists the next morning.

> [!TRAP]
> **Protecting IPv4 only.** The rule set is perfect, and the server also has an IPv6 address with no rules at all. Check both families, from outside.

> [!TRAP]
> **"We have VLANs, so we're segmented."** A VLAN with a router that forwards everything is a flat network with nice names. Ask to see the rules between the VLANs, and test one connection that shouldn't work.

> [!TRAP]
> **Segments that share one administrator.** Six zones, and the same admin account and the same backup server work in all of them. The attacker takes that account and walks through every wall. Management needs a zone and accounts of its own.

> [!TRAP]
> **"Zero trust is a product."** You can buy a broker. The work is knowing your users, devices and applications well enough to write the rules. Without that, the broker says yes to everybody.

## Interview questions

### Q1. What is the difference between a stateful and a stateless firewall, and why does it matter in an incident?

A stateful firewall keeps a table of connections. I allow the first packet, and everything that belongs to this connection passes, in both directions. A stateless one judges each packet alone, so I need a rule for the way back too.

In an incident, the table can work against me. If I add a block for an address that already has a connection, most rule sets accept the existing connection first and never reach my block. The session goes on, and on Linux an idle entry can live for five days.

So I either put a block list above the rule for established connections, or I clear the sessions of that address after adding the rule. Then I check that the drop counter rises. A block with a counter of zero has done nothing yet.

### Q2. How do you review a firewall rule set that you've never seen?

I start with the end: is the default "drop"? Then I read from top to bottom, because order decides.

I look for four things. Rules with "any" in the source, destination or port. Anything from the internet to an inside zone or to an admin page. Rules without an owner or a reason. And rules that never match, because a wider one above them already decides.

Then I check what isn't in the list: outgoing traffic from servers, and IPv6. Many rule sets are strict on the way in and open on the way out.

I'd rather have the hit counters and a sample of real traffic than the documentation. And I test a few connections from inside each zone, since the file on paper may not be the one that runs. I don't delete on the first day. I disable, wait and then remove.

### Q3. What is network segmentation, and what does it give you?

It means cutting the network into zones and allowing only the connections between them that the business needs. Typical zones are public servers, office laptops, internal applications, databases, administration, and things that can't be updated, such as machines in a factory.

The benefit is less damage from one break-in, a smaller "blast radius". An attacker who takes a laptop in a flat network can try every server. With segments, they find a few open ports, and the attempts at the closed ones show up in a log that is normally quiet. In an incident I can cut one zone and keep the others running.

It isn't free. Applications must be understood before they can be separated, and wrong rules stop the business. So I begin with the pieces that hurt most: backups, the identity system and the databases, and not with a perfect plan for everything.

### Q4. What is wrong with this rule set?

```text
chain forward {
  type filter hook forward priority filter; policy accept;
  ct state established,related accept
  ip saddr 10.30.0.0/16 accept
  ip saddr 10.30.1.0/24 ip daddr 10.30.2.0/24 drop
  iifname "wan0" ip daddr 10.30.2.20 tcp dport 22 accept
}
```

The default is `accept`. Everything that isn't mentioned gets through, so the last line, which seems to open SSH, changes nothing: it was open already, as was every other port.

The third rule should stop the office, `10.30.1.0/24`, from reaching the data zone. It never matches, because the rule above accepts all of `10.30.0.0/16` first. It's shadowed, and somebody probably believes that this wall exists.

SSH to a server in the data zone from the whole internet is wrong in itself. If somebody needs it, it goes through a VPN or an access broker with MFA.

And there's no logging, so nobody would see an attempt. I'd set the default to `drop`, list the few needed connections, remove the wide rule and log what's left.

### Q5. Why should servers not be allowed to call any address on the internet?

Because an attacker needs that connection more than my server does. After getting in, they usually download tools, contact their own server for orders and copy data out. If the server can only reach three known services, each of these steps fails or becomes much harder.

It's also a very good alarm. A payment server has a small and stable set of destinations. When it tries something new, either we deployed something or somebody is on the machine.

The practical problem is that services behind a CDN have changing addresses, so I filter by name through a proxy. Before I block, I log outgoing connections for a few weeks and build the list from it.

It's not perfect. Data can leave through an allowed service, such as a public code host or DNS. So I keep the list narrow and watch volumes as well.

### Q6. VPN or zero trust access: what do you recommend?

It depends on what must be reached. A VPN gives a person a place in the network. Zero trust access gives them one application, after checking the identity and the state of the device, each time.

For web applications I prefer the second. A stolen account then reaches a few applications and not a network, and no VPN box has to face the internet for them.

For old programs that need a network, for administrators or for machines in a factory, a VPN often stays. Then I make it narrow: phishing-resistant MFA, only managed devices, rules for each group, updates within days, and logs that leave the box.

What I wouldn't accept is a VPN with a password only, and full access behind it. That's one of the most common doors for ransomware. I'd fix it this week, whatever the long-term plan is.

### Q7. How do you split a flat network with 900 machines without stopping the business?

Slowly, and with data. First I collect flows for a month: who talks to whom, on which port. That shows the dependencies that nobody remembers.

Then I choose the first zones by damage. Backups and the identity systems come first, then the most sensitive databases. For each one, I write the rules from the observed flows, together with the owner of the application.

I turn the rules on in "log only" mode. Whatever would have been dropped, I look at: either the rule is missing, or this traffic shouldn't exist. After two quiet weeks, including a month end, I enforce, with a way back and somebody from the application team present.

Office laptops get their own zone, with no contact between each other. Few people notice that step, and it stops a lot.

> [!SENIOR]
> Say what you'd do with the exceptions. There will be a machine from 2009 that needs an open port. It gets its own small zone, a written risk with an owner in the business, and an end date. Refusing it completely means that the project gets stopped by the person who needs that machine.

### Q8. A vendor announces a hole in your VPN gateway, and it's already being exploited. What do you do in the first day?

First I find out whether we're affected: which version, which feature, facing the internet or not. If a fix or a workaround exists, it goes in today, and I'd rather have the VPN off for two hours in the daytime than wait for the weekend.

Before the update I save evidence. Some fixes or restarts erase traces, so I follow the vendor's or CISA's instructions on collecting memory and logs first.

Then comes the part that gets forgotten. The attacker may have been here before the fix. I end all sessions, because stolen ones survive an update. I change the secrets on the box: local admins, the account it uses for the directory, certificates and shared keys. I search the logs for new accounts, changed settings and logins from strange networks.

At the end I ask why this box was reachable by the whole world, and whether it still has to be.

### Q9. A developer asks you to open the database to the office network, "just for this week". What do you say?

I ask what they need to do. Usually it's one query, a migration or debugging a production problem. If I only say no, they'll find a worse way.

I offer a path that exists for this: access through the bastion or the access broker, with their own account, limited to that database, recorded, and ending on Friday by itself. If the task is reading data, a copy without personal details may be enough.

I don't open the port to the office. That gives every laptop there a connection to the production database, including the one that catches something next week. And "this week" has no meaning for a firewall.

If this question comes every month, we lack a proper way to work with production data, and I put that on the plan.

### Q10. How do you know that your segmentation works?

I test it from the inside. In each zone I run a small job that tries connections from a list, with the expected result next to each: this one must be open, this one must be closed. It runs every night and reports each difference. That finds the rule that somebody added on Tuesday.

I also use normal traffic. Flow logs should show no connection between zones that isn't on my list. If there is one, the list or the network is wrong.

Once or twice a year, I want people to try it: a test where a laptop is assumed to be hacked, and the question is how far they get. It finds what my list doesn't contain, such as an administration tool that reaches every zone.

The number I'd report: from an ordinary laptop, how many servers can be reached on an administration port?

### Q11. Who should be allowed to change firewall rules, and how?

Few people, through a process that is quick enough that nobody goes around it. I like rules as code: a change is a pull request with an owner, a reason and an end date. A second person reviews it, a test checks it for "any" and for admin ports facing the internet, and a pipeline applies it.

For emergencies there's a short path. The person on call can add an address to a block list alone, because this can be undone and it's logged. Opening something needs two people, even at night.

The security team shouldn't write every rule. Application teams know what they need. Security owns the borders, the default and the checks.

I'd watch how long a normal request takes. If it's three weeks, people will ask for wide rules "to be safe".

## Problem solving

### Problem 1: Plan the zones for a clinic

A clinic has 60 laptops, a server with patient records, 25 medical devices that can't be updated, a guest Wi-Fi, a door system, cameras and a backup server. Everything is in one network. A supplier maintains the medical devices from outside. Give the zones, the allowed connections, and the order of the work.

#### Solution

| Zone | May start a connection to |
| --- | --- |
| Guest Wi-Fi | Internet only |
| Laptops | Records application on 443, internet through the filter |
| Records server | Its database, one mail relay, update server |
| Medical devices | Records server, one port |
| Doors and cameras | Their own controller only |
| Backup | It pulls from the records server. Only the admin zone may connect to it |
| Admin | All zones, with MFA, from two machines |

**Order.** Guest Wi-Fi first: it's easy and nobody will complain. Then the backup server, since it decides whether the clinic survives ransomware. Then the medical devices, because they can't protect themselves. The laptops come last.

**The supplier** gets no permanent VPN. They come through an access broker or a jump server, with their own named accounts and MFA, only to the devices, only after somebody in the clinic approves the session, and recorded.

**Details to mention.** The backup server pulls, so a hacked records server has no login for it. The medical devices need a trial with the manufacturer present before the rules are enforced: a wrong rule there can touch a patient. And each zone needs a rule about where its logs go.

### Problem 2: The counter that shouldn't rise

Since 02:10, the "everything else" counter of the firewall between the data zone and the internet has risen by about 60 packets an hour. The log says, with some fields left out:

```text
fw-drop IN=data0 OUT=wan0 SRC=10.30.2.20 DST=203.0.113.150 PROTO=TCP DPT=443
fw-drop IN=data0 OUT=wan0 SRC=10.30.2.20 DST=203.0.113.150 PROTO=TCP DPT=443
```

`10.30.2.20` is the database server. What do you think, and what do you do?

#### Solution

The firewall did its job: nothing got out. But something on the database server wants to reach an address that isn't on the list, again and again, and it began at 02:10.

First the harmless explanations, because they're common: an update of the database or of a monitoring agent installed at night, which now reports home. I check the change log and the list of packages changed since yesterday.

At the same time I look at the machine: which process opens this connection, which user runs it, when was the file created, what started it? If there's a sensor on the server, its history answers this without a login. I check whether other servers call the same address, and what else this server did at 02:10, above all incoming logins.

If the process is unknown, I treat it as an incident: isolate the server with the sensor or the zone rules, don't switch it off, and call the incident lead. I don't open the port "to see what it wants to send".

A detail that helps: a failed TCP connection repeats its first packet several times. So 60 packets an hour are perhaps ten attempts, not sixty.

## Recap

- A rule set is read from top to bottom, the first match decides, and the default should be "drop".
- A new block usually doesn't end an existing connection. Put the block list above "established" or clear the sessions, then check the counter.
- Segments make the damage of one broken machine smaller. Begin with backups, identity and databases.
- A VLAN is no wall without rules between the VLANs. Administration needs its own zone and accounts.
- Limit what servers may send out. A dropped outgoing connection from a server is an excellent alarm.
- A WAF buys time and stops noise. It doesn't understand your business rules.
- A VPN gives a place in a network, zero trust access gives one application. Both need strong login and healthy devices.
- Edge boxes are targets. After an exploited hole: update, end sessions, change secrets, look for traces.
- Test the borders every night with a list of what must be open and what must be closed.
