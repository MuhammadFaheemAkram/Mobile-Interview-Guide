---
title: Services, DNS and Traffic
summary: "How a request finds a pod: what a Service really is, what DNS asks behind your back, how traffic enters the cluster, and why new pods sometimes get none of it."
level: core
tags: [kubernetes, networking, services, dns, gateway-api, grpc]
checked: 2026-12-27
---

## Overview

The tax service of a shop runs hot, so the team goes from three pods to six. All six are ready. The CPU graph doesn't move: the old pods are as busy as before, and the new ones do nothing. The checkout service keeps its connection open, as gRPC clients normally do. A test client that does the same, 300 calls on one connection, shows the result:

```text
$ kubectl exec client -- python one.py tax 80 keep
300 tax-6bbcb5c548-2sz9q
```

Six healthy pods, and one of them answered every call. Nothing is broken. A Kubernetes Service spreads **connections**, not requests, and there was only one connection.

This page follows a request to a pod. Pods come and go, and each new one gets a new IP address, so nobody can keep a list by hand. Kubernetes solves this with a few pieces that work together:

- a **Service**: a stable name and address for a changing group of pods
- **cluster DNS**: turns the name into the address
- rules on every node that send the address to a real pod
- a **Gateway** or **Ingress**: the door for traffic from outside

Interviewers like this subject because it shows who has debugged it. They ask what a ClusterIP is, what happens between two pods, how users get in, and why gRPC doesn't balance.

## How it works under the hood

### A Service is a name, an address and a list

```yaml
apiVersion: v1
kind: Service
metadata: { name: tax }
spec:
  selector: { app: tax }
  ports:
    - { name: http, port: 80, targetPort: http }
```

The **selector** says which pods belong to it: all pods with the label `app: tax`. `port` is where callers connect. `targetPort` is where the container listens, as a number or as the name of a container port.

A controller watches the pods and writes the matching ones into **EndpointSlices**, plain lists of IP addresses:

```text
$ kubectl get endpointslices
NAME                 PORTS     ENDPOINTS
tax-kt2f5            8080      10.244.1.6,10.244.2.6,10.244.2.5
bad-selector-wbldm   <unset>   <unset>
```

The second line is a Service with a typing error in its selector. Kubernetes accepts it without a warning, because an empty group is legal. A connection to it is refused at once.

Each address in the slice has conditions. A pod whose readiness probe fails becomes `ready: false` and gets no new connections. Existing ones are not cut.

The address stays in the slice, and this short output doesn't show the condition. So a full list doesn't prove that a pod is ready. `kubectl describe service tax` lists only the ready ones.

> [!NOTE]
> Older articles use `kubectl get endpoints`. That API is deprecated since 1.33. A slice holds up to 100 addresses by default, so one changed pod doesn't resend a list of thousands to every node.

### The address that no machine owns

The Service gets a **ClusterIP**, for example `10.96.15.37`. No network card has this address. It exists only in rules on every node, written by **kube-proxy**, an agent that watches Services and slices. Here are the rules for three pods, shortened:

```text
$ iptables-save -t nat | grep tax:http
KUBE-SERVICES -d 10.96.15.37/32 -p tcp --dport 80 -j KUBE-SVC-GZG2
KUBE-SVC-GZG2 --mode random --probability 0.33333333349 -j KUBE-SEP-BIH4
KUBE-SVC-GZG2 --mode random --probability 0.50000000000 -j KUBE-SEP-AGNA
KUBE-SVC-GZG2                                           -j KUBE-SEP-HXYM
KUBE-SEP-BIH4 -p tcp -j DNAT --to-destination 10.244.1.125:8080
```

Read it like dice. One time in three, take the first pod. Of the rest, one in two takes the second. What is left goes to the third. So each pod gets a third.

**DNAT** means that the kernel replaces the destination address in the packet. The choice is made **once, for the first packet of a connection**. The kernel remembers it in the **conntrack** table, and all later packets follow. That is the whole reason for the opening of this page.

kube-proxy never touches your data. It only writes rules, and the kernel does the work. Its modes differ in how they store them:

| Mode | State in December 2026 |
| --- | --- |
| `iptables` | Still the default on Linux; slow to update with many thousands of Services |
| `nftables` | Stable since 1.33, scales better, the one to move to |
| `ipvs` | Deprecated since 1.35, planned to go. Don't choose it |

Some network plugins, such as Cilium, can replace kube-proxy and do the same with eBPF programs in the kernel.

### The Service types

| Type | What you get | Use it for |
| --- | --- | --- |
| `ClusterIP` | An address inside the cluster | Nearly everything |
| Headless (`clusterIP: None`) | DNS returns the pod addresses themselves | Databases, gRPC clients |
| `NodePort` | A port from 30000 to 32767 on every node | Labs, or behind your own balancer |
| `LoadBalancer` | A cloud load balancer in front | The door of the cluster, TCP services |
| `ExternalName` | A DNS alias to a name outside | Rarely: TLS and `Host` keep the old name |

They build on each other. A `LoadBalancer` Service normally has a NodePort, and that has a ClusterIP. Every `LoadBalancer` Service usually costs one real load balancer, so thirty public services should not be thirty of them.

With `externalTrafficPolicy: Cluster`, the default, any node may accept the traffic and pass it to a pod on another node. The pod then sees the node's address, not the user's. `Local` keeps the user's address and saves the extra hop. But then only nodes with such a pod may take traffic, so the load can be uneven.

### DNS, and six questions too many

Every pod gets a resolver file like this. The namespace here is `shop`:

```text
search shop.svc.cluster.local svc.cluster.local cluster.local
nameserver 10.96.0.10
options ndots:5
```

The full name of a Service is `tax.shop.svc.cluster.local`. Thanks to the `search` list, `tax` is enough in the same namespace, and `tax.shop` from another one.

`ndots:5` has a hidden price. It means: if a name has fewer than five dots, try all the search endings **first**. A small logger between a pod and the DNS server shows what one lookup of an outside name does:

```text
A    api.example.com.shop.svc.cluster.local   NXDOMAIN
AAAA api.example.com.shop.svc.cluster.local   NXDOMAIN
A    api.example.com.svc.cluster.local        NXDOMAIN
AAAA api.example.com.svc.cluster.local        NXDOMAIN
A    api.example.com.cluster.local            NXDOMAIN
AAAA api.example.com.cluster.local            NXDOMAIN
A    api.example.com                          the real question
AAAA api.example.com                          the real question
```

One lookup, eight queries (A is IPv4, AAAA is IPv6). Even `tax.shop.svc.cluster.local` has only four dots, so it takes the same detour. A dot at the end, `api.example.com.`, means "this name is complete" and needs two queries.

For most services this doesn't matter. For one that opens thousands of outside connections a second, DNS becomes the bottleneck, and lost UDP packets show up as strange waits of 5 seconds, a common resolver timeout. The fixes, in order: reuse connections, add the final dot or set `ndots: 2` in the pod's `dnsConfig`, and run a DNS cache on every node (NodeLocal DNSCache).

Test `ndots: 2` with the names that you use. On Alpine images, `tax.shop.svc` then stops working, while `tax`, `tax.shop` and the full name still do.

### How users get in

```mermaid
flowchart TD
  P["Phone"] --> LB["Cloud load balancer"]
  LB --> G["Gateway proxy pods"]
  G --> R{"Host and path?"}
  R -->|/tax| T["Tax pod"]
  R -->|/orders| O["Orders pod"]
```

One load balancer passes everything to a few **proxy** pods (Envoy, NGINX, or the cloud's own balancer plays this part). The proxy ends TLS, reads the host and path, and picks a pod. Most proxies read the EndpointSlices themselves and connect straight to pod addresses. So here the choice is made **for each request**, not for each connection.

There are two APIs to configure such a proxy:

- **Ingress**, the old one: hosts, paths, TLS. Everything else needs annotations that only one product understands. It still works and isn't going away, but it gets no new features.
- **Gateway API**, the new one: weights, header matches, redirects, gRPC, TCP, and a split of duties. The platform team owns the `Gateway` (addresses, ports, certificates), and each application team owns its `HTTPRoute`.

Both are only descriptions. Without a controller that reads them, nothing happens. And don't confuse the Ingress API with **ingress-nginx**, the most popular controller: that one was retired in March 2026 and gets no security fixes. Old installations go on working, which is exactly why people miss it.

### Who may talk to whom

By default every pod can reach every other pod, in all namespaces. A **NetworkPolicy** changes that for the pods it selects: once a pod is selected for incoming traffic, only what some policy allows can come in. Policies only add permissions. There is no deny rule and no order.

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: tax-from-checkout }
spec:
  podSelector: { matchLabels: { app: tax } }
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector: { matchLabels: { app: checkout } }
      ports: [{ protocol: TCP, port: 8080 }]
```

The port is the pod's port, not the Service's, because the address was already replaced. The network plugin does the enforcing, and the API server doesn't check that. This file was tested on a cluster whose plugin couldn't install its rules: the policy was created, listed and completely ignored, and another pod still got `200`. Always test the refusal, not only the permission.

## In practice

### Seeing the balance with your own eyes

This is the client from the opening, shortened so that it prints only the counts. The pods answer with their own name, and there are three ways to connect:

```python
import http.client, socket, sys
from collections import Counter

host, port, mode = sys.argv[1], int(sys.argv[2]), sys.argv[3]
seen = Counter()

def call(conn):
    conn.request("GET", "/")
    seen[conn.getresponse().read().decode()] += 1

if mode == "keep":                      # one connection for all calls
    conn = http.client.HTTPConnection(host, port)
    for _ in range(300):
        call(conn)
elif mode == "new":                     # a new connection for each call
    for _ in range(300):
        call(http.client.HTTPConnection(host, port))
else:                                   # one connection per pod, in turn
    ips = sorted({a[4][0] for a in socket.getaddrinfo(host, port)})
    conns = [http.client.HTTPConnection(ip, port) for ip in ips]
    for i in range(300):
        call(conns[i % len(conns)])

print(*[n for _, n in seen.most_common()])
```

Six pods, 300 calls. `tax` is a normal Service, and `tax-pods` is a headless one with the same selector:

```text
$ python one.py tax 80 keep
300
$ python one.py tax 80 new
57 56 49 47 46 45
$ python one.py tax-pods 8080 pods
50 50 50 50 50 50
```

The second line balances, but pays for a TCP and perhaps a TLS handshake each time. The third is what a gRPC client does with a headless Service (`dns:///tax-pods:8080`) and the `round_robin` policy: it opens one connection to each pod and takes turns.

That needs a partner. A gRPC client looks up DNS again only when a connection breaks. So let the server close connections after a maximum age, for example 5 minutes. Without it, pods that were added later can stay unknown for days. In a test with real gRPC clients, three added pods got calls within half a minute when connections had a maximum age of 8 seconds. Without the limit they got none.

The third way out is a proxy, a gateway or a service mesh, that balances each call. It costs one more hop, and no client has to be set up correctly.

The same problem exists with HTTP keep-alive pools, database poolers and WebSockets. The more long-lived the connection, the less a Service balances.

### A canary with the Gateway API

A **canary** sends a small part of the traffic to a new version. The platform team's gateway holds the address and the certificate:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: public
  namespace: edge
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt
spec:
  gatewayClassName: example-class
  listeners:
    - name: https
      hostname: shop.example.com
      port: 443
      protocol: HTTPS
      tls:
        mode: Terminate
        certificateRefs: [{ name: shop-tls }]
      allowedRoutes:
        namespaces: { from: Selector, selector: { matchLabels: { public: "yes" } } }
```

The application team writes only this, in its own namespace:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: orders, namespace: shop }
spec:
  parentRefs: [{ name: public, namespace: edge }]
  hostnames: ["shop.example.com"]
  rules:
    - matches: [{ path: { type: PathPrefix, value: /orders } }]
      backendRefs:
        - { name: orders-v1, port: 80, weight: 95 }
        - { name: orders-v2, port: 80, weight: 5 }
```

The namespace `shop` needs the label `public: "yes"`, or the gateway ignores this route.

**cert-manager** is an add-on that asks a certificate authority for the certificate, stores it in the Secret `shop-tls` and renews it in time. It reads the annotation and the listener's `hostname`. Two things to know: its Gateway support must be switched on, and the Gateway API types themselves are installed separately, because they aren't part of core Kubernetes.

### Reading a failure from its sound

How a connection fails tells you where to look:

| You see | It usually means |
| --- | --- |
| Name not found | Wrong name or namespace, or DNS itself is down |
| Refused at once | No ready pods, wrong `targetPort`, or the app listens on `127.0.0.1` |
| Timeout after seconds | Packets are dropped: NetworkPolicy, security group, routing |
| 502 or 503 from the proxy | The proxy works, its backend doesn't |

Then walk the path from the inside out: call the pod's IP, then the Service, then the public name. The first step that fails is the broken one.

> [!NOTE]
> **Coming from mobile or backend:** a Service is close to a dependency injection container. Callers ask for "tax" and never learn which instance answers. The difference is that the choice lasts as long as the connection.

## Pitfalls and interview traps

> [!TRAP]
> **"The Service balances requests."** It balances connections, at random, at the moment they open. With gRPC, keep-alive or WebSockets, one pod can carry everything. This is the most asked follow-up question of the subject.

> [!TRAP]
> **Selector and labels that differ by one letter.** Everything is accepted, all pods are green, and callers get "connection refused". `kubectl get endpointslices` shows the empty list in one second.

> [!TRAP]
> **A NetworkPolicy for outgoing traffic that forgets DNS.** The pod may talk to the database, but it can no longer look up its name. Allow port 53, UDP and TCP, to the DNS pods in the same change.

> [!TRAP]
> **Believing a NetworkPolicy because it exists.** The API server stores it even if no plugin enforces it. Prove it with a connection that must fail.

## Interview questions

### Q1. What is a Kubernetes Service, and why do we need one?

It is a stable name and address in front of a group of pods. Pods are replaced all the time, on every deploy and every node problem, and each new one gets a new IP address. A caller can't follow that.

The Service has a selector, for example `app: tax`. A controller keeps a list of the pods with that label, and whether each is ready, in objects called EndpointSlices. DNS turns the Service name into one virtual address, and rules on every node send a connection to one of the ready pods.

So three things can go wrong separately: the name, the list and the rules. When someone tells me "the Service doesn't work", I look at the list first. If it is empty, the selector matches no running pod. If no address in it is ready, the problem is the readiness probe. In both cases I needn't look at the network at all.

### Q2. What does kube-proxy do? Does traffic pass through it?

In all current Linux modes, no. kube-proxy is an agent on each node that watches Services and EndpointSlices, and writes rules into the kernel. The kernel then changes the destination of each new connection from the Service address to a pod address.

That has two results. If kube-proxy stops, existing rules go on working, but they get old: new pods receive nothing and dead pods still get connections. And kube-proxy can't do anything smart, such as retries or balancing by request, because it never sees a request.

On Linux the default mode is still iptables. nftables is the better choice for big clusters, and IPVS is deprecated since version 1.35. Some network plugins replace kube-proxy completely with eBPF.

### Q3. ClusterIP, NodePort, LoadBalancer, headless: when do you use each?

ClusterIP is my default: reachable only inside the cluster.

LoadBalancer asks the cloud for a real load balancer. I use it once for the gateway, and for things that aren't HTTP, such as an MQTT broker. One for each service gets expensive and spreads the TLS setup over many places.

NodePort opens a high port on every node. I rarely use it directly, but it's often the layer below a load balancer.

Headless means no virtual address. DNS returns the addresses of all pods, and the client chooses. I use it for StatefulSets, where clients need one particular member such as the primary database, and for gRPC clients that balance themselves.

### Q4. Why does gRPC balance badly on Kubernetes, and what do you do?

gRPC runs on HTTP/2 and sends all calls over one long connection. A Service picks a pod only when a connection opens. So one client talks to one pod for hours, and pods added later get no traffic from it.

First I'd confirm it: request count per pod, not CPU average.

Then there are three fixes. A headless Service with the client's `round_robin` policy, so the client connects to every pod. A maximum connection age on the server, so clients reconnect and find new pods. Or a proxy that understands HTTP/2 and balances each call: a gateway or a service mesh.

For a few services in one language I take the first two together. With many teams and languages I prefer the proxy, because one wrong client setting is enough to bring the problem back.

### Q5. A pod in namespace `shop` calls `http://tax`. Walk me through it.

The resolver adds the first search ending and asks the cluster DNS for `tax.shop.svc.cluster.local`. CoreDNS knows all Services and answers with the ClusterIP, say 10.96.15.37.

The app opens a TCP connection to that address, port 80. Before the packet leaves the node, a kernel rule picks one ready pod at random and replaces the destination with, for example, 10.244.1.8 port 8080. The kernel remembers this choice for the connection.

The network plugin brings the packet to the right node, by routing or in a tunnel. The pod sees the caller's pod address as the source. Answers come back the same way, and the kernel puts the Service address back in, so the app never notices.

If a NetworkPolicy selects one of the two pods, the plugin checks it on the way.

### Q6. What is `ndots:5`, and when does it hurt?

It's a resolver setting that Kubernetes puts in every pod. A name with fewer than five dots is first tried with each search ending, and only then as written. That makes short Service names work.

The price: a lookup of `api.example.com` produces eight queries instead of two, because three wrong names are asked first, each for IPv4 and IPv6.

It hurts when a service opens many outside connections. DNS load is several times higher than expected, and lost UDP packets turn into waits of seconds.

I'd fix the cause first, which is usually a client without connection reuse. Then I'd set `ndots: 2` for that workload, or write the name with a dot at the end. For the whole cluster I'd add a DNS cache on each node. I wouldn't change `ndots` everywhere without a test. On Alpine images, a name such as `tax.shop.svc` stops working with 2, because its C library then skips the search list.

### Q7. Ingress or Gateway API? What would you choose today?

For new work, the Gateway API. Ingress describes hosts, paths and TLS, and nothing more. Weights, header matches, timeouts and gRPC all went into annotations that differ per product, so moving to another controller meant a rewrite.

The Gateway API has these in the specification. It also splits ownership: the platform team owns the Gateway with addresses and certificates, and each team owns its routes. A shared cluster needs that split.

I wouldn't rush a working Ingress setup, as the API is stable. But I'd check the controller today. If it is ingress-nginx, it was retired in March 2026 and gets no security fixes, and it sits directly on the internet. That is a planned migration with a date.

### Q8. What is wrong with this NetworkPolicy? Only the web pods of the `front` namespace should reach the API.

```yaml
spec:
  podSelector: { matchLabels: { app: api } }
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector: { matchLabels: { team: front } }
        - podSelector: { matchLabels: { app: web } }
```

The two selectors are two list items, and items are joined with **or**. This allows every pod in namespaces labelled `team: front`, plus every pod with `app: web` in the API's own namespace.

To mean "web pods in that namespace", both must stand in one item, so the second line loses its dash:

```yaml
        - namespaceSelector: { matchLabels: { team: front } }
          podSelector: { matchLabels: { app: web } }
```

One character, and no error message. So I test policies: one connection that must work and one that must fail, in the pipeline. I'd also name a port, because this version opens all of them.

### Q9. Users get errors for a few seconds during every deploy. The new pods are healthy. Where do you look?

At the moment when old pods stop. Two things happen at the same time: the pod gets SIGTERM, and its address is removed from the EndpointSlice. The removal has to reach every node and every proxy, and that takes a moment. A pod that closes its port at once refuses connections that are still being sent to it.

The fix is to go on serving for some seconds after the signal, usually with a short `preStop` sleep, and then to finish the open requests within the grace period.

I'd also check three more things: a readiness probe that passes too early, a cloud load balancer that has its own, slower list of targets, and long connections. Readiness only stops new connections, so a client with a pool keeps talking to the old pod until that closes the connection properly.

### Q10. Cross-zone traffic is a visible line on your cloud bill. What can Kubernetes do about it?

First I measure which pairs of services cause it, from flow logs or mesh metrics. Usually it is two or three talkative pairs.

A Service picks any pod, so with three zones about two thirds of calls cross a border. `trafficDistribution: PreferSameZone` tells kube-proxy to prefer pods in the caller's zone, and to use others only when the zone has none.

The danger is balance. If one zone has most of the callers but few of the pods, those pods are overloaded while others rest. So I combine it with an even spread of pods over zones, and I watch load per zone afterwards.

I'd also look outside Services: a database primary sits in one zone whatever we do, and often compression or a smaller answer saves more than clever routing. I'd compare the saving with the risk before touching a critical path.

### Q11. You must move 40 applications off a retired ingress controller. How?

I treat it as a traffic migration, not as a YAML conversion.

First an inventory: which annotations are really used. Rewrites, regular expressions, body size limits and sign-in snippets are the hard ones. Behaviour that nobody wrote down matters too, such as automatic redirects for a missing slash.

Then I run the new gateway next to the old one, with its own load balancer. I replay typical requests against both and compare status codes, headers and redirects.

I move one unimportant host first, by DNS with a low TTL or by weights, then groups of hosts, most important last. Rollback is the DNS record, so the old controller stays until traffic on it is zero for some days.

I'd give teams a template and do the first five with them. And I'd put a date on it, because an unpatched proxy on the internet is a security risk that grows.

> [!SENIOR]
> Say what you would measure: requests on the old load balancer per host. "Everybody told us they have moved" is not the same as zero requests.

## Problem solving

### Problem 1: The DNS server that melts at noon

A payment service calls `api.example.com` 1,500 times a second. It opens a new connection each time. The two CoreDNS pods are at their CPU limit, and some payments take exactly 5 seconds longer. Estimate the DNS load, and give a fix for today and one for good.

#### Solution

Each new connection needs a lookup, and each lookup of this name is 8 queries with `ndots:5`:

- now: 1,500 x 8 = **12,000 queries a second**
- with `api.example.com.` or `ndots: 2`: 1,500 x 2 = 3,000
- with a pool of 100 connections that live for a minute: under 2 lookups a second

The 5 seconds are the resolver's timeout: a UDP packet was dropped, and the client waited before it asked again.

Today: set `ndots: 2` in the pod's `dnsConfig` and restart it. That takes three quarters of the load away with one small change, and it touches only this service. More CoreDNS pods help too.

For good: reuse connections. That also saves a TCP and TLS handshake for each payment, which is worth more to the user than the DNS time. Then add an alert on CoreDNS latency and errors, because this will come back with the next service.

### Problem 2: Which layer is broken?

An app team says "the cluster network is down". You run four checks from a debug pod. What do you conclude?

```text
curl http://10.244.2.5:8080/     (pod IP)          200
curl http://orders/              (Service)         connection refused
nslookup orders                                    10.96.41.7
kubectl get endpointslices                         orders-x7k2p  8000  10.244.2.5
```

#### Solution

The network is fine. The pod answers on its own address at port **8080**, DNS works and the endpoint list isn't empty. But the list says port **8000**. The Service sends connections to a port where nobody listens, and the pod's kernel refuses them.

So `targetPort` in the Service is wrong, or the app's port changed from 8000 to 8080 in the last release and nobody updated the Service.

The fix is one line. The better fix is to name the port in the container (`name: http`) and to write `targetPort: http`, so that the number exists in one place only.

"Refused at once" although the endpoints are ready nearly always means a port problem. A real network problem looks like a timeout.

## Recap

- A Service is a stable name and address. A controller keeps the list of its pods, ready or not, in EndpointSlices.
- The ClusterIP exists only as kernel rules. The pod is chosen once, when a connection opens.
- Long connections don't balance: use a headless Service with `round_robin`, a maximum connection age, or a proxy that balances each call.
- `ndots:5` turns one outside lookup into eight queries. Reuse connections, or lower it for that workload.
- Outside traffic comes through one load balancer to proxy pods, described by the Gateway API. ingress-nginx is retired since March 2026.
- Default is "everyone may talk to everyone". NetworkPolicies only add permissions, need a plugin that enforces them, and must be tested with a refusal.
- Refused means no pod or a wrong port. A timeout means dropped packets. Name not found means DNS.
- Test from the inside out: pod IP, Service, public name.
