---
title: DNS and Certificates in Operation
summary: "Who answers a DNS question and who keeps an old answer, how to move a service without losing users, and how certificates get issued, renewed and forgotten now that they live for 200 days, soon 47."
level: core
tags: [networking, dns, ttl, tls, certificates, acme]
checked: 2026-12-27
---

## Overview

At three in the morning, every app shows a network error. The certificate has expired. But the renewal ran a month ago, and its log says "success". So which is true? Ask the file, then ask the server:

```text
$ openssl x509 -in live.pem -noout -enddate
notAfter=Feb 25 03:59:59 2027 GMT

$ echo | openssl s_client -connect api.example.com:443 \
    -servername api.example.com 2>/dev/null | openssl x509 -noout -enddate
notAfter=Dec 27 02:59:59 2026 GMT
```

Both. The new certificate is on the disk. Nginx read the old one when it started, keeps it in memory, and nobody told it to reload.

DNS has the same kind of trouble: the right answer exists, but somebody still holds the old one. That's why the two share a page.

**DNS** is the phone book that turns `api.example.com` into an address. Its answers are copied into many caches, each with an end time, the **TTL**. A **certificate** is a signed statement: "this public key belongs to `api.example.com`, until this date". Clients check it at every new connection.

Neither needs attention on a normal day. Both can take down everything at once, since every request starts with them.

Interviewers ask how a name is resolved and how you'd move a service to a new address. Then they turn to certificates, because lifetimes are shrinking and manual renewal is ending.

## How it works under the hood

### Who answers a DNS question

```mermaid
flowchart TD
  A["App"] --> R["Resolver, with a cache"]
  R -->|1| T["Root: ask com"]
  R -->|2| C["com: ask ns1"]
  R -->|3| N["ns1: 192.0.2.80"]
```

There are two kinds of DNS server, and mixing them up causes most confusion.

A **resolver** answers for everybody and knows nothing by itself. It asks others and caches the result. Your phone company runs one, so does every cloud network, and there are public ones.

An **authoritative** server knows the truth for certain names, its **zone**. That's what you edit in Route 53 or at your DNS provider.

If the cache is empty, the resolver walks down the tree. The servers of `com` don't know the address. They answer with a **referral**, "ask these two":

```text
$ dig @ns.com api.example.com +norecurse
;; flags: qr; QUERY: 1, ANSWER: 0, AUTHORITY: 2, ADDITIONAL: 2
;; AUTHORITY SECTION:
example.com.      172800 IN NS ns1.example.com.
example.com.      172800 IN NS ns2.example.com.
;; ADDITIONAL SECTION:
ns1.example.com.  172800 IN A  192.0.2.81
...
```

No answer, two name servers, and the address of one of them. (These examples come from a small test tree, so the server names are invented.)

### The records you'll meet

| Type | Says | Watch out |
| --- | --- | --- |
| A, AAAA | IPv4, IPv6 address | A dead AAAA slows some clients only |
| CNAME | "This name is another name" | Not allowed next to other records |
| NS | Who is authoritative | Exists in the parent zone too |
| MX | Where mail goes | Easy to forget in a move |
| TXT | Free text: SPF, ownership proofs | Often nobody knows whose it is |
| CAA | Which CAs may issue certificates | A wrong one blocks renewals |

The CNAME rule has a consequence. The bare domain, `example.com`, always has NS and SOA records, so it can't have a CNAME. To point it at a load balancer or CDN with only a name, use your provider's own feature, called alias or flattening. It looks up the target and answers with plain addresses.

### TTL: how long the old answer lives

The number in each record is its TTL in seconds. A resolver may reuse the answer until it reaches zero. Here's a cache at work. The record has a TTL of 3600, and between the two questions somebody changes the address:

```text
$ dig @resolver api.example.com
api.example.com.  3600  IN  A  192.0.2.80

  ... 7 seconds later, the record is changed to 198.51.100.40 ...

$ dig @resolver api.example.com
api.example.com.  3593  IN  A  192.0.2.80
$ dig @ns1.example.com api.example.com
api.example.com.  3600  IN  A  198.51.100.40
```

The truth has changed. The resolver counts down from 3593 and will repeat the old answer for almost an hour. Nothing "propagates": nobody sends the new value anywhere. Old copies simply run out, each at its own time.

Here's a whole move, minute by minute:

```play
dns-change
```

Resolvers cache the answer "this name doesn't exist" as well. This is **negative caching**. Ask for a name one minute too early, and you've planted a problem:

```text
$ dig @resolver new.example.com          status: NXDOMAIN
  ... the record is created ...
$ dig @resolver new.example.com          status: NXDOMAIN
$ dig @ns1.example.com new.example.com   192.0.2.80
```

How long this lasts comes from the zone's SOA record. The limit is the smaller of its TTL and its last number, often 300 to 3600 seconds.

### More caches after the resolver

Even with a TTL of 60, some clients keep going to the old address for hours. The TTL ends in the resolver, but the program above it may not care.

- An **open connection** never asks DNS again. A pool with long-lived connections stays on the old server until someone closes them.
- **Proxies** such as Nginx look up a fixed name in `proxy_pass` once, when they load the configuration.
- Some **runtimes and libraries** have a cache of their own.

So an old address needs to work much longer than the TTL says.

### Split horizon: one name, two answers

Many companies answer the same name differently inside and outside:

```text
$ dig @public-dns   api.example.com +short     198.51.100.40
$ dig @internal-dns api.example.com +short     10.20.1.15
```

Internal traffic stays private, and code uses one name everywhere. The cost is confusion: "it works for me" now depends on the VPN. When you debug, always write down **which resolver** you asked.

### What a client checks in a certificate

A certificate connects a name, a public key and two dates, and carries the signature of a **certificate authority** (CA). The client checks four things:

1. **Name**: is the host in the list of names (SAN)?
2. **Dates**: is it valid right now? A wrong clock on the client fails here.
3. **Chain**: does a line of signatures lead to a root that I trust?
4. **Key**: can the server prove that it holds the private key?

The chain normally has three parts. The root is built into the phone. It signed an **intermediate** certificate, and that one signed yours. The server must send its own certificate **and** the intermediate. That's why the file is called `fullchain.pem`.

> [!NOTE]
> **Coming from mobile or backend:** Android doesn't go looking for a missing intermediate, while iPhones and most desktop browsers often fetch it or already know it. So "works in the browser, fails in the Android app with a trust anchor error" usually means that the server sends an incomplete chain.

### How a certificate is issued today

**ACME** is the protocol behind Let's Encrypt, and other CAs speak it too. A client on your side asks for a certificate, and the CA answers: prove that you control this name.

| Proof | What you do | Good for |
| --- | --- | --- |
| HTTP-01 | Serve a token on port 80 | One public web server |
| DNS-01 | Put a token in a TXT record | Wildcards, private services, many servers |
| TLS-ALPN-01 | Answer in a special TLS handshake | Proxies that do it themselves |

DNS-01 is the most flexible. But the machine that renews now needs permission to change your DNS, and that's a powerful key. Limit it to the one record it needs, `_acme-challenge`.

### Lifetimes are shrinking

Public certificates have a maximum lifetime, set by browsers and CAs together:

| Issued from | Maximum |
| --- | --- |
| 15 March 2026 | 200 days |
| 15 March 2027 | 100 days |
| 15 March 2029 | 47 days |

Let's Encrypt is ahead of this. Its default is 90 days now, 64 days from 10 February 2027 and 45 days from 16 February 2028. It also offers certificates for six days.

Why? A stolen key is useful until the certificate ends. Taking back a certificate early (**revocation**) never worked well, because many clients don't check. A short life solves it without a check.

The practical meaning: a person with a calendar can't do this any more. Good clients renew when a third of the lifetime is left, or ask the CA for the right moment (**ARI**). A script with "every 60 days" written in it breaks when the lifetime is 45.

## In practice

### Move a service to a new address

The order matters more than the commands.

1. **Days before:** lower the TTL of the record from 3600 to 60. Then wait at least the **old** TTL, because caches still hold the record with the old number.
2. **Build the new side** and test it without DNS, with the real name:

```bash
curl --resolve api.example.com:443:198.51.100.40 https://api.example.com/health
```

3. **Certificate first.** The new server needs a valid one before the first user arrives. HTTP-01 doesn't help here, since the name still points to the old server. Use DNS-01 or copy the current one.
4. **Change the record.** Watch the traffic on both sides.
5. **Keep the old side running** until its access log is quiet. Let it forward requests to the new side, so that late users see the same data.
6. **Raise the TTL again**, and only then switch the old one off.

Rollback is the same step backwards, and it takes one TTL. That's the real reason for lowering it.

> [!SENIOR]
> The address is the easy part of a migration. Ask what happens to writes while both sides get traffic. Either both use the same database during the change, or the old side becomes a plain proxy. If the plan says "DNS propagates and then everybody is on the new one", it has no answer for the hours in between.

### Look at a live certificate

```bash
echo | openssl s_client -connect api.example.com:443 \
  -servername api.example.com -showcerts
```

Read the chain and the last line:

```text
Certificate chain
 0 s:CN = api.example.com
   i:CN = Example Issuing CA
   ...
   v:NotBefore: Nov 27 04:00:00 2026 GMT; NotAfter: Feb 25 03:59:59 2027 GMT
...
Verify return code: 21 (unable to verify the first certificate)
```

`s` is the subject, `i` the issuer. There's only entry 0, so the intermediate is missing. With the full chain you see 0 and 1, and `Verify return code: 0 (ok)`.

`-servername` sets the **SNI**, the host name in the first message. One address can serve many sites, and the server chooses the certificate by this name. Leave it out, and you get the default one and debug the wrong problem:

```text
$ echo | openssl s_client -connect api.example.com:443 -noservername \
    2>/dev/null | openssl x509 -noout -subject
subject=CN = shop.example.com
```

### Renew, reload, then check from outside

Certbot runs a hook after each successful renewal. That's the place for the missing step:

```bash
certbot certonly --webroot -w /var/www/acme -d api.example.com \
  --deploy-hook "nginx -t && systemctl reload nginx"
```

One detail catches careful teams. `certbot renew --dry-run` does **not** run deploy hooks by default. The dry run is green, and the hook has a typing error. Add `--run-deploy-hooks` to test it too.

Then monitor what clients see, not the file and not the log of the job:

```bash
echo | openssl s_client -connect api.example.com:443 \
  -servername api.example.com 2>/dev/null |
  openssl x509 -noout -checkend 1209600 || echo "less than 14 days left"
```

`-checkend` takes seconds, and 1209600 is 14 days. Choose the limit so that a healthy renewal never triggers it. With 90 days and renewal at 30, an alert at 20 means the renewal has failed for ten days, and you still have time. With 45 days, renewal is at 15, so the limit has to be lower, for example 7.

Let's Encrypt stopped its reminder mails in June 2025. If you don't watch the date yourself, nobody does.

### When both sides show a certificate

In normal TLS only the server proves who it is. In **mutual TLS** (mTLS) the client has a certificate too. It's used between services, and by some banks and partners.

```nginx
ssl_client_certificate /etc/nginx/clients-ca.pem;
ssl_verify_client on;
```

A caller without a certificate gets a clear answer from Nginx, and one with it gets through:

```text
400 Bad Request
No required SSL certificate was sent

hello CN=billing
```

mTLS says **who** is calling. Whether `billing` may do this is still a decision of your code. Use a private CA for it: Let's Encrypt removed the "client" purpose from its certificates in 2026.

## Pitfalls and interview traps

> [!TRAP]
> **"We changed DNS, now we wait 48 hours for propagation."** Nothing is being sent around. Each cache ends after the TTL it received. If you lowered the TTL in time, most clients move in minutes. The famous two days fit the TTL of NS records in the parent zone, so they matter when you change the DNS provider.

> [!TRAP]
> **Lowering the TTL at the moment of the change.** Resolvers still hold the old record with the old TTL. The lower number helps only those who ask after you set it.

> [!TRAP]
> **"The renewal job is green, so we're safe."** The job writes a file. The server must load it, every server behind the load balancer must have it, and the chain must be complete. Only a check from outside covers all of it.

> [!TRAP]
> **Switching off the check.** `curl -k`, `verify=False`, a trust manager that accepts everything: the error is gone, and so is the protection, for anyone between you and the server. Such lines have a habit of reaching production. Add the right CA to the client instead.

> [!TRAP]
> **DNS as a fast failover.** Even at a TTL of 60 you need time to notice, change the record and wait. Some clients ignore the TTL. Between machines, use a load balancer. DNS failover is for regions.

> [!TRAP]
> **A dangling CNAME.** You delete the CDN or storage bucket, but `promo.example.com` still points to its name. If someone else can register that name at the provider, they serve pages under your domain. Remove the DNS record first, then the resource.

## Interview questions

### Q1. How is a domain name resolved to an address?

The app asks the operating system, which looks in its own cache and hosts file and then asks a resolver. In a company or a cloud that's an internal server, at home it's the provider's.

If the resolver has the answer in its cache, that's the end. If not, it starts at the root servers, which point to the servers for `com`. Those point to the authoritative name servers of `example.com`. The third one gives the address. The resolver stores each step with its TTL, so next time it skips most of them.

The resolver knows only copies, the authoritative server has the truth. So when two people see different addresses, I ask the authoritative server directly and compare.

### Q2. When do you use a CNAME, and why not on the bare domain?

A CNAME says that one name is an alias of another. I use it when somebody else controls the address, for example a CDN or a load balancer. They can change their addresses, and I don't have to follow.

The standard says that a name with a CNAME can't have other records. The bare domain always has NS and SOA records, and often MX for mail. So a CNAME there is invalid, and mail would be the first thing to break.

DNS providers solve it with an alias record, or flattening. They resolve the target themselves and return plain A records. In Route 53 an alias to AWS resources also costs nothing per query. Its limit is that it isn't part of the DNS standard, so it doesn't move with me to another provider.

### Q3. How do you choose a TTL?

It's a trade between control and dependency. A short TTL lets me change things quickly. A long one means fewer lookups, and users survive a short outage of my DNS provider, since they already have the answer.

For addresses that I might need to change in an incident, I use 60 to 300 seconds. For stable records such as MX or NS, an hour to a day. Below 60 seconds I gain little, because noticing a problem takes longer, and some resolvers don't honour very small values.

Before a planned move I lower it at least one old TTL in advance, and raise it afterwards. I also remember that TTL is only the resolver's limit. Clients with open connections don't look at it at all.

### Q4. A colleague created a new record ten minutes ago. It works for you, but not for them. Why?

They probably asked too early. When they tried the name before it existed, the resolver stored "doesn't exist". This negative answer is cached too, for a time that the zone's SOA record defines. I asked later or through another resolver, so I got the real one.

I'd prove it with two `dig` commands: one to the authoritative server, which shows the record, and one to their resolver, which says `NXDOMAIN` with a TTL that counts down.

Then we wait, or clear the cache if we own the resolver. For the future: create the record first, then deploy what uses it. In automation this is a common race. A pipeline creates a record and tests it one second later, fails, and makes the wait longer for everybody on that resolver.

### Q5. Walk me through moving an API to a new load balancer with no downtime.

I prepare the new side fully, with a certificate, and test it under the real name with `curl --resolve`. A few days before, I lower the TTL to 60 and wait for the old TTL to pass.

If the DNS provider supports weights, I send 5 percent first and compare errors and latency. Then I raise it. Both sides use the same database, so it doesn't matter where a user lands.

After the change I keep the old side for days, not minutes. Mobile apps with open connections, proxies that resolve once, and partners with a fixed address continue to use it. I read its access log and contact whoever is still there.

Only when it's quiet do I remove it. The rollback until then is to change the record back. I'd also check allow lists: a partner's firewall may permit calls only to our old address. And if the servers move too, partners see a new sender.

### Q6. What does a client check when it gets a certificate?

That the name it wanted is in the certificate's list of names. That today is between the two dates. That the signatures lead from this certificate through the intermediate to a root in its own trust store. And that the server really has the private key, which it proves by signing part of the handshake.

Some clients check more, for example whether the certificate appears in public logs, or whether it was revoked. Revocation checks are weak in practice. That's one reason for shorter lifetimes.

When a check fails, the exact message tells me which one. "Expired" is the date or a wrong clock. "No alternative name matches" is the name or SNI. "Unable to get local issuer" is an incomplete chain or a private CA that the client doesn't know.

### Q7. The website works in every desktop browser, but an Android app and a partner's Java service report an untrusted certificate. What's wrong?

Most likely the server doesn't send the intermediate certificate. Browsers often repair this: they fetch the missing one or know it from other sites. Android and Java by default take only what the server sends, so they can't build the chain to the root.

I check with `openssl s_client -showcerts`. If there's only entry 0, that's it. The fix is to configure the full chain, the server certificate first and then the intermediate. With Certbot that's `fullchain.pem`, not `cert.pem`.

If the chain is complete, I look at the root. A very old device may not have a new root in its store. Then I'd compare the CA with the oldest Android version we support.

I'd also add a check with a strict client to monitoring, because testing in a browser would never have found this.

### Q8. HTTP-01 or DNS-01: which one do you choose?

HTTP-01 for a single public server. The CA fetches a token over port 80, there's nothing secret to store, and the setup takes a minute.

DNS-01 in the other cases. It's the only one of the two that gives wildcards. It works for services that aren't reachable from the internet, and for many servers behind a load balancer, where the CA's request could land on any of them. It also lets me get a certificate before the name points to the new server.

Its cost is the credential. Whoever can write my DNS can get certificates for my domain and redirect my mail. So I limit the permission to the `_acme-challenge` record, or delegate that one name with a CNAME to a separate zone that only the renewal job can change.

In a cloud I'd first ask if I need any of this. A managed certificate on the load balancer renews itself.

### Q9. What is wrong with this renewal?

```bash
# crontab: 0 3 1 */2 * /opt/renew-cert.sh, and this is the script:
certbot renew --force-renewal &&
  cp /etc/letsencrypt/live/api.example.com/cert.pem /etc/nginx/tls/
```

Three real problems. Nginx isn't reloaded, so it serves the old certificate from memory until somebody restarts it.

It copies `cert.pem`, which is only the server certificate. The intermediate is missing, so strict clients will fail. It should be `fullchain.pem`, or better no copy at all: Nginx can read the file in `live` directly.

And it runs every two months by force. If one run fails, the next try comes about day 120, long after a 90-day certificate has ended. With a lifetime of 64 days there's almost no room, and with 45 it's too late even when everything works.

I'd run `certbot renew` twice a day without force. It does nothing until renewal is due. The reload goes in a deploy hook, and an external check watches the date.

### Q10. Certificates will last at most 47 days from 2029. You own 300 of them, half installed by hand. What do you do?

First an inventory, because the unknown ones hurt. I collect from the load balancers, from DNS names, and from the public certificate logs, which list everything ever issued for our domains. Each gets an owner.

Then I sort by effort. What sits behind a cloud load balancer moves to managed certificates. Web servers get an ACME client. What remains is hard: old appliances, partners who pin our certificate, software with a manual upload.

For those I ask whether the certificate must be public. An internal service can use our own CA with rules that we set. An appliance can stand behind a proxy that renews automatically.

The limits come in steps: 200 days now, 100 in March 2027. I'd use the next step as the deadline, start with the certificates that hurt most, and report one number each month: how many renewals still need a person.

> [!SENIOR]
> The part that people forget is pinning. A mobile app that pins the server's key breaks when a renewal creates a new one, and old app versions can't be fixed. Find out who pins before you automate. Then keep the key across renewals for a while, or pin a backup key, and plan the way out.

### Q11. It's 3 am and the certificate has expired. What do you do, and what do you change afterwards?

I look at what is served, with `openssl s_client`, and compare it with the file on disk. If the file is newer, a reload fixes it in seconds. I check every node, because one forgotten server gives errors for a part of the users.

If there's no new certificate, I run the renewal and read its error. Common reasons are a closed port 80, a CAA record, a changed DNS permission, or a rate limit after many failed tries. If it's the rate limit, another CA or a managed certificate on the load balancer is the way around.

I don't tell clients to switch off verification, not even for an hour.

Afterwards I ask why nobody knew. The expiry date was public for months. So the actions are an external check on the served certificate, an alert well after the renewal date and well before the end, a named owner, and a test of the reload hook. And I'd look for the same pattern on our other names the same week.

## Problem solving

### Problem 1: Plan the TTL

A record has a TTL of 86,400 seconds, one day. The change is planned for Saturday 10:00, and you want to be able to go back within 5 minutes. When do you change what? How long will the last well-behaved resolver use the old address?

#### Solution

The TTL must be low in **every** cache by Saturday 10:00. A resolver that asked just before you lowered it keeps the old record for a full day. So lower it to 300 by Friday 10:00 at the latest. Thursday is better, since it leaves time to check.

- **Thursday:** TTL from 86,400 to 300. Confirm at the authoritative server.
- **Friday, one day later:** ask two or three public resolvers. All of them should show 300 or less.
- **Saturday 10:00:** change the address. The last well-behaved resolver moves at 10:05.
- **If it goes wrong:** change it back. Again, five minutes at most.
- **Next week:** when it's stable, raise the TTL to 3,600.

"Well-behaved" is the important word. Open connections, proxies with a fixed lookup and some runtimes will still use the old address. So the old server stays on and keeps answering.

### Problem 2: Half of the users see an expired certificate

A domain has two A records, `192.0.2.80` and `192.0.2.81`. After a renewal, about half of the users report an expired certificate. The renewal job ran on the first server. How do you prove the cause, and what's a better design?

#### Solution

Ask each server directly, with the right name:

```bash
for ip in 192.0.2.80 192.0.2.81; do
  echo "$ip"
  echo | openssl s_client -connect "$ip:443" -servername api.example.com \
    2>/dev/null | openssl x509 -noout -enddate
done
```

The second one shows the old date. Each server had its own copy, and only one was renewed.

A second job on the other server wouldn't be reliable. With HTTP-01 the CA's request goes to one of the two addresses. If it lands on the wrong server, the token isn't there.

Better designs, from simple to larger:

1. One place renews with DNS-01 and distributes the files to all servers, then reloads each of them.
2. A load balancer ends TLS with one managed certificate, and the servers don't have a public one.

And the monitoring must check every address, not only the name. A check through DNS sees a random server and stays green half of the time.

## Recap

- A resolver holds copies. An authoritative server holds the truth. Ask both when answers differ.
- DNS doesn't propagate. Old copies end after the TTL they were given, including "doesn't exist".
- Lower the TTL one old TTL before a move, get the certificate before the traffic, and keep the old side running.
- Open connections and some proxies ignore the TTL.
- Clients check the name, the dates, the chain and the key. A missing intermediate fails on Android and Java, but often not in browsers.
- New public certificates last at most 200 days now, 100 from March 2027, 47 from March 2029.
- A renewal isn't finished until every server has loaded it. Reload in a hook, and check the served certificate from outside.
- HTTP-01 is simple. DNS-01 gives wildcards and private names, but needs a powerful key.
- mTLS proves which service calls. Permissions remain your job.
