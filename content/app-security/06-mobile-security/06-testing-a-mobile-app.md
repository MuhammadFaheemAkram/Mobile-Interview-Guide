---
title: Testing a Mobile App
summary: "How to check the security of your own app: the file, the running phone and the traffic, small scripts for the pipeline, what the OWASP mobile documents are for, and how to read a pentest report without fixing the wrong things."
level: advanced
tags: [mobile-security, masvs, mastg, security-testing, ci, pentest, privacy]
checked: 2026-12-27
---

## Overview

A library app gets a small update of its chat SDK. The change in the repository is one version number. Nobody touched the manifest. A 20-line script in the pipeline reads the manifest of the finished build and stops the release:

```text
NEW   activity com.example.chatsdk.DebugPanelActivity (no permission)
```

The SDK brought a debug screen with it, and other apps on the phone could open it. No reviewer could have seen this, because the line isn't in the team's own code. It exists only in the built app.

That is the first lesson of mobile security testing: **test what you ship, not what you wrote.** The second: many serious problems of an app aren't in the app at all. They are in the API behind it.

You don't need to be a specialist to find most of them. You need a test phone or emulator, two test accounts, a proxy, and a list that tells you what to look at. This page builds that list, then puts the cheap parts into the pipeline.

Interviewers ask how you'd check an app before a release, what MASVS and MASTG are, and what you do with a pentest report of 30 findings.

> [!WARNING]
> Test only apps and servers that you own, or for which you have written permission. That includes the partner's API behind your own app, and the shared staging system of another team.

## How it works under the hood

### Three places to look

```mermaid
flowchart TD
  A["Release file"] --> D["Findings"]
  B["Test phone"] --> D
  C["Traffic, API"] --> D
```

| Place | Questions | Needs |
| --- | --- | --- |
| File | Secrets, open components, debug code, old libraries | Only the release build |
| Phone | What is stored, logged, shown, copied | A test phone, a test user |
| API | What is sent where, who may read what | A proxy, two test users |

Security people call the first **static** testing (nothing runs) and the second **dynamic** (the app runs). Each finds what the other can't. The file shows a hidden screen that you'd never open by tapping. The phone shows a token in a cache folder that no code review predicted.

The third place gives the most for your time. Someone who attacks your service doesn't need your app. They need its API.

### The OWASP documents in one minute

People mix these up in interviews. Each one answers a different question.

| Document | Question | State in December 2026 |
| --- | --- | --- |
| Mobile Top 10 | What goes wrong most? | List of 2024 |
| MASVS | What should be true for our app? | 2.1, 8 groups |
| MASWE | Which concrete weaknesses exist? | 1.0, 78 entries |
| MASTG | How do I test that? | 2.0, small linked pages |

**MASVS** is the standard: 8 groups, from storage to privacy, each with a few controls. **MASTG** is the testing guide with techniques, tests and demo apps. Its old PDF is gone, and tests with the version 1 numbers aren't maintained any more. An article that says "MASVS Level 2" is old too: levels are now **profiles** of the testing guide.

The profiles differ in what they assume about the attacker:

- **L1, essential:** the phone's system works as intended, other apps may be hostile. For every app.
- **L2, advanced:** the system may not be trustworthy, and somebody may hold the phone. For apps with money or health data.
- **R, resilience:** the user is the attacker. For games and paid content. It comes on top of L1 or L2, never alone.
- **P, privacy:** which personal data leaves the phone, and does the user know?

Choose the profile **before** you test. Without it, each report demands root detection from a recipe app.

### A lab that takes one afternoon

- **Two builds.** The release build, exactly as users get it, for the file and the phone. A debug build for the traffic, because only that one should trust your proxy's certificate. That's an Android setting. On iOS, a root certificate that you install and trust on the phone works for every app without pinning.
- **Two users of the same kind,** with different data, for example two families. Plus one admin if your app has roles.
- **An emulator, a simulator and one real phone.** Simulators have no Secure Enclave of their own and no working App Attest, so some things show only on hardware.
- **A test server** with invented data. Never real customers' data in a tool that records everything.

You don't have to defeat your own pinning or attestation. You own the source, so switch them off in the test build and test them separately: does the release refuse the proxy, as it should?

### The canary method for storage

Reading each file of the app's folder is slow. Do it the other way round: give the test user values that exist nowhere else, use the app for ten minutes, then search for these values.

A **canary** is such a marked value: the address "17 Canary Lane", the name in the e-mail address, the token your test server hands out. On Android, `adb shell run-as com.example.library` opens the private folder of a debuggable build, and `adb exec-out run-as com.example.library tar cf - . > app.tar` copies it to your computer. For the iOS simulator, `xcrun simctl get_app_container booted com.example.library data` prints its path.

The data won't always lie there as plain text. Caches are often compressed, some property lists use UTF-16, tokens are sometimes only base64. A small script handles these forms (code below):

```text
plain   17 Canary Lane           cache/http/0a1f.1
plain   canary7431@example.com   databases/library.db
base64  refresh-canary-51        files/session.xml
plain   canary7431@example.com   shared_prefs/analytics.xml
```

Four hits, four different talks. The database is expected. The HTTP cache kept an answer with an address: the server should send `Cache-Control: no-store` there. The token in `session.xml` is a real bug, because base64 is a way of writing, not a protection. And why does the analytics SDK know the e-mail address?

Then log out and search again. What is still there belongs to the next person who uses this phone. Do the same with the log output, the screenshots of the app switcher, notifications and the clipboard.

### The traffic: read it like a stranger

Put a proxy between the debug build and the test server, and use each feature once. Look for:

- **Hosts you don't know.** Each one is an SDK or a forgotten service. Ask who is responsible for it.
- **Too much in the answers.** The screen shows a first name, the JSON has a birth date and an internal note.
- **Secrets in addresses.** Tokens in a URL end up in server logs and analytics.
- **Trust in the client.** A price, a role or a user ID that the app sends and the server could know itself.

Now the most valuable half hour. Take each request of user A that reads or changes something with an id, and send it with the token of **user B**. The answer must be 404 or 403. No scanner can do this for you: it doesn't know whose loan 8841 is. The Object-Level Access topic explains the bug. Here you only need to know that it's the most common serious finding behind mobile apps, and that the test is easy to automate.

### What belongs in the pipeline

| Check | When | Stops the build? |
| --- | --- | --- |
| Rules for dangerous calls in code | Each pull request | Yes, for new findings |
| Two-user test of the API | Each pull request of the API | Yes |
| Libraries with known holes | Daily | Only serious and reachable ones |
| Open components against a list | Each release build | Yes |
| Secrets and stray files in the build | Each release build | Yes |
| Canary search on an emulator | Nightly | No, opens a ticket |
| Full scan with a tool such as MobSF | Before big releases | No, a person reads it |
| Test by an outside person | Yearly, or after big changes | No |

Run release checks on the **final file**, after R8 and after the libraries are merged in. A check on the source code can't see what the build adds.

Keep blocking checks few and quiet. After three false alarms in a week, somebody adds a switch to skip them. A new rule runs for two weeks as information only, then it may stop a build.

MobSF and similar scanners are good at listing facts quickly. The grade they give is about the file. An app with the best grade can still have an API that shows anybody's data. MobSF also opens untrusted files and had security fixes of its own in 2026, so run it locally and keep it updated.

### Reading a mobile pentest report

A **pentest** (penetration test) is a time-limited attempt by a hired person to break your system. The report is a list with severities. In mobile reports, a good part is often about the client, because that is easy to see:

| Finding | What it usually is |
| --- | --- |
| Other user's data readable through the API | Fix today |
| Token in a log or a backup | Fix in the next release |
| Link opens any website in the app's WebView | Fix soon, check the bridge |
| No certificate pinning | A decision, not a bug |
| No root detection, code can be read | Depends on profile R |
| Screenshots possible on a normal screen | Usually accepted |

For each finding ask: who needs what to use this, and what do they get? "The attacker needs the unlocked phone and gets the user's own data" is different from "needs any account and gets everybody's".

Answer the "decision" findings in writing: "We don't pin, because Google and Apple advise against it for most apps, and we rely on certificate transparency. Checked again next year." Ask the tester to try the finding **again after your fix**, with neighbouring endpoints.

### Store and privacy rules are testable too

Both stores make you declare what the app collects. A wrong declaration can block a release, and it's a promise to users. The traffic list from above is the evidence.

- **Apple:** a privacy manifest with reasons for certain APIs, also for listed SDKs, and the privacy label in the store. Personal data that goes to third parties, including AI services, needs a clear notice and permission.
- **Google Play:** the Data safety form, which covers your SDKs too. The user data policy also covers AI services.
- **Both:** account deletion inside the app. Google also wants a web address for people who already removed the app.
- **Dates to know:** Google Play limits broad access to contacts from 27 January 2027, and wants a declaration for local network access from 25 August 2027.

Make one table per release: host, what is sent, which SDK, where it's declared. An unknown row is a finding.

If a customer wants outside proof for an Android app, there's a review by labs of the App Defense Alliance against a part of MASVS. The stronger level gives an "Independent security review" badge in Play's Data safety section, is valid for one year, and costs roughly 3,000 to 6,000 dollars according to its FAQ (December 2026).

> [!SENIOR]
> Say what your tests **can't** show. A passed scan means "none of these known mistakes in this file". It says nothing about business rules, permissions or a new idea.

## Code examples

### New open components stop the build

```python
"""List what other apps can start, and stop the build when the list grows."""
import sys
import xml.etree.ElementTree as ET

A = "{http://schemas.android.com/apk/res/android}"
KINDS = ("activity", "activity-alias", "service", "receiver", "provider")

def exported(manifest):
    for node in ET.parse(manifest).getroot().find("application"):
        if node.tag in KINDS and node.get(A + "exported") == "true":
            guard = node.get(A + "permission") or "no permission"
            yield f"{node.tag} {node.get(A + 'name')} ({guard})"

found = set(exported(sys.argv[1]))
agreed = {line.strip() for line in open(sys.argv[2]) if line.strip()}
for line in sorted(found - agreed):
    print("NEW  ", line)
for line in sorted(agreed - found):
    print("GONE ", line)
sys.exit(1 if found - agreed else 0)
```

The first file is the manifest of the finished build. `apkanalyzer manifest print app-release.apk` from the Android SDK writes it as XML. For an `.aab`, use `bundletool dump manifest --bundle app.aab`. The second is `exported.txt` in your repository, with the components you agreed on. Whoever adds a line there asks for a review by doing so.

### Look into the release file

```python
"""Open the release file as a stranger would. Fail on what must not be in it."""
import re, sys, zipfile

RULES = {
    "private key": rb"-----BEGIN (?:RSA |EC )?PRIVATE KEY-----",
    "secret key": rb"(?:sk_live|demo_key)_[0-9a-zA-Z]{8,}",
    "test server": rb"staging\.[a-z0-9.-]+",
}
FILES = re.compile(r"\.(map|jks|p12|keystore)$|(^|/)\.env")

bad = []
with zipfile.ZipFile(sys.argv[1]) as release:
    for name in release.namelist():
        data = release.read(name)
        bad += [(rule, name) for rule, text in RULES.items() if re.search(text, data)]
        if FILES.search(name):
            bad.append(("file type", name))
for rule, name in bad:
    print(f"{rule:12} {name}")
sys.exit(bool(bad))
```

On a small sample package with three planted mistakes:

```text
file type    assets/index.bundle.map
test server  assets/config.json
secret key   classes.dex
```

An IPA is a zip file as well, so the same script works for iOS. For a bundle inside a bundle, unpack one level more. Write the patterns for **your** keys and hosts. Don't start them with `\b`, the word boundary: in compiled files, the byte before a text is often its length, which can look like a letter. With `\b`, this script missed a planted key of 107 characters.

### Search for the canaries

```python
"""Find the test user's own values in a copy of the app's folder."""
import base64, sys, zlib
from pathlib import Path

folder, values = Path(sys.argv[1]), sys.argv[2:]

def forms(value):
    raw = value.encode()
    yield "plain", raw
    yield "utf-16", value.encode("utf-16-be")          # some property lists
    yield "base64", base64.b64encode(raw)[:len(raw) // 3 * 4]

found = False
for path in sorted(p for p in folder.rglob("*") if p.is_file()):
    data = path.read_bytes()
    if data[:2] == b"\x1f\x8b":
        data = zlib.decompressobj(31).decompress(data)   # gzip, also cut off
    for value in values:
        for form, needle in forms(value):
            if needle in data:
                found = True
                print(f"{form:7} {value:24} {path.relative_to(folder)}")
sys.exit(found)
```

It misses encrypted data, which is fine, and other compression formats, which isn't always. Treat a clean result as a good sign, not as proof.

### Two rules for the code scanner

Semgrep searches code by structure instead of text. Two rules for Kotlin that are worth having:

```yaml
rules:
  - id: webview-accepts-bad-certificate
    languages: [kotlin]
    severity: ERROR
    message: This accepts any certificate. Cancel, and fix the server.
    patterns:
      - pattern-inside: |
          fun onReceivedSslError(...) { ... }
      - pattern: $HANDLER.proceed()
  - id: webview-bridge-in-every-frame
    languages: [kotlin]
    severity: ERROR
    message: Every frame can call this. Use addWebMessageListener with origins.
    pattern: $VIEW.addJavascriptInterface(...)
```

Run it with `semgrep scan --config webview.yml --metrics off --error`. Without `--error`, it reports findings and still ends with success. After each security bug, ask whether such a rule would have found it, and add it.

## Pitfalls and interview traps

> [!TRAP]
> "The scanner gives us an A, so the app is secure." It looked at the file. It didn't log in as two people, and it doesn't know your business rules.

> [!TRAP]
> "We checked `AndroidManifest.xml` in the repository." The build merges the manifests of all libraries into it. Permissions and open components can come from there. Check the manifest of the built app.

> [!TRAP]
> "The proxy showed nothing, so the app sends nothing else." Some libraries don't use the system's proxy setting, and Flutter's own HTTP client is a known case. Compare with the server log or a network capture before you believe an empty list.

> [!TRAP]
> "All 31 findings must be closed before release." Then the team spends weeks on hints from the profile for games, while one broken permission waits in the same list. Sort by who can do it and what they get.

## Interview questions

### Q1. How would you check the security of your own app before a release?

I look at three places. In the release file I search for secrets, test servers, debug code, and components that other apps can open. On a test phone I use the app with marked test data, then search its folder and logs for that data, once while logged in and once after logout.

Then I look at the traffic of a debug build through a proxy: unknown hosts, too much data in answers, values the server shouldn't trust. The most important step is to repeat user A's requests with user B's token.

The first part is automatic in the pipeline. The API test with two users runs with each API change. I'd spend my manual time on new features, because that's where a tool has no idea what is allowed.

### Q2. What are MASVS, MASTG and the Mobile Top 10, and how do they fit together?

The Mobile Top 10 is a list of common risks, good for a first talk and for training. MASVS is the standard: eight groups of controls that say what should be true, for example "sensitive data is stored safely". MASTG is the guide that says how to test each point, with techniques and examples. Between them, MASWE lists the concrete weaknesses.

The old levels L1 and L2 moved from the standard to profiles in the testing guide, together with R for resilience and P for privacy.

In practice I choose a profile with the product owner, go through the groups once per larger release, and note for each: tested, not relevant because, or accepted because. I don't try to run every test.

### Q3. What is the difference between static and dynamic testing of a mobile app? Give one bug for each.

Static testing reads the app without running it: source code, manifest, or the built file. Dynamic testing runs it and watches the storage, the logs, the screen and the network.

A static check finds an exported debug screen from a library. I'd never reach it by tapping around. A dynamic check finds that the HTTP cache stores a response with the user's address. In the code there's only a normal request, and the bug is in a missing header.

Static checks are fast and can run on each change, but they report much that can't happen. Dynamic checks show facts, but only for the paths you walked. So I use static rules as a gate and dynamic tests for the flows with login, payment and personal data.

### Q4. How do you find out what your app really stores on the phone?

I create a test user whose data is unique: a strange street name, a marked e-mail address, a token with a known text. I use each feature, then copy the app's folder from a debuggable build or the simulator and search for those values.

I search in several forms, because caches are compressed and some files use base64 or UTF-16. Each hit needs a reason. A name in the encrypted database may be fine. A token in a preferences file isn't.

Then I log out and search again, and I look at the logs and the keyboard's suggestions too. The method also works as a nightly job on an emulator. Its limit: it finds only values I marked, and nothing that is encrypted, so I check separately where the keys are.

### Q5. Your app uses pinning. How do you test the traffic?

I don't fight my own protection. I have the source, so I make a test build without pinning that trusts my proxy's certificate, and I make sure this build can't be confused with a release: another app ID, a test server, a label on the icon.

The release build gets the opposite test. With the proxy active it must refuse to connect and show a sensible error. That belongs in the release checklist, because pinning that was switched off by accident looks completely normal to users.

I also check that every networking library is covered. A WebView, an image loader or Flutter's own HTTP client may not follow the platform's rules. A deliberately wrong pin in a test build shows quickly which requests still work.

### Q6. What is wrong with this pipeline step? `semgrep scan --config rules/ app/src || true`

The `|| true` turns every result into success, also a crash of the tool or a broken rule file. So the step is green even if nothing was checked. And Semgrep by itself ends with success when it has findings, unless it's started with `--error`.

I'd remove `|| true` and add `--error`, but only for rules we trust. For an old code base, I'd first record the existing findings, so that only new ones stop a pull request. Otherwise the first run has 200 findings and somebody puts `|| true` back.

I'd also test the test. A small file with a known mistake in the repository must be found on each run. If it isn't, the step fails. And the step looks at source only, so the built file needs its own check.

### Q7. A pentest report for a recipe app rates "no root detection" as high. What do you do?

I don't argue about the word, I ask about the damage. Who is the attacker, what do they need, and what do they get? In a recipe app, the owner of a rooted phone gets their own recipes. That isn't high.

I'd write down that the app follows profile L1 with privacy, that resilience against the user isn't a goal, and that we accept the finding. The person responsible for the product signs that, with a date to look again.

But I'd read behind the finding once: is there something on the phone that shouldn't be there, such as a paid key? Then the fix is to remove the key, not to detect root. And I'd agree the profile with the testers before the next test, so their days go into the API.

### Q8. How do you test permissions of the API behind the app without testing every request by hand?

I write a table: each endpoint, each role, and the expected answer. The tests create two families or two shops with their own data. Then each request that has an id runs with the owner, with a stranger of the same role, with a lower role and without a login.

New endpoints must not slip through, so the test reads the list of routes from the server's own API description and fails when a route has no row. That is the part most teams forget.

It runs against a real test server or in the API's own test suite and takes seconds. For writes I also check that nothing changed in the database, because an endpoint can answer 403 after it has done the work.

### Q9. How do you make sure that the store's privacy form is true?

I compare it with what the app sends. For each release I collect the hosts from a test session and list for each: which SDK, which data, and where it's declared. An unknown host stops the release until somebody can explain it.

SDKs are the usual problem. An update can start to collect more, and our declaration is wrong although we changed nothing. So I read the release notes of analytics and advertising SDKs, and I keep their options for data collection explicit in our code.

I also test two flows by hand: refusing consent must really stop the traffic, and deleting the account must work in the app and on the web page. For new AI features I ask early which data goes to which company, since both stores have rules about that.

### Q10. You're the first mobile lead who cares about security in a team of nine. What do you introduce in the first three months?

In month one I look for the large holes myself: the two-user test on the API, the content of the release file, the storage after logout. That gives real findings, and real findings convince people better than a standard.

In month two I automate what found something: the list of open components, the secret search in the build, two or three code rules, the API test. Few checks, all of them quiet.

In month three I make it a habit: a short question list for features with login, money or personal data, one page with our chosen profile and accepted risks, and an outside test before the next large release.

I'd measure two things: how many findings return after a fix, and how long serious ones stay open.

### Q11. An outside test starts on Monday, ten days, and it's expensive. How do you prepare so that you get your money's worth?

I take away everything that costs time without teaching us anything. The testers get a build without pinning and root checks, plus the release build to look at these protections separately. They get accounts for each role in two different customers, the API description, and a contact who answers within an hour.

I tell them what we fear: a parent sees another family's data, somebody gets a paid feature free. I also give them our own known problems, so they don't sell them back to us.

We agree what is out of bounds: partner systems, load tests, real users. And we agree the retest date and the format of the findings before the start.

Before Monday I run our own checks, so nobody is paid to find what a script finds.

## Problem solving

### Problem 1: Four findings, one developer, two weeks

A school app with 60,000 families gets this report. You have one developer for two weeks. What is the order, and what do you write for the findings that you don't fix?

1. High: no jailbreak detection.
2. Medium: `GET /children/{id}/pickup` returns the pick-up persons of any child to any logged-in parent.
3. Medium: the refresh token is stored in plain text in `UserDefaults`.
4. Low: the app doesn't use certificate pinning.

#### Solution

**Finding 2 first, today, on the server.** Any parent can read who may collect which child, with name and perhaps phone number. The attacker needs only a normal account. The severity in the report is wrong for this app. The fix needs no app release. Then look for the same mistake in the other `/children/{id}/...` addresses, write the two-family test, and check the logs for past misuse. If data was read, the school and the privacy officer must know: there may be a legal deadline.

**Finding 3 next, in the coming release.** Move the token to the Keychain with a class for this device only. Existing users matter: read the old value once, save it in the Keychain, **then** delete it from `UserDefaults`. Older backups may still contain it, so give old refresh tokens an end date on the server.

**Finding 1: accept.** "The app's profile is L2 with privacy, because of the children's data. Jailbreak detection belongs to profile R, which this app doesn't need: a parent with a jailbroken phone sees only their own data once finding 2 is fixed."

**Finding 4: accept.** "Platform defaults with certificate transparency. Pinning would risk an outage for all families. To be checked again next year."

### Problem 2: Find the gap in a green pipeline

A team shows five green checks for each release: unit tests, a scanner on the Kotlin and Swift code, a dependency scan, a grade A from a mobile scanner on the **debug** build, and a manual test of the main flows by one tester with one account. Which kinds of bug pass all five? Name four and add the cheapest check for each.

#### Solution

| What passes | Why | Cheapest check |
| --- | --- | --- |
| User B reads user A's data | One account only | A second account, the same requests |
| A new open component from an SDK in the release | Debug build scanned, source scanned | Manifest of the release file against a list |
| Personal data in the cache after logout | Nobody looks at the folder | Canary search after logout |
| A staging address or source map in the release | Release file never opened | Search in the final zip |

A fifth: an SDK sends new data to a new host, which only a look at the traffic shows.

## Recap

- Test the file you ship. Libraries add components, permissions and hosts that aren't in your code.
- Look at the file, the phone and the traffic. The API behind the app holds the worst bugs.
- Send user A's requests with user B's token. No scanner can do that for you.
- Mark your test data and search for it, also after logout, also in compressed files.
- MASVS says what should be true, MASTG how to test it. Choose a profile first.
- Blocking checks must be few and quiet, and you should test that they still find something.
- Judge findings by who can do it and what they get. Write down what you accept, with a date.
- Compare the store's privacy forms with the real traffic at each release.
