---
title: Dependencies and Supply Chain
summary: "Three lines in package.json bring 151 packages. What a lock file promises, how to turn a long finding list into two decisions, and why an SDK in your app deserves more suspicion than a library on your server."
level: senior
tags: [dependencies, supply-chain, sbom, lock-file, sdk]
checked: 2026-12-27
---

## Overview

A pull request fixes the date format in reminder mails. Two source files look good. The third is `package-lock.json`, and the reviewer scrolls past it, as everybody does:

```diff
     "node_modules/ms": {
       "version": "2.1.3",
-      "resolved": "https://registry.npmjs.org/ms/-/ms-2.1.3.tgz",
-      "integrity": "sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXv..."
+      "resolved": "https://files.example.net/ms-2.1.3.tgz",
+      "integrity": "sha512-8O5gzOACTBUiO/ifkgsaaJILEvIjJS2b2ZekDuih..."
```

`package.json` hasn't changed. The name is right, and so is the version. But the code now comes from another address. With npm 10 and a local server in place of that address, this is what happens: `npm ci` installs the foreign package without a word, `npm ls` shows `ms@2.1.3`, and `npm audit` says `found 0 vulnerabilities`.

None of the three is broken. The hash matches, because the hash was changed too. And `audit` looks up names and versions in a list, never the content.

Most of the code that you ship was written by people you've never met. This page is about living with that: what you bring in, what a lock file protects, what to do with a list of known holes, and how to be careful with SDKs in a mobile app. How to protect the build itself, with split jobs, pinned actions and provenance, is in the Securing the Pipeline topic of the DevOps track.

Interviewers ask "your scanner reports 90 vulnerabilities, what now?" and "how do you decide whether to add a library?". They want a method for both.

## How it works under the hood

### Three lines, 151 packages

A small Node service with these three lines:

```json
{
  "dependencies": { "express": "4.17.1", "lodash": "4.17.20" },
  "devDependencies": { "mocha": "8.2.0" }
}
```

After `npm install` the lock file has **151 packages**: 51 that run in production and 100 that only the test tool needs. You chose three. The rest are **transitive**: dependencies of dependencies.

Each of them has an owner with a password, a laptop and a bad day now and then. So there are two different problems, and people mix them up all the time:

| | A known hole | A malicious package |
| --- | --- | --- |
| What it is | Honest code with a mistake | Code written to harm you |
| Who finds it | Your scanner, by version | Nobody, at first |
| What helps | Updating soon | Not updating at once |
| When it hurts | When somebody attacks it | The moment you install it |

The third row is the difficult part of the job: the two cures pull in opposite directions. The way out is a short wait for normal updates and a fast lane for security fixes.

### What a lock file promises

A lock file says: **the same thing as last time**. It doesn't say that the thing is good. For each package it stores the exact version, and in most ecosystems also a hash of the content:

| Ecosystem | File | Strict install |
| --- | --- | --- |
| npm | `package-lock.json`: address, hash | `npm ci` |
| Python, uv | `uv.lock`: hashes | `uv sync --locked` |
| Dart | `pubspec.lock`: version, hash | `dart pub get --enforce-lockfile` |
| Swift | `Package.resolved`: version, commit | `xcodebuild` with `-onlyUsePackageVersionsFromResolvedFile` |
| Gradle | `gradle.lockfile`: versions only | Hashes are a second file, see below |

The strict install matters as much as the file. A plain `npm install` or `pub get` may write a new lock file during the build, and then the build isn't what you reviewed.

Gradle is the odd one. Its lock file is optional and has no hashes. Those are in `gradle/verification-metadata.xml`, and you create it with one command:

```bash
./gradlew --write-verification-metadata pgp,sha256 --export-keys help
```

From then on, Gradle refuses an artifact whose hash or signing key isn't in the file. The first run trusts what it finds, so create it on a day when nothing looks strange, and read later changes.

### How bad code gets in

You don't need to know the attacks in detail. You need to know the doors:

- **A name that looks right.** One letter off, or a plausible name. AI assistants made this worse, because they suggest packages that don't exist, and somebody can register the invented name. In a study shown at USENIX Security 2025, at least 5.2% of the packages suggested by commercial models didn't exist, and 21.7% for open-source models. Newer models do it less, but it still happens. Look at the package's page before you install it, not after.
- **A private name on a public registry.** Your internal `acme-billing` exists publicly with a higher version, and the tool takes that one. This is **dependency confusion**. Use a scope that you own and tie it to your registry.
- **A stolen or tired maintainer.** The package is the one you know, and version 4.2.2 isn't. Waiting some days and blocking install scripts help here.
- **A changed lock file,** as in the opening.
- **A new owner.** Extensions, plugins and small SDKs get sold.

### Choosing one

The cheapest dependency to secure is the one you didn't add. Ask before the first install:

1. **What does it save us?** Forty lines that we understand are often better than a package with nine others behind it.
2. **How much does it bring?** Look at the new lines in the lock file, not at the readme.
3. **Who looks after it?** More than one maintainer, releases in the last year, answers to security reports.
4. **What may it do?** Run scripts at install, open the network, read files, load native code.
5. **How do we get rid of it?** Hide it behind a small interface of your own if it's near the core.

> [!NOTE]
> **Coming from mobile or backend:** on a server, a bad library can be gone in an hour with a new deploy. In an app it stays on phones for months, because users update when they like. So the bar for an app dependency should be higher than for a server one.

### From a list of findings to two decisions

Here's `npm audit` for the small service above, on 27 December 2026:

| Command | High | Low | Total |
| --- | --- | --- | --- |
| `npm audit` | 10 | 5 | 15 |
| `npm audit --omit=dev` | 5 | 3 | 8 |

The second line leaves out the test tool. It isn't zero risk, since it runs on laptops and in CI, but no customer sends it a request.

Then look at **who brings what**. Seven of the eight come in with Express: `qs`, `body-parser`, `send` and so on. The eighth is `lodash`. So this isn't a list of eight problems. It's two updates, `express` to 4.22.3 and `lodash` to 4.18.1. After them the production list is empty.

What's left after such easy updates is sorted by four questions:

```mermaid
flowchart TD
  A["Finding in production code"] --> B{"Attacked now, in KEV?"}
  B -->|yes| C["Today"]
  B -->|no| D{"Can outside input reach it?"}
  D -->|yes| E["This week"]
  D -->|no| F["With the normal updates"]
```

**KEV** is the list of the American agency CISA with holes that attackers really use. **EPSS** gives a chance between 0 and 1 that somebody attacks it in the next 30 days. The **CVSS** score only says how bad it could be. And don't rely on one source: since April 2026, the American database NVD no longer adds details and its own score to every new entry.

### Reachable or only present

**Reachability** asks whether your program can get to the bad function. It's the question that saves most work, and also the one that people answer too quickly. Two of the packages above show both sides:

- `lodash` has a hole in `_.template`. If you never call that function, you're not affected by it. A search in your code tells you.
- `qs` reads the query string of **every** request, before your handler starts. You never call it, you may never have heard of it, and it's fully reachable.

So "we don't import it" is no argument for a transitive package. Follow the chain with `npm explain qs`.

Tools can do a part of this. Go's `govulncheck` checks whether your code really calls the bad function, and commercial scanners do it for more languages. They get weaker with dynamic calls, reflection and frameworks that call you. Take "reachable" as a reason to hurry, and "not reachable" as a reason to wait, not to forget.

If you decide that something doesn't apply, write it down in a form that ends:

```yaml
- id: GHSA-r5fr-rjxr-66jc
  package: lodash
  decision: not affected, _.template is never called
  checked_by: anna
  expires: 2027-03-31
```

A machine-readable statement of this kind is called **VEX**. Customers who scan your product may ask for it.

### SDKs in an app

An SDK for ads, analytics or chat isn't a library that you call. It's a guest that lives in your process:

- It has **all permissions of your app**. If the user gave you the location, the SDK has it. Android and iOS don't separate it from your code.
- It can read what your app can read: the keychain items of the app, its files, the text on screen.
- It often has a **remote configuration**. Its behaviour can change on a Tuesday, without a release of yours.
- It's often a closed binary, so your scanner sees a name and little more.

The stores hold **you** responsible. Apple says so in plain words, and asks for a privacy manifest and, for binaries, a signature when you add an SDK from its list of common ones. In Google Play, your data safety form has to include what the SDKs collect.

For iOS there's a new reason to check: CocoaPods' central index has been read-only since 2 December 2026. Your old pods still install, but no new version arrives there, security fixes included. A pod-only SDK is now a dated risk, so plan the move to Swift Package Manager.

## In practice

### Watch the addresses in the lock file

One line finds the opening's trick. Run it in CI and fail on a host that you don't expect:

```bash
jq -r '.packages[].resolved // empty' package-lock.json \
  | cut -d/ -f1-3 | sort | uniq -c
```

```text
    150 https://registry.npmjs.org
      1 https://files.example.net
```

npm 12, from July 2026, goes further. The same lock file stops the install:

```text
npm error code EALLOWREMOTE
npm error Fetching packages of type "remote" have been disabled
```

It also doesn't run install scripts until you approve the package. If your CI image still has npm 10, that's a good reason to update.

And in reviews: a lock file change without a change in the manifest needs an explanation. It can be honest, for example after `npm audit fix`. Then the bot or the author can say so.

### Force one transitive version

Express can't be updated this week, and you want the fixed `qs` now:

```json
{
  "dependencies": { "express": "4.17.1" },
  "overrides": { "qs": "6.17.2" }
}
```

`npm ls qs` then shows `qs@6.17.2 overridden`, and one high finding is gone. Express was never tested with this version, so run your tests, and write next to the ticket when the override goes away. Forgotten overrides hold packages back for years. Gradle has constraints for the same job, and Dart has `dependency_overrides`.

### Make an ingredient list and ask it something

An **SBOM** (software bill of materials) is the list of what's inside a build. `syft` makes one from a folder or an image:

```bash
syft dir:. -o cyclonedx-json > sbom.json
jq -r '.components[] | select(.name == "qs") | .purl' sbom.json
```

```text
pkg:npm/qs@6.7.0
```

The `purl` is a package's name in a form that all tools understand. Make the SBOM in the build that makes the release, and store it with the release's version number.

For an app, this answers "which versions on the phones contain the bad SDK?" in one search. Without it, somebody has to check out the lock file of every release that is still in use.

The laws move in this direction. The EU's Cyber Resilience Act counts downloaded apps as products. Since 11 September 2026 it asks manufacturers to report holes that are actively exploited, and its main duties follow in December 2027. Ask your legal team what applies to you.

### Look at what an SDK update really changed

The change log says "bug fixes". The built app tells more:

```bash
aapt2 dump permissions app-before.apk > before.txt
aapt2 dump permissions app-after.apk  > after.txt
diff before.txt after.txt
```

Android merges the manifests of all libraries into yours, so an update can add a permission, an exported component or a receiver without a line in your code. Store the merged manifest in the repository and let CI fail when it changes. On iOS, compare the privacy report that Xcode builds from all manifests, and run the app behind a proxy on a test device: which hosts are new?

Start each SDK only after the user's consent and only where it's needed. A chat SDK doesn't have to run on the payment screen.

### A routine that people keep up

| When | What | Who |
| --- | --- | --- |
| Each week | Grouped updates, older than some days | Bot, team approves |
| Same day | Fix for an exploited, reachable hole | On-call engineer |
| Each quarter | Remove unused packages and SDKs | Team |
| Each new package | The five questions above | Author and reviewer |

For "older than some days", npm 11 and 12 have a setting, `min-release-age=7` in `.npmrc`. It also holds back installs that people do by hand.

The weekly part decides whether the second line works. A team that updates each week jumps from 4.21 to 4.22 on a bad day. A team that is three years behind has to do a migration during an attack.

## Pitfalls and interview traps

> [!TRAP]
> **"The audit is clean, so our dependencies are safe."** The audit compares names and versions with a list of known holes. A malicious package from last night isn't on it, and a swapped package under the right name never will be.

> [!TRAP]
> **"We pin everything, so we're protected."** Pinning keeps the version of today, with its holes of tomorrow. Without regular updates, pins turn into the reason why you're attackable.

> [!TRAP]
> **`npm audit fix --force` in CI.** `--force` may take new major versions and break the app, or bring in a package that's one hour old. Updates belong in a pull request with tests.

> [!TRAP]
> **"We never call it, so it isn't reachable."** Frameworks call things for you. A parser for headers, query strings or images is reached by any request, even if its name is nowhere in your code.

> [!SENIOR]
> Measure the time, not the number. "From a published fix to all users: 2 days on the server, 80% of phones after 3 weeks" tells you if you'd survive a bad Friday. The count of open findings changes with every scanner update. For apps, this number is also the argument for a forced-update screen and for a remote switch per SDK.

## Interview questions

### Q1. What does a lock file protect you from, and what not?

It fixes the exact version of every package, transitive ones included, and usually a hash of the content. So a build today and one in March use the same packages, and if somebody changes a package under the same version in the registry, the hash doesn't match and the install fails.

It doesn't say that a package is good. If version 4.2.1 was malicious when we locked it, we install it faithfully each time. It also doesn't protect against a changed lock file: anyone who can edit the address and the hash together gets their own package installed.

So I use the strict install in CI, such as `npm ci`, I treat a lock file change as code in a review, and I check in CI that all addresses belong to our registry.

And it needs a partner: a bot that proposes updates. A lock file alone slowly becomes a list of known holes.

### Q2. The scanner reports 90 vulnerable dependencies. How do you handle it?

I turn the list of findings into a list of updates. I leave out what only runs in development and group the rest by the direct dependency that brings it in. Ninety findings are often ten updates, and most of those are small version steps that tests can check.

What stays I sort by risk. Is it being exploited, for example on CISA's KEV list? Then it's today's work. Can input from outside reach the bad code? A parser that sees each request comes before a function that we never call. The CVSS score comes last, because it says how bad, not how likely.

What we can't update gets an override, a workaround or a written exception with an end date.

Then I fix the cause of the pile: weekly grouped updates, so that it doesn't grow again. I'd tell my manager the time from fix to production, not the number 90.

### Q3. How do you decide whether to add a new library?

I start with what it saves. If it's a small function, I'd rather write it with a test. For cryptography, date rules or a file format it's the opposite: our own version would be worse.

Then I look at what comes with it. I install it in a scratch folder and count the new packages. I check who maintains it, when the last release was, how they handled a security report, and whether it runs scripts at install. I make sure the name is right, especially if an AI assistant suggested it.

For an app I add size, permissions and data collection, since users and the stores will ask me about them.

If it goes near the core, I put it behind a small interface of our own. The decision goes in the pull request in three sentences. That's enough for the next person to understand it, and it stops the reflex to install something for each problem.

### Q4. What is the difference between a vulnerable and a malicious package, and why does it matter?

A vulnerable package is honest code with a mistake. Somebody has to attack me through it, and the cure is to update soon. A malicious package was made to harm. It acts the moment I install it, often in an install script on a laptop or in CI, and it goes for tokens and keys.

The defences are different, and partly opposite. A scanner finds vulnerable versions, because they're in a database. It doesn't find something malicious from last night. Quick updates help with the first and are dangerous for the second.

So normal updates wait some days, because most bad versions are found within hours or days. Security fixes may skip the wait after a person has looked at the change. Install scripts are off unless we approve a package.

The reaction differs too. For a hole I patch. For a malicious package that ran, I assume that every secret on that machine is stolen.

### Q5. What is wrong with this step?

```yaml
- run: npm install
- run: npm audit fix --force
- run: npm test
- run: npm run build && ./deploy.sh
```

This pipeline changes its own ingredients and ships the result without anybody seeing it.

`npm install` may resolve new versions and update the lock file. It should be `npm ci`, which installs exactly what was reviewed.

`npm audit fix --force` is worse. It may jump to new major versions, and it takes a version that could be an hour old. The change isn't committed, so the repository says one thing and production runs another. The next build may choose something else again, and an incident can't be reproduced.

All steps also run in one job. Every package's code runs in the same place as the deploy credentials.

I'd use `npm ci --ignore-scripts`, let a bot open update pull requests, and let `npm audit --omit=dev --audit-level=high` report. It should block only when there's a fix that we can take. Deploying goes in its own job.

### Q6. What is an SBOM, and when did you last need one?

It's a machine-readable list of everything inside a build: names, versions, often licences and hashes. CycloneDX and SPDX are the two common formats.

It pays off on one kind of day: a serious hole in a common library is in the news, and everyone asks if we're affected. If we have an SBOM per release in one searchable place, it's a query. Without one, people search through repositories, and the main branch shows today's state, not what's running or what's on the phones.

It has limits: it shows presence and not danger, it's only as complete as the tool, and closed SDK binaries are a blind spot.

I'd create it in the release build and store it by version. Then I'd test it before I need it: pick a package, and measure how long it takes to name all affected releases. If I hadn't used one in a real case, I'd say that openly and describe this test.

### Q7. A product manager wants a new analytics SDK in the app by Friday. What do you check?

First, what question should it answer, and can the SDK we have do it? Often it can.

If we need it, I look at five things. What data does it collect, and is that in our privacy text and the store forms? Which permissions and components does it add to the merged manifest? Does it have a remote configuration that can change its behaviour? How do updates arrive, for iOS through Swift Package Manager, since CocoaPods gets no new versions? And what does it do to the start time and the size?

I run it for an hour behind a proxy on a test device and look at the hosts and the contents.

Then I add it behind our own small interface, start it after consent, and give it a remote switch, so we can turn it off without a release.

Friday may work for a test build. For the release I'd need the privacy owner's yes, and I'd say that on Monday, not on Friday.

### Q8. How do you handle a vulnerable transitive dependency when the direct one has no update?

First I check if it matters: what does the bad code do, and can our input reach it? I follow the chain with a command such as `npm explain`.

If it matters, there are four ways. I can force the version of the inner package, with `overrides` in npm, constraints in Gradle or `dependency_overrides` in Dart. That's quick, but the outer package was never tested with it, so I run our tests and watch it. I can block the way to it: limit the input's size, turn the feature off, add a rule at the gateway. I can send a fix to the project, which solves it for everyone if somebody there answers. Or I replace the direct dependency.

Most of the time I do the first at once and the third next to it.

I note the override with a reason and a date. Otherwise somebody updates the direct package in a year, and our forced old version silently holds the fix back.

### Q9. How does supply-chain risk differ between a mobile app and a backend?

The biggest difference is taking something back. On the server I deploy a clean version, and the bad one is gone in minutes. An app version stays on phones for months. I can stop the rollout in the store, but not remove it from devices. So I need a minimum version check, remote switches for SDKs, and a server that can reject old clients.

The second is separation. A backend can put a risky parser in its own container with no network. In an app, all SDKs share one process, all permissions and all files.

The third is what's at risk. A bad server package goes for our secrets and the database. A bad SDK goes for our users' data, and the store holds us responsible.

And the tools are weaker. For npm and PyPI, scanners are good. For closed iOS and Android binaries they often see only a name. That's why I also look at behaviour: permissions, network traffic, the privacy report.

### Q10. How would you bring order into dependencies across 40 repositories?

I'd make the good way the easy one. A shared bot configuration gives each repository weekly grouped updates, a wait of some days, and a fast lane for security fixes. If tests are good, small updates of development tools can merge by themselves.

Then a registry proxy. All installs go through it, so we have a log of who installed what and when, one place to block a version, and protection when a public registry is down or deletes something.

Third, visibility: an SBOM from each release build into one store, and a page that shows two numbers for each team, the age of the oldest direct dependency and the time from fix to production.

I'd start with the five repositories that face the internet and use what we learn there. Rules that block come last, only for exploited holes with a fix. If I began with a hard gate for all, 40 teams would ask for exceptions in the first week.

### Q11. A bot updates packages automatically and merges when tests pass. Would you allow that?

For a part of them, yes. The question is what a wrong update could do before somebody notices.

I'd allow it for small version steps of development tools and of libraries with good test coverage, if the version is at least some days old and install scripts are off. This removes boring work, and it keeps us close to current, which is worth a lot on a bad day.

I wouldn't allow it for major versions, for packages in login, payments and cryptography, for native SDKs in an app, or for a package that brings new packages with it. Green tests say that our behaviour is the same. They don't say that the package does nothing else, like reading environment variables.

I'd also keep the merge and the release apart. A merged update goes through staging and a canary like each change. And I'd look every few months at what the bot merged. If nobody can say, we've gone too far.

## Problem solving

### Problem 1: Four findings, one afternoon

Your ticket service reads query strings and JSON from the internet and creates PDF tickets from a fixed template. The scanner lists these in production code. In which order do you work, and what can wait?

1. The query-string parser, denial of service, high, fix available. It's three levels down.
2. A PDF library, code execution through a prepared **input PDF**, critical, no fix.
3. A template function in a utility library, code injection, high, fix available. You don't call it.
4. The database driver, a login weakness with an old password method, medium, on the KEV list, fix available.

#### Solution

**4 first.** It's only "medium", but attackers use it now. Check the condition, which is the old password method, on your database. If you use it, change that and update the driver today. If not, the update can wait until tomorrow, but not for next month.

**1 next.** Nobody imports it, and still each request goes through it. Update the framework that brings it, or force the inner version. Until then a limit on the length of the URL lowers the risk.

**2 needs a look, not panic.** The hole is in reading PDFs, and the service only writes them. Not reachable today. Write that down with an end date, and add a guard: if somebody builds "upload your own ticket design" next month, the decision is wrong. No fix also means that you should look at the project's health.

**3 goes with the weekly updates.** Not called, small update. It costs less to do than to discuss.

"Critical first" would have begun with number 2, the only one that nobody can use here.

### Problem 2: The SDK that asks for more

After an update of a payment-button SDK from 6.1 to 6.2, the store's check of your Android app shows a new permission: approximate location. The change log says "improved fraud detection". The release is planned for tomorrow. What do you do?

#### Solution

Don't ship it tomorrow with 6.2. The permission is then part of **your** app, and you answer for it in the store form and in the privacy text.

1. **Go back to 6.1** for this release, if it has no known hole. With a pinned version, that's one line in the build file.
2. **Find out what happens.** Compare the merged manifests of both builds. Read the SDK's privacy documents, ask the supplier: what's collected, when, is it needed, can it be turned off?
3. **Remove it if it's optional.** In the app's manifest, an entry with `tools:node="remove"` takes a library's permission out. Test the payment afterwards, since the SDK may expect it.
4. **If you want the feature,** treat it as a new purpose for personal data: the privacy owner's yes, updated texts and store form, then the release.
5. **Close the gap.** CI compares the merged manifest with the stored one, so the next surprise appears in the pull request and not one day before a release.

## Recap

- A few direct dependencies bring in a hundred or more. Look at the lock file to see what you really added.
- A lock file promises "the same as last time", not "good". Install strictly, and review changes to it.
- Known holes want fast updates, malicious packages want a wait. Use a delay for normal updates and a fast lane for fixes.
- An audit checks names and versions, never content.
- Group findings by the direct dependency, then sort by exploited, reachable, severe.
- "We don't call it" is true only after you've followed the chain. Frameworks call parsers for you.
- An SDK has all the rights of your app, and stays on phones for months. Check permissions, traffic and remote configuration.
- Keep an SBOM per release and test the search before you need it.
- Weekly small updates are what makes the urgent one possible.
