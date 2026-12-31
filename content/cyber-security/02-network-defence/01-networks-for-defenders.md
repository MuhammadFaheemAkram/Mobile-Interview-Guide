---
title: Networks for Defenders
summary: "What a network looks like to the person who must find the intruder in it: who normally talks to whom, which ports matter, what a flow record says, and why the place where you listen decides what you can see."
level: core
tags: [network-security, flow-logs, monitoring, zeek, ids, nat]
checked: 2026-12-30
---

## Overview

An outside service sends an alert: "The host 198.51.100.7 in your network contacted a known malware server at 15:32." You look up the address. It's your own internet router. Behind it sit 180 laptops, and all of them share this address.

The answer exists, but only on the other side of the router. These are the same two connections, recorded at the inside and at the outside:

```text
inside    10.30.1.23.55642   > 203.0.113.80.80: Flags [S]
inside    10.30.1.31.53944   > 203.0.113.80.80: Flags [S]

outside   198.51.100.7.55642 > 203.0.113.80.80: Flags [S]
outside   198.51.100.7.53944 > 203.0.113.80.80: Flags [S]
```

On the left side you can point at two laptops. On the right side you can only say "somebody here". If nobody recorded the inside, the investigation ends in the first minute.

That's the theme of this page. An engineer looks at a network and asks "does it work?". A defender asks "who talks to whom, is that normal, and where must I stand to see it?".

You don't need to know every protocol. You need a picture of the usual traffic, a record of connections, and an honest list of the places where you're blind. In most companies, the hard part is that nobody has this picture: the network grew for ten years, and the person who knew it has left.

Interviewers ask about ports and about the difference between IDS and IPS. Then they give you a list of connections and ask which line worries you.

The topics on addresses, routing and DNS in the DevOps track explain how packets travel. Here you learn to watch them.

## How it works under the hood

### Two directions of traffic

**North-south** traffic crosses the border of the company: a laptop opens a website, a customer calls your API. **East-west** traffic stays inside: laptop to file server, web server to database.

Companies used to watch the first and trust the second. That's a problem, because an attack has both. The intruder comes in once, from north to south. After that, they move **sideways** from machine to machine until they find something valuable. This is called **lateral movement**.

If your only firewall and your only sensor stand at the internet connection, all of this sideways movement is invisible.

### Normal is your best tool

You can't recognise strange traffic without knowing the usual. The good news: servers are boring. A database server talks to the same few machines every day. If it opens a connection to a new address, that's news.

Laptops are not boring. People open new sites all the time. So look for different things there:

- A laptop talks to servers, to printers and to the internet. It rarely has a reason to talk to **another laptop**.
- It uses a few ports. It doesn't try the same port on thirty machines.
- It's quiet at night, except for updates and backups.

A record of "what is usual" is a **baseline**. It can be as simple as a table of all pairs that talked to each other in the last 30 days.

### The ports worth knowing by heart

A port is only a number, and anything can run on any port. Still, these tell you quickly what somebody is trying to do:

| Port | Used for | Strange when |
| --- | --- | --- |
| 22 | SSH, login to Linux and network devices | From a laptop of the accounts team |
| 53 | DNS | It goes to anything but your resolver |
| 88, 389, 636 | Kerberos and LDAP, the Windows login | Target isn't a domain controller |
| 135, 445 | Windows remote calls, file shares | Laptop to laptop, or to the internet |
| 3389 | RDP, remote Windows screen | Reachable from the internet |
| 5985, 5986 | WinRM, remote Windows commands | From anyone who isn't an admin |
| 25 | Mail between servers | From a laptop, or a server that sends no mail |
| 443 | Nearly everything else | You can't tell from the number |

Port 445 deserves special attention. Windows file shares use it, so it's open in many places, and many worms and ransomware cases have spread through it inside companies.

### What a flow record says

A **flow record** is one line per connection: who, to whom, which port, how long, how many bytes each way. It has no content. Think of a phone bill compared with a recording of the call.

Routers export flows as NetFlow or IPFIX. Clouds call them flow logs. The open source sensor **Zeek** writes them from a copy of the traffic, and it adds more logs for DNS, TLS, files and logins. Here is one line of its `conn.log`, shortened, with Zeek set to write JSON (the default is text with tabs):

```json
{"ts": 1798645620.28, "id.orig_h": "10.30.2.20", "id.orig_p": 54478,
 "id.resp_h": "198.51.100.77", "id.resp_p": 443, "proto": "tcp",
 "orig_bytes": 8324429, "resp_bytes": 210, "conn_state": "SF"}
```

`orig` is the machine that started the connection, `resp` the one that answered. This server **sent** 8.3 MB and got 210 bytes back. A normal web client does the opposite.

`conn_state` tells how it went. Three values are enough for a start:

| State | Meaning | Many of them, from one source |
| --- | --- | --- |
| `SF` | Opened and closed normally | Depends on the target |
| `REJ` | Refused: the port is closed, or a firewall says no | Somebody is trying ports |
| `S0` | First packet, no answer at all | Somebody is trying addresses, or a firewall drops it |

### Three depths of recording

| Kind | What you get | Price |
| --- | --- | --- |
| Flow records | Who, when, how much | Small. Keep them for a year |
| Protocol logs | DNS names, TLS names, URLs in clear text | Medium |
| Full capture | Every byte | Huge. Hours or days, for a few places |

Start with flows and DNS. They're cheap, they answer most first questions, and they still work when the content is encrypted. Full capture is for the few places where a case would be worth it.

Check one setting: **sampling**. Large routers often record only one packet in a thousand to save work. That still shows a flood or a very large upload. A login or a small command has only a few packets and usually doesn't appear at all.

### Where to stand

A sensor sees what passes its own point, and nothing else. Traffic between two laptops in the same network segment never reaches the router.

```mermaid
flowchart TD
  L1["Laptop A"] --> S["Office switch"]
  L2["Laptop B"] --> S
  S --> G["Inner firewall: sensor 1"]
  G --> D["Servers: sensor on each host"]
  G --> N["Internet router with NAT"]
  N --> I["Internet: sees one address"]
```

In a small lab, one laptop tried port 445 on its neighbours. The sensor at the inner firewall never saw a connection. All it got was this:

```text
ARP, Request who-has 10.30.1.24 tell 10.30.1.31, length 28
ARP, Request who-has 10.30.1.25 tell 10.30.1.31, length 28
ARP, Request who-has 10.30.1.26 tell 10.30.1.31, length 28
```

**ARP** is the question "who has this address?". It's sent to everybody on the local network, so the sensor heard the questions. But one attempt succeeded, on `10.30.1.23`, and of that conversation it saw nothing.

So you combine places:

- **Before the NAT**, on the inside of the router. Never only outside.
- **Between the zones**, so that laptop to server is visible.
- **On the machines themselves**, with an endpoint agent. In practice, that's the place that sees neighbours talk, and it also knows which program did it.

The copy of the traffic comes from a **mirror port** on the switch or from a **tap**, a small box in the cable. In a cloud there's traffic mirroring, or you live with flow logs.

> [!NOTE]
> **Coming from mobile or backend:** it's the same with logging in an app. An analytics event in the API layer tells you nothing about a crash before the request. You choose the place by asking "which question must I be able to answer later?".

### IDS, IPS and NDR

An **IDS** (intrusion detection system) reads a copy of the traffic and raises an alert. It can't stop anything, and it can't break anything.

An **IPS** (intrusion prevention system) stands in the path and drops what matches. A wrong rule can stop your business.

Both mostly compare traffic with **signatures**, patterns of known attacks. Suricata and Snort are well-known engines, and most firewalls have one built in. With encrypted traffic, they see less every year.

**NDR** (network detection and response) is the product name for the next step: record connections, learn what's normal, report what's unusual. It can find unknown attacks, and it also reports the new backup system on its first evening.

## In practice

### Find what is new since yesterday

For a network of servers, one simple query beats most products. Take the flows of yesterday and today, and show the pairs that exist only today. Here with DuckDB over two Zeek logs:

```sql
WITH flows AS (
  SELECT day, "id.orig_h" AS src, "id.resp_h" AS dst, "id.resp_p" AS port,
         orig_bytes, conn_state
  FROM (SELECT 1 AS day, * FROM read_json_auto('day1/conn.log')
        UNION ALL BY NAME
        SELECT 2 AS day, * FROM read_json_auto('day2/conn.log'))
)
SELECT src, dst, port, count(*) AS conns,
       round(sum(orig_bytes) / 1e6, 1) AS mb_out,
       string_agg(DISTINCT conn_state) AS state
FROM flows t
WHERE day = 2 AND NOT EXISTS (
  SELECT 1 FROM flows o WHERE o.day = 1
    AND o.src = t.src AND o.dst = t.dst AND o.port = t.port)
GROUP BY ALL ORDER BY mb_out DESC NULLS LAST, dst, port
```

The second day had 447 connections. The query left 11 lines:

```text
    src     |      dst      | port | conns | mb_out | state
 10.30.2.20 | 198.51.100.77 |  443 |     9 |   62.3 | SF
 10.30.1.66 | 10.30.2.20    |   22 |     1 |    0.0 | REJ
 10.30.1.66 | 10.30.2.20    |  445 |     1 |    0.0 | REJ
 10.30.1.66 | 10.30.2.20    | 3389 |     1 |    0.0 | REJ
 10.30.1.66 | 10.30.2.20    | 5432 |     1 |    0.0 | SF
 10.30.1.66 | 10.30.2.21    |  445 |     1 |   NULL | S0
 10.30.1.66 | 10.30.2.22    |  445 |     1 |   NULL | S0
 ...
```

Read it as a story. An office laptop, `10.30.1.66`, tried four ports on the database server. Three were refused, and the database port answered. Then it tried file sharing on six other addresses. And the database server itself, `10.30.2.20`, sent 62 MB to an address that it had never contacted.

Now look at the same day **sorted by size** instead. The nightly backup is there with 29 MB to `198.51.100.80`. It looks nearly as bad, and it's harmless. Size alone doesn't tell. The history does.

In real life, use 30 days instead of one, and expect noise at first: updates, new projects, monitoring. You explain each new line once, and after a few weeks the list is short. For laptops the query is useless for internet addresses, but good for connections to **internal** ones.

### Keep the key to the NAT

To solve the opening, the router must log each translation: time, inside address and port, outside address and port. Many can. The person who reports to you must then give you the **port** and the exact time, because the address alone matches everyone. In the live table of a Linux router, an entry looks like this. It disappears soon after the connection ends, so it has to be logged:

```text
tcp src=10.30.1.23   dst=203.0.113.80 sport=55642 dport=80
    src=203.0.113.80 dst=198.51.100.7 sport=80    dport=55642
```

Then you need one more step: from `10.30.1.23` to a person. Addresses change, so keep the DHCP log, which says which device had this address at 15:32. Without it, you'll ask the wrong person.

IPv6 usually has no NAT, so the outside sees each laptop's own address. But laptops change that address every day or so for privacy, and you need a record of who had it.

> [!SENIOR]
> Before anybody buys a sensor, ask three questions and write down the honest answers. An outside address tells us our public address and a port: can we name the laptop, and how long does it take? A laptop tried port 445 on its neighbours: who would notice? A server sent 60 MB to a new address last Tuesday: could we still see it today? Those answers are a better plan than a product comparison.

## Pitfalls and interview traps

> [!TRAP]
> **Listening only outside the NAT.** All traffic seems to come from one machine. The same happens behind a web proxy, a VPN gateway or a load balancer: the next device only sees the last one. Record on the inside, and log the translation.

> [!TRAP]
> **"No alert on the internet firewall, so nothing happened."** Movement between inside machines never passes there. The quiet firewall is evidence about one border only.

> [!TRAP]
> **Judging by port number.** Port 443 is where a web client, a chat tool, a VPN and a malware all talk. The port tells you what somebody claims. Direction, volume, rhythm and the name tell more.

> [!TRAP]
> **Mixing up upload and download.** In a flow record, "bytes" has two sides. A server that receives 60 MB is probably installing an update. A server that sends 60 MB may be losing your data. Know which column is which before you raise the alarm, or before you calm people down.

> [!TRAP]
> **Clocks and time zones.** Router in local time, server in UTC, cloud in UTC, somebody's laptop four minutes late. You can't put events in order. Synchronise all clocks with NTP and store everything in UTC.

## Interview questions

### Q1. What is the difference between north-south and east-west traffic, and why does a defender care?

North-south traffic crosses the border between us and the internet. East-west traffic stays inside, for example from a laptop to a server or from one server to another.

I care because most of the attack happens after the first step. Somebody clicks a link, and this machine is only the beginning. The attacker then looks for other machines, passwords and backups, and moves sideways. Those connections never pass the internet firewall.

So a company that only watches its border sees the entrance and, with luck, the data leaving. In between it's blind. I'd add visibility between zones first, with an inner firewall or flow logs, and an agent on the machines for traffic between neighbours.

A simple rule finds a lot: a laptop that opens connections to another laptop deserves a question.

### Q2. What is the difference between an IDS and an IPS?

An IDS detects. It reads a copy of the traffic, compares it with rules and raises an alert. It isn't in the path, so if it fails or is wrong, users don't notice.

An IPS prevents. It stands in the path and drops what matches. That's faster than any person, and a wrong rule stops real work.

I'd usually start new rules in detection mode, look at a few weeks of matches, and switch the reliable ones to blocking. At the internet border I block known exploits. Between a machine and its control system in a factory, I'd be very careful with blocking.

Both lose sight as traffic gets encrypted. They still see addresses, names in some handshakes and unusual behaviour, but the content only at a place where it's decrypted, or on the endpoint.

### Q3. What is a flow log, and what can't it tell you?

It's one record per connection or per time slice: source, destination, ports, protocol, number of packets and bytes, start and duration. It's like a phone bill.

With it I can answer: did this server ever talk to that address? When was the first time? How much did it send? Which machines use this old service? It's small enough to keep for a year, and it works with encrypted traffic.

It can't tell me the content, so I don't know whether the 60 MB were a backup or our customer list. It has no program name and no user. If there's NAT in between, the address may be the wrong one. And some systems sample or leave things out, so a missing record doesn't prove that nothing happened.

I combine it with DNS logs for the name and with endpoint data for the process.

### Q4. Here are five connections. Which one do you look at first?

```text
A  laptop-114      -> file server       445   SF    2 MB up
B  laptop-114      -> laptop-092        445   SF    3 MB up
C  database server -> backup service    443   SF   80 GB up, 01:00
D  web server      -> database server  5432   SF   1 MB up
E  laptop-092      -> video site        443   SF  900 MB down
```

B. A laptop has little reason to open the file sharing port of another laptop and to send 3 MB. That's how somebody copies a program to the next machine. It could be a person with an old shared folder or an administrator's tool, so I'd ask, but I'd ask now.

A and D are what these machines are for. E is a person watching a video.

C is big, and big attracts the eye. The time and the target say it's the nightly backup. I'd check that the target is really our backup account and that the size is similar to last week, and then leave it.

The order comes from "is this unusual for this pair of machines", and not from the volume.

### Q5. An outside party reports that your public address contacted a malware server. How do you find the machine?

I ask for the exact time with time zone, and the source port. Without the port, all machines behind our NAT look the same.

With both, I search the translation log of the internet router or firewall. It gives me the inside address. If this address is a proxy or a VPN gateway, I repeat the step there, since their users are hidden behind them too.

Then I go from address to device with the DHCP log for that minute, and from device to person with the login or device management data.

If we don't log translations, I turn the question around: which inside machine contacted that destination address or asked DNS for its name? The DNS log is often the quickest way.

While I search, I block the destination and watch who tries again. Afterwards I fix the gap, because this question will come back.

### Q6. Where would you put the first two network sensors in a company with an office and a cloud account?

The first goes on the inside of the office internet connection, before the address translation, so I see each laptop with its own address. That covers phishing pages, downloads, control servers and data going out.

For the second I'd choose the point between the office and the servers. It shows laptops that try ports they shouldn't, and lateral movement towards what matters.

In the cloud I wouldn't install a sensor at first. I'd switch on flow logs and DNS query logs, which are settings and not machines, and send them to the same place.

And I'd say what still isn't covered: laptops talking to each other, and laptops at home. For those, an agent on the machine is better than any sensor. With most people outside the office, the agent may even come first.

### Q7. How do you build a baseline of normal traffic, and what do you do with it?

I collect flows for about a month, so that a month end and a few maintenance nights are included. Then I group by source, destination and port, and I look at servers separately from laptops.

For servers, the list is short, and I go through it with the owners. Each line is explained, or it becomes a question. Some lines are old connections that nobody needs, and closing them is a nice side effect.

Then the useful rule: tell me when a server uses a pair that isn't on the list. I start it as a daily report, because the first weeks are full of harmless news. When it's quiet, it becomes an alert for the most important servers.

The danger is that an attacker who is already there becomes "normal". So I don't only learn. I also ask whether each line makes sense.

### Q8. How do you detect a port scan inside your network?

By counting. A normal machine talks to a few targets and most connections succeed. A scan is one source with many different targets or ports in a short time, and a high share of failures: refused, or no answer at all.

In flow data I group by source and minute, and count distinct destinations with the same port, or distinct ports on one destination. A threshold such as 20 different internal addresses in a minute is a start, adjusted to our network.

I exclude known scanners, such as our vulnerability scanner and the monitoring system, by address. That has a price: an attacker on one of those machines is invisible to this rule. So the list stays short, and those machines get closer attention.

A patient attacker tries one address every few minutes, and the threshold never fires. For that I use a longer window and a trap: an unused address that nobody should ever contact. One connection to it is enough for an alert.

### Q9. What is wrong with this monitoring plan?

> "We mirror all traffic between the firewall and the internet provider to our IDS. It has 30,000 signatures switched on in blocking mode. Alerts go to the network team's mailbox."

The place is wrong. Between firewall and provider, the addresses are already translated, so each alert points at our own router. And nothing that moves inside is visible.

"Blocking" doesn't fit either. A device that gets a mirrored copy isn't in the path, so it can hardly block. Either the plan is misunderstood, or a second device is involved.

30,000 signatures means that most are for software that we don't have. They produce noise, and noise hides the real one. I'd start with the groups that match our systems.

And a mailbox isn't a process. Who reads it on Saturday? Who may isolate a machine? I'd move the sensor inside, begin with few rules in detection mode, and send the alerts to people who have the duty and the time to look.

### Q10. A manager asks why you want to record connections at all, if everything is encrypted anyway. What do you answer?

Encryption hides the content of the conversation. It doesn't hide that the conversation took place. I still see which machine talked to which address, when, how often and how much it sent. In most cases, that's what I need to find the machine and to know how bad it is.

An example: a database server sends 60 MB to an address it has never used. I don't need the content to know that somebody must look now.

And in an incident, the first questions from the lawyers and the customers are: since when, how many machines, how much data left? Without connection records, the honest answer is "we don't know", and then we may have to assume the worst.

Flow records are small. I'd rather keep them for a year than keep full recordings for three days.

### Q11. You have a budget for either network monitoring or an agent on every laptop and server. Which one, and why?

The agent, in most companies today. People work from home, traffic is encrypted, and applications are in the cloud. The agent travels with the laptop, sees the process and the user behind each connection, and can isolate the machine.

I'd still not leave the network completely dark. Flow logs in the cloud, DNS logs on the resolver and firewall logs cost little and need no big product. They also cover what can't have an agent: printers, cameras, phones, medical devices, network boxes. And an attacker who switches off the agent can't switch off the record on the firewall.

The answer changes with the company. In a factory or a hospital, many machines can't take an agent. There, network monitoring comes first.

> [!SENIOR]
> Name the running cost. A tool that sends 300 alerts a day needs people who read them. If the team is two people, the better plan is the agent with a managed service that watches it at night, and network logs that are only searched when there's a question.

### Q12. Your sensor shows nothing unusual, yet the endpoint team says that a laptop attacked its neighbours. Who is right?

Probably both. If the machines are in the same network segment, their traffic goes directly through the switch and never reaches the sensor at the router. It can't report what it doesn't see.

I'd check it with what's left. The sensor may have heard ARP questions: one laptop asking for the addresses of thirty neighbours in a minute. That fits a search and isn't normal for a laptop. The firewall logs of the neighbours and their endpoint data show the attempts themselves.

Then I'd fix two things. Laptops shouldn't be able to reach each other at all: a setting on the switch or Wi-Fi (client isolation) or the firewall on each laptop does it. And I'd write this blind spot into our coverage list, so that the next "nothing on the network" is read correctly.

## Problem solving

### Problem 1: The silent weekend

On Monday you get this summary of the weekend. `10.30.2.30` is the file server, `10.30.2.40` is a print server that nobody has touched for years.

```text
src          dst            port  conns  mb_out  state
10.30.2.40   10.30.2.30      445    812     4.1  SF
10.30.2.40   10.30.2.20     5432      6     0.0  REJ
10.30.2.40   203.0.113.140   443   2870     9.6  SF
10.30.2.30   198.51.100.80   443      2  2100.0  SF
```

None of the first three lines appeared in the last 30 days. What do you think happened, what's harmless, and what do you do before lunch?

#### Solution

**Harmless, after a check:** the file server's 2.1 GB to `198.51.100.80`, if that is the known backup address and the size matches last week.

**Worrying:** the print server. It never talked to the file server, and now it has opened 812 connections and tried the database port. It has also contacted one outside address 2,870 times in about 60 hours, which is roughly every 75 seconds, with small amounts. That looks like a program reporting home and taking orders.

An old server that nobody touches also gets no updates. It's a likely place to sit.

**Before lunch:**

1. Isolate the print server at the switch or firewall. Don't switch it off, since its memory is evidence.
2. Block `203.0.113.140`, and search all logs for other machines that contacted it.
3. On the file server: what did the print server read or change? Which account did it use? Lock that account.
4. When did it start? The first connection to the outside address gives the time to search around.
5. Hand over to the incident lead with this table. The word "printer" shouldn't make anybody relax.

### Problem 2: Can you answer?

Your company has an internet firewall with 14 days of logs, a VPN, cloud servers without flow logs, and no DNS logs. For each question, say whether you could answer it, and choose the two cheapest improvements.

1. Which laptop visited `parcel-fee-check.example.net` three weeks ago?
2. Did our cloud database ever send data to an unknown address?
3. Which VPN user had the address 10.30.9.14 yesterday at 11:20?

#### Solution

1. **No.** The visit is older than the 14 days that the firewall keeps, and its log has addresses, not names. A DNS log would answer it in seconds.
2. **No.** Without flow logs there's no record at all. You couldn't even say "no".
3. **Perhaps.** The VPN box knows it if it logs the assignment of addresses with the user name, and if that log leaves the box. Look today, not in the incident.

**The two cheapest improvements:** query logging on the resolver, and flow logs for the cloud network with the databases. Both are settings. Send them to cheap storage with a retention of at least a year, because some break-ins are discovered only after months.

The third would be longer retention for the firewall log. 14 days is shorter than a holiday.

## Recap

- Ask three questions about every network: who talks to whom, is that normal, and where do I stand?
- North-south crosses the border, east-west stays inside. After the first step, most of an attack happens in the second.
- Servers are predictable. A new pair of server and destination is one of the best signals there is.
- Flow records are small, survive encryption and answer most first questions. They have no content, no user and no program.
- A sensor sees only its own point. Stand before the NAT, between zones, and on the machines.
- Behind NAT you need translation logs, the source port, the exact time and the DHCP log.
- An IDS warns, an IPS blocks. Start new rules by warning.
- Upload and download are different columns, and all clocks must be in UTC.
