---
title: Network Attacks and DDoS
summary: "How scans, false neighbours, fake Wi-Fi and floods look from the defender's chair, which resource each kind of DDoS uses up, and what to do in the first ten minutes when the site is gone."
level: advanced
tags: [ddos, network-attacks, arp, wifi, incident, nginx]
checked: 2026-12-30
---

## Overview

The web shop doesn't answer. In the chat, somebody posts two graphs: the internet line is used to 1 percent, and the CPU of the web server is at 0. "So it's not an attack", they write. Ten minutes later, another person reads the error log:

```text
[alert] 21#21: 512 worker_connections are not enough
[alert] 21#21: 512 worker_connections are not enough
```

This Nginx has one worker process, which may hold 512 connections. All of them are taken. Each client has sent 40 bytes, the beginning of a request, and then nothing. The server waits for the rest. A few kilobytes per second are enough to keep a shop closed.

The person with the graphs looked at the wrong resource. That's the main idea of this page: a **denial of service** attack uses up **something**, and your first job is to find out what. It can be the line, a table of connections, the CPU, the database or your bill. In a **DDoS**, the first D means "distributed": the traffic comes from many machines at once.

The page also covers the quieter attacks on a network: someone who looks for open doors, someone who pretends to be your router, and a Wi-Fi that isn't yours.

Interviewers like "the site is under attack, what do you do?". They want a calm order of steps, and to hear what you can stop at your server and what only your provider can stop.

## How it works under the hood

### Somebody tries the doors

Every public address gets **scanned** all day: programs try ports and paths on the whole internet. In your logs, that's background noise. It isn't an incident.

Two kinds of scan are worth attention:

- A scan **from inside**. A normal laptop doesn't try port 445 on thirty neighbours. It's either your own scanner or somebody who shouldn't be there.
- A scan that **found** something. After many failures from one address comes a success, then a longer connection.

The defence: close what nobody needs, know what's open, and look at your own network from outside before others do.

### The false neighbour: ARP and DHCP

On a local network, machines find each other with **ARP**. A laptop asks "who has 10.30.1.1?", and the router answers with its hardware address (MAC). There's no proof in this. Any machine in the same segment can answer, even without a question. Here, another machine claims to be the router:

```text
$ ip neigh show dev eth0        # before
10.30.1.66 lladdr 52:6d:79:e4:ca:cf REACHABLE
10.30.1.1  lladdr a6:56:97:f0:aa:b7 DELAY

$ tcpdump -e -n arp
52:6d:79:e4:ca:cf > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42:
  Reply 10.30.1.1 is-at 52:6d:79:e4:ca:cf, length 28

$ ip neigh show dev eth0        # after
10.30.1.66 lladdr 52:6d:79:e4:ca:cf REACHABLE
10.30.1.1  lladdr 52:6d:79:e4:ca:cf STALE
```

Look for **two addresses with the same MAC**, and one of them is the gateway. From now on, the laptop hands all its internet traffic to machine `.66`, which can read it, change it and pass it on. In ATT&CK, this is ARP Cache Poisoning, T1557.002.

**DHCP** has the same weakness. A new laptop asks "who gives me an address?" and believes the first answer. A false DHCP server can name itself as the router and as the DNS server. More often it isn't an attack at all, but a colleague with a home router under the desk.

Two settings in the switch stop both. **DHCP snooping** allows DHCP answers only from the port where the real server is. **Dynamic ARP inspection** compares each ARP answer with the addresses that DHCP handed out, so machines with a fixed address need an entry by hand. In many companies both are switched off.

IPv6 has the same weakness: any machine can announce itself as the router. The switch setting against it is called **RA Guard**, and it's often forgotten.

### The attacker in the middle

Such a position between two parties is called **adversary in the middle**. How bad is it today? With a correct TLS connection, the attackers see names and amounts of data, and they can block traffic. They can't read or change the content, because they can't show a valid certificate.

So the attack works where TLS is missing or the check is switched off: old devices, internal pages on plain HTTP, scripts with `verify=False`, and users who click through a certificate warning. A visit that starts on plain `http://` is open too: the attacker can swallow the redirect. **HSTS** closes this for sites that the browser has seen before or has on its preload list.

So encrypt inside the network as well, and never switch off the certificate check. Then the false neighbour is an annoyance.

### Wi-Fi: a cable that hangs out of the window

Radio doesn't stop at the wall, so think of the office Wi-Fi as a network socket in the car park.

| Problem | What helps |
| --- | --- |
| One password for everybody, for years | WPA Enterprise: each device has its own certificate |
| A false network with the same name (**evil twin**) | Devices check the certificate of the login server |
| Somebody throws devices off the Wi-Fi | Protected Management Frames, required in WPA3 |
| Guests and visitors' phones | An own network, internet only, devices can't see each other |
| Smart screens, cameras | An own network, few allowed targets |

The second line is where many set-ups fail. The company uses Enterprise login, but the phones aren't told **which** server certificate to expect. Then they give the user's login to any network with the right name. Certificates on the devices, distributed by the device management, solve both sides.

On the 6 GHz band, used by Wi-Fi 6E and 7, only WPA3 or an encrypted form of open Wi-Fi is allowed. WPA2 isn't.

### Three kinds of DDoS

| Kind | Uses up | Typical example | Where you can stop it |
| --- | --- | --- | --- |
| Volume | The line | UDP floods, amplification | Only before your line |
| Protocol | Tables of connections | SYN flood | Provider, firewall, kernel |
| Application | CPU, workers, database | Expensive searches, slow requests | CDN, WAF, your code |

The last column is the important one. If your line has 1 Gbit/s and 5 arrive, your firewall can drop all it likes: the line is already full. Only somebody with a much bigger line can help.

Some numbers for scale. In the third quarter of 2026, Cloudflare counted 18 million attacks at the network layer. 96% were over within ten minutes, and 98% stayed below 1 Gbit/s. The largest one it had published by December 2026 reached 31.4 Tbit/s and lasted 35 seconds.

So a person can't react to most attacks: the defence must be automatic and always on. And "small" attacks are the normal case, big enough for an ordinary server.

### Amplification: small question, big answer

UDP has no handshake, so the sender's address can be false. An attacker sends a small question to thousands of badly configured servers and writes **your** address as the sender. All of them send their large answers to you.

```mermaid
flowchart TD
  A["Attacker"] -->|44 bytes, false sender| S["Open DNS server"]
  S -->|1,129 bytes| V["You"]
```

These sizes come from a test with one DNS server, and they mean a factor of 26:

```text
;; QUERY SIZE: 44
;; MSG SIZE  rcvd: 1129
```

Other services are much worse: old NTP servers reach more than 500, open memcached servers more than 10,000.

You have a duty here even if nobody attacks you: don't be one of these servers. A resolver should answer only your own network. After that change, a stranger gets the status `REFUSED` and only 74 bytes.

Internet providers should also drop packets with false sender addresses on their way out. Not all of them do, which is why this attack is still alive.

### SYN flood: the half-open door

A TCP connection starts with three steps. The server must remember the first step until the third arrives. In a **SYN flood**, the third never comes, and the list of half-open connections fills up.

Linux has a clever answer, **SYN cookies**. When the list is full, the server stores nothing. It puts the information into the number that it sends back, and rebuilds it if the client answers. In a test, 3,000 half-open attempts arrived at one server:

```text
$ ss -Htn state syn-recv '( sport = :80 )' | wc -l
515
$ nstat -az | grep Syncookies
TcpExtSyncookiesSent   8623
TcpExtSyncookiesRecv   1
```

The list was full, the kernel sent 8,623 cookies (the clients repeat their attempts), and a normal customer got a page in less than a millisecond. That customer is the "1" in the last line. This is on by default, so a small SYN flood isn't your problem any more. A big one fills the line, and then you're back in the first row of the table.

> [!NOTE]
> **Coming from mobile or backend:** you know the third kind already. An endpoint that needs 2 seconds of database time is a lever: ten requests per second from a script, and the database is busy. The cheapest protection is the same work you do for performance: indexes, limits on page size, caching, time limits.

### The HTTP/2 family

HTTP/2 allows many requests on one connection, and since 2023 this has produced a series of attacks. In **Rapid Reset**, the client opens and cancels requests as fast as it can. In **MadeYouReset** (2025), it makes the server cancel them, so a limit on client cancels doesn't notice. The **HTTP/2 Bomb** (2026) uses tiny compressed headers that need a lot of memory.

Each time, a few bytes from the client cause much work on the server, and the limits count the wrong thing. The repair is an updated server or proxy, plus limits on requests, headers and memory per connection. In an emergency, HTTP/2 can be switched off, and clients fall back to HTTP/1.1.

## In practice

### Repair the slow requests

Back to the shop. This is what the server showed: many connections, few bytes, spread over 40 addresses.

```text
$ ss -Htn state established '( sport = :80 )' | wc -l
510
$ ss -Htn state established '( sport = :80 )' \
    | awk '{split($4,a,":"); print a[1]}' | sort | uniq -c | sort -rn | head -3
     13 203.0.113.236
     13 203.0.113.235
     13 203.0.113.234
```

The first idea is usually Nginx's own limit of connections per address, `limit_conn perip 5`. In a test it changed nothing: 495 connections were held. The documentation explains it: this limit counts a connection only after the whole request header was read. These headers never end.

What helps is a shorter wait. The default is 60 seconds:

```nginx
worker_rlimit_nofile 16384;
events { worker_connections 8192; }
http {
  client_header_timeout 5s;
  client_body_timeout   10s;
  keepalive_timeout     30s;
}
```

Each connection needs an open file, so the first line raises that limit too. Often it's only 1,024.

After five seconds, the access log had 500 lines like this one, and the connections were gone:

```text
203.0.113.201 - - [...] "GET / HTTP/1.1" 408 0 "-" "-"
```

The attacker can come back, but it costs more now: to keep 8,192 places busy, they need about 1,600 new connections every second. Before, nine were enough for 512 places.

A second limit at the network level counts connections before Nginx sees them. In a test with 520 attempts from 40 addresses, at most 10 each got through, so 400:

```text
set perip { type ipv4_addr; flags dynamic; }
...
tcp dport { 80, 443 } ct state new \
    add @perip { ip saddr ct count over 10 } counter reject with tcp reset
```

This rule covers IPv4 only. Behind one address there can be a whole company or a mobile network, so be careful with the number. And behind a CDN, **all** connections come from the CDN's addresses, so this rule would block your own customers. In that case the limit belongs in the CDN.

The real repair is to put something in front that is built for this. A CDN or a managed load balancer reads the whole header first and only then talks to your server.

### The first ten minutes

1. **Is it an attack?** Look at the last deployment, at a campaign that marketing started, at a broken client that repeats requests. Many "attacks" are our own app.
2. **What is full?** Line, connections, CPU, database, or a limit at a supplier. Look at all five before you act.
3. **Call for help early.** The provider, the CDN, the DDoS service. Have the number and the contract number on paper: your chat may depend on the same line.
4. **Protect what matters most.** Switch off the search and keep the checkout. Serve cached or static pages.
5. **Find what the requests have in common**: path, header, country, network, size. Block or slow down this pattern, first in counting mode if you have two minutes.
6. **Write down** each change and its time. Save samples of logs and packets.
7. **Tell people.** Support and management need one sentence now, and the next one in 30 minutes.
8. **Look elsewhere too.** Have one person check logins and data exports. A loud attack can cover a quiet one, or your team simply misses something unrelated.

What rarely works: blocking single addresses by hand. There are thousands, and they change. What makes it worse: restarting servers with full caches, or automatic scaling without a limit, which turns the attack into a bill.

> [!SENIOR]
> The best answer describes the work before the attack. Does the DNS name point to the CDN, and does the origin refuse everybody else? Can an old DNS record or a mail header give away the origin's real address? Who may switch on the strict mode at 2 am, and have they ever done it? Does the contract charge for attack traffic? One exercise a year answers all of this.

## Pitfalls and interview traps

> [!TRAP]
> **"The line isn't full, so it's not a DDoS."** The line is only one of the things that can run out. Look at connections, workers, CPU, database and quotas at suppliers.

> [!TRAP]
> **Buying a firewall against volume.** A box in your server room stands behind your line.

> [!TRAP]
> **A protected name and an open origin.** The CDN absorbs everything, but the server's own address answers the whole internet. Allow only the CDN's addresses, or let the origin open the connection to the CDN itself.

> [!TRAP]
> **A limit you never tested.** `limit_conn` looked right and did nothing against half-sent requests. Try each limit in a test environment and look at the log.

## Interview questions

### Q1. What is the difference between DoS and DDoS, and what kinds are there?

A denial of service makes a service unusable by using up something it needs. In a DDoS, the traffic comes from many machines at once, often hacked devices, so I can't stop it by blocking one address.

I sort by what's used up. Volume attacks fill the line, for example with UDP traffic or amplified DNS answers. Protocol attacks fill tables, such as the list of half-open connections in a SYN flood. Application attacks send requests that look normal but are expensive: searches, logins, very slow requests.

The defence is in different places. Volume can only be stopped before my line, by a provider with more capacity. Protocol attacks are handled by the kernel, the firewall or the load balancer. Application attacks need rules that understand HTTP, caching and efficient code.

### Q2. The website is down and you suspect a DDoS. What do you do first?

First I make sure that it's an attack. I check for a deployment, a marketing campaign or a broken client, since those are common.

At the same time, I ask what's full: line, number of connections, CPU, database, or a limit at a supplier. That decides what helps. If the line is full, I call the provider or the DDoS service at once, because nothing on my server can fix it.

If it's at the application level, I protect the most important function and switch off expensive parts. I look for a pattern in the requests and block or slow it down at the CDN.

One person leads, one writes the timeline, one informs support and management. And somebody checks logins and data exports, because everybody is staring at the same graph.

I don't restart things on suspicion, because empty caches make it worse.

### Q3. Bandwidth and CPU are low, but new customers can't connect. How do you find the reason?

I look at the tables and limits between network and program. On the server, `ss -s` and `ss -tn` show how many connections exist, in which state, and from which addresses.

Many half-open connections point to a SYN flood. Many established connections with almost no bytes point to slow requests: clients that open a request and never finish it. The error log of the web server often says it directly, for example "worker_connections are not enough" in Nginx.

I'd also check the connection table of the firewall, the pool of the database, and the number of open files.

For slow requests, I shorten the time that the server waits for a header, raise the number of connections, and put a CDN or load balancer in front that collects the whole request first. Then I check from outside that a normal customer gets through.

### Q4. How does an amplification attack work, and what is your own responsibility?

The attacker sends small UDP questions to many open servers, such as DNS or NTP, and writes the victim's address as the sender. UDP has no handshake, so nobody checks this. The servers send their much larger answers to the victim.

As a victim, I need a provider who filters it. The answers come from real servers and mostly from one source port, such as 53, so they're fairly easy to recognise, but only before my line.

My own responsibility is not to be one of those servers. Resolvers answer only my network. NTP, memcached, SNMP and similar services aren't reachable from the internet. I check that from outside, regularly, because somebody will start one by accident in a cloud account. And my network shouldn't let packets out with addresses that aren't mine.

### Q5. What is ARP spoofing, how would you notice it, and what stops it?

In a local network, machines ask with ARP which hardware address belongs to an IP address. The answers aren't checked. An attacker in the same network claims to be the gateway, and the other machines send their traffic there.

I notice it when two IP addresses have the same hardware address and one is the gateway, or when the gateway's hardware address suddenly changes. Switches with dynamic ARP inspection log it, and some sensors report it.

It's stopped at the switch: DHCP snooping plus dynamic ARP inspection. Network access control helps, since a stranger's device doesn't get into the network at all. And small segments limit how many machines one attacker can reach.

The most important protection is above it: if all connections use TLS with a proper check, the attacker sees encrypted traffic. Disturbing is still possible, reading passwords isn't.

### Q6. What is wrong with this answer to a DDoS?

> "We were attacked for 25 minutes. The team blocked about 300 addresses by hand on the web server. In addition, automatic scaling started 140 more servers. The attack ended, and we close the ticket."

Blocking by hand probably had no effect. A DDoS uses thousands of addresses, and it most likely ended by itself. Some of the 300 addresses may be shared by real customers, and nobody has planned to remove the blocks.

The scaling had no upper limit. That turns an attack on our service into an attack on our budget. I'd want a maximum, and an alert before it.

The ticket has no cause: what was full? Which requests? Without that, the next attack goes the same way.

I'd write a short review. Put the site behind a service that filters automatically, limit expensive requests, allow only that service to reach the origin, set a scaling limit, and remove the old blocks. Then I'd test it.

### Q7. How do you protect the company Wi-Fi?

I treat it like a socket outside the building. For company devices I use WPA2 or WPA3 Enterprise, where each device has a certificate from our device management. There's no shared password, and when a laptop is stolen, I block one certificate. A small office without this set-up takes WPA3 with a long password: unlike with WPA2, a recorded login can't be used to guess the password later.

The devices must be told which login server is the real one. Otherwise they'd also log in at a false network with the same name.

Guests get a separate network: internet only, and devices can't see each other. Printers, cameras and screens get their own, with a list of allowed targets.

Being on the Wi-Fi shouldn't give much by itself. The applications still ask for a login and check the device, as if the laptop were in a hotel.

### Q8. Our service sits behind a CDN with DDoS protection. Why did an attack still take it down?

There are three usual reasons.

The attackers went around it. The origin server has its own address, and it answers anybody. They found it in old DNS records, in a mail header, or in a public scan of the internet that saw our certificate there. The fix is to accept only the CDN, by address list plus a secret or a client certificate, or by a tunnel that the origin opens.

Or the requests went through it. A search with a random word in each request is never in the cache, so the CDN passes everything on. That needs limits for each client, a rule for this pattern, and a cheaper search.

Or something else gave up: the DNS provider, the login service or an API of a partner. A chain is as strong as its smallest quota.

I'd read the CDN's log and the origin's log side by side. If the origin has requests that the CDN doesn't know, it's the first reason.

### Q9. How would you prepare a payment company for DDoS attacks?

I'd begin with the question what an hour costs, and which functions must survive. For a payment company, that's the payment API and the status page, not the marketing site. They shouldn't share a line, a DNS name or a database.

Then always-on protection at a large provider, since most attacks are over before a person has read the alert. The origins aren't reachable directly. DNS runs at two providers if we can afford the work, because DNS is an attractive target.

In the application: limits per customer, time limits, cheap answers for wrong requests, and a plan for what gets switched off first.

Then people. A page with phone numbers and contract numbers, stored outside our systems. The right to switch on strict mode, given to the person on call.

And one exercise a year, announced to the provider, with a small load and a full chain of calls. It often finds a phone number that no longer works.

> [!SENIOR]
> Talk about false positives too. In strict mode, a bank's old server without a browser looks exactly like a bot. For an API, "prove that you're human" is no option. Keep a list of the important customers' networks and keys, and test that they get through while the strict mode is on.

### Q10. An application-level attack uses thousands of home connections, each with only two requests a minute. How do you recognise and stop it?

A limit per address doesn't work here, because each one is quieter than a normal customer. I have to look for what they share.

I compare the traffic with last week. Which path grew? Real visitors load images and scripts. A bot often requests only one expensive address. The order of headers, the TLS fingerprint and the missing cookies are further signs.

Then I make the work cheaper and the access harder: cache the result of that page for a few seconds, require a token that our real page hands out, or show a challenge for this path only. I limit the total number of expensive operations, so that the database survives, whoever asks.

I expect mistakes, so I watch the share of real customers who are stopped, and I tell support what to answer.

And I'd ask why this page is so expensive. A good day with real customers would have the same effect.

### Q11. During an attack, your manager asks whether you should shut the site down yourself. What do you say?

It can be the right thing, for a part of the site or for a short time. I'd say what each choice costs.

If the attack fills the line that the whole company uses, then taking one address off the net may save mail, phone and the office. Providers call this blackholing: they drop everything for that address. The attack succeeds for this address, and everybody else can work again.

If the attack only makes the shop slow, I'd keep it up and switch off the expensive parts.

I'd bring a proposal, not a question: "I suggest that we drop the campaign page for one hour and keep the checkout. It costs us about so much. We look again at 15:30." And I'd write down who decided.

I wouldn't decide it silently at the keyboard.

## Problem solving

### Problem 1: Which kind is it?

Three evenings, three sets of numbers. The line has 1 Gbit/s. Normal evening: 80 Mbit/s, 900 connections, CPU 20%, database 15%.

| | Line | Connections | CPU | Database |
| --- | --- | --- | --- | --- |
| Monday | 990 Mbit/s | 700 | 9% | 6% |
| Tuesday | 95 Mbit/s | 1,100 | 35% | 99% |
| Wednesday | 60 Mbit/s | 65,000 | 12% | 3% |

Say for each evening what's used up, what could cause it, and the first step.

#### Solution

**Monday: the line.** It's full, and the server has less to do than usual, because customers don't get through. That's a volume attack, for example amplification. First step: the provider or the DDoS service.

Before that, one check: a wrongly started copy of a large file, or a backup at the wrong time, looks the same on this graph. Look at the direction and the port.

**Tuesday: the database.** Traffic and connections are close to normal. Somebody uses expensive requests, or it isn't an attack at all: a new release with a missing index gives the same picture. First step: which queries are running, from which endpoint, since when? Then limit or cache this endpoint.

**Wednesday: connections.** 65,000 open connections with little traffic and little work. Slow requests, or our own app after an update that opens connections and never closes them. First step: `ss` for state, bytes and source addresses, then shorter waiting times and a limit.

### Problem 2: The meeting room

Several people in one meeting room report certificate warnings on all websites. On other floors everything works. One laptop shows this:

```text
$ ip neigh show dev eth0
10.40.7.1    lladdr 3c:22:fb:91:0a:5d REACHABLE
10.40.7.118  lladdr 3c:22:fb:91:0a:5d REACHABLE
```

What do you suspect, what do you do, and what do you tell the people in the room?

#### Solution

**Suspicion.** The gateway `10.40.7.1` and the machine `10.40.7.118` have the same hardware address. Some machine in this segment is presenting itself as the gateway. The warnings say that it's also trying to open the TLS connections, with a certificate that nobody trusts.

It could be harmless: a security test, a misconfigured virtual machine, a router brought from home. Check with the team whether a test is planned.

**Tell the people now:** don't click through the warning, disconnect from this network, use the phone's connection. Who has already typed a password after a warning? Those people change it at once, from another network, and their sessions are ended.

**Find the machine.** The switch knows on which port or access point this hardware address is. Close that port. Go there with a colleague, look what's connected, take photos, and keep the device. Don't switch it off before the incident lead has decided.

**Afterwards.** Switch on DHCP snooping and dynamic ARP inspection for the meeting rooms, which are open to visitors. Put visitors in the guest network. And thank the people who called.

## Recap

- A denial of service uses up something: line, connections, CPU, database or money. Find out what, before you act.
- Volume can only be stopped before your line. Boxes behind it don't help.
- Most attacks last a few minutes, so protection has to be automatic and always on.
- Slow requests need few bytes. Short header timeouts and a proxy in front help, and `limit_conn` doesn't see them.
- SYN cookies are on by default in Linux and handle small floods of half-open connections.
- Don't run open resolvers, NTP or memcached servers: others pay for them.
- Two addresses with one MAC, and one is the gateway: somebody stands in the middle.
- TLS with a working certificate check turns most local attacks into a nuisance.
- In the first ten minutes: is it an attack, what is full, who can help, what must survive, who writes it down.
