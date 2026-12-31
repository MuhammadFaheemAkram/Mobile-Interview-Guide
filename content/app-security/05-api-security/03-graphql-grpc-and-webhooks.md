---
title: GraphQL, gRPC and Webhooks
summary: "Three kinds of API where the usual path-by-path protection doesn't fit: one query with 500 questions in it, internal calls without a deadline, and strangers who call you or make you call them."
level: advanced
tags: [graphql, grpc, webhooks, api-security, ssrf, replay]
checked: 2026-12-27
---

## Overview

A shop limits voucher checks to 10 requests a minute. The log of a quiet minute has one line:

```text
"POST /graphql HTTP/1.1" 200
```

The body of that one request looked like this, with 500 lines:

```graphql
{
  v0: voucher(code: "SUMMER-4000") { amount }
  v1: voucher(code: "SUMMER-4001") { amount }
  # ... up to v499
}
```

`v471` came back with 25 euros. The limiter counted **one** request, and the server did 500 checks. Nothing was hacked: giving a field a second name, an **alias**, is ordinary GraphQL.

Much API protection silently assumes REST: one path, one action, one call. Three common interfaces break that. In **GraphQL**, the client writes its own query against one address. **gRPC** is a fast binary protocol, mostly between your own services, where people forget to ask who is calling. A **webhook** turns the direction round: a stranger calls you, or your server calls an address that a customer typed.

Interviewers use them to see if you understand the idea behind a rule or only its REST form. Expect "how do you rate limit GraphQL?", "is introspection a vulnerability?" and "how do you receive a webhook safely?", and then "and if you are the one who sends it?"

## GraphQL: the client writes the question

### Count work, not requests

A query is a tree of fields, and each field runs a function on the server, a **resolver**. Four things make a small text expensive:

| Trick | Example | Limit |
| --- | --- | --- |
| Aliases | The same field 500 times | Cost per field |
| Width | 100 products with 100 reviews each | Page size times inner cost |
| Depth | product, reviews, product, reviews ... | Maximum depth |
| Batching | An array of 50 queries in one body | Turn off, or a small maximum |

The answer to all four is to give each query a **cost** before you run it, refuse the big ones, and take the cost from the caller's budget. The Rate Limits and Abuse topic in this track has a bucket that takes such a cost.

### Your own apps don't need free queries

If only your apps use the API, you know every query they will ever send. Then use **trusted documents** (also called persisted queries with an allowlist). The build collects all queries, the server stores them under an id, and the app sends the id and the variables. The server refuses anything else.

That removes the whole problem of invented queries. It costs a step in the release: the server must know the new queries before the app is out, and keep them as long as an old version is in use.

Be careful with the similar name. **Automatic** persisted queries let a client register a new query at run time. They save bandwidth and protect nothing.

### Every path to an object needs the check

In REST, you protect `/invoices/7`. In a graph, the same invoice can be reached as `invoice(id: 7)`, through `me.orders.invoice`, through `product.buyers.invoices`. A check in one resolver covers one road.

So the check belongs **below** the resolvers, in the function that loads an invoice and always gets the current user. Sensitive fields such as `margin` need their own rule, because the client chooses the fields.

> [!NOTE]
> **Introspection** is the question "which types and fields do you have?". Turning it off in production for a private API is fine, but it's only a curtain. The names are also in your app, and "Did you mean `margin`?" in an error message gives them away one by one. Hide those suggestions too, and protect the field itself.

For browsers with a cookie login, allow only `POST` with `application/json`. A mutation that works through a simple form or a `GET` link can be started from another site.

## gRPC: fast, internal and often open

gRPC sends compact binary messages over HTTP/2, and you call methods such as `/shop.Refunds/Create`. The risks are different:

- **No login by default.** Many tutorials start with an "insecure" channel, and it stays. Use TLS, and decide who may call each method.
- **No deadline by default.** Without one, a call can wait for ever and hold a thread. Set a deadline on every call, and a maximum on the server.
- **Message size.** The default limit for receiving is 4 MB. Lower it where messages are small.
- **Reflection** lists all methods, like introspection. It's useful in a test system and unnecessary in production.
- **Types aren't rules.** Protobuf guarantees that `amount` is a number. It doesn't guarantee that it's positive. A missing number arrives as `0`.

The right place for the login and the method list is an **interceptor**, a function that runs before every method. A new method is then closed until somebody writes its rule.

## Webhooks: calls from outside and to outside

### Receiving

A webhook is a `POST` from a partner to your URL: "parcel delivered". Everybody can send one, so the signature is the login. The topic Calling External Services Reliably in the Python track shows the basic check: signature over the raw body, a time window, a unique event id, a fast answer.

The parts that go wrong later are these:

- **Changing the secret.** For some days, both secrets must work. The open **Standard Webhooks** format allows several signatures in one header, separated by spaces.
- **When to remember the id.** If you save "seen" first and then crash, the event is lost, because the repeat looks like a duplicate. Save the id and the event **in one transaction**, and let a worker do the rest.
- **The id must be inside the signature.** Otherwise someone sends the same signed body with a new id, and it's new to you.
- **What the event says isn't permission.** "Order 7 is paid" with a good signature is still only about orders of **that** partner. Check that 7 belongs to them.

### Sending: your server follows a customer's address

If you offer webhooks, customers type a URL and your server calls it. That is **SSRF** by design: server-side request forgery, where someone makes your server send requests to places they can't reach, such as `http://169.254.169.254/` or an internal admin page.

```mermaid
flowchart TD
  A["Customer's URL"] --> B{"https and port 443?"}
  B -->|no| X["Refuse"]
  B -->|yes| C["Ask DNS, then connect"]
  C --> D{"Is this address public?"}
  D -->|no| X
  D -->|yes| E["Signed POST, no redirects"]
```

The check in the middle must happen **at the moment of connecting**. If you check the name when the customer saves it, they can change the DNS answer tomorrow. An attack with such a change is called **DNS rebinding**.

Three more rules for senders: sign every delivery with a secret per endpoint, show only the status in the dashboard and not the response, and send from separate machines that can't reach anything internal.

> **Coming from mobile or backend:** a push message is a webhook with the phone as receiver. In both cases, treat it as "something changed" and load the real state from the source.

## Code examples

### A cost for every query

This runs on the parsed query, before any resolver. A field costs 1, or more if it's listed. A list multiplies what is inside it by its page size:

```typescript
import {
  Kind, type DocumentNode, type FieldNode, type SelectionSetNode,
} from "graphql";

const WEIGHTS: Record<string, number> = { voucher: 20 }; // others cost 1
const PAGE = 100; // the largest page that a resolver returns
type Size = { cost: number; depth: number };

function fieldSize(node: FieldNode, inside: Size): Size {
  const first = node.arguments?.find((a) => a.name.value === "first");
  const asked = first?.value.kind === Kind.INT ? Number(first.value.value) : PAGE;
  const times = first ? Math.max(1, asked) : 1; // -5 must not make it cheaper
  const own = WEIGHTS[node.name.value] ?? 1;
  return { cost: own + times * inside.cost, depth: inside.depth + 1 };
}
```

If the page size is a variable, the code assumes the maximum. Now the walk through the tree. **Fragments** are named parts that a query can use many times:

```typescript
export function measure(doc: DocumentNode): Size {
  const fragments = new Map(doc.definitions.flatMap((d) =>
    d.kind === Kind.FRAGMENT_DEFINITION ? [[d.name.value, d]] : []));
  const known = new Map<string, Size>(); // walk each fragment only once

  function walk(set?: SelectionSetNode): Size {
    const total: Size = { cost: 0, depth: 0 };
    for (const node of set?.selections ?? []) {
      let size: Size;
      if (node.kind === Kind.FRAGMENT_SPREAD) {
        const name = node.name.value;
        size = known.get(name) ?? walk(fragments.get(name)?.selectionSet);
        known.set(name, size);
      } else {
        size = walk(node.selectionSet);
        if (node.kind === Kind.FIELD) size = fieldSize(node, size);
      }
      total.cost += size.cost;
      total.depth = Math.max(total.depth, size.depth);
    }
    return total;
  }
  const operation = doc.definitions.find((d) => d.kind === Kind.OPERATION_DEFINITION);
  return walk(operation?.selectionSet); // the server allows one per request
}
```

`known` isn't about speed alone. Forty fragments that each use the next one twice make 2^40 steps, so without it the check itself could be used to stop your server.

The gate puts everything in order. The parser stops at 2,000 tokens, and the standard rules refuse fragments that go in a circle, before `measure` would run into one:

```typescript
export function refuse(schema: GraphQLSchema, source: string): string | null {
  const doc = parse(source, { maxTokens: 2000 }); // throws on a longer query
  const [error] = validate(schema, doc, undefined, { hideSuggestions: true });
  if (error) return error.message;
  const operations = doc.definitions.filter(
    (d) => d.kind === Kind.OPERATION_DEFINITION);
  if (operations.length !== 1) return "one operation per request";
  const { cost, depth } = measure(doc);
  if (cost > 1000 || depth > 6) return `too large: cost ${cost}, depth ${depth}`;
  return null;
}
```

A normal screen (20 products with 3 reviews each), then the unfriendly ones:

```text
app screen     ok
100 vouchers   too large: cost 2100, depth 2
wide           too large: cost 10101, depth 3
deep           too large: cost 8, depth 8
40 fragments   too large: cost 4398046511103, depth 2
```

The options are those of graphql-js 17. The resolvers must keep their side of the deal: every list has a `first`, and nobody gets more than 100. For production, look for a maintained cost plugin for your server first, and test it with these five queries.

### One gate for all gRPC methods

```python
CALLERS = {"token-orders": "orders", "token-news": "newsletter"}  # stand-in
RULES = {"/shop.Refunds/Create": {"orders"}}  # full method name: who may call


def refuse(code: grpc.StatusCode, text: str) -> grpc.RpcMethodHandler:
    return grpc.unary_unary_rpc_method_handler(
        lambda request, context: context.abort(code, text))


class Gate(grpc.ServerInterceptor):
    def intercept_service(self, continuation, details):
        sent = dict(details.invocation_metadata)
        token = sent.get("authorization", "").removeprefix("Bearer ")
        caller = CALLERS.get(token)
        if caller is None:
            return refuse(grpc.StatusCode.UNAUTHENTICATED, "unknown caller")
        if caller not in RULES.get(details.method, set()):
            return refuse(grpc.StatusCode.PERMISSION_DENIED, "not allowed")
        return continuation(details)
```

Inside the method, `context.time_remaining()` is `None` when the client set no deadline. The test server refuses that too, and takes at most 64 KB:

```text
no token       UNAUTHENTICATED unknown caller
newsletter     PERMISSION_DENIED not allowed
new method     PERMISSION_DENIED not allowed
no deadline    INVALID_ARGUMENT set a deadline up to 10 s
100 KB body    RESOURCE_EXHAUSTED ... larger than max (100000 vs. 65536)
orders         refund accepted
```

"New method" is a method `List` that a colleague added without a rule. It stays closed, and the first test shows it. This gate is for simple calls: a method that streams needs a refusal of the matching kind.

### Receive a webhook while the secret changes

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

const secrets = (process.env.HOOK_SECRETS ?? "").split(",").filter(Boolean)
  .map((s) => Buffer.from(s.replace(/^whsec_/, ""), "base64"));
if (!secrets.length || secrets.some((s) => s.length < 24))
  throw new Error("HOOK_SECRETS: empty or too short");

export function check(id: string, sentAt: string, header: string, body: Buffer) {
  const age = Math.abs(Date.now() / 1000 - Number(sentAt));
  if (!id || !(age <= 300)) return false; // NaN is refused too
  const text = Buffer.concat([Buffer.from(`${id}.${sentAt}.`), body]);
  const given = header.split(" ").filter((s) => s.startsWith("v1,"))
    .map((s) => Buffer.from(s.slice(3), "base64"));
  return secrets.some((secret) => {
    const mine = createHmac("sha256", secret).update(text).digest();
    return given.some((g) => g.length === mine.length && timingSafeEqual(g, mine));
  });
}
```

Two small checks carry weight. The one at the start: with an empty secret, everyone could compute a valid signature, and a lone `whsec_` decodes to exactly that. And `!(age <= 300)`: written as `age > 300`, a timestamp that isn't a number would pass, because each comparison with `NaN` is false.

Deliveries against a small server with an old and a new secret:

```text
old secret             202 stored
same again             200 known
two signatures         202 stored
other id, same bytes   401
an hour old            401
```

In the database, "known" is one statement and a unique key on `(partner, event_id)`. If it returns no row, the event was there already, and the answer is still a `2xx`:

```sql
INSERT INTO webhook_event (partner, event_id, body)
VALUES ($1, $2, $3)
ON CONFLICT (partner, event_id) DO NOTHING
RETURNING id;
```

### Send a webhook without opening the inside

Go lets you look at the real address after DNS and just before the connection. `Control` runs for every attempt, so a changed DNS answer doesn't help:

```go
func onlyPublic(network, address string, _ syscall.RawConn) error {
	target, err := netip.ParseAddrPort(address)
	if err != nil {
		return err
	}
	ip := target.Addr().Unmap() // ::ffff:127.0.0.1 is 127.0.0.1
	shared := netip.MustParsePrefix("100.64.0.0/10")
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || shared.Contains(ip) {
		return fmt.Errorf("%s: %w", ip, errPrivate)
	}
	if target.Port() != 443 {
		return errors.New("only port 443")
	}
	return nil
}

var callbacks = &http.Client{
	Timeout: 15 * time.Second,
	Transport: &http.Transport{
		DialContext: (&net.Dialer{
			Timeout: 5 * time.Second, Control: onlyPublic,
		}).DialContext,
	},
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse // a redirect is a failed delivery
	},
}
```

With a test server on the same machine, `localhost` and the IPv4-in-IPv6 form both end before the connection:

```text
dial tcp 127.0.0.1:42203: 127.0.0.1: address is not public
dial tcp 169.254.169.254:80: 169.254.169.254: address is not public
dial tcp 10.0.0.5:80: 10.0.0.5: address is not public
```

This list isn't complete for ever: some networks have more special ranges, such as `64:ff9b::/96` where NAT64 is used. And if deliveries go through an outgoing proxy, your program connects only to the proxy. Then the proxy has to do this check.

## Pitfalls and interview traps

> [!TRAP]
> **"We limit `/graphql` to 100 requests a minute."** One request can hold hundreds of operations. Limit by cost, and put the guess limit inside the function that checks the code or password.

> [!TRAP]
> **"Introspection is off, so nobody knows our schema."** The queries are in your app, and error messages help. The missing check on a field is the vulnerability, not the list of names.

> [!TRAP]
> **Checking a callback URL only when it's saved.** The DNS answer can be different when you send. Check the address that you really connect to, each time.

> [!TRAP]
> **"gRPC is binary, so it's hard to misuse."** Tools like `grpcurl` speak it from the command line. Without a login and a method list, it's an open API.

## Interview questions

### Q1. Why is rate limiting harder for GraphQL than for REST?

Because the number of requests says nothing about the work. In REST, `GET /products` is one known action. In GraphQL, one request can ask for one field or for 100 products with 100 reviews each. It can also call the same field 500 times under different names.

So I calculate a cost before execution. Each field has a weight, a list multiplies what is inside by the page size, and there's a maximum for cost and depth. The cost is taken from the user's budget, so a big query uses more of it than a small one.

Sensitive actions get a second limit in the business code: five voucher checks a minute per user, however they arrive.

If only our own apps use the API, I prefer trusted documents. Then the server runs only queries that we wrote ourselves.

### Q2. What are trusted documents, and what is the catch?

At build time, all queries in the app are collected and stored on the server under an id, usually a hash. In production, the app sends the id and the variables. An unknown id is refused.

An attacker can still call our queries with other variables, so authorisation stays necessary. But they can't invent a deep or wide query, and requests get smaller.

The catch is the release process. The server must know the queries **before** the app version is live, and keep them until nobody uses that version. For mobile apps that can be years. So I register them in the pipeline and record which app version uses which ids.

It doesn't fit a public API, where customers write their own queries. There I need cost limits.

### Q3. Is it a security problem if introspection is enabled in production?

By itself it's a small one. It gives a stranger a complete map of my API. For a public API that map is the documentation, so I leave it on.

For a private API I turn it off, because nobody needs it there. But I say clearly that this only costs an attacker some time. The queries can be read from the app or from its traffic. Error messages with "Did you mean ..." give away names one by one, so I hide those too.

The real question is what happens when someone asks for `margin` or for another customer's invoice. If that returns data, the fault is the missing check, and hiding the name would not have fixed it.

### Q4. Where do you put authorisation in a GraphQL server?

In the business layer, below the resolvers. A graph has many roads to the same object: directly by id, through the user's orders, through a search. If the check sits in one resolver, the next road is open.

So `loadInvoice(user, id)` is the only way to get an invoice, and it checks the owner or tenant. Every resolver uses it and passes the current user from the request context.

For fields inside an allowed object I add a rule per field: a customer may see the product, only staff may see the margin. A directive in the schema is a nice way to write this, if something enforces it and a test proves it.

One danger is the batch loader that collects ids to save queries. Its cache must live for one request. If it's shared, user B gets what was loaded for user A.

### Q5. What is a webhook, and why does it need a signature?

A webhook is a call in the other direction. I give a partner an address, and their server sends a `POST` when something happens, for example "parcel delivered". I don't have to ask every minute.

The address is public, so anybody who learns it can send "order 7 is paid". The signature is the login of the sender: an HMAC over the id, the time and the raw body, made with a secret that only the two of us have.

A list of the sender's IP addresses is a weak replacement. It changes, and other customers of the same provider send from the same addresses.

### Q6. What is wrong with this webhook receiver?

```javascript
app.use(express.json());
app.post("/hooks/parcel", (req, res) => {
  const mine = createHmac("sha256", process.env.HOOK_SECRET ?? "")
    .update(JSON.stringify(req.body)).digest("hex");
  if (req.headers["x-signature"] !== mine) return res.sendStatus(401);
  markDelivered(req.body.parcelId).then(() => res.sendStatus(200));
});
```

The signature is calculated over JSON that was parsed and written again. That isn't always the same text, so good events will fail now and then. I need the raw bytes.

If the variable is missing, the secret is an empty string, and everybody can sign. The server should refuse to start.

There's no time and no event id, so an old event can be sent again. `!==` isn't a constant-time comparison.

The work happens before the answer. If it's slow, the partner times out and sends again.

I'd verify the raw body with `timingSafeEqual`, check the time, store the event under a unique id, answer `202` and let a worker mark the parcel, after it checks that the parcel belongs to this partner.

### Q7. How do you stop replay attacks on a webhook?

A replay is a real, signed message sent again by somebody who saw it.

The sender puts an id and a time into the **signed** text. I refuse messages older than about five minutes. That closes most of the window, but not the five minutes themselves.

For those, I store each event id with a unique key. A second message with the same id gets a `200` and does nothing. I answer with success because honest senders repeat too, when they didn't get my first answer.

Both values must be covered by the signature. If the id were only a header, an attacker would change it and send the same body again.

I also make the action itself safe to repeat: "set to delivered" instead of "add one". Then a mistake in the first two layers does little harm.

### Q8. Your product lets customers enter a URL for webhooks. What are the risks?

My server will send requests to an address that a stranger chose. They could point it at an internal service or at the cloud's metadata address. That is SSRF.

I allow only `https` on port 443, and check the **IP address at the moment of connecting**. A check when the URL is saved isn't enough, because DNS can change. Redirects count as failures. Private, loopback and link-local addresses are refused.

The stronger wall is the network: deliveries run on separate machines or through an outgoing proxy that can't reach anything internal.

Then the quieter risks. The dashboard shows the status and never the answer, or it becomes a tool for reading internal pages. I limit deliveries per customer, because my server could be used to flood somebody else. And I ask the customer to prove that they own the endpoint, for example by answering a test event with a value from it.

### Q9. How do you secure gRPC between internal services?

First, TLS on both sides, so each service proves its identity. Usually the mesh or the platform manages the certificates.

Then an interceptor on the server. It takes the caller's identity and looks the full method name up in a list. If there's no rule, the answer is `PERMISSION_DENIED`, so a new method is closed at first. If I don't know the caller at all, it's `UNAUTHENTICATED`.

Third, limits. gRPC has no deadline by default, so I require one, and the server has its own maximum. The message size is as small as the method allows. For streams I limit the number and the duration.

And I check values as I would in REST. The types are guaranteed, the meaning isn't: a missing amount arrives as zero, and a negative one is a valid number.

### Q10. A partner changes their webhook secret, and at 03:00 all deliveries fail with 401. What do you do, and how do you prevent it?

First I check that it's really the secret: all events of this partner fail, others are fine, and the start time fits a change. I don't turn the check off, not even for an hour. A receiver without a signature is an open door for "order paid".

If the new secret is available through the partner's dashboard and our process allows it, I add it **beside** the old one and restart. Good senders repeat for hours or days, so the missing events come by themselves. If theirs doesn't, I ask for a list or use their status API to fill the gap.

To prevent it, our receiver accepts two secrets at all times. The partner signs with both during a change, or we agree on a date. An alert goes off when the share of refused events per partner rises, and also when **no** events arrive.

### Q11. Your team wants to open the internal GraphQL API to customers. What do you check before you agree?

An internal graph was written for our own screens, so everything reachable was assumed to be friendly. I'd check four things.

**Fields.** Which types and fields may a customer see? I build a separate public schema with chosen fields, and don't remove some from the internal one. Otherwise each new internal field is public on the day it's added.

**Authorisation.** For each road to an object, a test with two customers.

**Cost.** Page sizes, maximum cost and depth, a budget per customer, timeouts for slow resolvers. I run our heaviest real queries to choose the numbers.

**Promises.** Once a customer uses a field, we can't remove it quickly. We need a way to mark fields as old and to see who still uses them.

I'd also ask why GraphQL. If customers need three things, three REST endpoints are easier to limit and support.

> [!SENIOR]
> Give a decision, not a list: "Yes, with a separate schema and trusted partners first. We measure cost for four weeks, and then decide on the public limit."

## Problem solving

### Problem 1: One query, four problems

A clinic's app offers GraphQL. Say what each part of this query could mean for the server, and which rule stops it.

```graphql
query {
  a: login(email: "ana@example.com", pin: "1000") { token }
  b: login(email: "ana@example.com", pin: "1001") { token }
  doctors(first: 5000) {
    patients(first: 5000) { name doctor { patients { name } } }
  }
}
```

#### Solution

1. **Guessing through aliases.** `a` and `b` are two tries in one request, and there could be hundreds. The limit on tries belongs in the login function, per account. A high weight for `login` helps as a second layer. A login should also be a mutation, or better an endpoint of its own outside the graph.
2. **Width.** 5,000 times 5,000 is 25 million patients. The resolver has a maximum page of 100, and the cost rule refuses the query before that.
3. **A list without a page size.** The inner `patients` has no `first`, so a cost formula that relies on it counts 1. Make `first` required in the schema for each list. That's a check a machine can do in the pipeline.
4. **The road around the check.** Who may read a doctor's patients? If only `patient(id)` has a check, `doctors.patients.name` returns all names. The check belongs in the function that loads patients.

## Recap

- GraphQL: one request can hold hundreds of actions. Limit by cost, page size, depth and tokens, and refuse batches.
- For your own apps, run only queries that you registered at build time.
- Put the object check below the resolvers, because a graph has many roads to one object.
- Introspection off is tidy. It doesn't replace a check on the field.
- gRPC: TLS, a caller list per method in an interceptor, a deadline on every call, small message limits.
- Receiving webhooks: raw bytes, id and time inside the signature, two secrets at a time, id and event saved together.
- An empty secret must stop the server from starting.
- Sending webhooks is SSRF by design: check the address at connect time, no redirects, separate network.
- Watch for silence too. "No events since 02:00" is an alert.
