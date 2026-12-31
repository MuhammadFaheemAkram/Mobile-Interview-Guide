---
title: Feature Flags and Experiments
summary: "One service that decides what is on, for whom, in every app and every backend service. The app must open without its answer, and one person must always get the same variant."
level: senior
tags: [system-design, feature-flags, experiments, rollout, remote-config]
question: "Design the feature flag and experiment service for our company. We have two mobile apps, forty backend services, and product managers who want to test everything."
checked: 2026-12-23
---

## Overview

> "Design the feature flag and experiment service for our company. We have two mobile apps, forty backend services, and product managers who want to test everything."

An `if` with a value from a server sounds easy. Two promises make it hard.

**The app must open without an answer.** No network, the service is down, first start on a plane: every flag still has a value, at once. **One person must always get the same variant.** Otherwise the user sees a button that changes colour, and the experiment measures nothing.

The interviewer is testing whether you treat this as a safety system. It touches every screen, so its own failure must be boring.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Who asks for flags? | Two apps and forty services | Two ways to deliver: answers to phones, rules to servers |
| How fast must "off" work? | Within a minute for people in the app | A check while the app is open, and a block on the server |
| Do tests start before sign-in? | Some do | Each test says what it counts: a person or an install |
| How long do old app versions live? | A year or more | A flag can't be deleted when the team is done with it |
| How many tests at once? | About 30 | Tests must not influence each other |

**What it does:** turn a feature on for a percentage, a country or an app version, split people into variants, record who saw what, and turn things off fast.

**How well:** reading a flag never waits for the network. An outage of this service changes nothing on any screen. The same person gets the same variant everywhere.

**Out of scope:** the statistics page for analysts, layouts sent from the server, updates of the app's code.

## Step 2: Estimates

I assume 20 million people a day who start the app five times.

| Number | How | What it decides |
| --- | --- | --- |
| 1,200 requests a second | 100 million starts a day, about 5,000 at the peak | A small service. Most answers are "nothing changed" |
| 6 KB on the phone | 100 flags x 60 bytes | One small file, read before the first screen |
| 200,000 decisions a second | 40 services x 5,000 | Services decide in their own memory, never with a call |
| 930 exposure events a second | 20 million people see 4 tests a day | They travel with the normal analytics events |
| 122,000 people per variant | To see 5.0% become 5.25% | Tests need size. A 1% rollout finds crashes, not small gains |

The last number uses a common rule: 16 x p x (1 - p) / difference². Say it before the test starts, because it decides whether the test is worth building.

## Step 3: The contract

| Call | Who uses it | What it is for |
| --- | --- | --- |
| `GET /config` | Apps | Final answers for this person and this app version |
| `GET /live` | Apps | A few kill switches, the same for everybody |
| `GET /rules?after=88410` | Services | All rules, kept in memory and updated |
| `POST /events` | Apps and services | "This person saw variant B", with other analytics |
| `PUT /flags/{key}` | The admin page | Change a rule, with a name, a reason and a history |

```http
GET /v1/config
Authorization: Bearer ...
X-Install-Id: 5b0e7c1a
X-App-Version: 8.4.1
X-Platform: ios
If-None-Match: "88410-3f"

200 OK
ETag: "88412-3f"
{"version": 88412,
 "flags": {"new_search": true, "pay_button": "B"},
 "install_flags": {"welcome": "A"}}
```

`flags` are calculated for the person, `install_flags` for this install. Somebody who isn't part of a test gets no value for it, so they see the default and aren't counted.

These values are used from the next start of the app. The kill switches in `/live` work at once. An open app asks for them every minute. With a million open apps that is 17,000 requests a second, but all for one tiny file, so a cache answers them.

**Who makes what.** The app makes the install id. The server makes the version of the configuration. Nobody stores who is in which group, because it is calculated.

**Errors.** A timeout, a 5xx or a broken answer means: keep the last good configuration and try later. A single value of the wrong type falls back to its default and is reported.

**Change over time.** An app ignores flags it doesn't know. The server never sends an app a variant whose code isn't in that version. So every rule can say "from 8.4.1", and versions are compared as numbers, since 8.10 is newer than 8.9.

> [!NOTE]
> The phone gets answers here, as on the [React Native page](/react-native/system-design/design-e-commerce-app-with-ota-and-experiments). The [iOS page](/ios/delivery-cicd/observability-and-release-quality) sends rules and lets the phone calculate. Both work. I choose answers, because then a new kind of rule needs no new app version.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    FILE["Defaults, saved file"] --> SNAP["Values now"]
    FILE <--> SYNC["Fetch"]
  end
  subgraph SRV["Server"]
    CFG["Config API"] --> RULES["Rules"]
    EVT["Events"] --- SVC
    RULES --> SVC["40 services"]
  end
  SYNC -->|1| CFG
  SNAP -->|2| EVT
```

1. **Fetch**: "what is new for me?" at each start, and the kill switches while the app is open.
2. **Exposure**: "this person saw variant B".

**Trace one flag.** Mia opens version 8.4.1. Before the first screen, the app reads the saved file, puts it over the defaults, and freezes the result for this start. Search opens with `new_search` off. In the background, version 88412 arrives with `new_search` on. The app saves it and changes nothing on the screen. Tomorrow Mia gets the new search from the first frame.

When she opens the payment screen, the app asks for `pay_button`, gets "B", draws B, and only then writes an exposure event.

**The payment service decides the same way.** It has the same rules in memory and runs the same calculation with Mia's id. But her phone may still show yesterday's answer. So the app sends the variant it shows with the request, and for wording and layout the service follows the screen. For a price or a limit it never does. There the server decides and the phone shows the result.

## Step 5: Deep dives

### The same person, the same variant, without storing it

Take the name of the experiment and the id of the person, hash them, and take the remainder after dividing by 10,000. That number is the person's bucket. A rollout to 25% means "buckets 0 to 2,499".

```typescript
import { createHash } from "node:crypto";

// 0 to 9999, always the same for this person and this experiment.
function bucket(key: string, unit: string) {
  const digest = createHash("sha256").update(`${key}:${unit}`).digest();
  return digest.readUInt32BE(0) % 10_000;
}
const isOn = (key: string, unit: string, percent: number) =>
  bucket(key, unit) < percent * 100;

const people = Array.from({ length: 100_000 }, (_, i) => `user_${i}`);
const share = (group: string[], test: (p: string) => boolean) =>
  `${((100 * group.filter(test).length) / group.length).toFixed(1)}%`;

const groupA = people.filter((p) => isOn("pay_button", p, 50));
const at10 = people.filter((p) => isOn("new_search", p, 10));

console.log("bucket of user_42:", bucket("pay_button", "user_42"));
console.log("in group A:", share(people, (p) => isOn("pay_button", p, 50)));
console.log("10% to 25%, who keeps it:",
  share(at10, (p) => isOn("new_search", p, 25)));
console.log("new_search inside group A:",
  share(groupA, (p) => isOn("new_search", p, 10)));
// -> bucket of user_42: 5297
// -> in group A: 50.0%
// -> 10% to 25%, who keeps it: 100.0%
// -> new_search inside group A: 10.0%
```

Each line is a promise you can say aloud:

- **The split is about even**, without a table of 20 million rows.
- **Growing keeps people.** Whoever had the feature at 10% still has it at 25%.
- **Tests are independent.** The name is part of the hash, so group A of one test isn't group A of all tests. Without it, the same people get every risky feature first.

One trap: only 10% of people should take part in a 50/50 test. Then "takes part" needs a second hash with another name. With the same one, those people are in buckets 0 to 999, and all of them get A.

Don't use the hash function built into your language: Swift and Python give strings another value in each process. And agree the exact bytes: the Python code below gives the same bucket as the app. A shared test should prove that for every platform.

**Which id?** Another id means another bucket, and the button changes. So every experiment names its unit. A test on the payment screen uses the person. A test on the welcome screen uses the install id for the whole test, also after sign-in. The event carries the same id.

**Somebody signs in halfway?** Treat it as a new start, and sign-out too. The app deletes the last person's `flags`, keeps `install_flags`, fetches, and freezes again. If that takes more than a second, tests on the person show the default and log nothing. An answer that was asked for the last person is thrown away.

### Freeze, except for the emergency stop

```typescript
type Values = Record<string, unknown>;
type Disk = { flags: Values; live: Values }; // the saved file

function startApp(disk: Disk, log: (event: string) => void) {
  const frozen = { ...disk.flags }; // from the last start, not touched again
  const logged = new Set<string>();
  return {
    onFetched: (news: Partial<Disk>) => Object.assign(disk, news),
    isLive: (key: string, byDefault: boolean) =>
      typeof disk.live[key] === "boolean" ? disk.live[key] : byDefault,
    // Call this where the variant is drawn, not when the app starts.
    variant(key: string, byDefault: string) {
      const value = frozen[key];
      if (typeof value !== "string") return byDefault; // and no event
      if (!logged.has(key)) log(`saw ${key}=${value}`);
      logged.add(key);
      return value;
    },
  };
}

const disk: Disk = { flags: {}, live: {} }; // just installed
const day1 = startApp(disk, console.log);
day1.onFetched({ flags: { pay_button: "B" } }); // from /config
day1.onFetched({ live: { cards: false } }); //    from /live
console.log("day 1:", day1.variant("pay_button", "A"));
console.log("cards on:", day1.isLive("cards", true)); // off at once
const day2 = startApp(disk, console.log);
console.log("day 2:", day2.variant("pay_button", "A"));
console.log("drawn again:", day2.variant("pay_button", "A"));
// -> day 1: A
// -> cards on: false
// -> saw pay_button=B
// -> day 2: B
// -> drawn again: B
```

On the first day there is no saved answer, so Mia gets the default and **isn't counted**. This happens equally often in both groups, so it doesn't bend the result. It's the one exception to "always the same". For a test on an early screen, show a loading state for a second at most, then take the default.

**How fast is "off"?** An open app asks every minute, and when it returns to the screen. A phone that sleeps gets nothing for sure, because a silent push is only a hint. The dangerous moment is the next start, when the saved file still says "on". So protect the risky action itself: ask for `/live` before the payment screen opens, wait one second at most, and **let the server refuse the old path**.

### Count people when they see it, then check the count

An exposure event means "this person really saw the variant". If you count everybody at the start of the app, most of them never reach the payment screen. They hide the effect. Log the control group at the same place too, or you compare two different crowds.

Before you look at any result, look at the group sizes. This check is called sample ratio mismatch. You planned half and half. If the groups are clearly unequal, something removes people from one of them, such as a crash in B. Then the result means nothing, however good it looks.

```python
import hashlib, math


def bucket(key: str, unit: str) -> int:
    digest = hashlib.sha256(f"{key}:{unit}".encode()).digest()
    return int.from_bytes(digest[:4], "big") % 10_000


def split_looks_wrong(a: int, b: int) -> bool:
    """For a 50/50 test. By chance alone: less than 1 time in 1,000."""
    return abs(a - b) / math.sqrt(a + b) > 3.3


print("bucket of user_42:", bucket("pay_button", "user_42"))
print("47 and 53:", split_looks_wrong(47, 53))
print("4,700 and 5,300:", split_looks_wrong(4_700, 5_300))
# -> bucket of user_42: 5297
# -> 47 and 53: False
# -> 4,700 and 5,300: True
```

The same 47 to 53 is luck with 100 people and an alarm with 10,000.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why nothing breaks |
| --- | --- | --- |
| The flag service is down | Nothing | Phones use the saved file, services their memory |
| First start without network | The default version | Every flag has a default in the app |
| Somebody types a wrong rule | The old values stay | Rules are checked before saving, and one click goes back |
| Variant B crashes at the start | The app closes twice, then opens with A | Two failed starts in a row: ignore saved variants, but keep the kill switches |
| A service starts while rules can't load | Nothing | It reads its last copy from disk |

**A changed flag is a release.** It reaches everybody faster than any app version, so it needs the same care: who changed what and why, a second person for payment flags, and a rollout in steps of 1, 10, 50 and 100 percent.

**Ship it** in this order: defaults and the saved file, then on and off, then percentages, then experiments. **Watch** how long a change takes to reach 90% of active phones, how often defaults are used, and crashes per variant.

**Clean up.** Each flag has an owner and an end date, and the build fails when the date has passed. First remove the code, then wait. The rule on the server stays until the last app version that reads it is gone. [Ship and roll back](/compare/ship-and-roll-back) shows where flags fit beside store releases.

**What I gave up.** Changes come one start late, except for kill switches. If most people kept the app open for days, I'd change my mind and also apply new values when the app returns after an hour.

## On the phone

- **Read the file before the first screen**, and keep it small.
- **Names in one typed list**, each with its default, so nobody can misspell one.
- **Choose defaults for old phones.** The default is what a person without any answer gets, a year from now. For most features that is "off", for a kill switch it is "on".
- **A page for testers** that lists all flags and can force a value. Forced values never create exposure events.

## What each level covers

### Mid-level

- **Requirements:** Asks which apps and services need flags, and how fast "off" must work.
- **Contract:** Has one call that returns all flags, not one call per flag.
- **Drawing:** Gives every flag a default inside the app.
- **Drawing:** Saves the last configuration and opens the app from it.
- **Deep dives:** Turns a feature on for a percentage of people.
- **Wrap-up:** Uses a kill switch to stop a broken feature.

### Senior

- **Estimates:** Lets services decide in memory, because a call per decision is far too much.
- **Contract:** Keeps the last good configuration on any error and shows the user nothing.
- **Contract:** Targets by app version, so nobody gets a variant their app doesn't contain.
- **Drawing:** Freezes values for one start and applies new ones at the next.
- **Deep dives:** Puts people into stable buckets with a hash of experiment name and id.
- **Deep dives:** Logs exposure when the variant is drawn, in both groups.
- **Deep dives:** Says honestly how late a kill switch reaches a phone, and also blocks on the server.
- **Wrap-up:** Gives each flag an owner and an end date.

### Staff

- **Requirements:** Names the unit of each test, a person or an install, and what happens at sign-in.
- **Estimates:** Calculates how many people a test needs before anybody builds it.
- **Deep dives:** Checks group sizes before results, and stops the analysis when they don't fit.
- **Wrap-up:** Treats a changed flag as a release, with steps, history and a second person.
- **Wrap-up:** Keeps the server rule until the last app version that reads it is gone.

## Pitfalls and interview traps

> [!TRAP]
> **Waiting for the flags at every start.** A splash screen that waits for the flag service turns its outage into an outage of the whole app. Open with what you have.

> [!TRAP]
> **A random number on the phone.** It's a fair split until the person installs again or uses a tablet. Then they see both variants, and your server can't know which one. Calculate it from an id.

> [!TRAP]
> **Deleting a finished flag on the server.** The feature is at 100%, so somebody cleans up. Last year's app gets no answer, takes its default, and the feature disappears for those people.

## Interview questions

### Q1. The flag service is down for an hour. What happens in the apps and in the backend?

If it's built well, nobody notices. The apps open with the configuration they saved last time. An app that was just installed uses the defaults inside it. The services decide with the rules they hold in memory, and a service that restarts reads its last copy from disk.

What stops working is change, and that includes kill switches. So the most dangerous features need a second way to stop them: a plain setting in the service that does the work.

### Q2. How do you make sure that one person always sees the same variant?

I don't choose, I calculate. I hash the name of the experiment together with the person's id and turn the result into a number from 0 to 9,999. Numbers below 5,000 get A, the others get B. The same input gives the same answer on the phone, on the server and next week, and nobody has to store it.

All platforms must use the same hash on the same bytes, which I check with a shared list of examples. And the id must stay the same during the test. If the test starts before sign-in, I use the install id for the whole test, otherwise the button changes at the moment somebody signs in.

### Q3. A feature behind a flag is losing orders right now. How fast can you turn it off on phones?

I turn it off in the service first. People with the app open get it within about a minute, because an open app asks for kill switches every minute. Phones that sleep get it at the next start, or a moment after it, because they first read their saved file.

That moment is the risk. So the server also refuses the broken path from the first second, and its answer sends the app back to the old flow. The payment screen also asks for a fresh value before it opens.

### Q4. When exactly do you count a person as part of an experiment, and why does it matter?

When the variant appears in front of them, once per session. Not when the app loads its configuration.

Suppose 20 million people open the app and one million reach the payment screen. If I count everybody, 95 percent of both groups saw no difference at all, and a real effect disappears in the noise. The control group must log at the same place. And if the app had to use its default because it had no answer, I log nothing, since that person wasn't given a variant.

### Q5. The dashboard shows variant B winning by eight percent, but B has 47 percent of the people instead of 50. What do you do?

I don't trust the result until I know why. With tens of thousands of people, 47 instead of 50 isn't luck. Something removes people from B before they are counted.

The usual reasons: B crashes on some phones, B loads more slowly and people leave, or the event is sent at another place in B. The people who are left in B are special, for example those with fast phones. They would order more anyway. I compare the split per app version and per platform, find the cause, fix it, and start the test again with new groups.

### Q6. Should a flag be evaluated on the phone or on the server?

For phones I prefer the server. It knows more about the person, a new kind of rule needs no new app, and the app only gets a few answers. It also keeps our rules private, because anybody can read what an app downloads.

Evaluation on the phone has advantages too. One file for everybody can come from a cache, and the app can decide again offline when the person changes. I'd choose it for an app without accounts. For backend services it's the other way round: they get all rules and decide in memory, because a call for each decision is slow and can fail.

### Q7. How do you run 30 experiments at once without mixing them up?

Mostly I let them overlap. The experiment's name is part of the hash, so a person's group in one test says nothing about their group in another. So the influence of test one is spread evenly over both groups of test two.

That fails when two tests touch the same thing, such as two designs of one button. For those I use a layer: the people are divided first, and each person can be in only one test of that layer. The price is size, because three tests in one layer get a third of the people each and run about three times as long.

### Q8. A flag needs app version 8.4.1, because 8.4.0 has a bug in the new screen. Where do you put that rule, and what can go wrong?

In the rule on the server: "iOS, 8.4.1 or newer, 10 percent". The app sends its version with each fetch, so 8.4.0 gets "off".

Three things go wrong in practice. Versions are compared as text, and then 8.10 looks older than 8.4. The app updates, but starts with the file saved by the old version, so I save the app version in the file and fetch early after an update. And an experiment counts people who can't have B at all. So the version rule must decide who enters the test, before anybody is put into a group.

### Q9. How do you stop flags from making the code impossible to maintain?

Every flag is born with an owner, a kind and an end date. A release flag lives for weeks, an experiment until its decision, and only kill switches and settings may stay. When the date passes, the owner's build fails, because reminders don't work.

The code reads flags in one place per feature: which version of the screen do we open? I test the variants that are really live, not all combinations. The code goes away soon, but the rule on the server stays until no installed version asks for it.

### Q10. Would you build this service or buy one?

I'd buy it or take an open source one. The admin page, the history, the rights and the statistics are far more work than the hash.

What I'd always build is the thin layer in our own code: one typed list of flags with defaults, one way to read them, one way to log exposure. Before signing I'd check three things: what the app does when their service is down, whether it runs on our servers without a call per decision, and where personal data goes.

## Recap

- The app must open without an answer: defaults inside it, the last saved file on top.
- Values are frozen for one start. New ones wait for the next. Kill switches work at once.
- A variant is calculated from experiment name and id, the same way on phone and server.
- The name in the hash keeps tests independent. A growing percentage keeps the people it had.
- Phones get answers. Services get rules and decide in memory.
- Log exposure when the variant is drawn, in both groups, and never for a default.
- Unequal groups mean a broken test, however good the result looks.
- The server must be able to refuse a path. A sleeping phone can't be told.
- A changed flag is a release, with steps, history and an end date.
- Keep the server's rule until the last app version that reads it is gone.
