---
title: API Design
summary: "The contract is the only part of the system that you can't deploy again. How to write one that suits a screen, a bad network and an app from last year."
level: senior
tags: [system-design, api, pagination, versioning, errors]
checked: 2026-12-23
---

## Overview

An online furniture shop adds one new order status, `returned`. The deploy goes well, and no log shows an error. The next evening, customers call. They have waited at home all day for a sofa that was already back in the shop, because their app said "On the way". It was last winter's version, with this line:

```kotlin
val title = if (order.status == "delivered") "Delivered" else "On the way"
```

You can deploy the server ten times a day. You can't deploy the phones. Some people will run that exact version for a year, with the contract you wrote on the day it shipped.

That is the one idea of this page: **an API for an app is a promise to every version you ever released**. The app needs calls that fit its screens and errors that it can act on. The server needs the freedom to change everything behind the line.

So good API design here isn't about pretty addresses. It answers four practical questions. How many trips does a screen cost? What happens when the list moves? What should the app do with this error? And what does last year's app do with tomorrow's answer?

The [HTTP and REST page](/python/web-apis-and-fastapi/http-and-rest-api-design) teaches methods, status codes and headers. This page is about the decisions that touch both sides.

## One call per screen, or one per thing

The clean way is one address per thing: orders, offers, profile. The server team likes it, because each part has one owner and its own cache time.

The phone pays for it. Say one trip over mobile data takes 150 ms. If the home screen first loads the profile, then the active order, then the courier, then the offers, that is four trips in a row: **600 ms of waiting**, before the server has done any work. Calls that run side by side cost far less. The chain is the problem.

Three ways to break the chain, from small to large:

| Way | Good when | Price |
| --- | --- | --- |
| Ask for related data: `?include=courier` | One screen needs one extra thing | Some more server code |
| One call for a screen: `GET /home` | The first screen, opened all the time | Must change with the screen |
| A backend for frontend (BFF) | Many services, app and web differ a lot | One more service to run |

A **BFF** is a small server for one kind of client. It collects the parts and returns what the screen needs. Keep business rules out of it, and let the mobile team own it. If another team owns it, every new screen waits for them.

```mermaid
flowchart TB
  subgraph APP["App"]
    HOME["Home screen"] --> CL["API client"]
    DET["Order screen"] --> CL
  end
  subgraph SRV["Server"]
    BFF["App backend"] --> ORD["Orders"]
    BFF --> OFF["Offers"]
    BFF --> USR["Profiles"]
  end
  CL -->|1| BFF
  CL -->|2| ORD
```

1. **The first screen**: one call, several parts, shaped for the app.
2. **One thing**: `GET /orders/9`, the same address for app and web.

Use both. A combined call for the first screen or two, and plain resources for the rest.

### One slow part must not empty the screen

A combined call has a weak point: it is as slow as its slowest part, and one failure can take everything down. So each part gets its own time limit, and the answer says how each part went.

```json
{"sections": [
  {"kind": "active_orders", "status": "ok", "items": [{"id": "o_9"}]},
  {"kind": "offers", "status": "unavailable"}
]}
```

The word `unavailable` matters. If the server sent an empty list, the app would believe it and delete the offers that it has saved. Now it can tell "there are none" from "I couldn't find out", and keep showing the old ones.

Decide which part is required. If the active orders fail, the whole call fails. If the offers fail, nobody should notice.

## Lists that move: a cursor, not a page number

"Page 2" means "skip 20, give me 20". While the user reads page 1, a new order arrives at the top. Everything moves down by one, and page 2 starts with an order that is already on the screen. When a row is deleted, one is skipped, and this user never sees it.

A **cursor** says "continue after this row". It holds the sort values of the last row, packed into a string that the app sends back and never opens.

```python
import base64
import json


def pack(row):
    raw = json.dumps([row["at"], row["id"]])
    return base64.urlsafe_b64encode(raw.encode()).decode()


def list_orders(table, limit, cursor=None):
    # A real server does this with an index on (at, id).
    rows = sorted(table, key=lambda r: (r["at"], r["id"]), reverse=True)
    if cursor:
        last = tuple(json.loads(base64.urlsafe_b64decode(cursor)))
        rows = [r for r in rows if (r["at"], r["id"]) < last]
    page = rows[: limit + 1]  # one extra row tells us if there is more
    more = len(page) > limit
    after = pack(page[limit - 1]) if more else None
    return {"items": page[:limit], "next": after}


table = [{"id": n, "at": f"10:0{n}"} for n in range(1, 6)]
first = list_orders(table, limit=2)
table.append({"id": 6, "at": "10:06"})  # a new order arrives
second = list_orders(table, limit=2, cursor=first["next"])

print([r["id"] for r in first["items"]], [r["id"] for r in second["items"]])
# -> [5, 4] [3, 2]
newest_first = sorted((r["id"] for r in table), reverse=True)
print("page 2 by number:", newest_first[2:4])
# -> page 2 by number: [4, 3]
```

Order 4 shows twice with page numbers. With the cursor, it doesn't. Two orders can share the same time, so the id is part of the sort.

Because the app never looks inside, the server can change what a cursor holds. For a ranked list, it can point to a saved copy of the ranking. It may also expire. Then the server answers with a clear code, and the app starts again from the top.

The app has its own half. It drops rows whose id it already shows, because in some lists an item can change its place between two pages. And pull to refresh replaces the list instead of adding to it.

> [!NOTE]
> There are two kinds of cursor, and they are easy to mix up. This one says "where am I in this list". The one on the [Sync page](/system-design/building-blocks/sync) says "what has this device not seen yet". The second also reports edits and deletes, the first doesn't.

## Errors the app can act on

An error message for a developer is a sentence. An error message for an app is an instruction. Ask of each one: **what should the app do next?** There are only a few answers.

```typescript
type Reply = { status: number | null; code?: string }; // null: no answer

function nextStep({ status, code }: Reply): string {
  if (status === null || status === 408 || status === 429 || status >= 500)
    return "wait, then send the same request";
  if (status === 401) return "refresh the login once, send again";
  if (status === 426) return "ask the user to update";
  if (code === "still_processing") return "wait, then send the same request";
  if (code === "version_conflict") return "load the new version first";
  if (code === "cursor_expired") return "start the list again";
  return "stop, and tell the user";
}

const replies: Reply[] = [
  { status: null },
  { status: 409, code: "version_conflict" },
  { status: 409, code: "coupon_already_used" }, // newer than this app
];
for (const reply of replies) console.log(nextStep(reply));
// -> wait, then send the same request
// -> load the new version first
// -> stop, and tell the user
```

The last line is the important one. The app doesn't know `coupon_already_used`, because the code is newer than the app. It still does the right thing, because the **status class gives a safe default** and the code only refines it.

So an error carries four things: a status, a stable `code`, a text that may be shown to the user in their language, and an id that support can search for. The code never changes. The text can change any day, so no app may compare it.

"Send the same request" is only safe if the call can be repeated. For anything that creates or pays, that needs a key. The [Safe Retries page](/system-design/building-blocks/safe-retries) is about nothing else.

## Versions, when old apps live for months

Assume that 5 to 15 percent of users are more than three months behind, and then measure your own number. So every change to the contract meets an app that has never heard of it.

| Change | An old app |
| --- | --- |
| Add a field to an answer | Ignores it. Safe |
| Add an optional field to a request | Doesn't send it. Safe |
| Make a request field required | Gets an error on every call |
| Remove a field, or make it `null` | May crash, or show an empty place |
| Add a new status value | Fine only if the app was ready for it |
| Change a unit or a meaning | Shows wrong numbers, with no error at all |

The last row is the worst, because nothing alerts you. If `price` goes from pounds to pence, old apps show 1,990 pounds. Add `price_minor` next to it.

For a new status value, give the old app something to say. Send the code for logic **and** a text for people:

```json
{"id": "o_9", "status": "returned", "status_text": "Returned to sender"}
```

An app that doesn't know `returned` maps it to "unknown", shows the text, and hides the buttons that depend on the status. It's not perfect, but it's honest.

With these rules, real new versions are rare. When a change can't be made by adding, publish `/v2/orders` for that one call. Keep `/v1` as a thin translation on top of the same logic. Count calls to `/v1` by app version. Remove it when the number is small enough that you can ask those people to update.

> [!SENIOR]
> Let the app say what it can do, not only which version it is: `X-Capabilities: returns, split-payment`. Then the server doesn't need a list that says "iOS from 5.2, but Android from 5.4". This also works when a feature is switched off in one version.

## REST, GraphQL or gRPC

The honest answer is that it matters less than the contract. **REST** is my default for apps: HTTP caching works, every tool understands it, and a person can read it. **GraphQL** earns its place when many screens need different shapes and the app team wants to change them without asking. You pay with caching that you build yourself and limits on expensive queries. The server also needs care, so that one query doesn't become 200 small ones. **gRPC** is strong between services, and for typed streams. On a phone it works too, but some proxies are difficult, and debugging by eye is harder. Whichever you choose, you still have to answer the same questions: who makes the id, what gives the order, what may be repeated, and what an old app does with a new value.

## In a design round

> "I'll keep the contract small. The home screen gets one call, so the app doesn't chain four trips. Each part in it can fail alone. Everything else is a plain resource. Lists use a cursor, because new items arrive while people scroll. Every error has a stable code, and the status class tells the app if it may try again. Anything that creates something carries an id made by the phone, so a repeat is harmless. Old versions will be out there for months, so I only add fields, and the app must survive a value it doesn't know. If I ever have to break something, I version that one call and count who still uses the old one."

**Where it comes back**

- [Social Feed](/system-design/app-and-server-cases/social-feed): the list is ranked and moves all the time, so the cursor does the hard work.
- [Super App](/system-design/app-and-server-cases/super-app): one home screen with parts from many teams, where one broken part must stay alone.
- [Payments and Wallet](/system-design/app-and-server-cases/payments-and-wallet): the difference between "refused" and "we don't know" is the whole contract.
- [Autocomplete Search](/system-design/more-cases/autocomplete-search): a tiny contract, called on nearly every key press.

## Pitfalls and interview traps

> [!TRAP]
> **"We'll put v2 in the address when we need it."** A new version of everything doubles your tests and helps nobody. Most changes can be made by adding. Say how you avoid versions first, then how you do one.

> [!TRAP]
> **`200 OK` with `{"error": "..."}` for a failed call.** Retries, caches and dashboards all read the status. Now a dead database looks healthy. Only a combined call may say 200 while one optional part is missing.

> [!TRAP]
> **One endpoint per screen for the whole app.** Then every change of design needs a server release, and forty endpoints return nearly the same order. Do it for the screen that opens the app, and for the ones that really chain calls.

> [!TRAP]
> **Leaving the paging for later.** The list has 30 rows today, so it returns all of them. In a year it has 5,000, and the old app expects them all in one answer. Page every list from the first release.

## Interview questions

### Q1. The home screen needs data from five services. How do you design the API for it?

I give the app one call that returns all parts, from a small server layer made for the app. The phone makes one trip over a slow network, and the five calls happen inside the data centre, side by side.

Each part gets a time limit and a status of its own. I decide with the product team which part is required. If offers are slow, the answer says "unavailable", and the app shows the last ones it saved. If the main part fails, the call fails.

The price is one more thing to run, and a call that changes when the screen changes. So I do it for the first screen, not for every screen.

### Q2. Why is a page number wrong for a list that changes?

Because it counts from the top, and the top moves. If one item arrives while the user reads page 1, page 2 starts with an item they have already seen. If one is removed, they miss one and never know.

A cursor says "after this item", so changes at the top don't matter. It is also faster on deep pages, because the database jumps to a place in an index instead of counting past thousands of rows.

What I lose is "jump to page 37". Nobody does that in a feed. For an admin table with fixed filters, page numbers are fine.

### Q3. A product manager wants to rename a field because the name is confusing. What do you say?

That the new name can come, but the old one can't go yet. I add the new field and fill both. New app versions read the new one. The old field stays until almost nobody runs a version that needs it.

I also ask what the rename is worth. Users never see field names, and we would carry two fields for perhaps a year. If the meaning is wrong, it's worth it, because the next developer will use the field wrongly. If it is only taste, I write a better description in the API documents and move on.

### Q4. How does an app survive an error code that it has never seen?

By looking at the class first. A 5xx, 429, 408 or no answer means "maybe later". A 401 means "refresh the login". Any other 4xx means "this request won't work as it is". Those three are enough for safe behaviour.

The code then adds detail for cases that the app knows, such as opening the top-up screen for "insufficient funds". For an unknown code, the app shows the text that the server sent, in the user's language, and a way to contact support. What it must never do is crash, or retry a 4xx for ever.

### Q5. When would you choose GraphQL for a mobile app?

When there are many screens with different needs, several clients, and an app team that changes the UI every week. Then it's a real gain that a screen can ask for exactly its fields without a server release.

I'd want two things ready first. A limit on query cost, because one bad query from an old app can hurt everybody. And a fixed list of allowed queries per app version, which also makes caching easier.

For an app with ten screens and one team, I'd stay with REST and one combined call for the home screen. It solves the same problem with less to operate.

### Q6. How do you know when an old API version can be removed?

I count. Every request carries the app version, so a dashboard shows how many people still use the old call, and from which versions. Without that header, nobody dares to remove anything.

Then I make the group smaller on purpose: a soft hint to update, later a blocking screen for versions that are too old. I look at who is left, because a few business customers on locked tablets can matter more than thousands of others.

Before I remove it, I switch it off for an hour at a quiet time. If nobody complains, it goes. If somebody does, I have learned it cheaply.

### Q7. Should the app calculate the total price, or the server?

The server. The app can show a quick preview while the user changes the basket. But the number they confirm comes from the server and has an id. "Pay quote q_81" is much better than "pay 19.90".

Otherwise the rule lives in every app version. When a discount changes, last year's app still calculates the old one, and the user sees two different totals. It's also in the user's hands, so it can be changed.

The same goes for permissions. I send `"can_cancel": true` instead of explaining the rule to three platforms.

### Q8. How big should a page be?

About two to three screens. For a list where 8 rows are visible, I take 20. Then the first screen appears fast, and there is time to load the next page before the user reaches the end.

Too small means many trips, and each one can fail. Too large means a slow first screen and data that nobody scrolls to. A row is about 1 to 2 KB of JSON, so 20 rows are about 5 to 10 KB compressed.

I let the app send a limit, and the server caps it, for example at 100. Otherwise somebody will ask for 10,000.

### Q9. The app team and the server team want to work in parallel. How does the contract help?

We write it first, as a machine-readable description such as OpenAPI, and review it together in one meeting. Both sides generate types from it. The app works against a fake server with example answers, and the server is tested against the same examples.

The examples should include the uncomfortable ones: an empty list, an unknown status, a missing part, a 409. Most teams only write the happy one, and that's where the surprises come from.

After that, a check in the build compares each change with the last released contract, and stops anything that isn't just an addition.

### Q10. Your app sends the same data to a public API for partners. Would you use the same endpoints?

Not automatically. The app's endpoints follow its screens and change every few weeks. Partners want something small that stays the same for years. If both share one API, either the app gets slow to change or the partners break.

I'd share the logic behind them, not the surface. The partner API is plain resources with stable names, its own keys and its own limits. The app has its combined calls.

One warning: anybody can look at the traffic of an app. So the app's API needs the same checks on the server as the public one. "Only our app calls it" is never a protection.

### Q11. What do you return when somebody asks for something that they may not see?

Usually 404, the same as for something that doesn't exist. A 403 would confirm that order 9 is real, and somebody could try numbers to learn which ones exist.

I use 403 when the person already knows that the thing exists, for example a team member without the right to edit. Then "you can't do this, ask an admin" is more helpful than "not found".

For the app, the difference matters too. On a 404 it may remove its saved copy. On a 403 it should also stop showing private data that it saved earlier.

## Recap

- An API for an app is a promise to every version that you ever released.
- Chained calls are the enemy. One combined call for the first screen, plain resources for the rest.
- Each part of a combined answer can fail alone, and "unavailable" is different from "empty".
- A cursor says "after this row". Page numbers repeat and skip rows when the list moves.
- The status class gives a safe default, the code adds detail, the text is for people.
- Only add. A changed meaning is worse than a removed field, because nothing fails.
- Send a text next to each status, so an old app can show a value it doesn't know.
- Prices and permissions come from the server.
- Count calls by app version, or you will never be able to remove anything.
- REST, GraphQL or gRPC matters less than ids, order, errors and old versions.
