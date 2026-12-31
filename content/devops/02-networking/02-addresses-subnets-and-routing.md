---
title: Addresses, Subnets and Routing
summary: "Subnet sizes in your head, how a machine picks the next hop, what NAT remembers, why a firewall rule for one direction isn't enough, and why small requests can pass while uploads hang."
level: core
tags: [networking, cidr, routing, nat, firewall, mtu]
checked: 2026-12-27
---

## Overview

A reporting server reads from a database in the office network, at `172.17.40.12`. On Monday somebody installs Docker on that server, for something unrelated. Since then the report fails, and only there.

```text
$ nc -vz 172.17.40.12 5432
nc: connect to 172.17.40.12 port 5432 (tcp) failed: No route to host

$ ip route get 172.17.40.12
172.17.40.12 dev docker0 src 172.17.0.1
```

The firewall team finds nothing, because no packet leaves the machine. Docker's default bridge uses `172.17.0.0/16`. For this server, the office database now lives inside its own Docker network.

Every machine makes that decision for each packet: is this address my neighbour, or do I hand it to somebody else? An **IP address** names a machine's place in a network. A **subnet** is a block of addresses that are neighbours. A **routing table** is the short list that says where each block goes.

On top of these three come the two things that change or stop packets: **NAT**, which rewrites addresses, and **firewalls**.

Interviewers ask you to split a network on a whiteboard, and then why a private server can call the internet but can't be called. The senior version is a mystery: "A can reach B, B can't reach A", or "it works for small requests". This page gives you the tools for both.

## How it works under the hood

### An address has two parts

An IPv4 address is 32 bits, written as four numbers from 0 to 255. The **CIDR** form adds a length: `10.20.8.0/22` means "the first 22 bits name the network, the other 10 are free for machines".

So the size is 2 to the power of the free bits:

| Prefix | Free bits | Addresses |
| --- | --- | --- |
| /16 | 16 | 65,536 |
| /20 | 12 | 4,096 |
| /22 | 10 | 1,024 |
| /24 | 8 | 256 |
| /28 | 4 | 16 |

One step smaller in the number doubles the block. A `/23` is two `/24`s.

You can't use every address. The first names the network, the last is the broadcast address. AWS keeps five in each subnet, so a `/28` there has 11 for you.

### Find the range in your head

Take `10.20.37.200/21`. Which block is it in?

1. **Find the octet that is cut.** 21 is between 16 and 24, so it's the third one: 37.
2. **Find the step.** 24 minus 21 is 3 bits, so blocks are 8 wide.
3. **Round down** to a multiple of 8. That's 32.
4. **The end** is one before the next block: 32 + 8 - 1 = 39.

The answer is `10.20.32.0` to `10.20.39.255`. For the fourth octet you count from 32 instead of 24: a `/26` has steps of 64.

Two blocks overlap when one contains the start of the other. `10.20.8.0/22` covers the third octets 8, 9, 10 and 11. So `10.20.11.0/24` is not free, although it looks different. AWS refuses the second one:

```text
An error occurred (InvalidSubnet.Conflict) when calling the CreateSubnet
operation: The CIDR '10.20.11.0/24' conflicts with another subnet
```

### Private and special ranges

| Range | Use |
| --- | --- |
| `10.0.0.0/8` | Private, usual for clouds |
| `172.16.0.0/12` | Private, up to 172.31.255.255 |
| `192.168.0.0/16` | Private, usual at home |
| `100.64.0.0/10` | Shared space of phone companies |
| `169.254.0.0/16` | Link-local, cloud metadata lives here |
| `127.0.0.0/8` | This machine itself |

Private addresses don't travel on the internet, so everybody may use them. That's also the danger. Two companies that both use `10.0.0.0/16` can't simply connect their networks later. Choose a range from a shared list, not the first one from a tutorial.

### The routing table: the longest match wins

```text
$ ip route
default via 10.20.1.1 dev eth0
10.20.1.0/24 dev eth0 proto kernel scope link src 10.20.1.10
```

This server has two rules. Addresses in `10.20.1.0/24` are neighbours: it delivers them directly on `eth0`. Everything else, `default`, goes to the **gateway** `10.20.1.1`.

If several lines match, the most specific one wins, meaning the longest prefix. The order of the lines doesn't matter. That is why Docker's `/16` beat the default route in the opening.

You never need to work this out by hand on a real machine. Ask it: `ip route get ADDRESS` prints the decision, including the source address that it'll use.

Each router on the way does the same with its own table. Nobody knows the whole path. And the answer is a new packet with its own decisions, so **a route is needed in both directions**. A one-way route looks exactly like a firewall problem.

### NAT: rewriting addresses, and remembering it

A server with a private address can't get answers from the internet, because nobody can route back to it. **NAT** (network address translation) solves it. The gateway replaces the private source address with its own public one, writes that down, and reverses it for the answers.

```mermaid
flowchart TD
  A["App 10.20.1.10, port 44640"] --> N["NAT gateway: writes a table entry"]
  N --> W["Web server sees 203.0.113.5"]
  W --> N2["Answer to 203.0.113.5, port 44640"]
  N2 --> B["Table says: this belongs to 10.20.1.10"]
```

This is the entry in a Linux NAT gateway, from its connection tracking table:

```text
tcp TIME_WAIT src=10.20.1.10  dst=203.0.113.80 sport=44640 dport=80
              src=203.0.113.80 dst=203.0.113.5 sport=80 dport=44640
```

The first half is what the app sent. The second is the answer that the gateway expects. An unexpected packet from outside has no entry, so there's nobody to deliver it to. That is the whole reason why private servers can call out but can't be called.

The table has limits, and both of them cause outages:

- **Ports.** For one public address and one destination, there are about 64,000 source ports at most. An AWS NAT gateway allows 55,000 connections per address to each destination.
- **Time.** An idle entry is removed. AWS does it after 350 seconds. If the app then uses the old connection, it gets a reset.

### Firewalls: does it remember, or not?

A **stateful** firewall keeps the same kind of table. You allow the first packet of a connection, and the answers pass by themselves. A **stateless** one judges each packet alone, so you must allow both directions.

Here a filter allows only app to database, port 5432. This is what the database sees:

```text
19.816976 10.20.1.10.55016 > 10.20.2.20.5432: Flags [S]
19.816986 10.20.2.20.5432 > 10.20.1.10.55016: Flags [S.]
20.825422 10.20.2.20.5432 > 10.20.1.10.55016: Flags [S.]
20.825464 10.20.1.10.55016 > 10.20.2.20.5432: Flags [S]
```

The question arrives. The database answers, again and again, and no answer gets through. The app only sees a timeout.

Look at the port of the answers: 55016. The client picks a random high port for each connection, an **ephemeral port**. A stateless rule for the way back must therefore allow a whole range, commonly 1024 to 65535.

In AWS, security groups are stateful and network ACLs are stateless. The VPC topic in this track uses both.

> [!NOTE]
> **Coming from mobile or backend:** your phone sits behind two or three NATs all day. That's why a server can't open a connection to it, why push notifications use one connection that the phone opened, and why an idle WebSocket needs a heartbeat: without traffic, some table on the way forgets it.

### MTU: the largest packet

The **MTU** is the largest packet that a link carries, normally 1,500 bytes. Tunnels and VPNs wrap each packet in another one, so less fits inside, for example 1,400.

A router that gets a packet that is too large drops it and sends back an ICMP message: "too big, the limit is 1,400". The sender adapts. This is **path MTU discovery**.

Many people block all ICMP "for security". Then the message never arrives. The sender repeats the same large packet again and again, and you get a strange failure:

```text
$ curl -m 5 --data-binary @small http://10.20.2.20:8000/
got 300 bytes
$ curl -m 5 --data-binary @photo.jpg http://10.20.2.20:8000/
curl: (28) Operation timed out after 5002 milliseconds
```

The handshake works, small requests work, the 60 KB upload hangs. The same happens with a TLS handshake, because the certificate is large.

### IPv6 in short

IPv6 addresses have 128 bits, written in hex: `2001:db8:20:1::15`. A normal subnet is always a `/64`, so you stop counting addresses. There's no need for NAT: a server has a public address, and a stateful firewall decides who may start a connection.

Two rules prevent most surprises. Write firewall rules for both families, because a rule for IPv4 says nothing about IPv6. And don't block ICMPv6: neighbours find each other with it, and routers never split packets.

## In practice

### Five questions for "A can't reach B"

Ask them in this order. Each has one command.

```bash
ip route get 10.20.2.20            # 1. which way do I send it?
nc -vz -w 3 10.20.2.20 5432        # 2. refused, silence or open?
ss -tlnp | grep 5432               # 3. on B: who listens, and where?
sudo tcpdump -n -i any port 5432   # 4. on B: does the packet arrive?
ip route get 10.20.1.10            # 5. on B: which way back?
```

Question 3 finds a very common mistake. If the output says `127.0.0.1:5432`, the program accepts only connections from its own machine. `0.0.0.0:5432` or `*:5432` accepts them on every IPv4 address.

Question 4 splits the problem in half. If the `SYN` arrives on B, everything up to B is fine, and you look at B and the way back.

| You see | It means |
| --- | --- |
| Refused, at once | B is reachable, nobody listens |
| Timeout, no `SYN` on B | Route or firewall before B |
| Timeout, `SYN` arrives on B | B's own firewall, or the way back |
| No route to host, after 3 s | Neighbour doesn't answer, often a wrong subnet |

### Move Docker away from your networks

The fix for the opening is one file, `/etc/docker/daemon.json`. It tells Docker which ranges to use for the default bridge and for new networks:

```json
{
  "bip": "192.168.224.1/24",
  "default-address-pools": [
    { "base": "192.168.240.0/20", "size": 24 }
  ]
}
```

Check it with `dockerd --validate --config-file FILE` and restart Docker in a quiet hour. Networks that already exist keep their old range until they are created again.

### Find the MTU limit

On Linux, send a ping that may not be split, and change the size:

```bash
ping -c1 -M do -s 1372 10.20.2.20    # passes
ping -c1 -M do -s 1373 10.20.2.20    # no answer
```

Add 28 bytes for the headers: 1372 + 28 = 1400 is the real limit of this path.

The right repair is to allow the ICMP message. If you can't, the router can shrink the segment size that both sides announce in the TCP handshake (**MSS clamping**), so large packets are never sent:

```text
table ip mss {
  chain forward_mss {
    type filter hook forward priority 0;
    tcp flags syn tcp option maxseg size set rt mtu
  }
}
```

With this `nftables` rule in place, the 60 KB upload from above passed while ICMP was still blocked.

### Watch NAT run out of ports

To see port exhaustion, give a NAT gateway only four source ports and open six connections to one address:

```text
1 connected
2 connected
3 connected
4 connected
5 TimeoutError
6 TimeoutError
```

No "too many connections", no error on the gateway: only timeouts for new connections, while the old ones work. Real gateways fail in the same way, just at a much larger number.

The first repair is almost always in the code: reuse connections. After that come more public addresses, or a private path to that destination that needs no NAT.

> [!SENIOR]
> Connection tracking also has a size limit on an ordinary Linux host. When it's full, the kernel logs `nf_conntrack: table full, dropping packet` and drops new connections at random. CPU and memory look fine. Put `nf_conntrack_count` against `nf_conntrack_max` on the dashboard of every gateway and every busy container host.

## Pitfalls and interview traps

> [!TRAP]
> **"Private subnet means it's secure."** It only means nobody can start a connection from the internet directly. A hacked server inside the same network can reach everything that the firewall rules allow. Private addresses are not access control.

> [!TRAP]
> **Sizing a subnet for today.** Changing a subnet later means moving everything in it. In clusters where each container gets a network address, a `/24` is full with a few hundred containers. Take a `/20` for them, or more.

> [!TRAP]
> **"NAT is a firewall."** NAT happens to block unexpected packets, because it has no entry for them. It has no rules and no idea who may do what. With IPv6 there's no NAT, and a team that relied on it is suddenly open.

> [!TRAP]
> **Reading a timeout as "the service is down".** If only the process had crashed, you'd usually see "refused". A timeout says that packets disappear, or that the whole machine is gone. Restarting the service fixes neither.

## Interview questions

### Q1. What does 10.20.8.0/22 mean, and how many machines fit in?

The first 22 bits are the network, and the remaining 10 bits are for machines. 2 to the power of 10 is 1,024 addresses. The range goes from `10.20.8.0` to `10.20.11.255`, so it covers four `/24` blocks.

Not all of them are usable. In a normal network I lose two, the network address and the broadcast address. AWS keeps five in each subnet, so 1,019 remain.

I do this in my head with the step: 24 minus 22 is 2 bits, so blocks are 4 wide in the third octet. The third octet must be a multiple of 4, which 8 is. If somebody writes `10.20.10.0/22`, that's not a clean start, and most tools refuse it or round it down to `10.20.8.0`.

### Q2. How does a machine decide where to send a packet?

It compares the destination with its routing table. If the address is in a subnet that is directly connected, it asks "who has this address?" on that link with ARP and delivers it to the neighbour. Otherwise it sends the packet to the next router of the matching route, usually the default gateway.

If several routes match, the longest prefix wins, because it's the most specific. A `/28` beats a `/16`, and the default route, which is `/0`, matches everything and always loses.

The router repeats this with its own table until the packet arrives. The answer is routed separately, so the way back can be different. On Linux, `ip route get` shows me the actual decision, which is quicker and safer than reading the table.

### Q3. What is NAT and why do private servers need it?

NAT rewrites addresses in packets. For outgoing traffic the gateway replaces the private source address and maybe the port with its own public address, and stores that pair in a table. When the answer comes, it looks up the pair and sends it to the right private server.

Private servers need it because their addresses exist many times in the world, so no router on the internet can send an answer to them.

The side effect is useful: from outside nobody can start a connection, since there's no table entry. But I wouldn't call it security. It's also a cost and a bottleneck. Clouds charge for each gigabyte that passes, and the table has a limited number of ports. For traffic to the cloud's own services, such as object storage, I'd use a private endpoint.

### Q4. What is the difference between a stateful and a stateless firewall?

A stateful one remembers connections. If I allow port 443 from the load balancer, the answers may leave automatically, because they belong to a known connection. A stateless one looks at each packet alone, so I need a second rule for the answers.

The second rule surprises people: the answers don't go to port 443. They go to the client's ephemeral port, a random high number. So I have to allow about 1024 to 65535 outbound to that client.

In AWS, security groups are stateful and network ACLs are stateless. I do the real access control in security groups, because rules can name another group instead of addresses. ACLs I leave open, or use for a few broad blocks. The cost of stateful is the table, which can fill up under very many connections.

### Q5. An app can't connect to its database: "connection timed out". How do you find the cause?

A timeout means that packets vanish, so I don't start with the database process.

From the app server I check `ip route get` for the database address. Then I check that I have the right address at all: DNS may return an old one. With `nc -vz -w 3` I test the port without the app.

Then I go to the other side, if I can, and run `tcpdump` on port 5432. If the `SYN` doesn't arrive, the problem is before the database: a security group, an ACL, a missing route between the networks. If it arrives and `SYN, ACK` leaves, the way back is broken. If it arrives and nothing leaves, it's the local firewall on that machine.

In a cloud I often can't log in to a managed database. Then I read the security group of the database first, since a missing rule there is the most common reason, and use flow logs instead of `tcpdump`.

### Q6. Health checks and small requests work through a VPN, but uploads hang. Why?

It sounds like an MTU problem. The VPN adds its own header, so only about 1,400 bytes fit instead of 1,500. Small requests fit. Large packets are dropped by the router in front of the tunnel.

Normally that router sends an ICMP message with the real limit, and TCP adapts. If a firewall blocks ICMP, the sender never learns it and repeats the same large packet until the timeout.

I'd prove it with a ping that forbids splitting: `ping -M do -s 1372` passes and `-s 1472` doesn't. In a packet capture I'd see the same large segment again and again.

The clean fix is to allow ICMP type 3, code 4. The practical one is MSS clamping on the VPN gateway, so that both sides agree on smaller segments from the beginning. Lowering the MTU on one server helps only that server, so I'd use it only as a test.

### Q7. What is wrong with this network plan?

```text
VPC        10.0.0.0/16
public-a   10.0.0.0/24
public-b   10.0.1.0/24
app-a      10.0.8.0/22
app-b      10.0.10.0/23
data-a     10.0.20.0/24
```

`app-a` and `app-b` overlap. `10.0.8.0/22` covers the third octets 8 to 11, and `10.0.10.0/23` is 10 and 11. The cloud will refuse the second one. `app-b` could start at `10.0.12.0/22`.

There's only one data subnet. For a database that survives the loss of a zone I need one in each zone, and most managed databases demand at least two.

The sizes don't match either: `app-b` has half the room of `app-a`. If zone A fails, zone B must carry everything.

And `10.0.0.0/16` is the range that everybody takes from the tutorial. If we ever connect this network with a partner or a company we buy, it will collide. I'd take a block from a list that the whole company shares.

### Q8. A service calls a payment partner a lot. Under load, new connections time out, but existing ones work. Everything runs behind a NAT gateway. What do you suspect?

Port exhaustion on the gateway. All my servers share one public address, and the partner is one address and one port. So the only thing that differs between connections is the source port, and there are at most about 64,000. AWS documents 55,000 per address and destination.

Closed connections count for a while too, so a high rate of short connections is enough. The app sees only timeouts, and the existing connections are fine.

I'd confirm it with the gateway's metrics for failed port allocations and active connections. To help at once, I'd add public addresses to the gateway, if the partner accepts them: they probably have an allow list.

The real fix is connection reuse. Suppose we make 2,000 calls a second and each takes 50 ms. Then about 100 are open at the same time, so a pool of a bit more than 100 connections is enough, and calls get faster as well.

> [!SENIOR]
> Mention the allow list. The technical fix takes a minute, but a partner who must add your new address can take days. Teams that know this reserve and announce their outgoing addresses before the first incident.

### Q9. Reports that run for ten minutes on the database lose their connection at the end. Short queries are fine. What could be on the path?

Something with an idle timeout: a NAT gateway, a load balancer or a stateful firewall. While the database works, no byte travels. After a few minutes the device in the middle removes the entry. When the result finally comes, it's dropped or answered with a reset. An AWS NAT gateway, for example, forgets after 350 seconds.

I'd compare the time of failure with the limits of the devices on the path. If it always breaks after the same silence, that's the proof.

TCP keepalive fixes it: small empty packets that keep the entry alive. Linux sends the first one only after two hours by default, which is far too late. So I'd set it in the database client, for example 60 seconds idle and then every 10.

I'd also ask whether a ten-minute query on an open connection is a good design. A job that writes its result to a table survives a lost connection.

### Q10. Your company wants to connect its AWS network with one of a company it just bought. Both use 10.0.0.0/16. What are the options?

A direct connection can't work, because each side thinks these addresses are its own. No route fixes that.

The clean option is to renumber one side. In a cloud built from code that's realistic for stateless services: build a new network with a free range next to the old one and move service by service. Databases need a planned move. It takes weeks or months.

The quick option is to connect only the services that need it, without joining the networks. A private endpoint for one service, such as AWS PrivateLink, gives my side a local address for their service. Overlaps don't matter there. NAT in both directions also works, but it's hard to understand at 3 am.

I'd ask first what really has to talk. Usually it's three or four services, not two networks. Then I'd start with endpoints and introduce an address plan for the whole company, so that the next purchase is easier.

### Q11. What changes for operations when you add IPv6?

Addresses are no longer scarce. Each subnet is a `/64`, so sizing disappears, and servers don't need NAT for outgoing calls. That can also save money, because clouds charge for public IPv4 addresses and NAT traffic.

What needs care is security. Without NAT, a server with an IPv6 address is reachable unless a firewall says no. So default deny for incoming traffic must exist before I switch it on. In AWS an egress-only gateway gives the behaviour that people know from NAT.

Then all the small things that assumed IPv4: allow lists, log parsers, rate limits per address. A single customer can own a whole `/64`, so I'd limit by prefix, not by address.

I'd start at the edge, with the load balancer and CDN on both families, and keep the inside on IPv4. Mobile networks benefit immediately, and the risk is small.

### Q12. At night, new connections to one busy host fail at random. CPU, memory and the app look healthy. What do you check?

"Random" and "only new connections" make me think of a full table. I'd look in the kernel log for `nf_conntrack: table full, dropping packet`, and compare `nf_conntrack_count` with `nf_conntrack_max`. Then I'd look at the queue of connections that wait for the app, with `ss -ltn`, and at file descriptors and ephemeral ports.

If it's connection tracking, I'd ask what creates so many entries. Night suggests a batch job, or a scanner, that opens a connection per item. DNS over UDP also creates one entry per query.

First aid is a larger table: each entry costs a few hundred bytes, so there's usually room. Shorter timeouts help too, since an established connection stays for five days by default. The repair is in the job: reuse connections, or limit its concurrency.

Then I'd add the ratio to monitoring, with an alert at 80 percent. This failure gives no other warning.

## Problem solving

### Problem 1: Split a network for three zones

You get `10.40.0.0/18` for one environment. You need three zones, each with a large subnet for apps and containers, a small public one and a small one for databases. Leave room for later. Do it without a calculator.

#### Solution

A `/18` has steps of 64 in the third octet, so it covers `10.40.0.0` to `10.40.63.255`. Four `/20`s fit, each 16 wide:

```text
10.40.0.0/20    apps, zone A      4,096 addresses
10.40.16.0/20   apps, zone B
10.40.32.0/20   apps, zone C
10.40.48.0/20   everything small, and the reserve
```

The last block has 16 `/24`s. Take three for public and three for data:

```text
10.40.48.0/24  10.40.49.0/24  10.40.50.0/24   public A, B, C
10.40.52.0/24  10.40.53.0/24  10.40.54.0/24   data A, B, C
10.40.56.0/21                                 free
```

Why skip 51 and 55? Each group then fits in one block, `10.40.48.0/22` and `10.40.52.0/22`. A firewall rule can name all public or all data subnets in one line, and a fourth zone has its place.

Two things to say aloud: the apps get the room, because containers need addresses. And the next environment gets another `/18` from the same list, so the two can be connected later.

### Problem 2: One direction works

Server A is `10.20.1.10`, server B is `10.20.2.20`. A can open connections to B. B can't open connections to A, and gets a timeout. Both services listen on `0.0.0.0`. What does this already prove, and what do you check?

#### Solution

A connection from A to B needs packets in **both** directions: `SYN` there, `SYN, ACK` back. So the routes work in both directions, and you can stop looking at them. That is the insight that saves time.

What depends on who starts? A stateful firewall. It allows A to B, and the answers belong to that connection. A connection that B starts is new and needs its own rule.

So check, in this order:

1. The security group or host firewall of A: does it allow B's address on that port?
2. The outgoing rules of B: may it start connections to A at all?
3. A NAT between them. If A's address is translated on the way to B, then B sees another address and can't call `10.20.1.10` at all. In B's log, look at which address A's connections come from.

A quick proof is `tcpdump` on A while B tries. If no `SYN` arrives, something before A drops it. In AWS that includes A's own security group, because it filters outside the machine. If the `SYN` arrives without an answer, it's the firewall inside A.

## Recap

- The number after the slash is the network part. Free bits give the size: /24 is 256, /22 is 1,024, /20 is 4,096.
- For the range, find the octet that is cut, compute the step, round down.
- The most specific route wins. `ip route get` shows the machine's real decision.
- Answers need a route and a permission too. One-way problems look like timeouts.
- NAT works through a table. It runs out of ports per destination, and it forgets idle connections.
- Stateful firewalls let answers through. Stateless ones need a rule for ephemeral ports.
- Small requests work and large ones hang: suspect MTU and blocked ICMP.
- Refused means nobody listens. A timeout means packets vanish. `tcpdump` on the target splits the problem in half.
- Take address ranges from a shared list, and keep Docker's default ranges out of your networks.
