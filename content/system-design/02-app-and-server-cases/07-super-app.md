---
title: Super App
summary: "Rides, food, groceries and a wallet in one app, built by 20 teams with their own services. One team's bad day must stay that team's problem, on the phone and on the server."
level: senior
tags: [system-design, super-app, gateway, server-driven-ui, releases]
question: "Design a super app: rides, food, groceries and a wallet in one app. 20 teams build it, and each team runs its own services."
joins:
  ios: system-design/design-modular-super-app-platform
  android: system-design/design-modular-super-app-platform
  flutter: system-design/design-white-label-super-app
  react-native: system-design/design-super-app-and-brownfield-platform
checked: 2026-12-23
---

## Overview

> "Design a super app: rides, food, groceries and a wallet in one app. 20 teams build it, and each team runs its own services."

There is no hard algorithm here. The hard part is that 20 teams share things that can't be split: one binary, one start, one home screen, one login, one wallet.

One idea decides the case: **"your part is missing" is a normal answer, everywhere**. The home screen has a plan for a section that didn't come. The shell has a plan for a mini-app that is switched off. Then no team can take the others down, and no team has to wait for the others.

The interviewer is testing whether you can turn an organisation into contracts. Many candidates draw modules in the app or services on the server. A strong answer shows the same wall on both sides.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| One app in the store, or several? | One | 20 teams share one release |
| Who writes the mini-apps? | Our teams, partners later | Partners need a stronger wall |
| Must home change without a release? | Yes, several times a week | The server sends the layout |
| Can one team need another? | Yes, everybody needs the wallet | Contracts between teams |
| What must always work? | Opening the app, a running order, paying | These may not depend on any other team |

**What it does:** one login for everything. A home screen with sections from many teams. Mini-apps open each other and pay with one wallet. Each team can switch its features on and off.

**How well:** home is useful in under 1 second, also when a team is down. A broken mini-app can be switched off within 5 minutes. A download stays under 150 MB.

**Out of scope:** the inside of each mini-app, and how the wallet moves money.

## Step 2: Estimates

I assume 10 million people a day who open the app 4 times each.

| Number | How | What it decides |
| --- | --- | --- |
| 460 home calls a second, 2,000 at the peak | 40 million a day | Small. Traffic isn't the problem |
| 16,000 calls a second to the teams | 2,000 x 8 teams per home | Each team's part needs a short cache and a time limit |
| Nearly 6 hours a month without a home | If it needs all 8 teams, each up 99.9% | Home may not need anybody |
| 600 ms added to the app's start | 20 teams x 30 ms on the phone | No team runs code before the first frame |
| 100 MB of the download | 20 teams x 5 MB | A size budget per team |

The third row is the one to say aloud. If the eight fail at different times, all of them are up together only 99.2% of the time. Eight good services make one bad home screen.

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `GET /home?catalogue=14` | The sections of the home screen, in order |
| `GET /config` | Which mini-apps are on, for this version and city |
| `/rides/...`, `/food/...` | Each team's own API, behind one gateway |
| `POST /food/orders` | Creates the order, and with it a payment id |
| `POST /wallet/payments/{id}/confirm` | The person says yes in the wallet's own screen |

```http
GET /v1/home?catalogue=14

200 OK
{"sections": [
   {"id": "ride_now", "type": "shortcut", "team": "rides",
    "data": {"title": "Airport, 24 min"}, "open": "app://rides/new"},
   {"id": "offers", "type": "carousel", "team": "food",
    "data": {"items": [{"title": "Lunch deals"}]}}],
 "missing": ["groceries"]}
```

`catalogue=14` is the list of section types that this app version can draw. An old app gets only what it knows. If an unknown type arrives anyway, the app skips it. `missing` tells the app that groceries failed, which is different from "groceries has nothing today".

**Three contracts, not one.** Between app and server: the calls above. Between mini-apps: small interfaces, such as "open the wallet for payment 81 and tell me how it ended". Between the shell and each mini-app: a name, the links it owns, and "start me when I'm opened".

**Who makes which id.** The food app makes the order's key at the tap and [sends the same one again](/system-design/building-blocks/safe-retries) after a timeout. The food **service** makes the payment, because a price that comes from a phone can't be trusted.

**Errors.** `503` with the code `switched_off` comes from the gateway before any work is done. The app shows "back soon" and doesn't retry. No answer, 429 or other 5xx: retry with a growing pause, inside that mini-app only. A 401 goes to the shared login, which refreshes once for everybody.

**Change over time.** Fields and calls are only added. Each team keeps its API working for every app version that the shell still allows.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    SHELL["Shell"] --> MINI["Mini-apps"]
    MINI --> KIT["Shared kit"]
    SHELL --> KIT
  end
  subgraph SRV["Server"]
    CFG["Switches"]
    GW["Gateway"] --> HOME["Home service"]
    HOME --> TEAMS["Team services"]
    GW --> TEAMS
    TEAMS --> WAL["Wallet"]
  end
  KIT -->|1| CFG
  KIT -->|2| GW
  KIT -->|3| GW
```

1. **Switches.** A small file from a CDN. It has its own address, so it can still be read when the gateway is down.
2. **Home**, already joined and cut to what this app can draw. It passes the gateway like every other call.
3. **Everything else.** The gateway checks the login, applies limits, and sends `/food/...` to the food team. The wallet is a team service too. It's drawn apart because the others need it.

The **shell** owns the start, the tabs and all links. The **shared kit** has login, network, the wallet's interface and the design system. A mini-app never imports another mini-app.

The home service is a **backend for the frontend** (BFF): a service that prepares data for one screen. It joins and orders. It has no business rules, or it becomes the place where all 20 teams wait for each other.

**Trace one start.** Omar opens the app. The shell draws the home from last time, saved on the phone. No mini-app has run any code yet. It asks for switches and for home. The home service asks 8 teams and waits 300 ms. Groceries is slow, so its name goes into `missing`. The app updates the other sections and keeps the old groceries section. Omar taps Food, and only now does the food code start.

## Step 5: Deep dives

### A home screen that needs nobody

Both sides have a job. The server doesn't wait for a slow team:

```python
import asyncio

async def build_home(teams, wait):
    tasks = {name: asyncio.create_task(load())
             for name, load in teams.items()}
    await asyncio.wait(tasks.values(), timeout=wait)
    sections, missing = [], []
    for name, task in tasks.items():
        if task.done() and task.exception() is None:
            sections.append(task.result())
        else:
            task.cancel()  # too late or failed: go on without it
            missing.append(name)
    return {"sections": sections, "missing": missing}

async def rides():
    return {"id": "ride_now", "team": "rides"}

async def food():
    raise RuntimeError("food had a bad deploy")

async def groceries():
    await asyncio.sleep(5)

teams = {"rides": rides, "food": food, "groceries": groceries}
home = asyncio.run(build_home(teams, wait=0.05))
print([s["id"] for s in home["sections"]], "missing:", home["missing"])
# -> ['ride_now'] missing: ['food', 'groceries']
```

The real one adds a short cache per team, and it stops asking a team for a few seconds after many failures.

The app then joins this answer with the home that it saved last time:

```typescript
type Section = { id: string; team: string; type: string; savedAt: number };
type Home = { sections: Section[]; missing: string[] };

const KNOWN = new Set(["shortcut", "carousel"]); // catalogue 14
const TOO_OLD = 24 * 60; // minutes

function nextHome(
  saved: Section[], answer: Home, off: Set<string>, now: number,
) {
  const kept = saved.filter(
    (s) => answer.missing.includes(s.team) && now - s.savedAt < TOO_OLD,
  );
  return [...answer.sections, ...kept].filter(
    (s) => KNOWN.has(s.type) && !off.has(s.team),
  );
}

const make = (id: string, team: string, type: string, savedAt: number) =>
  ({ id, team, type, savedAt });
const saved = [
  make("offers", "food", "carousel", 900),
  make("basket", "groceries", "carousel", 900),
  make("points", "loyalty", "shortcut", 900),
];
const answer = {
  sections: [make("ride_now", "rides", "shortcut", 1000),
    make("game", "loyalty", "wheel_v2", 1000)],
  missing: ["food", "groceries"],
};
const home = nextHome(saved, answer, new Set(["food"]), 1000);
console.log(home.map((s) => s.id).join(", "));
// -> ride_now, basket
```

The new ride section shows. The groceries section stays from last time, because groceries is only missing. The food section goes, because food is switched off. The new game is skipped, because this version can't draw it. In the real app, each section also keeps its place in the order.

> [!WARNING]
> An old carousel is fine. An old wallet balance or an old price isn't. Those sections say in the contract that they may not be kept, and the app shows a placeholder.

### One wallet that everybody uses

Food wants 18 euros. It must not touch the card, and it must not believe the phone.

1. The food app sends the order. The food **service** checks the price and asks the wallet service for a payment. It gets back `pay_81`, already tied to this order and this amount.
2. The food app calls the wallet's interface: "confirm `pay_81`".
3. The wallet's own screen opens and loads the amount **from the wallet service**. Omar confirms with his face.
4. The wallet service tells the food **service** that `pay_81` is paid, and repeats it until food answers. The order starts on this message, once, even if it comes twice.
5. The wallet screen closes, and the food app gets "paid", "cancelled" or "don't know yet".

Step 5 is only a hint for the screen. If the phone dies between 3 and 5, the order still goes on, because the two services talk to each other. On "don't know yet", the food app asks its own service and never starts a second payment. The [payments case](/system-design/app-and-server-cases/payments-and-wallet) goes deeper.

So the rule between teams is: **the phone carries ids and shows screens, and the servers exchange facts.**

### Switching off a team in five minutes

A slow service can be walled in. A crash can't: all native mini-apps live in **one process**. When groceries crashes, rides goes with it. So the answer to a crash is to stop running that code, fast.

A switch works in two places. The app hides the tile, and a link into the mini-app opens "back soon". The gateway refuses new orders, which protects the service from phones that haven't heard yet. Three details matter:

- **Running things stay reachable.** So a switch has two levels. "No new orders" is for a sick service: somebody who waits for a delivery can still open it. "Don't run this code" is for a crash: the shell then shows the running order as a simple web page.
- **The app needs a default.** It ships with a value for each switch and keeps the last file it got. It never waits for the file to start.
- **The app reads the file often**: at start, when it comes back to the screen, and every two minutes in between. The CDN keeps it for one minute at most. A switch counts from the next time somebody opens the mini-app, never in the middle of a payment.

The hard case is a crash during start. The app dies before it can read the switches, on every try. The shell needs a guard that works without a network: it writes "starting" to disk, and clears it after the first ten quiet seconds. If it finds the mark twice in a row, it starts with the bare shell only: no mini-app, and not the saved home, because that may be what crashes. It reads the switches, and mini-apps run only when somebody taps them. A false alarm costs one plain start.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Who is not affected |
| --- | --- | --- |
| Food's service is slow | An older food section, or none | Everybody else, after 300 ms |
| Groceries crashes when opened | A crash each time until the switch arrives, then "back soon" | Rides, food and the wallet |
| The home service is down | The home from last time | All mini-apps |
| The gateway is down | Saved home, "no connection" inside | Nobody. So it stays small and is changed rarely |
| Login refresh gets a 5xx | Nothing. It is tried again later | Everybody stays logged in |

**How 20 teams ship one binary.** A train leaves every week, on time. (The Flutter and React Native pages use two weeks. The rule is the same.) Work that isn't ready stays in it, switched off. The release goes to a small share of users first and stops if crashes rise. Every crash report names a team. Servers are deployed at any time, and always before the app that needs them.

**Budgets.** Start time and download size are shared money. Each team has a number, and the build fails when a change goes over it. **Watch** start time, crash rate and "missing" on home, per team.

**What I gave up.** Teams can't release their app code alone, and the shell team must review shared contracts. I'd change my mind for a partner or a campaign that changes daily: that becomes a web mini-app.

## What differs per platform

- **iOS:** the server may send layout and content. Downloaded code that adds features is against App Review guideline 2.5.2. HTML5 and JavaScript mini-apps are allowed under 4.7, and giving them native APIs needs Apple's permission first.
- **Android:** an app from Play may not load native or DEX code from anywhere else. A few large, rarely used mini-apps can be downloaded through Play Feature Delivery. The start is often slowed by libraries that start themselves through a ContentProvider.
- **Flutter:** Dart is compiled into the app. The Flutter page builds many branded apps from one code base, so it adds a rule: what a brand may not have is left out at build time, because a switch only hides it.
- **React Native:** JavaScript can arrive after the release, but native code can't, and on iOS it may bring fixes, not new features. In the usual setup, all mini-apps share one JavaScript thread. An error while drawing can be caught for each mini-app, but an endless loop freezes all of them.

## What each level covers

### Mid-level

- **Requirements:** Asks how many teams share the app and whether home must change without a release.
- **Contract:** Gives each team its own part of the API behind one gateway.
- **Drawing:** Separates the shell, the mini-apps and the shared kit.
- **Drawing:** Doesn't let one mini-app import another.
- **Deep dives:** Shows the saved home first and updates it when the answer comes.
- **Wrap-up:** Puts unfinished work behind a switch.

### Senior

- **Requirements:** Names what must work when any other team is down.
- **Estimates:** Shows that eight good services make one bad home screen if all are needed.
- **Contract:** Lets the app say which section types it can draw, and skips unknown ones.
- **Contract:** Makes "this part is missing" a normal answer of the home call.
- **Deep dives:** Gives every team's part a time limit on the server.
- **Deep dives:** Lets the services exchange "paid", and treats the phone's result as a hint.
- **Wrap-up:** Ships on a fixed weekly train that waits for no team.

### Staff

- **Estimates:** Turns start time and download size into a budget per team.
- **Drawing:** Keeps business rules out of the gateway and the home service.
- **Deep dives:** Recovers from a crash at start without a new release.
- **Deep dives:** Switches off a mini-app in the app and in the gateway, but keeps running orders open.
- **Wrap-up:** Says which team owns each shared part and each crash.

## Pitfalls and interview traps

> [!TRAP]
> **"The app calls the eight teams itself."** Then every start makes eight calls on a mobile network, and each app version has its own idea of what to do when one fails. Join them on the server, with one time limit.

> [!TRAP]
> **"Mini-apps are separate, so a crash stays inside."** Separate modules are a wall for people, not for the process. A native crash ends the whole app. Say this first, and then show the switch.

> [!TRAP]
> **The phone tells the food service that it was paid.** A changed app can lie, and an honest one can die on the way. The wallet service tells the food service.

> [!TRAP]
> **Making every screen server-driven, to avoid releases.** You get a slow, limited copy of the app that is hard to debug. Use it for home and campaigns. Checkout stays in code.

## Interview questions

### Q1. Your home screen shows parts from eight teams. One team's service becomes slow. What happens?

Nothing that a user would notice. The home service gives each team 300 ms, then answers without the slow one and says that it's missing. The app keeps that section from last time, if it isn't too old, or closes the gap.

The time limit alone isn't enough. If thousands of requests wait 300 ms for a dead service, they use up connections. So after many failures the home service stops asking for a few seconds. The price is that somebody may see an offer from this morning. For a price or a balance I wouldn't accept that, and I'd show a placeholder.

### Q2. A mini-app crashes the whole app during start, for everybody on the new version. How do you save them?

With a guard that was in the app before. The shell writes a mark when it starts and clears it when it has run quietly for ten seconds. If it finds the mark twice, it starts without the saved home and without any mini-app. It reads the switches and leaves out the broken part.

Without that guard, a switch doesn't help, because the app dies before it reads it. Then only a new release helps, and that takes hours or days. I'd also stop the rollout at once, so that most people never get this version. And I'd ask why a mini-app ran code during start at all.

### Q3. Food needs to take a payment. How do you let it use the wallet without giving it the wallet?

Food's service creates the payment at the wallet's service, with the right amount, and gets an id. The food app only passes that id to the wallet's screen. The wallet shows the amount from its own server, asks the person, and closes with a result.

So food never sees a card, and the amount never comes from a phone. The wallet's service tells food's service when it's paid. The result on the phone is only for the screen. The cost is one more call between services. In return, one team is responsible for everything that has to do with money.

### Q4. Why do you have both a gateway and a home service? Isn't that the same thing?

They have different jobs and change at a different speed. The gateway is on the path of every request. It checks the login, applies limits and forwards. If it breaks, everything breaks, so it should be boring and rarely changed.

The home service prepares one screen, and product people want to change it every week. If I put that logic into the gateway, 20 teams would change the most dangerous part of the system. The home service may even be down for a while: the app shows the saved home, and all mini-apps still work. I'd say no to business rules in both.

### Q5. How does one login work for 20 teams and their services?

The shell owns it. The refresh token stays in the shared kit, in secure storage. Mini-apps never see it. They make a request through the shared network code, and it adds a short-lived access token. When that expires, one refresh runs, and all waiting requests use its result.

On the server, the gateway checks the token and passes on who the person is. Each team still decides what this person may do with its data. Logout is the part that people forget: the shell deletes the saved home and tells every mini-app to delete its user data, and a test logs in as a second person to prove it.

### Q6. Product wants every screen to be driven by the server, so that nobody waits for a release. What do you say?

Yes for home, offers and campaigns, no for the rest. Those screens change weekly and are mostly content. A list of known sections, sent by the server, fits them well.

A checkout or a live ride has state, errors, offline behaviour and rules. If I describe that in JSON, I'm building a programming language without tools, and every old app version has to understand it. The real wish is usually "ship without waiting", and there are cheaper answers: a weekly train, switches, and content that can be edited. Also, the server may send layout, but not new code.

### Q7. 20 teams share one release. On the day of the release, one team isn't ready. What do you do?

The train leaves. The code of that team is in it, switched off. They take the next train in a week, or switch the feature on when their server is ready.

This only works if two things are true. Switched-off code must be safe to ship, so both states are tested. And a week must be a short wait, because a team that misses a monthly release will fight for a delay. A team may stop the train only for something that got worse for users, not for something new that is missing. And old switches get an end date, or we'll have 400 of them.

### Q8. App start became 400 ms slower in a year, and no team did anything wrong. How do you get it back and keep it?

Each team added a few milliseconds, and nobody owned the total. So first I measure the start on a mid-range phone and give each part a name.

Then I change the rule. A mini-app may register its name and its links at start, and that's all. Its code runs when somebody opens it. What really must run early, such as crash reporting and the session, is on a short list that the shell team owns. The build measures the start and fails when a change makes it slower.

### Q9. A partner company wants its own mini-app inside yours. What is different from your own teams?

Trust. Our teams share our code review, so they can share our process. A partner's code can't. It runs in a web view, which is a real wall, with a small bridge to our app.

The bridge has a short list of calls: who is the user, with their consent, open a payment, close. Each partner gets only the ones we approved, and a token that works only for them, never the user's own login. Payment goes through our wallet's screen. We can switch each partner off alone. On iOS there are extra review rules for this, so I'd read them before we promise a date.

## Recap

- "Your part is missing" is a normal answer, on the server and on the phone.
- Eight services at 99.9% make a home screen at 99.2%. So home needs none of them.
- The app says which sections it can draw, skips unknown ones, and keeps the last home.
- No mini-app runs code before it is opened.
- Mini-apps talk through small interfaces. The phone carries ids, and the servers exchange facts.
- One process means that a crash can't be walled in. Switch the code off instead.
- A guard for crashes at start makes the switch work when it matters most.
- Switch off in the app and in the gateway, and keep running orders open.
- A weekly train that waits for nobody, with unfinished work switched off.
- Start time and size are budgets per team, and the build checks them.
