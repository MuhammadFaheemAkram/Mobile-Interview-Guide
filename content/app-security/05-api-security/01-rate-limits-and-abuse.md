---
title: Rate Limits and Abuse
summary: "What to count, by whom and with what answer, so that a limit stops password guessing, scraping, bots and paid text messages without locking out a whole school behind one address."
level: core
tags: [rate-limiting, api-security, abuse, bots, redis, fraud]
checked: 2026-12-27
---

## Overview

A delivery app signs people in with a code by text message. One night's numbers, grouped by the start of the phone number:

```text
prefix      sent   code typed in   blocked by limits
+999 77     4100               0                   0
+49          620             563                   0
```

The limits worked as designed: three texts an hour for each phone number, sixty for each address. Nobody reached either of them. Every request had a valid number and got a `200`. If one text to that range costs 0.25 euros, the night cost about 1,000.

Nobody wanted to sign in. Some operators of expensive number ranges share the income from each text, so a script that asks for codes earns money. This is called **SMS pumping**. The missing limit was the one that nobody had thought of: codes to **one range of numbers** that never come back.

A **rate limit** says how often something may happen in a time window. Writing one is easy. Choosing **what to count** is the security work, and it starts with the question "what does the attacker want from this endpoint?"

Interviewers often begin with "how would you protect the login?" and then push. The attacker has 5,000 addresses. Your customers share one. Redis is slow. Real users are blocked.

## How it works under the hood

### Four jobs that people call "rate limiting"

One number can't do all four, so name the job first.

| Job | Count | Typical limit |
| --- | --- | --- |
| Stay alive | All work in progress | A cap on requests at once |
| Share fairly | Calls per customer or key | 100 a minute, short bursts allowed |
| Slow down guessing | Failures per target | 10 wrong tries per account an hour |
| Protect money or stock | Cost, items, texts | A budget per day |

The first two are about load. The other two are about **abuse**: requests that are correct, one by one, and harmful together. The OWASP API list has them as two entries, API4 (resource consumption) and API6 (sensitive business flows).

The algorithms (fixed window, sliding window, token bucket) are in the topic Pagination, Idempotency, Versioning and Rate Limits in the Python track. For abuse, the algorithm matters less than the thing you count.

### What to count, and how cheap it is to change

Each identifier has a price for the attacker. Count by several at once, and use the expensive ones where you can.

| Count by | Attacker needs | Who is hurt by mistake |
| --- | --- | --- |
| IP address | Rented addresses, cheap | Schools, offices, mobile networks |
| Account or key | A new account | Few |
| Target (account, phone) | Nothing, it's the victim | The victim, if you lock |
| Device proof | A real device | Old or modified phones |
| Payment card | A real card | Families that share one |
| Everyone together | Can't avoid it | All, so alert first |

Two details about addresses. A mobile operator can put thousands of phones behind one IPv4 address (**carrier-grade NAT**), so a tight limit per address blocks strangers for each other's traffic. With IPv6 it's the opposite: one home usually gets at least a `/64`, which is 2^64 addresses. Count the `/64`, not the single address.

"Target" is the one that people forget. If an attacker tries one password on 10,000 accounts from 10,000 addresses, no address and no account looks bad. Only the total does.

### Layers, from cheap to clever

```mermaid
flowchart TD
  A["Request"] --> B["Edge: floods by address"]
  B --> C["App: per user, key and target"]
  C --> D["Business rule: codes, stock, money"]
  D --> E{"Looks risky?"}
  E -->|no| F["Do the work"]
  E -->|yes| G["Slow down, ask for more proof, or refuse"]
```

The edge (CDN, load balancer) sees addresses and paths, and it stops floods before they cost you anything. It doesn't know that two calls belong to one customer, or that a phone number is new. Only your code knows that.

### The answer is part of the defence

For an honest client, `429` with `Retry-After` is right. The app waits and tries again, with some random delay.

For an attacker, each answer is information. So keep three habits:

- Count a login try **before** you check the password, and answer the same way for a right and a wrong password once the limit is reached. Otherwise the limit still tells them which guess was right.
- Don't lock the account for a day after five failures. Then anyone can lock out anyone by name. Slow down, or ask for a second factor.
- Don't show the exact rule. "Too many tries, please wait" is enough on a login. On a public API for partners, be open about it.

### Tokens for the speed, budgets for the money

A bucket that refills has no memory of the day. At 1 text per minute per range, 1,440 texts still leave each day.

So anything that costs you money needs a second limit with a longer memory: texts, e-mails, map lookups, model calls, free trials. **At 80% of the daily budget it alerts a person, at 100% it stops** or falls back to a cheaper way. Choose the budget from a normal day, for example three times the busiest one.

> [!SENIOR]
> Say out loud what happens at the limit: "At 100% new sign-ins by text stop, existing sessions go on, and the app offers a passkey or e-mail link." A budget without a plan for that moment gets removed in the first incident.

### Raising the price

You can't make abuse impossible. You make it cost more than it earns, in steps, so that most people never notice:

1. **Limits** that fit each endpoint.
2. **An account with a history** before the valuable action: a confirmed address, an age of one day.
3. **App attestation**: a signed statement from Apple (App Attest) or Google (Play Integrity) that the call comes from your unmodified app on a real device.
4. **A challenge** such as a CAPTCHA, only when the risk is high. It also stops blind users and tired people, and solving services sell answers.
5. **A change in the product**: a lottery instead of "first come", a waiting room, no text messages at all.

Attestation is a signal for the server's decision, not a login. A drawer full of real phones passes, and people with old devices or without Google services fail. So begin by recording the result, and don't refuse on day one.

> **Coming from mobile or backend:** a limit in the app (a disabled button, a countdown) is good manners. It isn't protection, because the script never opens your app.

## Code examples

### Several buckets, one decision

One request should count against the user **and** the address. If you check them one after another, a refused request still takes a token from the first. So one Lua script looks at all buckets and changes them only if all agree. Redis runs a script as one step, so two servers can't both take the last token.

This is `bucket.lua`, a token bucket for any number of keys:

```text
local t = redis.call('TIME')          -- one clock for all servers
local now = t[1] + t[2] / 1000000
local cost, wait, left = tonumber(ARGV[1]), 0, {}
for i, key in ipairs(KEYS) do
  local size, rate = tonumber(ARGV[2 * i]), tonumber(ARGV[2 * i + 1])
  local saved = redis.call('HMGET', key, 'left', 'at')
  local tokens = tonumber(saved[1]) or size
  local at = tonumber(saved[2]) or now
  tokens = math.min(size, tokens + math.max(0, now - at) * rate)
  if tokens < cost then wait = math.max(wait, (cost - tokens) / rate) end
  left[i] = tokens
end
if wait > 0 then return math.ceil(wait) end      -- nothing was taken
for i, key in ipairs(KEYS) do
  local size, rate = tonumber(ARGV[2 * i]), tonumber(ARGV[2 * i + 1])
  redis.call('HSET', key, 'left', tostring(left[i] - cost), 'at', tostring(now))
  redis.call('EXPIRE', key, math.ceil(size / rate) + 1)
end
return 0
```

It returns `0` for "go on", or the seconds to wait, which is your `Retry-After`. The Python side gives each bucket a name, a size and a refill per second:

```python
import os
from pathlib import Path

import redis

store = redis.Redis.from_url(os.environ["REDIS_URL"], socket_timeout=0.1)
take = store.register_script(Path("bucket.lua").read_text())


def seconds_to_wait(cost: int, *buckets: tuple[str, int, float]) -> int:
    keys = [name for name, _, _ in buckets]
    numbers = [n for _, size, rate in buckets for n in (size, rate)]
    return take(keys, [cost, *numbers])


def search(user: str, ip: str, cost: int) -> int:
    return seconds_to_wait(
        cost,
        (f"rl:{{search}}:user:{user}", 20, 0.5),  # 20 at once, 30 a minute
        (f"rl:{{search}}:ip:{ip}", 200, 5),
    )
```

I sent 200 calls from 50 threads, then an export that costs 15 tokens, twice. The last line is the same test with a simple "read the counter, compare, write it back":

```text
allowed 20 of 200 | wait 2 s
expensive export: 0 20
read, compare, write: allowed 151 of 200
```

The simple version let 151 calls through a limit of 20, and 83 in another run. That's a race condition, and an attacker creates it on purpose by sending many calls at the same moment.

Three notes for production. A cost above the bucket's size never fits, so check that when the server starts. In a Redis Cluster, all keys of one script must be on one shard: that's what the `{search}` part does, and it means that one busy limit lives on one machine. And the `socket_timeout` of 0.1 s decides how long a sick Redis may hold up each request.

### Finding the real address

Behind a proxy, your code sees the proxy's address. The client's address is in `X-Forwarded-For`, and here a limiter often breaks. Nginx with the usual `$proxy_add_x_forwarded_for` **adds** to what the client sent:

```bash
curl -s http://api.example.com/
curl -s -H 'X-Forwarded-For: 198.51.100.77' http://api.example.com/
```

```text
XFF: 203.0.113.9
XFF: 198.51.100.77, 203.0.113.9
```

The left value is whatever the caller typed. If you count by it, each request can have a new address, and the limit is gone. So read from the **right**, and step back only over proxies that are yours:

```python
from ipaddress import ip_address, ip_network

OUR_PROXIES = [ip_network("10.20.0.0/16")]  # load balancer and Nginx


def parse(text: str):
    address = ip_address(text)
    return getattr(address, "ipv4_mapped", None) or address  # ::ffff:192.0.2.1


def client_key(peer: str, forwarded_for: str | None) -> str:
    chain = [p.strip() for p in (forwarded_for or "").split(",") if p.strip()]
    address = parse(peer)
    while any(address in net for net in OUR_PROXIES) and chain:
        address = parse(chain.pop())  # one step back, from the right
    if address.version == 6:
        return str(ip_network(f"{address}/64", strict=False))
    return str(address)


print(client_key("10.20.1.5", "203.0.113.9"))                 # -> 203.0.113.9
print(client_key("10.20.1.5", "198.51.100.77, 203.0.113.9"))  # -> 203.0.113.9
print(client_key("192.0.2.44", "198.51.100.77"))              # -> 192.0.2.44
print(client_key("10.20.1.5", "2001:db8:5:1:a:b:c:d"))   # -> 2001:db8:5:1::/64
```

The third call came straight to the server, past the proxy, so its header is ignored. And `parse` matters on servers that listen on IPv6 and see IPv4 clients as `::ffff:192.0.2.1`: without it, all of them would share one `/64`.

Most frameworks have this logic built in, and Nginx too (`set_real_ip_from`, with `real_ip_header X-Forwarded-For` and `real_ip_recursive on`). You have to give them the right list.

### Counting different things, not calls

**Credential stuffing** means trying e-mail and password pairs that leaked from another site. Each account is tried once or twice. The sign is one address that touches many **different** accounts, so count distinct values. A Redis HyperLogLog does that with about 12 KB at most for each key, with a small error:

```python
def record_failure(account: str, ip: str) -> dict[str, int]:
    hour = int(time.time() // 3600)
    with store.pipeline() as pipe:
        for key, value in [
            (f"login:accounts-per-ip:{ip}:{hour}", account),
            (f"login:ips-per-account:{account}:{hour}", ip),
        ]:
            pipe.pfadd(key, value)
            pipe.expire(key, 7200)
            pipe.pfcount(key)
        answers = pipe.execute()
    return {"accounts from this address": answers[2],
            "addresses on this account": answers[5]}
```

Forty stolen pairs from one address, then a person who forgot the password three times:

```text
{'accounts from this address': 40, 'addresses on this account': 1}
{'accounts from this address': 1, 'addresses on this account': 1}
```

The person never comes near a limit of, say, 10 accounts per address. A university can, so there the answer should be a second factor and not a refusal.

Watch the total as well: failed logins divided by all logins, per hour, against the same hour last week. It's often the only number that shows an attack from thousands of addresses.

### The limit for paid text messages

Compare codes sent with codes that came back, for each number range. An alert on this query would have shown the night from the opening within the first hour:

```sql
SELECT left(phone, 6)                                    AS prefix,
       count(*)                                          AS sent,
       count(confirmed_at)                               AS confirmed,
       round(100.0 * count(confirmed_at) / count(*))     AS percent
FROM   login_code
WHERE  sent_at > now() - interval '1 hour'
GROUP  BY 1
HAVING count(*) >= 50 AND count(confirmed_at) < 0.2 * count(*)
ORDER  BY sent DESC;
```

The thresholds (50 and 20%) are examples: take them from your own normal weeks. A slow operator can also cause a low share, so the first reaction can be soft: no more texts to that prefix, offer another way to sign in, tell a person.

And the setting that costs nothing: send only to countries where you have customers, and let your provider block the rest.

## Pitfalls and interview traps

> [!TRAP]
> **"100 requests a minute per IP protects the login."** It allows 144,000 guesses a day from one address. And an attacker who rents 5,000 addresses never reaches it. Count failures per account, different accounts per address, and the total.

> [!TRAP]
> **Taking the first value of `X-Forwarded-For`.** The caller writes it. One extra header per request, and your limiter sees a new client each time.

> [!TRAP]
> **Limiting `/login` and forgetting its cousins.** The old `/v1/login`, the password reset, "is this e-mail free?", the code check and the GraphQL endpoint can all answer the same question. Put the limit in the function that checks the password.

> [!TRAP]
> **A six-digit code without a limit on tries.** A million values sounds like a lot. With 1,000 tries a second it's gone in 17 minutes. Allow about five tries per code, then the code is dead.

## Interview questions

### Q1. What is rate limiting, and why is it a security topic?

A rate limit says how often one caller may do something in a period of time. When it's reached, the API answers `429` and says when to try again.

It's partly about load: one customer with a broken loop shouldn't slow down the others. But many attacks are only **normal requests in large numbers**. Guessing passwords, copying a whole catalogue, booking all free appointments, sending thousands of paid texts. Each request alone is valid, so input checks and logins don't stop it.

So I look at each endpoint and ask what somebody could gain by calling it 100,000 times. For a list of opening hours, not much. For "send me a code" it's money, and for "check this voucher" it's money too. Those get their own limit, and the rest share a general one.

### Q2. Should you limit by IP address or by user?

Both, because each one fails alone.

Before login there's no user, so I need the address. But addresses are cheap to rent, and honest people share them: an office, a school, or thousands of phones behind one operator's address. So the limit per address is loose and stops only floods. With IPv6 I count the `/64` network, because one home has a huge number of addresses.

After login I count per account or API key. That's fair, and it follows the caller from Wi-Fi to mobile data.

For guessing, I also count by **target**: failures on one account from everywhere. And for the whole system I watch the total, because an attack that is spread widely shows only there.

### Q3. How do you protect a login endpoint against password guessing?

First I separate the attacks. **Brute force** is many passwords on one account. **Credential stuffing** is many accounts, each with its own leaked password. **Password spraying** is one common password on many accounts.

For the first, I count failures per account and slow down: after five failures a wait, which grows. I don't lock the account for a day, because then anyone can lock out my users by name. For the other two, I count how many different accounts one address tries, and I watch the failure rate of the whole site.

I count before I check the password, so the limit can't be used to learn which guess was right.

Limits only buy time. What ends the problem is a second factor or passkeys, plus a check of new passwords against known leaked ones. At a high risk, for example a new device, I ask for the second factor even if the password is right.

### Q4. What is wrong with this code?

```python
@app.middleware("http")
async def limit(request, call_next):
    forwarded = request.headers.get("x-forwarded-for", request.client.host)
    ip = forwarded.split(",")[0].strip()
    used = int(await store.get(ip) or 0)
    if used >= 100:
        return Response(status_code=429)
    await store.set(ip, used + 1, ex=60)
    return await call_next(request)
```

Three things.

The address is the first value of `X-Forwarded-For`. The client writes that one, and the proxy only adds its own at the end. So a new header value gives a new limit each time. I'd read from the right and trust only my own proxies.

The counter is read, compared and written in separate steps. Fifty calls at the same moment all read 99. It needs one atomic step, like `INCR` with an expiry, or a script.

And `ex=60` starts again with every call. A steady client that sends one call each second never sees its counter end. After 100 seconds it is blocked, although it's slow enough.

I'd also add `Retry-After`, and use the user id when there is one.

### Q5. Finance reports a text message bill five times higher than normal. How do you find out what happened, and what do you change?

I group the messages by country and number prefix, and compare codes sent with codes entered. If one range has thousands of texts and nearly no confirmed codes, it's **SMS pumping**: somebody earns a share of each text to that range.

To stop it now, I switch off that country or prefix at the provider. Existing users with a session don't notice.

Then I change the design. Texts go only to countries where we have customers. There's a limit per number, per address **and per prefix**, plus a daily budget that alerts at 80%. If the share of confirmed codes for a prefix falls, sending stops by itself. The endpoint can also require app attestation.

And I ask whether we need texts at all. A passkey has no price per message and can't be typed into a fake page. An e-mail link costs almost nothing, but it's only as safe as the mailbox.

### Q6. A competitor copies your whole product catalogue every night. What do you do?

First: is this a problem, and which one? If it's load, I can serve those pages from a cache, and the copying costs me little. If it's the data, I must accept that anything a visitor can see can be copied.

Then I make it slower and visible. Page sizes have a maximum, and lists use a cursor instead of `?page=9000`. Ids in the public API aren't 1, 2, 3, so nobody can simply count up. Limits per account and per network are generous for a person and small for a full copy: a person views 200 products a day, a scraper 80,000.

I put valuable fields, such as stock numbers, behind a login. There the terms and a customer name exist.

I wouldn't start a race of hidden tricks. It costs a team for years.

### Q7. Bots book all free appointments at a clinic within seconds and people resell them. How would you design against it?

Every request is a correct booking, so a normal limit per minute doesn't see the problem. I'd work on the **value**.

A slot belongs to a person: name and birth date are fixed at booking, checked at the door, and can't be changed later. Then there's nothing to resell. One patient can hold two open appointments. A cancelled slot goes to a waiting list, not back to the public page where bots wait.

Technically I add a verified phone or insurance number per account, a limit per person and per device, and app attestation as a signal.

I'd discuss it with the clinic first. Old patients who book by phone must not lose, and a rule that is too strict costs real treatment.

### Q8. An endpoint calls a paid model API. How do you limit it?

By cost, not by number of calls. One request can cost a hundred times more than another.

Before the call I reserve the worst case: input size plus the maximum output I allow. Afterwards I correct it to the real use. Each user has a budget per day, each customer a budget per month, and the whole feature has a daily cap that alerts at 80%.

I also cap calls in progress per user, because ten slow calls at once cost money and block connections. Input has a maximum size, and an upstream call ends when the user leaves.

When a budget is empty, the app says so and offers something cheaper, such as a normal search. The provider's own spending limit is my last wall, but it stops all customers at once, so I never want to reach it.

### Q9. Redis, which holds your rate limits, gets slow but doesn't fail. What happens, and how did you prepare?

Slow is worse than down. Each request waits for the limiter, connections pile up, and the API is down although the database is fine.

So the limiter has its own short timeout, for example 50 to 100 ms, and a circuit breaker: after some failures we stop asking for a few seconds.

What happens then is decided **per endpoint**. Reading products: let it through and alert. Login, codes by text and vouchers: use a small limit in each server's memory. It's less exact, but the door isn't open. I prefer that to a full stop, because "nobody can log in" is an outage that I made myself.

I'd also keep the limiter's Redis apart from the cache, so a big cache problem doesn't remove a security control. And I test it: once in a while we slow it down on purpose in the test environment.

> [!SENIOR]
> The attacker may cause the slowness. If a flood of requests makes the limiter fail open, the flood has switched off its own guard. The cheap limit at the edge must not depend on the same Redis.

### Q10. How do you introduce a new limit on an API that thousands of partners already use?

I don't start with a number, I start with data. From the logs I take the highest calls per minute of each partner over four weeks. The limit goes well above the real maximum, and the few who are over it get a mail and a meeting.

Then I run it in **shadow mode**: the limiter counts and logs "would have refused", but refuses nothing. That shows the monthly job that nobody mentioned.

Next I send the headers with quota and remaining calls, so that partners can adapt. After a date we enforce for new keys, then for 10% of the old ones, then for all. A switch turns it off in a minute.

I measure refused calls per partner and support tickets. If one good customer is refused each day, the limit is wrong or they need another endpoint, for example an export instead of 50,000 single calls.

### Q11. At 02:00 the failure rate of logins is 20 times higher than normal, from 9,000 addresses. What do you do?

This looks like credential stuffing. First I ask if any logins **succeed**. A stuffing list usually opens some accounts, and those people are the damage.

To slow it down, I look for what the requests share: an old app version, a header order, a network, one path such as `/v1/login`. If they share something that honest users don't, I block or challenge that at the edge. If not, I raise the need for a second factor for logins from new devices.

Then I list the accounts with a successful login during the attack from an address that also failed on others. I end their sessions, force a new password and tell them.

I keep the logs, write down times, and hand over in the morning. The follow-up is passkeys or a second factor, and a check for leaked passwords.

> [!SENIOR]
> Don't block countries or operators in panic at 02:00. Write down what you blocked and when it ends. Forgotten emergency rules are a common cause of "some customers can't log in" months later.

## Problem solving

### Problem 1: Design the limits for "send me a code"

`POST /login/code` takes a phone number and sends a text. The app has 40,000 sign-ins a day in three countries. Write the limits, what each one stops, and what the user sees.

#### Solution

| Limit | Stops | The user sees |
| --- | --- | --- |
| 1 per number in 60 s | Double taps | A countdown |
| 5 per number a day | Annoying a victim | "Try another way" |
| 300 per address an hour | A simple script | "Please wait" |
| 3 allowed countries | Most pumping | Country not in the list |
| Low confirmed share per prefix | Pumping in those countries | "Try another way" |
| 100,000 a day in total | The unknown case | Alert at 80% |
| 5 tries per code | Guessing the code | "Ask for a new code" |

The limits on the number are checked **before** we look up whether an account exists, and the answer is always "if this number is right, a code is on its way". So the endpoint can't be used to find out who is a customer.

The limit per address is high on purpose. Most of these phones share the addresses of a few mobile operators.

### Problem 2: The limiter blocks 2,100 people a day

You launched "60 requests a minute per address". One day later:

```text
refused   address          different users
  8,412   198.51.100.20             1,904
  6,950   203.0.113.77                  1
  1,130   192.0.2.5                   188
```

What is each line, and what do you change?

#### Solution

The number of **different users** tells you more than the number of refusals.

The first line is a mobile operator or a large school: about 4 refused calls for each of 1,904 people. They did nothing wrong. The third is an office of the same kind.

The second is one user with nearly 7,000 refused calls. It could be a script, or your own app with a bug that retries without a pause. Look at the app version and the timing before you call it an attack.

The change: signed-in requests count per user, for example 120 a minute. The limit per address stays only for calls without a login and becomes much higher, for example 3,000. Keep this table as a dashboard. "Refused people who are honest" is the number that tells you if a limit is good.

## Recap

- Ask what an attacker gains from 100,000 calls. That tells you what to count.
- Limits have four jobs: survive, share fairly, slow down guessing, protect money. One number can't do all.
- Count by address, account, target and in total. Each one alone can be avoided or hurts honest people.
- Read `X-Forwarded-For` from the right, over your own proxies only. For IPv6, count the `/64`.
- Take from all buckets in one atomic step. A counter with read, compare, write leaks many calls.
- For stuffing, count **different** accounts per address, and watch the failure rate of the whole site.
- Paid actions need a daily budget and a check that the action has a normal ending, like a code that comes back.
- App attestation is one signal for the server. It isn't a login and it doesn't replace counting.
- Decide per endpoint what happens when the limiter is slow or down, and roll out new limits in shadow mode.
