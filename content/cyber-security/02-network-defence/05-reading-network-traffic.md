---
title: Reading Network Traffic
summary: "How to capture without drowning, read a handshake in one glance, find a program that reports home by its rhythm, recognise data hidden in DNS names, and say what TLS still leaves visible."
level: advanced
tags: [tcpdump, wireshark, zeek, tls, dns-tunnel, beaconing]
checked: 2026-12-30
---

## Overview

One workstation opens a connection to the same outside server, again and again, at night. These are the seconds between the connections:

```text
57 60 63 62 61 58 61 58 60 62 61 58 61 59 60 63 60 62 62 59
58 62 62 62 58 60 60 61 63 58 59 63 63 59 58 58 58 58 62
```

That's 40 connections, and the machine sent 1,750 bytes in every single one. The content is encrypted. A colleague looks at it, sees random bytes and says: "There's nothing to see here."

There's a lot to see. No person clicks once a minute with an error of three seconds, and sends the same amount each time. This is a program with a timer, and somebody added a little randomness to it. It might be a weather widget. It might be malware that asks its owner for orders. The rhythm doesn't tell you which, but it tells you where to look.

You need two tools. **tcpdump** records and shows packets on the command line. **Wireshark**, with its command line version `tshark`, takes a recording apart and explains each protocol.

Interviewers give you a few lines of a capture and ask what happened. Later they ask what a defender can still see when everything is encrypted.

## How it works under the hood

### Two kinds of filter

The two languages look similar and aren't.

| | Capture filter | Display filter |
| --- | --- | --- |
| When | While recording | While looking |
| Used by | tcpdump, Wireshark start screen | Wireshark, `tshark -Y` |
| Example | `tcp port 443` | `tcp.port == 443` |
| Not matched | Lost for ever | Only hidden |

So record a bit more than you think you need, and filter when looking. Limit the recording by **machine** and by **time**, less by protocol: the surprise is often in the protocol you didn't expect.

### Read one line of tcpdump

```text
15:32:36.984434 IP 10.30.1.23.55642 > 203.0.113.80.80: Flags [S], seq 3838992409, length 0
```

From left to right: time, sender address with its port, receiver address with its port, flags, position in the stream, amount of data. The arrow gives the direction. In TCP and UDP lines, the last number after the address is the port.

The flags are the punctuation of TCP:

| Flag | Say it as |
| --- | --- |
| `[S]` | "May I talk to you?" |
| `[S.]` | "Yes" (SYN and ACK) |
| `[.]` | "I got it" (ACK) |
| `[P.]` | "Here is data" |
| `[F.]` | "I'm done" |
| `[R]`, `[R.]` | "Go away", or "I don't know this connection" |

### Three answers to a knock

Most questions about a connection are answered by its first two packets. Here are the same knock and three results, from one capture:

```text
open      10.30.1.23.55376 > 10.30.2.20.5432: Flags [S]
          10.30.2.20.5432  > 10.30.1.23.55376: Flags [S.]
          10.30.1.23.55376 > 10.30.2.20.5432: Flags [.]

refused   10.30.1.23.60416 > 10.30.2.20.5433: Flags [S]
          10.30.2.20.5433  > 10.30.1.23.60416: Flags [R.]

silence   10.30.1.23.40976 > 203.0.113.80.5433: Flags [S]
   +1.0 s 10.30.1.23.40976 > 203.0.113.80.5433: Flags [S]
   +2.0 s 10.30.1.23.40976 > 203.0.113.80.5433: Flags [S]
```

Refused means that the machine is there and nobody listens. Silence means that a firewall drops the packet, or that no machine has this address. The repeated `[S]` with the same source port is one attempt, not three. Current Linux repeats once a second at first. Other systems double the pause: 1, 2, 4 seconds.

For a defender, the **mix** matters. One source with many `[S]` and mostly `[R.]` or silence is somebody trying doors.

### What TLS leaves visible

TLS encrypts the content. A lot remains in the open, and it depends on the version. Both of these connections went to the same site:

```text
TLS 1.2
10.30.1.23   > 203.0.113.80  Client Hello (SNI=www.example.org)
203.0.113.80 > 10.30.1.23    Server Hello, Certificate, Server Key Exchange, ...

TLS 1.3
10.30.1.23   > 203.0.113.80  Client Hello (SNI=www.example.org)
203.0.113.80 > 10.30.1.23    Server Hello, Change Cipher Spec, Application Data, ...
```

In TLS 1.2, the server's certificate travels in clear text, so an observer can read all its names. In TLS 1.3 it's already encrypted: "Application Data" is all you get. The name in the **Client Hello** (SNI) is still readable in both.

**Encrypted Client Hello** (ECH) hides this name as well. The browser gets a key from DNS, encrypts the real name and shows a general one of the CDN. Then the best remaining source for names is the DNS log of your own resolver, as long as the browser uses it and not its own DNS over HTTPS.

| Always visible | Visible today, mostly | Not visible |
| --- | --- | --- |
| Addresses and ports | Name of the site, without ECH | Path, headers, content |
| Time, duration, rhythm | Fingerprint of the client | Passwords, cookies |
| Bytes in each direction | Certificate, in TLS 1.2 | Certificate, in TLS 1.3 |

### The fingerprint of a client

The Client Hello also lists what the client can do: versions, ciphers, extensions. Different programs send different lists. **JA4** turns such a list into a short text:

```text
curl            t13d3012h2_1d37bd780c83_882d495ac381
Python script   t13d171100_ab0a1bf427ad_8e6e362c5eac
```

The first part is readable: TCP, TLS 1.3, a domain name was sent, 30 ciphers, 12 extensions, HTTP/2 offered. The rest are hashes. So if a laptop claims to be Chrome, but its fingerprint is that of a Python script, you have a question.

It's a hint, not proof. All programs built with the same library look alike, updates change the value, and somebody can imitate a browser on purpose.

> [!NOTE]
> **Coming from mobile or backend:** you've probably used a debugging proxy such as Charles or Proxyman. It shows the content because you installed its certificate on your own phone, so it can decrypt. A defender on the network doesn't have that.

### The rhythm of a machine

Malware that waits for orders calls its server regularly. This is a **beacon**. Defenders look for three things: the **gaps** between connections are similar, the **sizes** are similar, and it continues when nobody is at work.

Attackers add randomness, called **jitter**, so gaps of exactly 60 seconds become 57 to 63. That defeats a rule that looks for equal numbers. It doesn't defeat statistics, because human traffic isn't "60 plus or minus 5 percent". It's bursts and long pauses.

Lots of good software beacons too. Update checks, monitoring agents, chat programs, clocks. The rhythm gives you a list of candidates. Then ask how many machines do this, since when, to whom, and which program it is.

### Data hidden in names

A network can block everything except DNS and still leak. The machine asks for a name that nobody owns yet, such as `MZXW6YTBOI.t.example.net`. The question travels through your own resolver to the server for `t.example.net`, and that server belongs to the attacker. The first part of the name was the data. The answer can carry data back. That's a **DNS tunnel** (in ATT&CK, DNS is T1071.004 under Application Layer Protocol).

```mermaid
flowchart TD
  L["Laptop: no direct way out"] -->|asks for DATA.t.example.net| R["Company resolver"]
  R -->|passes the question on| A["Name server of the attacker"]
  A -->|answer with data| R
```

A name has at most 253 characters, so a lot of data needs a lot of names.

## In practice

### Capture without drowning

```bash
sudo install -d -o tcpdump -m 700 /srv/capture
sudo tcpdump -n -i eth0 -C 100 -W 20 -w /srv/capture/case311.pcap \
  host 10.30.1.23
```

- The folder belongs to the user `tcpdump`, because on Debian, Ubuntu and others the program gives up root before it writes. In a folder of root, you only get "Permission denied".
- `-n` doesn't look up names. Without it, tcpdump itself sends DNS questions, and you see your own traffic.
- `-C 100 -W 20` writes files of 100 MB and keeps the last 20, so the recording stops growing at 2 GB. The files get a number: `case311.pcap00`, `01` and so on.
- `host` limits it to one machine.

For headers alone, add `-s 200`: only the first 200 bytes of each packet are stored. But then the TLS names are lost, because a Client Hello today is often larger than 1,500 bytes.

Then don't open 2 GB in Wireshark. Let Zeek turn the file into logs first, look for the interesting connection there, and open only that one.

```bash
zeek -r /srv/capture/case311.pcap00 LogAscii::use_json=T
```

> [!WARNING]
> A capture holds personal data: names of visited sites, sometimes mails and passwords from old protocols. Before you record colleagues, you need a reason, a limit in time and the approval that your company's rules and the local law ask for. Store it encrypted, note who has access, and delete it when the case is closed.

### Find the rhythm with a query

The capture of the opening comes from a lab with two workstations. A script browses on both, in bursts and pauses like a person. On one of them runs the program with the timer. For each pair, this query over Zeek's `conn.log` asks for the middle gap and how much the gaps vary:

```sql
WITH gaps AS (
  SELECT "id.orig_h" AS src, "id.resp_h" AS dst, ts, resp_bytes,
         ts - lag(ts) OVER (PARTITION BY "id.orig_h", "id.resp_h"
                            ORDER BY ts) AS gap
  FROM read_json_auto('conn.log') WHERE service = 'ssl'
)
SELECT src, dst, count(*) AS conns, round(median(gap)) AS median_gap,
       round(stddev(gap) / avg(gap), 2) AS spread,
       min(resp_bytes) AS min_down, max(resp_bytes) AS max_down
FROM gaps GROUP BY ALL HAVING count(*) >= 10 ORDER BY spread
```

```text
src         dst           conns  median_gap  spread  min_down  max_down
10.30.1.23  192.0.2.44       40          60    0.03      2591      2593
10.30.1.23  203.0.113.81     21          64    1.09      3216    192042
10.30.1.23  203.0.113.80     25          16    1.37      3027    100891
10.30.1.31  203.0.113.81     14           7    1.52      3377    237563
10.30.1.23  203.0.113.82     17          23     1.6      3132    458937
10.30.1.31  203.0.113.82     11          17    1.83      2818    223094
```

`spread` is the standard deviation divided by the average. The timer is close to 0, and the browsing is above 1. The size of the answers confirms it: 2,591 to 2,593 bytes for the timer, anything from 2,800 to 459,000 for the rest.

Real networks need patience here: exclude known update servers, start with servers that few machines contact, and look at a whole day.

### Find the tunnel with a query

Group the questions by the parent domain, and count **different** names:

```sql
SELECT "id.orig_h" AS src,
       array_to_string(string_split(query, '.')[-3:], '.') AS parent,
       count(*) AS questions, count(DISTINCT query) AS names,
       round(avg(length(query))) AS avg_len,
       string_agg(DISTINCT qtype_name) AS types
FROM read_json_auto('dns.log') GROUP BY ALL ORDER BY names DESC
```

```text
src         parent              questions  names  avg_len   types
10.30.1.31  sync.example.net          180    180      114     TXT
10.30.1.23  status.example.net         80      1       18  AAAA,A
10.30.1.23  www.example.org            50      1       15  A,AAAA
10.30.1.23  images.example.org         42      1       18  A,AAAA
...
```

(Taking the last three labels as the parent is rough, but good enough to see it.) One laptop asked for 180 different names under one domain, on average 114 characters long, all of type `TXT`. Normal names are short and repeat.

CDNs, antivirus products and some mail filters also produce long unique names. Check the domain first: who owns it, and does the whole company ask for it, or one machine?

The same idea as a live rule for the IDS Suricata:

```text
alert dns $HOME_NET any -> any any (msg:"LOCAL very long DNS name"; \
  dns.query; bsize:>80; \
  threshold:type limit, track by_src, count 1, seconds 600; \
  sid:1000001; rev:1;)
```

```text
[1:1000001:1] LOCAL very long DNS name [**] ... {UDP} 10.30.1.31:57264 -> 10.30.2.53:53
```

`bsize:>80` matches names longer than 80 characters. `threshold` gives at most one alert per machine in ten minutes, so 180 names don't become 180 alerts.

### Display filters that do most of the work

| Filter | Shows |
| --- | --- |
| `tcp.flags.syn == 1 && tcp.flags.ack == 0` | Each attempt to connect |
| `tcp.flags.reset == 1` | Refused and broken connections |
| `tls.handshake.type == 1` | Each Client Hello, with the name |
| `tls.handshake.extensions_server_name contains "example"` | One site |
| `dns.flags.response == 0` | DNS questions only |
| `dns.flags.rcode == 3` | Names that don't exist |
| `http.request` | Requests in clear text. There shouldn't be many |

In Wireshark, start with Statistics, Conversations. Sort by bytes, then by packets.

> [!SENIOR]
> A capture answers "what passed this point", never "what happened". Before you write a sentence into a report, name the point: "The sensor behind the firewall saw no connection from this machine between 14:00 and 15:00." The machine may have used other Wi-Fi, so "it sent nothing" isn't something you know.

## Pitfalls and interview traps

> [!TRAP]
> **"It's encrypted, so the capture is useless."** Who, when, how often, how much and with which kind of program are still there. That's enough to find the machine, and the machine has the rest.

> [!TRAP]
> **Calling every beacon malware.** A steady rhythm is what software does. First count the machines: 900 laptops with the same rhythm is a product, one laptop is a question.

> [!TRAP]
> **Mixing up the filter languages.** `tcp.port == 443` in tcpdump is a syntax error. The opposite mistake is worse: a narrow capture filter that throws away the packets you'd need tomorrow.

> [!TRAP]
> **Blaming the firewall for `[R.]`.** Drops are silent. A quick reset normally comes from the machine itself: the port is closed. Some firewalls are set to answer with a reset or an ICMP message, so check who sent it, for example by its TTL.

> [!TRAP]
> **Trusting the time in the first column.** It comes from the clock of the machine that recorded, shown in the time zone of the machine where you read it. With captures from two machines, compare the clocks first, or you'll "prove" that the answer came before the question.

## Interview questions

### Q1. What is the difference between a capture filter and a display filter?

A capture filter works while recording. It decides which packets are stored at all. tcpdump uses this language, for example `host 10.30.1.23 and port 443`. What doesn't match is gone.

A display filter works on packets that are already recorded. Wireshark and `tshark -Y` use it, for example `ip.addr == 10.30.1.23 && tcp.port == 443`. It understands protocols, so I can ask for `dns.flags.rcode == 3`. What doesn't match is only hidden.

My habit is a wide capture filter and a narrow display filter. I limit the recording to one machine and a certain time and let it rotate through a few files, so the disk doesn't fill. I filter by protocol only afterwards.

### Q2. What happened in this capture?

```text
10:02:11.10 IP 10.30.1.23.40112 > 10.30.2.20.5432: Flags [S]
10:02:12.11 IP 10.30.1.23.40112 > 10.30.2.20.5432: Flags [S]
10:02:14.15 IP 10.30.1.23.40112 > 10.30.2.20.5432: Flags [S]
```

One machine tried to connect to the database port of `10.30.2.20` and got no answer. The source port is the same in each line, so it's one attempt that is repeated, with growing pauses.

Silence means that something dropped the packet: a firewall on the way or on the target, or the target doesn't exist. If the machine were there and the port closed, I'd see a quick reset, `[R.]`.

To go on, I'd capture on the target. If the packets arrive there, the target's own firewall or the way back is the problem. If they don't, it's something before it.

From a security view I'd also ask whether `10.30.1.23` should talk to this database at all.

### Q3. What can you still learn from TLS traffic without decrypting it?

A lot about behaviour. I see both addresses and ports, the time, the duration, the rhythm and the number of bytes in each direction. The first message of the client normally contains the name of the site, and its list of ciphers and extensions gives a fingerprint of the program.

With TLS 1.2, I can also read the server's certificate. With TLS 1.3, it's encrypted. If the client uses Encrypted Client Hello, I only see a general name of the provider, and I turn to the DNS log of our resolver.

What I don't see: path, headers, cookies, content.

An example of what that's worth: one server sends 4 GB at night to an address it never used before, with a fingerprint that isn't our backup program. I don't need the content to start an investigation. The content I then look for on the machine itself.

### Q4. How do you find a beacon in network logs?

I group connections by source and destination, calculate the gaps between them, and look for pairs with many connections and a small spread, meaning the standard deviation compared with the average. Then I check whether the size is nearly constant, and whether it goes on at night.

A bit of randomness doesn't hide it. A person clicks ten times and then reads for five minutes.

The result is a list with many harmless entries: update checks, monitoring, chat. I sort it by how rare the destination is. A destination that all laptops contact is probably a product. One that a single machine contacts, with a domain from last week, comes first.

Then I leave the network and go to the machine: which process does this, and since when? A very slow beacon, twice a day, isn't found this way. For that I need weeks of data and the "new destination" view.

### Q5. How does a DNS tunnel work, and how do you detect it?

The program puts data into the names it asks for. If it asks for `<data>.t.example.net`, our resolver forwards the question to the server for that zone, which the attacker controls. The answer, for example a TXT record, carries data back. It works even where direct connections to the internet are blocked, since the resolver does the talking.

I detect it by counting. For each machine and parent domain: how many different names, how long, which types? Normal domains have a few short names that repeat. A tunnel has hundreds or thousands of long names, each used once.

False alarms come from CDNs, antivirus and mail reputation services, which use DNS in a similar way. I check them once and exclude the domain, not the whole pattern.

To stop it: only our resolver may talk DNS to the outside, managed browsers don't use their own DNS over HTTPS, the resolver blocks very new domains where possible, and there's an alert for unusual volume.

### Q6. When would you use Zeek, when Suricata, and when Wireshark?

They answer different questions.

Zeek describes. It turns traffic into logs: every connection, DNS question, TLS handshake. It mostly doesn't say whether something is bad. I use it as the memory of the network, for searching and for statistics such as rhythm or new destinations.

Suricata judges. It compares traffic with rules and raises an alert when one matches. I use it for known attacks and for simple rules of our own. It can also write connection logs, so small teams sometimes use only this one.

Wireshark explains. I open it for one connection when I need to know exactly what happened, byte by byte.

Often I use all three: a Suricata alert gives me the time and the addresses, Zeek's logs show what else this machine did, and Wireshark opens the one connection that matters.

### Q7. What is wrong with this command on a busy production server?

```bash
tcpdump -i any -w /var/log/debug.pcap
```

There's no limit. It records all traffic of the machine in one growing file, and on a busy server that's many gigabytes in minutes. `/var/log` fills up, and services that write logs begin to fail. 
It also records full packets, so there may be personal data, session cookies and passwords of internal services that don't use TLS. In a log folder, more people may read it than should.

I'd limit it to one host or port, take only the first 200 bytes if headers are enough, and rotate: `-s 200 -C 100 -W 10` keeps at most about 1 GB. I'd add an end time, for example with `timeout 600`, and write to a folder with space that only the user `tcpdump` can open.

### Q8. What is JA4, and how much do you trust it?

It's a short fingerprint of the first TLS message a client sends. It describes the version, whether a name was sent, the number of ciphers and extensions, the first protocol offered, and hashes of the lists. The same program with the same library gives the same value.

I use it to find contradictions and relatives. A request that claims to be Safari but has the fingerprint of a script is suspicious. And if one infected laptop has a rare value, I search for the same value in the whole company.

I trust it as a hint. Many programs share a library, so one value can mean a hundred products. An update changes it. And someone who wants to can copy the list of a real browser. So I never block on it alone. Together with a rare destination and a steady rhythm, it becomes strong.

### Q9. The security team wants to decrypt all employee TLS traffic at the proxy. What's your view?

It's possible: the company installs its own CA on managed devices, and the proxy opens each connection, looks at it and encrypts it again. It gives visibility into downloads and data leaving.

The price is high. The proxy becomes the most sensitive machine in the company, because it sees every password and every private message. If it checks certificates badly, it makes everybody less safe. Apps with certificate pinning break. And private use, health sites and banking raise legal and human questions, in many countries with a works council.

I'd ask what we want to find. Most of it is visible with an agent on the laptop, DNS filtering and metadata, without opening the content.

If there's a real need, I'd limit it: certain categories only, banking and health excluded, short storage, a written rule that people know.

> [!SENIOR]
> Offer the alternative in the same breath: decrypt at our **own** servers, where the data belongs to us, and leave the employees' connections closed. NIST published a guide in 2025 on seeing TLS 1.3 traffic to your own servers.

### Q10. You receive a 5 GB capture from a hacked server and have one hour. What do you do?

I don't open it in Wireshark. First I make a copy, calculate its hash and note where and when it was recorded, so that nobody can doubt it later.

Then I run Zeek over it and work with the logs. Three quick lists: who talked to the server and how much, sorted by bytes. New or rare outside destinations. All DNS names and TLS names.

From this I pick suspects: a large upload, a steady rhythm, an incoming login at a strange hour, a download in clear text. For each one I cut the connection into a small file with a filter on addresses and ports, and open only that.

At the same time I run Suricata with a current rule set over the file, since a known attack may be found without any work of mine.

After an hour I report three things: what's certain, with times and addresses, what's likely, and what this recording can't show because it was at that place.

### Q11. How will Encrypted Client Hello change your work, and what do you do about it?

Today the name of the site is in clear text at the start of most TLS connections, and many filters and logs depend on it. With ECH, an observer sees only a general name of the CDN. Behind it can be a bank or a phishing page.

I'd move the view to places that we control. Our resolver sees each name, if browsers can't go around it with their own DNS over HTTPS. So protective DNS and its log become more important. It can also leave out the ECH keys in the answers, and then browsers fall back to the visible name. On managed devices, the browser has a policy for it, and the agent sees the process and often the address.

What gets lost is control over devices that aren't ours. That's a good reason to put them into a guest network.

I wouldn't block ECH everywhere: it protects our own people when they work in a hotel. I'd decide per network.

## Problem solving

### Problem 1: Read the story

This is a filtered capture of one office laptop, `10.30.1.44`. `10.30.2.53` is the company's resolver. Tell what happened and name the two most urgent steps.

```text
14:02:07 10.30.1.44 > 10.30.2.53    DNS A  invoice-portal.example.net
14:02:07 10.30.1.44 > 203.0.113.61  TLS, SNI=invoice-portal.example.net, 1.9 MB down
14:03:40 10.30.1.44 > 10.30.2.53    DNS A  m1.sync.example.net
14:03:40 10.30.1.44 > 192.0.2.44    TLS, SNI=m1.sync.example.net, 1.7 KB up
14:04:41 10.30.1.44 > 192.0.2.44    TLS, SNI=m1.sync.example.net, 1.7 KB up
14:05:39 10.30.1.44 > 192.0.2.44    TLS, SNI=m1.sync.example.net, 1.7 KB up
14:09:02 10.30.1.44 > 10.30.1.23    TCP 445 [S], no answer
14:09:03 10.30.1.44 > 10.30.1.24    TCP 445 [S], [R.]
14:09:04 10.30.1.44 > 10.30.1.31    TCP 445 [S], [S.], 3.1 MB up
```

#### Solution

**The likely story.** At 14:02 the person opened a page with the name of an invoice portal and received 1.9 MB: a page, a document or a program. About ninety seconds later, a new destination appears, and is then contacted once a minute with the same small amount. A program does that, not a person.

At 14:09 the laptop tries the file sharing port of its neighbours, one per second. The third one, `10.30.1.31`, answers and receives 3.1 MB. A program may have copied itself to a second machine.

**What isn't proven.** The capture doesn't show what was downloaded or copied. An administrator's tool could also do this, but seven minutes after an unknown invoice page I wouldn't wait for that explanation.

**The two most urgent steps:**

1. Isolate **both** machines, `10.30.1.44` and `10.30.1.31`. The second one is easy to forget. Leave them switched on.
2. Search all logs for both outside names and addresses: who else opened the page, who else has the rhythm? Block them at the same time.

Then come the accounts that were used on both machines, the mail with the link, and everybody else who received it.

### Problem 2: Write the filter

Write a filter for each task, and say whether it's a capture or a display filter.

1. Record only the traffic between `10.30.1.23` and the resolver `10.30.2.53`.
2. In an existing file, show all attempts to connect to port 445.
3. Record only the first packet of each new TCP connection, for a whole day, on a busy server.
4. In an existing file, show the TLS names that one machine asked for, as a list with counts.

#### Solution

1. Capture: `host 10.30.1.23 and host 10.30.2.53`.
2. Display: `tcp.dstport == 445 && tcp.flags.syn == 1 && tcp.flags.ack == 0`. The answers go **from** port 445, so they don't match. With `tcp.port == 445` they would, and then the last part keeps them out.
3. Capture:

```bash
tcpdump -n -i eth0 -C 50 -W 20 -w syn.pcap \
  'tcp[tcpflags] & (tcp-syn|tcp-ack) == tcp-syn'
```

It's a cheap log of connections for a machine that has none. The folder must be writable for the user `tcpdump`. The filter doesn't cover UDP, and with IPv6 this expression doesn't match, so an IPv6 server needs another way.

4. Display, on the command line:

```bash
tshark -r case.pcap -Y 'ip.src == 10.30.1.23 && tls.handshake.type == 1' \
  -T fields -e tls.handshake.extensions_server_name | sort | uniq -c | sort -rn
```

```text
     40 status.example.net
     25 www.example.org
     21 images.example.org
     17 api.example.org
```

## Recap

- Record wide, look narrow. A capture filter throws away, a display filter hides.
- `[S]` then `[S.]` is open, `[R.]` is closed, silence is a drop or an empty address.
- The same source port repeated is one attempt.
- TLS hides the content. Addresses, times, sizes and rhythm stay, and usually the site's name and the client's fingerprint.
- TLS 1.3 hides the certificate, ECH hides the name. Your own resolver and the endpoint keep the view.
- A beacon is a small spread of gaps and constant sizes. A little randomness doesn't hide it, and not every beacon is bad.
- A DNS tunnel shows as many different long names under one domain, from one machine.
- Let Zeek make logs from big captures, and open single connections in Wireshark.
- Limit size, time and content of a capture, and treat the file as personal data.
