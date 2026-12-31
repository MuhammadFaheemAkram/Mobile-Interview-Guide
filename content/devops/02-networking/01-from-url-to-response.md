---
title: From URL to Response
summary: "What happens between a tap and the first byte: DNS, TCP, TLS 1.3 and HTTP, how many round trips each one costs, how curl shows where the time went, and which timeout belongs to which step."
level: core
tags: [networking, dns, tcp, tls, http, latency]
checked: 2026-12-27
---

## Overview

Same request, same second, two measurements. The first line is the server's log. The rest is `curl` on a laptop on another continent, 180 ms away.

```text
200 0.040 "GET /menu HTTP/2.0" TLSv1.3

dns      0.180892
tcp      0.363251
tls      0.558566
first    0.779414
total    0.779449
```

The backend team says 40 ms. The user says almost 800. Both are right. The server starts its clock when the request arrives. By then the user has already waited for three trips to another continent and back.

A request over HTTPS is a short chain of conversations. **DNS** turns the name into an address. **TCP** opens a connection to that address. **TLS** proves who the server is and agrees on keys. Only then does **HTTP** ask for the menu.

Each conversation costs at least one **round trip**: a packet to the other side and an answer back. The time of one round trip is the **RTT**. Distance decides it, and no faster server makes it shorter.

"What happens when you type a URL?" is perhaps the oldest infrastructure question. Interviewers keep it because they can always go one level deeper. They listen for the order, then pick one step and ask: how do you know it's that one, what does it look like when it breaks, and how long do you wait?

## How it works under the hood

### The four conversations

```mermaid
sequenceDiagram
  participant A as App
  participant D as DNS resolver
  participant S as Server
  A->>D: where is api.example.com?
  D-->>A: 192.0.2.80
  A->>S: TCP SYN
  S-->>A: SYN and ACK
  A->>S: TLS Client Hello
  S-->>A: certificate, Finished
  A->>S: Finished, then GET /menu
  S-->>A: 200 and the menu
```

Count the pairs: DNS, TCP, TLS, HTTP. That's four round trips on a new connection. With 180 ms each, 720 ms are gone before you add any work by the server.

In this test the resolver was as far away as the server. Usually it's close to the user, and if it knows the answer, the DNS trip takes only some milliseconds.

The fields of `curl` are clocks that all start at zero, so you subtract:

| Step | How to compute it | Here |
| --- | --- | --- |
| DNS | `time_namelookup` | 181 ms |
| TCP | `time_connect` minus DNS | 182 ms |
| TLS | `time_appconnect` minus TCP | 195 ms |
| Wait for the first byte | `time_starttransfer` minus TLS | 221 ms |
| Download | `time_total` minus first byte | 0 ms |

The fourth line is one round trip plus the server's own 40 ms. This is the only place where faster code helps.

### DNS: a small packet with a long timeout

The app doesn't search the internet for the name. It asks one **resolver**, a server of the phone company, the office or the cloud network, which usually has the answer in memory. The DNS topic in this section follows the question further.

The question is normally one UDP packet. UDP has no delivery promise, so if the packet is lost, somebody has to notice and ask again. On Linux with the usual C library, "somebody" waits **5 seconds** by default.

Drop 3% of all packets on a test line and repeat the request 15 times. In one such run, twelve took 0.77 s, two took 1.0 s, and one looked like this:

```text
dns=5.184542 tcp=5.365130 tls=5.551741 total=5.772001
```

When a latency graph has a small group of requests at 5 seconds and something more, think of a lost DNS packet first.

### TCP: agree that both sides are there

The client sends `SYN`, the server answers `SYN` and `ACK`, the client sends `ACK`. That's the **three-way handshake**. The client may send data together with its last `ACK`, so it costs one round trip, not one and a half.

A **port** says which program on that machine you want: 443 for HTTPS, 5432 for Postgres. How a TCP connection fails tells you a lot:

```text
$ curl --connect-timeout 3 https://192.0.2.80:9443/
curl: (7) Failed to connect to 192.0.2.80 port 9443 after 180 ms: ...

$ curl --connect-timeout 3 https://192.0.2.80:8443/
curl: (28) Failed to connect to 192.0.2.80 port 8443 after 3001 ms: Timeout was reached
```

The first is **refused**. The machine answered "nobody listens here", after exactly one round trip. The network works, the program doesn't.

The second is **silence**. A firewall threw the packet away, or the address leads nowhere. Without a limit of your own, Linux repeats the `SYN` and gives up only after about two minutes.

### TLS 1.3: one round trip, and a bigger first packet

TLS does three things: it proves the server's identity with a certificate, agrees on a secret key, and encrypts everything after that.

In **TLS 1.3** the client guesses which key exchange the server supports and sends its half at once, in the first message. So one round trip is enough. **TLS 1.2** needs two. The same request with `--tls-max 1.2` took 0.945 s instead of 0.765, exactly one more trip of 180 ms.

There is a new detail here. Current clients add a **post-quantum** key to that first message, to protect today's traffic from tomorrow's computers. It's more than a kilobyte. The packet capture shows the result:

```text
192.0.2.10 > 192.0.2.80.443: Flags [.], seq 1:1449
192.0.2.10 > 192.0.2.80.443: Flags [P.], seq 1449:1582
```

The Client Hello has 1,581 bytes and no longer fits in one packet. Normal software doesn't care. An old firewall that expects the whole hello in one packet may drop it, and then "only new clients can't connect".

Two more facts travel in the hello. **SNI** is the host name, so that one address can serve many sites. **ALPN** is the list of HTTP versions that the client speaks, so choosing HTTP/2 costs no extra trip.

### HTTP/1.1, 2 and 3

The meaning of a request is the same in all three. What changes is how requests share a connection.

| Version | Runs over | Many requests at once |
| --- | --- | --- |
| HTTP/1.1 | TCP and TLS | One after another per connection, so clients open several (browsers up to 6) |
| HTTP/2 | TCP and TLS | Many **streams** in one connection |
| HTTP/3 | QUIC, on UDP | Many streams, each with its own order |

With 30 small calls on the 180 ms line, HTTP/1.1 with six connections needed 1.66 s. HTTP/2 needed 1.15 s with one connection.

HTTP/2 has one weakness. TCP delivers bytes strictly in order. If one packet is lost, everything behind it waits, also the bytes of other requests. This is **head-of-line blocking**.

HTTP/3 removes that, because QUIC knows the streams and only the one with the missing packet waits. It also combines the transport and TLS handshakes in one round trip, and a connection can survive the change from Wi-Fi to mobile data.

The client has to learn that a server speaks HTTP/3. It reads that from an `Alt-Svc` header on an earlier response, or from a DNS record of type `HTTPS`. So the first visit often still starts with TCP.

### The download starts slowly

A new connection doesn't know how much the line can carry. TCP starts with about 10 packets, roughly 14 KB, waits for the confirmation, and doubles. This is **slow start**. The same endpoint with different sizes:

| Body | First byte | Total |
| --- | --- | --- |
| 10 KB | 0.777 s | 0.777 s |
| 100 KB | 0.765 s | 1.237 s |
| 1 MB | 0.766 s | 1.813 s |

Going from 10 to 100 KB cost half a second, although the line was fast. On long distances, the size of the first response is counted in round trips.

> [!NOTE]
> **Coming from mobile or backend:** `URLSession` and OkHttp hide all of this behind one call, and both keep connections open for you. You lose that when you create a new session or client for every request. The same mistake is common in backend code that calls another service.

## In practice

### Measure one request

Keep this format in a file, `timing.txt`:

```text
dns      %{time_namelookup}\n
tcp      %{time_connect}\n
tls      %{time_appconnect}\n
request  %{time_pretransfer}\n
first    %{time_starttransfer}\n
total    %{time_total}\n
```

```bash
curl -s -o /dev/null -w @timing.txt https://api.example.com/menu
```

Run it from where the user is, or from a machine in that region. From inside the data centre every network step looks free.

### See what reuse is worth

Give `curl` the same address three times in one command, and it keeps the connection:

```text
new=1 dns=0.180828 tcp=0.361281 tls=0.544892 total=0.764598
new=0 dns=0.000020 tcp=0.000000 tls=0.000000 total=0.219570
new=0 dns=0.000012 tcp=0.000000 tls=0.000000 total=0.221652
```

The second call is more than three times faster, and nobody touched the server. `new` is `%{num_connects}`: how many connections this call had to open. In a healthy client it's 0 for nearly every call.

### Look at the packets

When two teams disagree about who is slow, a packet capture settles it:

```bash
sudo tcpdump -n -i eth0 'host 192.0.2.80 and port 443'
```

```text
23.181405 192.0.2.10.36036 > 192.0.2.80.443: Flags [S]
23.361992 192.0.2.80.443 > 192.0.2.10.36036: Flags [S.]
23.362012 192.0.2.10.36036 > 192.0.2.80.443: Flags [.]
```

`S` is `SYN`, `.` is `ACK`, `P` carries data, `F` closes, `R` is a reset. The gap between the first two lines is the RTT. If you see `S`, `S`, `S` and never `S.`, the packets don't arrive or the answers don't come back.

You don't need the TLS keys for this. Sizes and times are visible, and that's usually enough.

### A limit for every step

One timeout for everything is a poor tool. Each step has its own normal duration, so each deserves its own limit.

| Step | Normal | A sensible limit |
| --- | --- | --- |
| Connect inside one region | a few ms | 1 s or less |
| Connect from a phone | up to a few hundred ms | 5 to 10 s |
| Wait for the first byte | what the endpoint needs | its p99 plus some room |
| Whole call | the sum | what the user will wait |

Check the defaults of your tools. `curl` limits only the connect phase by default, to 300 seconds. OkHttp uses 10 s each for connect, read and write, and no limit for the whole call. `URLSession` waits 60 s for the next data. Nginx waits 60 s to connect to your app and 60 s between two reads.

> [!SENIOR]
> A read timeout counts the silence between two pieces of data, not the whole call. A server that sends one byte every 5 seconds never breaks a read timeout of 10 seconds. If a call must end, set a total deadline too, and pass the remaining time on to the next service.

## Pitfalls and interview traps

> [!TRAP]
> **"The server log says 40 ms, so the problem is on their side."** The log starts when the request arrives and usually ends when the response went to the kernel. DNS, TCP, TLS, a waiting queue in front of the app and the user's line are all missing from it.

> [!TRAP]
> **Reading `curl` fields as durations.** They're moments since the start. `time_starttransfer` of 0.78 does not mean the server needed 0.78 s. Subtract the field before it.

> [!TRAP]
> **"Ping works, so the network is fine."** Ping uses ICMP. It says nothing about port 443, a firewall rule for TCP, or large packets. It also fails on many healthy servers that ignore ICMP. Test the port you need.

> [!TRAP]
> **Raising the connect timeout.** If a server in the same region hasn't answered a `SYN` in 1 second, it almost never answers in 30. A long connect timeout only keeps your threads busy during an outage.

> [!TRAP]
> **"HTTP/3 will fix our latency."** It saves one round trip on a new connection and helps on lossy lines. If the API needs 2 s in the database or the app makes eight calls one after another, users won't notice the difference.

## Interview questions

### Q1. What happens when an app calls https://api.example.com/menu?

First the name becomes an address. The app looks in the local cache, then asks its DNS resolver, which answers from memory or finds out.

Then it opens a TCP connection to port 443: `SYN`, `SYN` and `ACK`, `ACK`. On top of it comes the TLS handshake. The server shows its certificate, the client checks the name, the dates and the chain up to a trusted root, and both agree on keys. In the same step they choose HTTP/2 or 1.1.

Now the HTTP request goes out. Usually it reaches a CDN or load balancer first, which passes it to an application server, which asks a cache or a database. The response comes back the same way, and the connection stays open for the next call.

On a new connection that's four round trips. I like to say this, because it explains why distance and connection reuse matter more than people expect.

### Q2. How many round trips does a new HTTPS connection need before the first byte?

With TCP and TLS 1.3 it's three, plus one for DNS if the name isn't cached. One for the TCP handshake, one for TLS, one for the request itself. TLS 1.2 needs one more.

With HTTP/3 the transport and TLS handshakes are one step, so it's two plus DNS. When the client has talked to this server before, 0-RTT can send the request in the very first packet.

To make it concrete: at 100 ms RTT, a new TLS 1.3 connection waits about 300 ms and a TLS 1.2 one 400 ms, without any server work. On an open connection it's 100 ms. So before I tune handshakes, I check whether the client reuses connections at all.

### Q3. What is keep-alive and why does it matter between services?

Keep-alive means the TCP and TLS connection stays open after a response, so the next request skips the handshakes. In HTTP/1.1 it's the default.

Between services the round trip is short, so people think it doesn't matter. But a TLS handshake costs CPU on both sides, and each closed connection leaves a port in the `TIME_WAIT` state for a minute on the side that closed it. A service that opens thousands of connections a second to one address can run out of local ports.

The usual cause is a new HTTP client for each request. The fix is one shared client with a connection pool. The trade-off is stale connections: the server may close an idle one just as I use it. So the client should drop idle connections earlier than the server does, and retry safe requests once.

### Q4. "Connection refused" and "connection timed out": what does each tell you?

Refused means that a machine answered with a reset: nothing listens on that port. The route and the return path work. I look at the target itself: did the process crash, is it on another port, or does it listen on `127.0.0.1` only? A firewall can also be set to reject in this way, but that's less common.

Timed out means silence. The packet was dropped or the answer didn't find its way back. I look at firewalls and security groups, the route, and whether the address is still in use.

The time is a clue as well. Refused comes after one round trip. A timeout comes after exactly the limit I configured. So "it fails after 3.00 seconds" already says that nobody answered.

### Q5. What do these numbers tell you?

```text
dns=0.004 tcp=0.006 tls=0.011 first=2.914 total=2.931
```

The network isn't the problem. The name took 4 ms, the connection 2 ms, TLS 5 ms, so the client and the server are close to each other. Then 2.9 seconds pass between sending the request and the first byte. The download is short.

So the time is spent behind the TLS endpoint. That's not automatically my application code. It could be a request waiting in the load balancer's or the app's queue, a connection pool that is empty, a lock in the database, or the slow query itself.

I'd compare it with the app's own log for the same request id. If the app says 40 ms, the request waited before the app saw it. If it says 2.9 s, I open the trace of that request.

### Q6. What does HTTP/2 improve over HTTP/1.1, and what stays a problem?

It puts many requests into one connection as parallel streams. With HTTP/1.1, a connection handles one request at a time, so clients open several connections and requests still queue. HTTP/2 also compresses headers, which helps when each call carries the same long token.

What stays is TCP underneath. TCP promises bytes in order, so one lost packet stops all streams until it's sent again. On a good line I never see it. On a bad mobile line one HTTP/2 connection can be worse than six HTTP/1.1 connections, because only one of the six would stop.

There is an operational side too: one long connection means that a load balancer working on connections sends all requests of that client to the same server.

### Q7. When would you turn on HTTP/3 for an API?

When many users are on mobile networks or far away, because that's where fewer handshake trips and independent streams help. If the CDN offers it as a switch, I'd try it early: the CDN handles the hard part and my origin stays on HTTP/1.1 or 2.

I would not start with it for traffic between services in one data centre. Packet loss is rare there, and connections are reused anyway.

I'd check three things. UDP on port 443 must be open, and some company networks block it, so TCP has to remain as the fallback. My tools must support it, because debugging and load tests change. And I'd measure the p75 and p95 of real users by network type before and after, not a test from the office.

### Q8. What is wrong with this health check?

```bash
curl -sk https://api.example.com/health > /dev/null && echo "healthy"
```

It says healthy in almost every bad situation. `curl` returns success when it gets any HTTP response, so a `500` or `503` counts as healthy. It needs `-f`, or a check of the status code.

`-k` switches off certificate checks. An expired certificate breaks every real user, and this check stays green.

It has no time limit. If the server accepts the connection and never answers, the script hangs, and the next runs pile up. I'd add `--connect-timeout 2 --max-time 5`.

And `-s` hides the reason when it does fail. I'd write `curl -fsS --connect-timeout 2 --max-time 5 -o /dev/null URL`, and let the exit code decide.

### Q9. Is TLS 1.3 0-RTT safe to use?

Only for requests that may run twice. With 0-RTT a returning client sends its request together with the first handshake message, encrypted with a key from the last visit. That saves a whole round trip.

The problem is replay. Somebody who records this first packet can send it again, and the server can't always tell the copy from the original. For `GET /menu` that's harmless. For `POST /payments` it's a second payment.

So servers have it off by default or allow it only for safe methods. A CDN or proxy can mark such requests with the header `Early-Data: 1`, and the app may answer `425 Too Early`, which makes the client repeat it after the handshake. If a team can't explain which endpoints are safe, I leave it off. Connection reuse brings most of the gain without the risk.

### Q10. The p50 of a service is 30 ms, but about one call in a thousand takes just over 5 seconds. What do you suspect?

A fixed number is a timeout, not a slow computation. Five seconds is the default wait of the Linux C library's resolver before it asks DNS again. So a lost or dropped DNS packet is my first suspect.

I'd prove it by logging the phases of the client: name lookup, connect, TLS, first byte. If the name lookup shows 5 s, I look at why packets are lost. Typical reasons are a resolver at its rate limit, a full connection tracking table on the host, or two parallel queries for IPv4 and IPv6 that hit a race.

The quick relief is a local DNS cache on each node and connection reuse, because a call on an open connection asks no name at all. Lowering the resolver timeout to 1 s also helps. But I'd still find the loss, since other UDP traffic suffers too.

> [!SENIOR]
> Round numbers in latency are fingerprints: 1, 2 or 3 s suggest TCP retries, 5 s suggests DNS, 30 s and 60 s are proxy or client limits. Say which one you'd look for, then how you'd confirm it.

### Q11. Your servers are in Virginia. Users in Singapore say the app is slow, and all server metrics are green. What do you do?

I measure from there first, with real user data or a test machine in the region, split into DNS, connect, TLS and first byte. With a round trip of over 200 ms I expect the handshakes to dominate.

Then I go from cheap to expensive. Do the apps reuse connections, and how many calls in a row does the first screen need? Turning five sequential calls into one saves four round trips, about a second, for free.

Next I end TLS near the user, with a CDN or an edge network. The handshakes become short even for responses that can't be cached, because the edge keeps warm connections to my origin. Cacheable content then also comes from the edge.

Only if that isn't enough do I talk about a second region. It solves reads, but it brings data replication, conflict questions and nearly double the operations. I'd want a business reason in numbers before that.

### Q12. How do you set timeouts along a chain of phone, load balancer, service A and service B?

The outer limit must be longer than the inner one, so that the layer closest to the problem gives up first and can answer properly. For example: B gets 1 s, A answers within 3 s, the load balancer waits 10 s, the phone 15 s.

If it's the other way round, the phone gives up while A and B keep working for nobody. Then the user taps again and the load doubles.

Retries belong in this calculation. If A tries B three times with 1 s each, A needs more than 3 s. I'd retry in one layer only, with a small budget. Better still is a deadline: the first service puts "2.4 s left" into a header, and each service stops when the time is over.

I set the numbers from measured p99 values, and I alert on how often each limit is hit. A timeout that never fires is probably too long.

### Q13. After a release, CPU on an internal gateway doubles, but the request rate is the same. The diff only changed the HTTP client library. What happened?

My guess is that connections are no longer reused. The request count is equal, but each request now does a full TLS handshake, and signing is expensive compared with encrypting a small body.

I'd check the rate of new connections, not requests. On the gateway, `connections accepted` against `requests` shows how many requests each connection serves. If that fell from hundreds to 1, that's it. On a client host, `ss -s` would show many sockets in `timewait`.

The usual reasons: the new client is created per request, its pool is too small for the concurrency, or the response body isn't read to the end, so the connection can't go back to the pool.

I'd roll back first, because the gateway is shared. Then I'd fix it and add "requests per connection" to the dashboard, since this regression is invisible in error rates.

## Problem solving

### Problem 1: Name the suspect

Four calls, all measured from the same office. For each, say which step is slow and the first thing you'd check. The normal RTT to all servers is about 20 ms.

```text
A dns=5.012 tcp=5.033 tls=5.056 first=5.101 total=5.102
B dns=0.002 tcp=0.022 tls=0.045 first=0.081 total=9.480
C dns=0.002 tcp=1.024 tls=1.047 first=1.090 total=1.091
D dns=0.002 tcp=0.022 tls=1.940 first=1.982 total=1.983
```

#### Solution

- **A: DNS.** The rest is normal. 5 s and a bit means the first question got no answer. Check the resolver and packet loss on the way to it. `dig` against each configured resolver shows which one is silent.
- **B: the download.** The first byte came after 81 ms, so the server is quick. Then 9.4 s for the body. Check the size first. Then look for a server that streams rows slowly, or a line with little bandwidth.
- **C: TCP connect.** 1.02 s instead of 0.02 means that the first `SYN` was lost and repeated after 1 s. Once is bad luck. If it happens often, look at packet loss or at a server whose queue of waiting connections is full.
- **D: TLS.** The TCP connection was fast, the handshake took 1.9 s. Two trips can't explain that. Check the CPU of the machine that ends TLS, and whether it's doing far more handshakes than usual.

### Problem 2: Save a second without touching the server

A home screen makes 5 calls, one after another, to the same host. Each call creates a new client, so each opens a new connection. The RTT is 120 ms, DNS is cached, the server needs 30 ms per call, TLS is 1.3. How long does the screen wait now, and what are the two cheapest improvements worth?

#### Solution

Now: each call needs TCP, TLS and the request, so 3 trips.

```text
one call   = 3 x 120 + 30 = 390 ms
five calls = 5 x 390      = 1,950 ms
```

**Share one client.** Only the first call opens a connection:

```text
390 + 4 x (120 + 30) = 990 ms
```

**Then send the calls together**, if they don't need each other's results. With HTTP/2 they share the connection:

```text
2 x 120 for the handshakes, then 120 + 30 for all five = 390 ms
```

From 1.95 s to about 0.4 s, and the server does the same work. The second step has a price: five requests now arrive at the same moment, so the server's peak is higher.

If call 2 needs a result of call 1, parallel doesn't work. Then an endpoint that collects the data on the server is the next idea, because the trips there cost about a millisecond.

## Recap

- A new HTTPS connection costs DNS, TCP, TLS and the request: four round trips with TLS 1.3, five with TLS 1.2.
- `curl -w` gives moments, not durations. Subtract neighbours to find the slow step.
- Reusing connections is usually the largest gain, for phones and between services.
- Refused means a machine answered and nobody listens. Silence means a firewall, a wrong route or a lost packet.
- A latency of 5 s and a bit points to DNS, 1 s and a bit to a lost `SYN`.
- HTTP/2 shares one TCP connection, so one lost packet stops all its streams. HTTP/3 separates the streams and saves one trip.
- New connections start slowly: about 14 KB in the first trip, then double.
- Set separate limits for connect, read and the whole call. Outer limits are longer than inner ones.
- Server logs don't contain the user's network time. Measure from where the user is.
