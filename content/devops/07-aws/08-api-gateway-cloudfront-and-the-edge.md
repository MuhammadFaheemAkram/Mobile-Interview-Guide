---
title: "API Gateway, CloudFront and the Edge"
summary: "The way of a request from the phone to your code on AWS: Route 53, certificates, CloudFront, the firewall, ALB or API Gateway, and the timeout that each of them brings."
level: advanced
tags: [aws, cloudfront, api-gateway, route53, alb, waf]
checked: 2026-12-27
---

## Overview

A customer opens "My orders" and sees somebody else's shoes. After a refresh, the right list is back. The team checks the API first, and it's correct. It even forbids caching:

```text
HTTP/2 200
cache-control: private, no-store
x-cache: Hit from cloudfront
```

Read the last two lines together. The app said "never store this", and the CDN answered from its store.

CloudFront had one rule for the whole site, with the ready-made cache policy `CachingOptimized`. That policy has a **minimum lifetime of 1 second**, and a minimum wins against `no-store`. It also ignores cookies when it compares requests. So two customers who asked for `/orders` in the same second, near the same edge location, got the same page. In tests, with one user, it never happens.

The **edge** is everything between the user and your code: DNS, the certificate, the CDN, the firewall, and the load balancer or API gateway. You configure it once and forget it. Then it decides who sees what, and how long a request may take.

This page is about the AWS versions of these parts. The ideas behind them (health checks, 502 and 504, cache keys) are in the topic "Load Balancers, Proxies and CDNs" of this track.

Interviewers ask "ALB or API Gateway?", "why does the export stop after 29 seconds?" and "how do you stop people from going round your firewall?".

## How it works under the hood

### The way in

```mermaid
flowchart TD
  U["Phone"] -->|name| R["Route 53"]
  U -->|request| C["CloudFront and WAF"]
  C -->|static files| S["S3"]
  C -->|API| L["ALB or API Gateway"]
  L --> A["Containers or Lambda"]
```

Not every system needs every box. A small API can live behind an ALB alone. But know what each box adds, and what it can break.

### Route 53: an answer that can depend on you

Route 53 is AWS's DNS. An **alias** record points a name to an AWS resource such as a load balancer. It works for the bare domain too, and queries for it are free.

A name can have several records, and a **routing policy** chooses:

| Policy | Answers with | Typical use |
| --- | --- | --- |
| Weighted | 95 percent this, 5 percent that | A careful move to a new system |
| Latency | The Region that is fastest for this user | Users on several continents |
| Failover | The second, if the first is unhealthy | A standby Region, an error page |
| Geolocation | A choice by country | Legal rules, languages |

Failover needs a **health check**: machines around the world call your address every 30 or 10 seconds. Add up how long users wait:

- 3 failed checks x 30 seconds = 90 seconds, then up to 60 seconds of TTL: about **2.5 minutes**.
- With checks every 10 seconds: 30 + 60, about **1.5 minutes**.

And some clients keep an address longer than they should. So DNS failover is for a Region, not for one broken server. A load balancer does that in seconds.

> [!NOTE]
> Changing records depends on `us-east-1`. Answering queries doesn't. So a failover with health checks set up beforehand works even when that Region is down. A failover where an engineer edits the record may not.

### Certificates: free, automatic, and in one odd place

**ACM** issues certificates for load balancers, CloudFront and API Gateway for free, and renews them by itself. You prove once that you own the name, with a CNAME record. If somebody tidies up and deletes that record, the renewal fails months later.

For CloudFront, the certificate must be in **`us-east-1`**, whatever Region you use. For an ALB, it must be in the ALB's own Region. A certificate that "isn't in the list" is nearly always in the wrong one.

### CloudFront: two policies that people mix up

A distribution has **origins** (where the content comes from) and **behaviours** (rules by path: `/static/*`, `/api/*`). Each behaviour has two policies:

- The **cache policy** says what makes two requests the same, and how long a copy lives.
- The **origin request policy** says what else is passed on to your server.

The opening needed both to go wrong. The origin request policy sent the cookie to the app, so the app knew the user and built a personal page. The cache policy didn't have the cookie in the key, so CloudFront believed that the page was the same for everybody.

Remember it as a rule: **if the answer depends on it, it's in the key, or the answer isn't cached.** For an API with logins, use `CachingDisabled`.

CloudFront is still useful there. The TLS handshake ends near the user, and the way to your Region runs over AWS's own network on connections that are already open.

### ALB or API Gateway

| | ALB | HTTP API | REST API |
| --- | --- | --- | --- |
| Price | About $16 a month plus use | $1.00 a million | $3.50 a million |
| Longest wait | You set it | 30 s | 29 s, can be raised |
| Body | No small limit to containers | 10 MB | 10 MB |
| Adds | Routing, health checks | JWT check, throttling | API keys, quotas, validation, caching |

The two on the right are both **API Gateway**. HTTP API is the newer, cheaper and simpler kind. Prices are for Virginia in December 2026.

An ALB is a load balancer for things that run all the time. API Gateway is a front door that is paid for each request, and it fits Lambda.

The price turns with volume. At a steady 100 requests a second, that's 259 million a month:

- ALB: about **$27**, with 1.8 GB an hour.
- HTTP API: **$259**.
- REST API: **$907**.

Below some 16 million requests a month, an HTTP API is cheaper than the fixed price of an ALB. At a few thousand a day, it's practically free.

### Every hop has a clock

A request ends when the first clock runs out, not the last. These are the defaults:

| Hop | Default | Can it change? |
| --- | --- | --- |
| CloudFront waits for the origin | 30 s | Up to 120 s, more on request |
| ALB, silence on a connection | 60 s | 1 to 4,000 s |
| REST API | 29 s | Higher for Regional and private APIs |
| HTTP API | 30 s | No |
| Lambda function | 3 s | Up to 30 minutes |

So a function with a timeout of 5 minutes behind a REST API gives the user a `504` after 29 seconds. The function doesn't know. It goes on, finishes, writes its result, and logs a success. The user presses the button again, and now two of them run.

CloudFront adds a twist. For a `GET` that gets no answer in time, it can try again, up to 3 attempts by default. A slow report behind it is started three times. It doesn't repeat a `POST`.

> [!SENIOR]
> When somebody asks for a longer timeout, ask what the user does in minute two. Phones lose the network, lock the screen and close the app. Work that takes longer than some 10 seconds should become a job with an id. Then no clock matters, and the result survives a lost connection.

### The firewall in front

**AWS WAF** looks at each HTTP request before CloudFront, an ALB or a REST API passes it on. You combine:

- **Managed rule groups** from AWS against common attacks and known bad addresses.
- **Rate-based rules**: more than 500 requests in 5 minutes from one address, then block.
- **Your own rules**: this path only from the office, this country not at all.

Always start a new rule in **count** mode. It blocks nothing and writes down what it would have blocked. After some days you know if your own mobile app looks like an attack.

WAF reads only the start of a large body: 16 KB for CloudFront and API Gateway by default, 8 KB for an ALB. You can raise it to 64 KB. Decide what happens to bigger requests, because "let it pass" is a way in.

A WAF is a filter, not a repair. It gives you hours to fix a hole. It doesn't know that user 7 may not read order 8.

### Don't leave the back door open

CloudFront has your firewall and your limits. But the load balancer behind it has a public address too. Whoever finds it goes straight in.

Close it in one of these ways:

1. **Private origin.** With CloudFront VPC origins, the ALB has no public address at all. That's the cleanest.
2. **Only from CloudFront.** The ALB's security group allows AWS's published list of CloudFront addresses. That list includes **other customers'** distributions, so also check a secret header that only yours adds.
3. **For S3**: keep the bucket private and use origin access control, so only your distribution can read it.

## In practice

### Two behaviours, and the safe one is the default

```hcl
data "aws_cloudfront_cache_policy" "static" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "none" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all" {
  name = "Managed-AllViewer"
}
```

Then, inside the distribution:

```hcl
  default_cache_behavior {
    target_origin_id       = "alb"
    viewer_protocol_policy = "redirect-to-https"
    cached_methods         = ["GET", "HEAD"]
    allowed_methods = [
      "GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"
    ]
    cache_policy_id          = data.aws_cloudfront_cache_policy.none.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all.id
  }

  ordered_cache_behavior {
    path_pattern           = "/static/*"
    target_origin_id       = "alb"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id        = data.aws_cloudfront_cache_policy.static.id
    compress               = true
  }
```

The order of thinking matters. The default caches **nothing**, and you name the paths that may be cached. A new endpoint that somebody adds next year is then safe without anyone remembering this page.

The certificate goes to Virginia. With version 6 of the AWS provider, it's one line:

```hcl
resource "aws_acm_certificate" "shop" {
  region            = "us-east-1" # CloudFront reads certificates only here
  domain_name       = "shop.example.com"
  validation_method = "DNS"
}
```

### New files need new names

Give static files a name that contains a hash of the content, such as `app.4f9c1.js`, and let them live for a year. A new version has a new name, so there's nothing to clear.

Only the page that names them, `index.html`, gets a short life, such as `no-cache`. **Invalidating** paths in CloudFront works too, but it needs a while, and it can't clear the copies in browsers.

Upload the files first and `index.html` last. And keep the old files for some days. A tab that was opened yesterday still asks for them.

### Read the headers

```bash
curl -sI https://shop.example.com/static/app.4f9c1.js
```

- `x-cache`: `Hit from cloudfront`, `Miss from cloudfront` or `Error from cloudfront`.
- `age`: how many seconds the copy is old.
- `x-amz-cf-pop`: which edge location answered. Two people with different results may be at two edges.
- `x-amz-cf-id`: the id of the request, for the logs and for AWS support.

A `504` with `x-cache: Error from cloudfront` was written by CloudFront or passed on by it. The body and the origin's log tell you which.

### Turn a slow request into a job

The answer to most timeout questions:

```http
POST /exports
202 Accepted
Location: /exports/e_81

GET /exports/e_81
200 OK
{"status": "running"}

GET /exports/e_81
200 OK
{"status": "done", "url": "https://..."}
```

The `POST` saves a row and puts a message in a queue. A worker creates the file and stores it in S3. The app asks every few seconds or gets a push. The link is a presigned S3 address that is valid for some minutes.

Take an idempotency key with the `POST`, so that an impatient second tap returns `e_81` again.

### WebSockets have clocks too

| | Silence | Longest connection |
| --- | --- | --- |
| API Gateway WebSocket API | 10 minutes | 2 hours |
| ALB | 60 s by default | None published |
| CloudFront in front | 10 minutes | None published |

So send a small ping every 30 seconds, and write the client so that a reconnect is normal: a random wait, a new login, and "give me everything after message 812".

In API Gateway, the connection isn't held by your code. Each message calls a Lambda, and you answer with the connection's id. Frames are limited to 32 KB, messages to 128 KB. With an ALB, your container holds the socket, and a deploy cuts it.

## Pitfalls and interview traps

> [!TRAP]
> **Caching the whole site and excluding some paths.** The next personal page is forgotten. Cache nothing by default and allow single paths.

> [!TRAP]
> **"We send `no-store`, so CloudFront won't keep it."** Only if the minimum TTL of the cache policy is 0. `CachingOptimized` has 1 second. Under load, one second is enough to mix up two users.

> [!TRAP]
> **Raising Lambda's timeout to fix a 504.** The gateway gives up after 29 or 30 seconds, whatever the function is allowed to do. You only get longer work that nobody receives.

> [!TRAP]
> **A WAF on CloudFront and an open load balancer.** Test it: call the ALB's own DNS name from outside. If it answers, the firewall is optional.

> [!TRAP]
> **A rate limit by address alone.** A school or a mobile network can put thousands of users behind one address. Combine it with the login or an API key where you can, and use count mode first.

## Interview questions

### Q1. ALB or API Gateway for a new API?

It depends on what runs behind it and on the volume. For containers that run all the time, I take an ALB. It costs a fixed $16 or so a month plus usage, has health checks, and carries long requests and WebSockets without a special setup.

For Lambda functions with little or uneven traffic, I take API Gateway, usually the HTTP API. I pay only for requests and get throttling and JWT checks.

A REST API costs three and a half times as much. I choose it only if I need its extras, such as API keys with quotas for partners, request validation or WAF directly on it.

The volume changes the answer. At 100 requests a second all month, an HTTP API costs about $259, and an ALB about a tenth of that. So a busy API moves to an ALB or CloudFront with an ALB, even with Lambda behind it.

### Q2. An export behind API Gateway fails after 29 seconds, though the Lambda may run for 5 minutes. Why, and what do you do?

Each hop has its own timeout, and the shortest one wins. A REST API waits 29 seconds by default, then it answers 504. The Lambda isn't stopped by that. It finishes, and its result goes nowhere. If the user retries, the work runs twice.

I could request a higher limit for a Regional REST API. That helps for 40 seconds, not for 5 minutes, and CloudFront or the phone may give up first.

The better answer is a job. The first call stores a request and returns 202 with an id. A queue and a worker do the work. The client asks for the status or gets a push, and then downloads the file from S3.

I add an idempotency key, so a second tap doesn't start a second export.

### Q3. How does CloudFront decide if it can answer from its cache?

It builds a cache key from the request. By default that's the domain and the path. The cache policy can add certain query strings, headers and cookies. If there's a copy with the same key that isn't too old, it's used.

How old a copy may get comes from the origin's `Cache-Control`, inside the minimum and maximum of the cache policy.

The classic error is a value that changes the answer but isn't in the key. With a separate origin request policy, the app may see a cookie or a language header, and CloudFront doesn't compare it. Then one user's page is served to another.

The opposite error is too much in the key, such as a session cookie for images. Then nothing is ever found, and the CDN is only an expensive proxy.

### Q4. Users report that they see other people's data. The site is behind CloudFront. What do you do?

I treat it as a security incident. The first step is to stop it: I switch the affected behaviour to `CachingDisabled` and invalidate everything under it. That costs some load on the servers, so I watch them.

Then I prove the cause. I look for `x-cache: Hit` on a personal page, and I compare the cache policy with the origin request policy. I check the minimum TTL, because above zero it overrides `no-store`.

From the logs I find how many people were affected and what they could see: requests to personal paths with the result `Hit`. Legal and support need that number, and there may be a duty to report it.

Afterwards the default behaviour caches nothing, only named paths are cached, and a test in the pipeline requests a personal page as two users and fails on a hit.

### Q5. How fast is a failover with Route 53, and when do you use it?

I add up three parts: the time to notice, the TTL, and clients that ignore the TTL. With checks every 30 seconds and three failures, plus a TTL of 60 seconds, it's two to three minutes for most users. With fast checks, about one and a half.

So I use it for a whole Region or a whole site, not for single servers. For those, a load balancer is much faster.

The second system must really be ready: data, capacity, certificates and secrets. DNS moves the traffic only, and a standby that can't take the load makes the outage longer.

I also decide who may trigger it. An automatic failover of a stateless site is fine. If a database has to be promoted, I'd rather have a person decide, because a wrong switch can lose data.

### Q6. What is wrong with this CloudFront behaviour for `/api/*`?

```text
path              /api/*
cache policy      Managed-CachingOptimized
origin request    Managed-AllViewer
allowed methods   GET, HEAD
origin timeout    30 s
```

The policy caches API answers for at least one second and for a day if the API sends no `Cache-Control`. Cookies and query strings aren't in the key. So users can get each other's data, and `/api/items?page=2` returns the same as page 1.

At the same time, the origin request policy passes on all cookies, so the API creates personal answers. That's what makes it dangerous.

Allowed methods are only `GET` and `HEAD`, so each `POST` fails with a 403 from CloudFront.

I'd use `CachingDisabled`, allow all methods, and keep the origin request policy. If one public endpoint is worth caching, it gets its own behaviour with exactly the query strings that matter in the key.

### Q7. How do you make sure that nobody goes round CloudFront and WAF?

The origin must refuse everybody else. The best way is an origin without a public address: a private ALB, reached through CloudFront VPC origins.

If the ALB is public, I restrict its security group to AWS's managed list of CloudFront addresses. That alone isn't enough, because any AWS customer can create a distribution that points to my ALB. So CloudFront adds a header with a secret value, and the ALB forwards only requests that carry it. I rotate that value like any secret.

For S3, the bucket stays private, and its policy allows only my distribution through origin access control.

Then I test it from outside, and I put the test in monitoring: a direct request to the origin must fail. Settings like this get opened "for a quick test" and stay open.

### Q8. What does a WAF do for you, and what doesn't it do?

It filters requests by patterns: known attack strings, bad addresses, too many requests from one source. It's quick to change, so when a new hole in a library becomes public, a rule can protect us while we patch.

It doesn't understand our business. If the API lets user 7 read the order of user 8, that request looks perfectly normal. Authorisation stays in the code.

It also has false alarms. I start each rule in count mode, look at what it would block, and make exceptions before I turn it on. A checkout that is blocked for 2 percent of customers can cost more than the attack.

And I check the cost. At $0.60 for a million requests, 259 million requests are $155 a month, plus a few dollars for the rules.

### Q9. Where do you terminate TLS, and where do the certificates come from?

The user's connection ends at CloudFront or at the ALB, with a certificate from ACM. ACM renews it by itself, as long as the DNS record for the validation stays in place.

From CloudFront to the ALB, I use HTTPS again, because that way crosses networks that aren't mine. From the ALB to the containers it depends on the rules we work under. Inside a private network, plain HTTP is common. With strict requirements, I encrypt that part too.

The detail people trip over: a certificate for CloudFront must be in `us-east-1`, and one for an ALB in the ALB's Region. So a site often needs two.

I still monitor the expiry date from outside. Automatic renewal fails quietly when somebody removes the validation record.

### Q10. You run a chat with 50,000 open WebSockets on AWS. API Gateway or ALB?

With API Gateway, nobody holds sockets in our code. It calls a function for each message, and we store the connection ids in a table. It's nice for a small team. The limits are 2 hours for each connection, 10 minutes of silence, and 500 new connections a second by default.

The last one matters after an outage: 50,000 clients at 500 a second need 100 seconds to come back, in the best case.

With an ALB, our containers hold the sockets. Then I need a way to send a message to the right container, usually Redis pub/sub, and a plan for deploys, because each one cuts connections.

For steady, busy chat I'd choose the ALB, since API Gateway charges for each message. In both cases the client reconnects with a random wait and asks for what it missed.

> [!SENIOR]
> Do the sum for the reconnect, not for the steady state. A system that carries 50,000 sockets easily can fail when all of them log in within ten seconds. Limit new logins, and let the client slow down when it gets a 429.

### Q11. How would you serve an app to users on three continents?

I separate three things. Static files and public pages: CloudFront solves that for nearly no effort.

The API: a second or third Region brings it nearer to users, with latency routing in Route 53. But first I'd measure. CloudFront in front of a single Region already saves the long TLS handshake, and that may be most of the pain.

The data is the hard part. Reads can come from a replica in each Region, with a small lag. Writes either go to one home Region, or each user has a home Region. Writing the same data in all Regions means conflicts, so I'd do it only for data where the last write may win.

I'd start with CloudFront and one Region, then add read replicas, and put numbers on each step: what latency we have, what each step saves, and what it costs to run.

## Problem solving

### Problem 1: Which clock rang?

The path is phone, CloudFront, ALB, container, Postgres. All timeouts have their defaults, and the phone waits 60 seconds. A report query needs 45 seconds. It's a `GET`. What does the user see, when, and how often does the query run? Then somebody raises CloudFront's origin timeout to 120 seconds. What now?

#### Solution

**Before.** CloudFront waits 30 seconds, drops the connection and tries again, because it's a `GET`. After the second 30 seconds, the phone's own limit of 60 is reached, and the user sees "no connection". CloudFront may still start a third attempt.

The container doesn't stop a query just because the caller left, unless it's written that way. So up to **three** queries run, partly at the same time, and each makes the others slower.

**After.** CloudFront waits long enough, the ALB's 60 seconds aren't reached, and the user gets the report after 45 seconds. It works until the data has grown by a third. Then the ALB and the phone give up at 60.

**What I'd do.** Set the connection attempts to 1, so a slow report isn't tripled. This setting belongs to an origin and not to a path, so the reports get their own origin entry for the same ALB. Put a statement timeout on the query. Then turn the report into a job with an id, or build it once at night. Write the timeouts in one list, from the outside in: each inner one a little shorter than the next outer one, so that the innermost gives up first and can say why.

### Problem 2: The bill for the front door

A mobile backend has 40 million requests a month, 5 KB each on average. The team has a REST API and uses none of its extras. All prices are for Virginia in December 2026: REST $3.50 and HTTP API $1.00 a million, ALB $0.0225 an hour plus $0.008 for each capacity unit and hour. Compare the three. What else must you know before you move?

#### Solution

| | Calculation | A month |
| --- | --- | --- |
| REST API | 40 x $3.50 | $140 |
| HTTP API | 40 x $1.00 | $40 |
| ALB | 730 x $0.0225 + 730 x $0.008 | About $22 |

For the ALB, 40 million x 5 KB are 200 GB a month, or 0.27 GB an hour. One capacity unit covers 1 GB an hour, so one unit is a careful guess, if new connections also stay under 25 a second.

The saving is about $100 a month. A day of an engineer costs more than half a year of that. So ask first:

- Does the REST API do something that nobody mentioned, such as a usage plan for a partner, or a WAF?
- Do old app versions call the `execute-api` address directly? With an own domain, you can switch behind it. Without one, you can't move those apps.
- Is there other work planned on this API? Then do it together.

"We'll do it with the next change, and the new service starts on an HTTP API" is a good answer. Not every saving is worth a project.

## Recap

- Know the way in: DNS, CDN and firewall, load balancer or gateway, your code. Each part can answer for you.
- If the answer depends on a value, put it in the cache key or don't cache.
- A minimum TTL above 0 beats `no-store`. Use `CachingDisabled` for anything personal.
- The shortest timeout wins: 29 or 30 seconds at API Gateway, 30 at CloudFront, 60 at an ALB.
- Long work becomes a job with an id.
- ALB for steady traffic, API Gateway for little or uneven traffic. Do the sum.
- Certificates for CloudFront live in `us-east-1`.
- DNS failover takes minutes and is for whole Regions.
- Close the origin, or your firewall is a suggestion.
