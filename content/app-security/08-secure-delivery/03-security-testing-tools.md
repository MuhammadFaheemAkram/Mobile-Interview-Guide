---
title: Security Testing Tools
summary: "SAST, DAST, SCA, secret scanning and fuzzing: what each one can see, what it can't, and how to set them up so that people read the result instead of switching it off."
level: senior
tags: [sast, dast, fuzzing, secret-scanning, ci-cd]
checked: 2026-12-27
---

## Overview

A shop's pipeline has had a security scanner since spring. The job is green in every build. This is the end of its log, also in every build:

```text
orders.py
  ❯❯❱ sql-from-request
      Request data reaches the SQL text. Use a parameter or a fixed list.
      14┆ rows = db().execute(f"SELECT id, total FROM orders ORDER BY {sort}")
...
✅ Scan completed successfully.
 • Findings: 1 (1 blocking)
```

The scanner found an SQL injection and said so. It even called it "blocking". But `semgrep scan` ends with exit code 0 when it finds something, unless you add `--error`. The pipeline looks only at the exit code. So the tool did its work for months, and nobody was told.

Buying or installing a scanner is the easy part. The work is in three questions: which tool sees which kind of mistake, at which moment does it speak, and who has to do something then?

A security testing tool is a program that looks for weaknesses, in the source, in the running system, in the ingredients or in the history. None of them sees everything, and each has a typical blind spot. Interviewers ask for the difference between SAST and DAST first. Then comes the real question: "Your scanner reports 2,000 findings in an old code base. What do you do on Monday?"

## How it works under the hood

### Five kinds of tools

| Kind | It looks at | Good at | Blind to |
| --- | --- | --- | --- |
| **SAST**, static analysis | Your source | Injection, weak crypto | Rules of your product |
| **SCA**, composition analysis | Your packages | Known holes | New malicious code |
| **Secret scanning** | Files and git history | Keys with a known form | A plain password in a text |
| **DAST**, dynamic analysis | The running app, from outside | Headers, settings, some injection | Pages it can't reach |
| **Fuzzing** | One function, with odd input | Crashes, broken parsers | What you didn't write as a check |

The first three need only files, so they're quick and run everywhere. DAST needs a running copy of the system with test data. Fuzzing needs a person who writes a small harness for one function.

What none of them finds reliably by itself is broken authorisation: user A reads the data of user B. For a tool, that's a normal answer with status 200. Start with two test users in your own test suite, before you pay for a scanner.

### How a static rule thinks

Simple rules look for a shape, such as `shell=True`. Better ones follow data. They know three things:

- a **source**: where input comes in, for example `request.args.get(...)`
- a **sink**: where it becomes dangerous, for example the text of an SQL query
- a **sanitiser**: something in between that makes it safe

If there's a way from a source to a sink without a sanitiser, the tool reports it. This is called **taint analysis**.

```mermaid
flowchart TD
  A["Source: query parameter"] --> B["Variable sort"]
  B --> C{"Sanitiser on the way?"}
  C -->|yes| D["Nothing to report"]
  C -->|no| E["Sink: SQL text, finding"]
```

Now you can see where both kinds of error come from. If the tool doesn't know your own helper as a sink, it stays silent: a **false negative**. If it doesn't know your check as a sanitiser, it complains about safe code: a **false positive**. Tuning a scanner means to teach it these names.

It also explains why free tools are weaker in big projects. Many follow data only within one function or one file, and the way in your code goes over four files.

### Which moment for which tool

The same finding costs one minute in the editor and a day when it comes three weeks later. But not everything can be fast:

| When | What runs | Time you have | Does it stop you? |
| --- | --- | --- | --- |
| Before the commit | Secret scan on the change | Seconds | Yes |
| Pull request | SAST and SCA, new findings only | A few minutes | Only sure ones |
| Each night | Full SAST, long fuzzing | Hours | No, it makes a ticket |
| On staging | DAST with test users | An hour | No, except known rules |

A secret needs the earliest place, because after the push other people may already have it. The rest has time until the merge.

The column on the right decides whether people like or hate the set-up. **Block only when three things are true:** the finding is almost certainly real, it's new in this change, and the author can fix it now. Everything else is a comment or a ticket.

### Old findings and new ones

The first scan of an old code base gives hundreds of findings. If the check fails on all of them, nobody can merge, and the scanner is off by lunchtime.

So you draw a line. A **baseline** says: these are known, tell me only what's new. From then on it can't get worse, and the old pile gets smaller in its own time, the exposed services first. This is also called a **ratchet**, because it turns only one way.

A baseline isn't an amnesty. Somebody goes once through the high ones in the old pile, since a real hole in there is as open as a new one.

### Which numbers help

"Open findings: 1,914" is a bad number. It rises when you add a rule and falls when you delete one. Better:

- **How many findings of a rule were fixed, and how many were waved away?** If eight of ten are closed as "not a problem", the rule is broken, not the team.
- **How long does an important finding live** from the first report to production?
- **Which bugs came from outside,** through a customer, a pentest or an incident, and which tool should have seen them? This is the most useful list you can have.
- **What share of repositories is scanned at all?**

## In practice

### Write one rule of your own

General rule sets don't know your framework helpers. A rule for your own pattern takes twenty minutes and is worth more than a hundred that nobody reads:

```yaml
rules:
  - id: sql-from-request
    mode: taint
    languages: [python]
    severity: ERROR
    message: Request data reaches the SQL text. Use a parameter or a fixed list.
    pattern-sources:
      - pattern: request.args.get(...)
    pattern-sinks:
      - patterns:
          - pattern: $DB.execute($SQL, ...)
          - focus-metavariable: $SQL
```

`$DB` and `$SQL` stand for anything. `focus-metavariable` says that only the first argument is dangerous, so a value that is passed as a parameter is fine.

The engine of Semgrep's free edition is open source. The rules that the company maintains have their own licence: free to use inside your company, not for building a rival product.

### Teach it what is safe

A sort column can't be a bound parameter in SQL. The right fix is a fixed list:

```python
SORTS = {"new": "created DESC", "total": "total"}

@app.get("/orders")
def orders():
    sort = SORTS[request.args.get("sort", "new")]
    rows = db().execute(f"SELECT id, total FROM orders ORDER BY {sort}")
    return {"orders": rows.fetchall()}
```

This is safe: only two texts can reach the query. And the rule **still** reports it, because the value touched the request. This is the point where people write "ignore" and lose trust. Two more lines in the rule end it:

```yaml
    pattern-sanitizers:
      - pattern: SORTS[...]
```

Now the old version is reported and the new one isn't. Semgrep also has a small test format for rules: a file with the comments `# ruleid:` before bad lines and `# ok:` before good ones. Keep such a file next to each rule, or somebody will "improve" it into silence.

If one line really is an exception, name the rule and the reason: `# nosemgrep: sql-from-request (value comes from the enum above)`. A bare ignore hides all future problems in that line too.

### Report only what is new

```bash
semgrep scan --config rules.yml --metrics off --error \
  --baseline-commit "$(git merge-base origin/main HEAD)"
```

Take a file with one old problem and one from the current branch. Without the baseline, the scan lists both. With it, only the new line appears, and the exit code is 1.

Both this and the history scan below need the git history. Many CI systems fetch only the last commit (`actions/checkout` does), so set `fetch-depth: 0` there. Otherwise the baseline fails, or the secret scan is green because it saw almost nothing. `bandit` can do the same with a stored report:

```bash
bandit -r app -ll -f json -o baseline.json   # once, then commit it
bandit -r app -ll -b baseline.json           # in each build
```

`-ll` means "medium and higher". Without it, `bandit` also reports every `assert` in your tests, and that alone can bury the rest. The price: a weak random generator for tokens is "low" too. Run that one rule separately with `bandit -r app -t B311`.

### Look for keys in the history too

`gitleaks` can scan a folder or all commits. On a small repository where a key was committed and removed in the next commit:

```text
$ gitleaks dir . --redact=80
INF no leaks found
$ gitleaks git . --redact=80 -v
RuleID:   aws-access-token
File:     settings.py
Commit:   4f1c348ad37c91fca2544b32e395bd4f35356a48
WRN leaks found: 1
```

The folder is clean. The history isn't, and everyone with a clone has it. `--redact` matters, since otherwise the scanner prints the secret into the CI log.

Give your own keys a prefix, for example `clk_live_`. Then one short rule finds them with almost no false alarms:

```toml
[extend]
useDefault = true

[[rules]]
id = "clinic-api-key"
description = "Our own API keys start with clk_live_"
regex = '''clk_live_[0-9a-z]{32}'''
keywords = ["clk_live_"]
```

What to do when it finds something real is in the topic When Something Leaks. The short version: the key is dead from now on, whatever the history says.

### Scan the running app, and know what it can't tell

ZAP is the common free DAST tool. Its baseline scan visits the pages and looks at the answers, without attacking. This is the result for a tiny library app on a local machine, without any security headers:

```text
$ zap-baseline.py -t http://library.test:8080/ -m 1
WARN-NEW: Cookie No HttpOnly Flag [10010] x 1
WARN-NEW: Missing Anti-clickjacking Header [10020] x 1
WARN-NEW: X-Content-Type-Options Header Missing [10021] x 2
WARN-NEW: Content Security Policy (CSP) Header Not Set [10038] x 1
FAIL-NEW: 0   WARN-NEW: 4   PASS: 58
```

Four useful hints about settings. But it also visited `/loans?member=7`, which gives a member's loans to everyone without a login. The tool noted only that a header is missing there. It can't know that this page is private.

For an API, give the scanner your OpenAPI file, or it finds nothing to click on. Give it a login too, or it tests the login page for an hour. And let it loose only on your own test system: an active scan sends thousands of strange requests, fills tables and triggers mails.

### Let a fuzzer write the odd input

**Fuzzing** means: run a function with millions of generated inputs and watch for crashes and broken promises. Go has it built in. A coupon parser for codes such as `SPRING-15`:

```go
func ParseCoupon(s string) (string, int, error) {
	parts := strings.Split(s, "-")
	percent, err := strconv.Atoi(parts[1])
	if err != nil {
		return "", 0, err
	}
	if percent > 50 {
		return "", 0, errors.New("too much")
	}
	return parts[0], percent, nil
}
```

The harness says what must always hold: an accepted coupon gives 1 to 50 percent.

```go
func FuzzParseCoupon(f *testing.F) {
	f.Add("SPRING-15")
	f.Fuzz(func(t *testing.T, s string) {
		_, percent, err := ParseCoupon(s)
		if err == nil && (percent < 1 || percent > 50) {
			t.Errorf("accepted %d percent", percent)
		}
	})
}
```

`go test -fuzz=FuzzParseCoupon -fuzztime=20s` needed less than a second for each of the two bugs. This is the first:

```text
panic: runtime error: index out of range [1] with length 1
...
Failing input written to testdata/fuzz/FuzzParseCoupon/771e938e4458e983
```

That file holds the input `"0"`: there's no dash, so there's no second part. In a web service, such a request ends with a server error. After a check for exactly two parts, the next run says `accepted 0 percent` for the input `"-0"`. That's a rule nobody had thought of. Commit these files: from then on, each one runs as a normal test. After both fixes, 3.5 million inputs in 15 seconds found nothing more.

Good targets are functions that read what strangers send: parsers, decoders, URL checks, importers. In Python, the `hypothesis` library follows the same idea.

> [!NOTE]
> **Coming from mobile or backend:** you know this from linters and the thread sanitiser. The rules are the same too: warnings that nobody must fix become wallpaper, and a new check is easiest to introduce for new code only.

## Pitfalls and interview traps

> [!TRAP]
> **"We have a scanner in CI."** Ask what happens when it finds something. Try it: add an obvious bug on a branch and see if the build turns red. Exit codes, a `|| true` and an "allowed to fail" setting make many scanners silent.

> [!TRAP]
> **Turning on all rules on day one.** Two thousand findings, no owner, and after a week everybody has learned to ignore the tool. Start with ten rules that are nearly always right.

> [!TRAP]
> **"DAST tests our API's authorisation."** Not by itself. For the tool, a stranger's invoice with status 200 is a success. Write tests with two users.

> [!TRAP]
> **Judging a tool by the number of findings.** More can mean more noise. Run two tools over your last ten real bugs and count which they'd have found.

> [!SENIOR]
> Work backwards from your own incidents. "Of 14 security bugs last year, 5 were missing owner checks, 4 were secrets, 3 old packages, 2 injection" tells you to buy nothing yet: write a test helper with a second user, switch on push protection for secrets, start weekly updates. A tool that covers the last two bugs isn't the first thing to pay for.

## Interview questions

### Q1. What is the difference between SAST and DAST?

SAST reads the source without running it. It sees all the code, also the parts that are hard to reach, it can point to the exact line, and it's fast enough for each pull request. But it guesses about behaviour, so it has false alarms, and it can't see settings of the running system.

DAST tests the running application from outside, as an attacker would. What it finds really exists in that environment: a missing header, an open page, an injection that works. But it sees only what it can reach. Without a login and a description of the API that's very little. It's slow, and it gives you a URL and not a line.

So they don't replace each other. I run SAST on the changes in a pull request and DAST on staging each night.

Neither knows our business rules. That user A may not see B's order needs a test that we write ourselves.

### Q2. Your new scanner reports 2,000 findings in an old code base. What do you do?

I don't open 2,000 tickets, and I don't block merges with them. First I draw a line: a baseline, so that only new findings appear in pull requests. From that day it doesn't get worse.

Then I look at the pile by rule, not by file. I take twenty samples of each big rule. Often three noisy rules make up most of the number, and I switch them off or fix them. A few rules are nearly always right, and I read all of their findings.

I sort the rest by exposure: public services and code that handles strangers' input first. Real problems become normal tickets with an owner. If a class appears forty times, I'd rather build a safe helper and replace them all than fix forty places by hand.

To my manager I report how many real problems we fixed and how long that took, not the falling total. The total says more about the rules than about us.

### Q3. When should a security check block a merge, and when not?

It blocks when three things hold: it's almost certainly real, it's new in this change, and the author can fix it now. A private key in the diff is the perfect case. So is a known dangerous call in a project that has a safe replacement.

It doesn't block for a hole in a package without a fix, for an old finding, or for a rule that's wrong half of the time. Those become a comment or a ticket. If people are stopped for things that they can't change, they look for the way around, and that way stays open for the real findings too.

I also want a way out for emergencies: a person can override with a written reason, and someone looks at these each week. If one rule is overridden often, the rule is wrong.

I'd introduce each rule in warning mode first and look at its hits for two weeks. Then I turn blocking on.

### Q4. A developer says "it's a false positive" and adds an ignore comment. How do you react?

I look at the case, because both sides can be right. Often it's a real false alarm: the value comes from a fixed list, and the tool doesn't know that. Then the better fix is in the rule, by teaching it that our helper makes the value safe. That helps everybody, and an ignore helps one line.

If it's an exception, the comment should name the exact rule and the reason. A bare ignore switches off everything for that line, also for the person who changes it next year.

Sometimes it isn't false. "This only comes from our own app" is a typical reason, and it's wrong, because anyone can send that request. Then I show it with one harmless request to a test system. That convinces more than a discussion.

I'd count the ignores for each rule. Ten for one rule in a month is feedback on the rule, not on ten developers.

### Q5. What is wrong with this CI step?

```yaml
- name: security scan
  run: |
    bandit -r . -f json -o report.json || true
    gitleaks dir . --no-banner || true
```

It can never fail. `|| true` throws the result away, so the step is green whatever it finds. The report is a file on a machine that's deleted after the job, so nobody will read it.

The secret scan looks at the current files only. A key that was committed and removed again isn't there any more, and it's still in the history. And by the time CI runs, the push has already happened, so for secrets it's late.

`-r .` includes tests and maybe a virtual environment, so there will be hundreds of low findings that hide the rest.

I'd scan our source folder with a baseline and medium severity upwards, and let it fail on new findings. I'd scan the new commits for secrets with redacted output, plus push protection on the server. Then I'd test the step itself with a planted bug on a branch.

### Q6. How does taint analysis work, and why does it miss things?

It follows data. The tool knows sources, where input comes in, sinks, where it's dangerous, and sanitisers, which make it safe. If there's a path from a source to a sink without a sanitiser, it reports the path.

It misses things for a few reasons. It doesn't know our own wrappers: if we call the database through a helper, that helper isn't on its list of sinks. Many tools follow data only within one function or file, and our path goes through a service class and a queue. And some ways are invisible: data written to the database today and used tomorrow, or a function that is called by name.

It also reports too much when it doesn't recognise our check.

So I'd spend time on the model. A list of our entry points, our database helper and our validation functions often improves the results more than a more expensive tool. And I'd keep test files for the rules, one bad and one good example each.

### Q7. What is fuzzing, and where would you use it in a backend or an app?

A fuzzer calls a function with a huge number of generated inputs. It watches which code each input reaches, and it changes those that reach something new. I tell it what must never happen: no crash, no endless loop, and rules such as "what I encode and decode again is the same".

I use it for code that reads input from strangers: parsers for files or messages, import functions, URL checks, deep link handlers, decoders in native code. In C or C++ it finds memory errors, which can be real security holes. In Go, Python or Swift it's more often a crash or a broken rule, such as a discount of zero or less than zero.

I wouldn't use it for a normal endpoint that saves a form. Tests are cheaper there.

In practice I run it for a short time in pull requests that touch the parser, and for hours at night. Each input that it finds goes into the repository as a test, so the bug can't return unnoticed.

### Q8. How do you keep secrets out of the repository?

In layers, because each one has gaps. The best layer is having fewer secrets: short-lived roles for CI and services, so there's no key to commit.

Then a check before the commit on the laptop. It's quick and friendly, but anyone can skip it. So the server has the real check: push protection, which refuses a push that contains a key of a known form. After that, a scan of the whole history from time to time, because the rules get better.

Our own keys get a clear prefix, so that a rule finds them without false alarms.

What stays invisible is a password without any form, such as "Summer2026" in a config file. There, only review and habit help: values come from the environment or a secret store, never from a file in the repository.

And the team must know the first step when it happens anyway. Replace the key at once. Deleting the line changes nothing about who has it.

### Q9. How do you test authorisation automatically, if scanners can't do it?

With a table and two or three test users. For each route I write down who may do what: owner, another customer, support, nobody. A test walks through the table and compares the status codes. The interesting rows are the ones that must say 403 or 404.

I generate the list of routes from the framework or the OpenAPI file, and the test fails if a route isn't in the table. That's the important part. A new endpoint can't be forgotten, because the build asks for a decision.

For objects I create one order for each user and let each try to read, change and delete the other's order, also through lists, exports and nested routes.

Some DAST tools can do a part of it, if you give them two sessions and they replay the requests of one with the other. It's useful for old systems without tests.

I'd rather have fifty such tests than the most expensive scanner, since missing owner checks are the most common serious problem in APIs.

### Q10. You have money for one security tool. How do you choose?

I start with our own bugs, not with a comparison of products. I take what went wrong in the last year: incidents, pentest findings, reports from customers. I sort them by cause, and for each I ask which tool or test would have caught it before release.

Often the answer is something cheap that we don't do yet: push protection for secrets, weekly dependency updates, tests with a second user. I'd do these first, and they need time and not a licence.

If a class is left, for example injection in an old code base in three languages, I take two candidates and run them on our real code for two weeks. I look at which known bugs they find, how many of twenty random findings are real, how long a scan of a pull request takes, and whether a developer understands the message without help.

And I count the people. A tool whose results nobody has time to read makes us feel safe and nothing else.

### Q11. Six months after you introduced scanning, a serious injection reaches production. The scanner was on. What do you look at?

After the fix, I follow the finding backwards, step by step. Was this repository scanned at all? Was this file excluded? Did the tool report it, and did somebody close it or did the job ignore the exit code? Or did it see nothing?

Each answer has its own repair. If it was reported and lost, the problem is the way from finding to person, and a better scanner won't help. If it was closed as false, I look at who can close high findings, and whether they had the time to understand it. If it saw nothing, I write the rule: usually our own database helper wasn't known as a sink. Then I run this rule over all repositories, because there are often more.

I'd keep the example as a test for the scanner.

In the review I'd avoid the sentence "the developer should have seen it". The question is what would make this mistake hard to write, such as a query helper that accepts only fixed texts.

## Problem solving

### Problem 1: Four tools, one bug list

A delivery company had these six problems last year. For each, name the tool or test that would most likely have found it before release:

1. A courier could open another courier's route by changing a number in the address.
2. A map key for the server was in a public repository for four days.
3. The address importer crashed on a line without a comma, and the nightly job stopped.
4. An image library with a hole from last year was still in use.
5. The admin page had no protection against being shown in a frame.
6. A report joined a filter from the URL into SQL, through the company's own `run_query()` helper.

#### Solution

1. **A test with two couriers.** No scanner sees it, since the answer looks normal.
2. **Push protection or a secret scan before the push.** A nightly scan would have found it on day one, which is still late.
3. **Fuzzing,** or a test with odd lines. The importer reads text from outside, so it's a good target.
4. **SCA** in the pull request and each night. The version was known to be bad.
5. **DAST.** A baseline scan reports the missing header in a minute.
6. **SAST, but only with one more line.** Out of the box, the tool doesn't know that `run_query` is a sink. That's why "we had a scanner" and "it found nothing" can both be true.

If you can do only two things this month, take the two-user tests and push protection. Both are cheap, and they cover the problems that anybody could have used without skill.

### Problem 2: The scan that everyone hates

The security check of a team takes 26 minutes, runs on every push, and fails about once a day. People press "run again" or ask a colleague to override it. You own it from today. What are your first steps?

#### Solution

1. **Look at the last fifty failures.** Sort them: real, false, no fix available, technical failure. Without this list everything else is guessing.
2. **Take out what can't be fixed.** Holes without a fix and old findings leave the pull request and go to a weekly list.
3. **Make it fast.** Scan only changed files and new commits in the pull request, and move the full scan and DAST to the night. A few minutes is the goal.
4. **Keep five to ten rules that block,** and only those that were right in your list. The others comment.
5. **Separate technical failures.** If the database download fails, the check says "couldn't run" and warns somebody. It must not look like a finding, and it must not be silently green.
6. **Tell the team what changed,** and ask them to report each false alarm. Fix the first ones within a day. That's how trust comes back.

After a month, look at one number: how many of the blocks led to a changed line of code. If it's above 80%, you can add the next rule.

## Recap

- SAST reads code, DAST tests the running app, SCA knows packages, secret scanners read history, fuzzers break parsers.
- No tool finds broken authorisation reliably by itself. Use tests with two users and a table of routes.
- A scanner thinks in sources, sinks and sanitisers. Teach it your own helpers.
- Check that a finding really turns the build red. `semgrep scan` needs `--error`.
- Block only what is almost surely real, new, and fixable by the author now.
- Use a baseline for old code: it can't get worse, and the pile shrinks by risk.
- Scan the git history for secrets, and redact the output.
- Measure how fast real problems get fixed and what came from outside, not the number of findings.
- Choose tools by looking at your own last ten bugs.
