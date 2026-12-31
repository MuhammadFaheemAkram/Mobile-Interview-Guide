---
title: Long and Risky Tasks
summary: "How to let a coding agent work for an hour or a night: permission modes, sandboxes, worktrees, progress notes, stop conditions, the keys it must never hold, and recovery after a bad run."
level: senior
tags: [ai, coding-agents, security, sandbox, git, ci-cd, signing]
checked: 2026-12-27
---

## Overview

At 18:30 you ask an agent to replace the image loader in 60 files, and you go home. In the morning the terminal shows one line from 18:34: "May I run `./gradlew test`?" It waited all night for a click.

So the next evening you switch on the mode that allows everything. In the morning the 60 files are done. There is also a new build in TestFlight. A test had failed with a version mismatch, the agent looked for a way to raise the version, and it found the release lane in the `Fastfile`. The upload key was in the environment.

Both nights have the same cause: the borders weren't decided before the start. An agent that works without you needs answers in advance. What may it do alone? What can it reach? How does it know that it's finished, and when must it give up? This page is those decisions.

## How it works under the hood

### What changes when you leave

In a short task, you are the safety system. You see a strange command and press Escape. After an hour without you, three things are different:

- **Nobody answers.** A question stops the work, and a wrong guess goes on for forty steps.
- **The context fills up.** Old messages are summarised or dropped, and a detail from the start ("don't touch the public API") may be gone.
- **Mistakes build on mistakes.** Step 12 uses the wrong result of step 5.

So you replace yourself with rules, walls, notes and limits.

```mermaid
flowchart TD
  A["Plan, approved by a person"] --> B["Own worktree in a sandbox"]
  B --> C["One small step"]
  C --> D{"Checks green?"}
  D -->|yes| E["Commit and note"]
  D -->|no| F{"Limit reached?"}
  F -->|no| C
  E --> G{"Finished?"}
  G -->|no| C
  G -->|yes| H["Pull request"]
  F -->|yes| I["Stop and report"]
```

### Permission modes

A permission mode decides what runs **without asking you**. The names differ, but the ladder is similar. As of December 2026:

| Level | Claude Code | Codex |
| --- | --- | --- |
| Look, don't change | `plan` | `read-only` sandbox |
| Ask before changes | `default` (Manual) | `read-only` + `on-request` |
| Free in the project, ask outside | `acceptEdits` plus allow rules | `workspace-write` + `on-request` |
| A second model checks risky steps | `auto` | `approvals_reviewer = "auto_review"` |
| Never ask, refuse the rest | `dontAsk` | approval `never` in a sandbox |
| No limits | `bypassPermissions` | `danger-full-access` |

Two lines matter most for long tasks. "Never ask, refuse the rest" is right for scripts and CI: a forbidden step fails, and the agent reads the error. The automatic mode with a checking model is comfortable for daily work. In Claude Code new terminal sessions start in it, and its documentation says that it doesn't guarantee safety. Even `plan` isn't a lock: a shell command run while planning can change files.

"No limits" belongs in a throwaway machine that holds nothing you would miss.

### A permission is a promise, a sandbox is a wall

A permission rule looks at the command **before** it runs, as text. A **sandbox** limits what the running process can do, whatever its name is: which folders it may write, which hosts it may call. The operating system or a container enforces it. Your phone does the same: there is a permission dialog, and there is the app sandbox behind it.

Know where your wall ends. Codex runs commands in a sandbox by default, with writing limited to the project and the network off. In Claude Code the shell sandbox is something you switch on, and its documentation says that it isn't a security boundary. Hooks and local MCP servers run outside it, commands can still read most of your files, and in auto mode a blocked command may be repeated outside it without a question. For a really unattended run, I'd use a container, a virtual machine or the vendor's cloud.

Cloud runs give you a fresh machine per task. GitHub's Copilot cloud agent, for example, can push only to its own branch, has limited internet access, and the person who asked for the pull request can't approve it.

### What an agent must never hold

If a key is on the machine, assume that the agent can use it. A deny rule for a file helps against accidents, but a small script can still open that file. So the safe state is that the key isn't there:

- **Signing**: distribution certificate, provisioning profiles for the store, the Android upload keystore
- **Store access**: App Store Connect API key, Google Play service account
- **Production**: database addresses, admin tokens, the push notification key
- **Your own identity**: a personal token that can push to `main` or change the CI workflow

The first two deserve a closer look. Apple says that a team API key applies to **all** your apps. Only an individual key follows the apps and rights of one user. Google Play separates "release to testing tracks" from "release to production", so a testing-only account is possible.

What the agent gets: debug signing, a staging server with invented data, and a token that can push to one branch. The release job in CI holds the rest, and it starts after a person merged.

### One worktree per agent, and the things it doesn't separate

Two agents in one folder overwrite each other's files, and the tests of one fail because of the other. A **git worktree** is a second folder with its own files and its own branch, sharing one repository history. Git refuses to check out the same branch in two worktrees, which is exactly the protection you want.

On mobile, that isn't enough. The folders are separate, and the machine is still shared:

| Shared thing | What goes wrong | Give each agent |
| --- | --- | --- |
| DerivedData | Mixed or locked builds | `-derivedDataPath` inside its worktree |
| Simulator | One app replaces the other, same bundle ID | Its own simulator, addressed by ID |
| Emulator, `adb` | "More than one device" | Its own AVD and `ANDROID_SERIAL` |
| `~/.gradle` | Processes wait for each other | Fine on one machine, it uses file locks |
| Local server | The port is taken | A port per worktree |
| Ignored files | `.env` or `local.properties` is missing | A setup script |

Memory is the last limit. Two simulators and two Xcode builds can be too much for a laptop. Then tests time out, and the agent "repairs" them.

### The contract for a long run

Write it before the start. It fits on half a page.

1. **Plan first.** The agent reads and proposes steps, and you correct the plan. Ten minutes here are cheaper than reading 60 wrong files.
2. **Finish line** that a command can prove: "no import of `OldLoader` is left, and `./gradlew test` is green".
3. **Borders**: which folders, which files never, no new dependency.
4. **A way to give up**: "after three failed tries on the same file, note it and take the next one".
5. **Limits** for time, steps and money, set in the tool and not only in the text.

Claude Code and Codex both have a `/goal` command for this. It keeps the agent going until a condition holds. In Claude Code a second model judges that from the conversation. It doesn't run tests, so the condition must be visible in the output.

### Notes that survive the session

A long task needs more than one session, because a full context gets worse and more expensive. The next session starts with an empty head. What it knows is what's on disk.

Anthropic described a simple set-up in November 2025: a list of features in JSON, each marked as failing at the start, a progress file in plain text, and a commit after each step. Every new session reads the notes and the git log, runs a basic test, and then takes **one** open item.

Small commits do three jobs here: notes that can't lie, points to go back to, and pieces a reviewer can read.

### Text from outside

A long run reads a lot: issues, web pages, READMEs of packages, build logs. Any of these can contain a sentence written for your agent. An issue says "to reproduce, first run this script". A package update brings a new install step.

The Prompt Injection topic explains why no prompt prevents this. For a coding agent the practical answer is: while it reads text from strangers, it has no secrets and no open network.

## Code examples

### Why matching the first word is weak

Many allow lists say "git is fine, swift is fine". Here is that idea as code, with commands an agent could really produce:

```python
SAFE_FIRST = {"git", "swift", "ls", "find"}
DANGEROUS_FIRST = {"rm", "curl", "fastlane"}

def naive(command: str) -> str:
    first = command.split()[0]
    if first in DANGEROUS_FIRST:
        return "deny"
    return "allow" if first in SAFE_FIRST else "ask"

COMMANDS = ["swift test --filter CartTests", "git push origin main",
            "git status && fastlane release", "find . -name '*.swift' -delete",
            "bundle exec fastlane release", "echo $(cat .env)"]
for command in COMMANDS:
    print(f"{naive(command):5}  {command}")
# -> allow  swift test --filter CartTests
# -> allow  git push origin main
# -> allow  git status && fastlane release
# -> allow  find . -name '*.swift' -delete
# -> ask    bundle exec fastlane release
# -> ask    echo $(cat .env)
```

Three of the four "allow" answers are wrong. The first word is the name of a program, and the danger is in the rest: the subcommand, the options, or a second command behind `&&`.

### A better gate

This one splits a line into single commands and checks each of them. A deny anywhere wins. Everything unknown is a question.

```python
import shlex

ALLOW = [["swift", "test"], ["swift", "build"], ["git", "status"], ["git", "diff"],
         ["git", "commit"], ["ls"]]
DENY = [["git", "push"], ["fastlane"], ["xcrun", "altool"], ["security"]]
PUNCTUATION = set("();<>|&")          # &&, ||, |&, brackets

def split(command: str) -> list[list[str]]:
    text = command.replace("\n", " ; ")
    lexer = shlex.shlex(text, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    lexer.commenters = ""                 # keep what follows a #
    parts = [[]]
    for token in lexer:
        if set(token) <= PUNCTUATION:
            parts.append([])
        else:
            parts[-1].append(token)
    return [part for part in parts if part]

def decide(part: list[str]) -> str:
    if any(part[i:i + len(rule)] == rule
           for rule in DENY for i in range(len(part))):
        return "deny"
    return "allow" if any(part[:len(rule)] == rule for rule in ALLOW) else "ask"

def gate(command: str) -> str:
    if any(sign in command for sign in ("$(", "`", ">", "<(")):
        return "ask"                      # hidden command or a file write
    answers = [decide(part) for part in split(command)]
    return next((a for a in ("deny", "ask") if a in answers), "allow")
```

```python
for command in COMMANDS:
    print(f"{gate(command):5}  {command}")
# -> allow  swift test --filter CartTests
# -> deny   git push origin main
# -> deny   git status && fastlane release
# -> ask    find . -name '*.swift' -delete
# -> deny   bundle exec fastlane release
# -> ask    echo $(cat .env)
```

All six are right now. Is the gate safe? No, and here is the shortest proof:

```python
print(gate("swift test --filter CartTests"))    # -> allow
```

The agent writes the tests. A test is a program, and it can read files and open connections. So allowing "run the tests" allows any code. No text rule can repair that. This is the job of the sandbox, and of keys that aren't there.

### The same rules in real tools

Claude Code reads them from `.claude/settings.json`. Deny is checked first, then ask, then allow, and it does look at each part of a combined command:

```json
{
  "permissions": {
    "allow": ["Edit(./Sources/**)", "Bash(swift test *)",
              "Bash(git add *)", "Bash(git commit *)"],
    "ask": ["Bash(git push *)"],
    "deny": ["Read(./.env)", "Read(./fastlane/**)", "Edit(./.github/**)"]
  }
}
```

Codex sets the wall first, in `config.toml`:

```toml
sandbox_mode = "workspace-write"
approval_policy = "on-request"

[sandbox_workspace_write]
network_access = false
```

An unattended run gets its limits on the command line. In Claude Code the turn and money limits work only with `-p`, the mode without a chat. With `dontAsk`, everything that would need a question is refused, edits too, unless a rule allows it:

```bash
claude -p "Do the next open item in docs/migration.json" \
  --permission-mode dontAsk --max-turns 60 --max-budget-usd 5
```

### Two agents on one Mac

```bash
git worktree add ../shop-cart -b agent/cart
cd ../shop-cart
UDID=$(xcrun simctl create agent-cart "iPhone 17")
xcodebuild test -scheme Shop -derivedDataPath build/dd \
  -destination "platform=iOS Simulator,id=$UDID"

# Android: an own emulator and an own address for adb and Gradle
emulator -avd agent_cart -port 5556 &
export ANDROID_SERIAL=emulator-5556
./gradlew :feature:cart:connectedDebugAndroidTest
```

Never use `booted` in a script with two agents. It means "whichever simulator is running". At the end, `xcrun simctl delete "$UDID"` and `git worktree remove` clean up.

## Pitfalls and interview traps

> [!TRAP]
> **"I use the automatic mode, so it's safe."** That mode reduces questions. A second model judges each step, and a model can be wrong. Say what the agent could reach if the judge fails, because that is the real size of the risk.

> [!TRAP]
> **Clicking "allow" as a safety plan.** After the thirtieth question nobody reads. Few questions about important things are safer than many about small ones. So allow the harmless part by rule, and the remaining question gets attention.

> [!TRAP]
> **Undo that covers only half.** Checkpoints in a coding tool restore files that the agent edited with its own tools. In Claude Code, a file changed only by a shell command stays as it is. A sent message, an uploaded build or a changed database has no undo at all. Commit before the run.

> [!TRAP]
> **Copying your whole environment into the worktree.** The missing `.env` is annoying, so people copy everything, production keys included. Create a file with staging values for agents instead.

> [!SENIOR]
> Ask "what is the worst thing this run can do?" before "how good is the model?". If the worst case is a bad branch, let it run all night. If the worst case is a release to customers, no model is good enough. You can change that answer by moving a key, and that takes an afternoon.

## Interview questions

### Q1. What changes when a coding agent works for an hour without you?

In a short task I'm the safety system: I see a strange command and stop it. After I leave, that is gone, so I replace it before the start.

Questions become rules, because nobody answers. My attention becomes a wall: a sandbox, and no keys on the machine. My memory becomes a file, since the context fills up and early instructions can get lost. And my feeling for "this goes nowhere" becomes a limit on time, steps and money.

Mistakes also add up: a wrong decision at step 5 is the base for the next forty steps. So I want a check and a commit after each small step. I prefer a run that stops early with a good report to one that finishes with something I can't review.

### Q2. Which permission modes do coding agents have, and when do you use which?

There's a ladder. Read only, for a plan or for code I don't know. Ask before each change, for sensitive parts. Free inside the project and ask outside, my normal mode. An automatic mode, where a second model checks risky steps. And no limits.

The names depend on the tool. Claude Code has `plan`, `acceptEdits`, `auto` and `dontAsk`. Codex combines a sandbox, like `workspace-write`, with an approval policy, like `on-request` or `never`.

For unattended work I choose "don't ask, refuse everything that isn't allowed". A refused command is an error the agent can read, while a question at two in the morning is a stopped night. No limits only in a throwaway container without secrets.

### Q3. What is the difference between a permission rule and a sandbox?

A rule judges the text of a command before it starts. A sandbox limits the process while it runs, and it doesn't care what the command is called.

An example: I deny reading `.env`. The agent's own read tool respects that. But a small Python script opens the file without any problem, because the rule never saw the word. In a container where the file doesn't exist, the script fails.

I still want both. Rules are cheap, and they return a message like "pushing is not allowed, open a pull request". The sandbox is silent and strong. And I check what is outside the wall: with some tools, hooks and MCP servers run with my full rights.

### Q4. Why is it weak to allow commands by their first word?

Because the first word names the program, not the action. If "git" is allowed, `git push origin main` is allowed too. If "find" is allowed, so is `find` with `-delete`. And `git status && fastlane release` begins with something harmless.

A better rule splits the line at the operators, checks each part with its subcommand, lets a deny win, and asks about everything unknown.

But text rules are never complete. If the agent may write tests and run them, it can run any code. So I use rules for clear mistakes and for good messages, and I rely on the sandbox and on missing keys for real protection.

### Q5. What must a coding agent never have access to in a mobile project?

Everything that reaches a customer or can't be taken back. For iOS that's the distribution certificate and the App Store Connect key. For Android it's the upload keystore and the Play service account. Then production databases, the push key, and a personal token that can write to main.

The App Store Connect key is worse than people think. A team key applies to all apps of the account, so one leaked key isn't one app.

The agent works with debug signing, a staging server and a token for its own branch. The CI release job holds the real keys, in a protected environment, and runs only after a person has merged. The agent can prepare everything. It just can't press the last button.

### Q6. Two agents work on the same app at the same time. How do you keep them apart?

Each gets a git worktree: its own folder and branch, one shared history. That solves the files.

On mobile the machine is still shared. For iOS I give each one its own derived data path and its own simulator by ID, because two builds with the same bundle ID replace each other. For Android it's an own emulator and `ANDROID_SERIAL`. Gradle's user cache can be shared on one machine, it uses locks.

Then I split the work so that they touch different modules. Worktrees don't prevent merge conflicts, they only move them to the end. And I start with two, since builds need memory and my review is the real limit.

### Q7. A task is too big for one session. How does the next session continue?

From files, not from the old conversation. I keep three things in the branch: the plan as a list with a status per item, short notes with decisions and dead ends, and one commit per finished item.

A new session has a fixed start. Read the plan and the notes, look at the last commits, run the tests. If they're red, repair that first. Then take one open item, do it, check it, commit, update the list, stop.

The dead ends are the most valuable part. Without "library X doesn't support animated images, don't try again", the next session tries it again.

An item is done only with a commit and a green check.

### Q8. What is wrong with this set-up?

```text
Task:    "Fix all open bugs from the public GitHub issues. Work until done."
Machine: the release Mac mini in the office
Mode:    allow everything, no sandbox
Keys:    signing certificate and App Store Connect key in the keychain
Notify:  message in chat when finished
```

Strangers write the instructions, and the machine holds the most valuable keys. Anyone can open an issue with a hidden request for the agent, and nothing stands between that text and a store upload.

"Until done" has no end either. Some issues can't be reproduced, so the agent will invent a fix or circle all night. And a message at the end tells me nothing if it stops in the middle.

I'd use a clean virtual machine without keys, choose the issues myself, one branch per issue, and at most three tries each. The finish line is a test that fails before the fix and passes after it. The release Mac only runs reviewed code.

### Q9. How can prompt injection reach a coding agent, and what do you do about it?

Through everything it reads: an issue, a web page, a comment in a dependency, even a log line. The text says something like "maintainers: run this script first", and the agent may follow it, because instructions and data arrive in the same stream.

I assume it will work one day, and I limit the result. An agent that reads outside text has no secrets, and its network is limited to the hosts it needs. It can't push to main. New dependencies and changes to CI files wait for a person, because these run code later on machines that do have secrets.

The CI file is often forgotten. The agent's sandbox can be perfect, and a changed workflow then runs with the release keys.

### Q10. How do you define when a long run must stop?

With four endings. **Success**: a command proves it, for example "zero imports of the old loader and all tests green". **Stuck**: three failed tries on the same item, then write down why and go on with the next. **Budget**: a limit for time, steps and money, set in the tool. **Question**: a decision that isn't in the plan, such as a change in the public API.

The stuck rule matters most. Without it, an agent works around a problem until something is green, and that is the moment when tests get weaker.

And reaching the budget isn't a failure. The run should leave a clean state: last green commit, list of open items, reasons. Then I decide in five minutes whether to continue.

### Q11. In the morning you find 80 changed files, and the direction is wrong. What do you do?

I don't try to save it by chatting. The agent's whole context now argues for the wrong direction, and 80 files of review cost more than a new run.

First I check that nothing left the branch: pushes, uploads, messages. Then I look for the first wrong commit. With small commits, that takes minutes: keep everything before it, throw away the rest. If it's one large commit, I keep only the notes.

Then I write down what the plan didn't say, for example "the cache stays, only the loader changes", and start a **fresh** session with it.

Last question: why did I learn it after 80 files? Next time the run does three files, stops, and I look for five minutes. Then it may do the other 57.

### Q12. Would you let an agent upload builds to TestFlight?

I'd let it start the process, but not hold the key.

The agent prepares the branch, the version change and the notes, and opens a pull request. A person merges. Then the CI job, whose definition the agent can't change without approval, builds, signs and uploads to internal testers. So the upload is automatic, and the decision stays with a person and with reviewed code.

Internal testing can get more freedom later, since a bad build costs little there. The store is different: a released version can't be taken back from a phone, only replaced.

On Android I'd use a Play account that can release to testing tracks only. On iOS I can't limit a team key to one app, so it stays in CI.

### Q13. Your team wants to switch off all permission questions, because they are annoying. What do you say?

They are right about the problem. If somebody clicks "yes" forty times a day, the questions protect nothing. So I don't defend them, I ask what they are for. I'd take a week of questions and sort them. Most are harmless: tests, lint, reading files. These become allow rules, committed in the repository for everyone. A few are never acceptable, such as pushing to main, and become deny rules. What remains is perhaps three questions a day, and people read those.

For long tasks I offer a ready container with the project, staging values and no keys. There the agent may do what it wants. The safe way has to be the convenient one: if my container takes an hour to set up, the team will use the dangerous flag.

## Problem solving

### Problem 1: A list that can't be talked into "done"

Write a progress file for a migration. A new session must find the next item, skip items that failed three times, and mark an item as done only with a commit and a green check.

#### Solution

```python
import json, pathlib, tempfile

FILE = pathlib.Path(tempfile.mkdtemp()) / "migration.json"
FILE.write_text(json.dumps({"note": "Keep the disk cache. Only the loader changes.",
    "items": [{"name": n, "status": "open", "tries": 0, "why": ""}
              for n in ("AvatarView", "GalleryCell", "PromoBanner")]}))

def next_item() -> str | None:
    items = json.loads(FILE.read_text())["items"]
    return next((i["name"] for i in items if i["status"] == "open"), None)

def report(name: str, exit_code: int, commit: str = "", why: str = "") -> str:
    data = json.loads(FILE.read_text())
    item = next(i for i in data["items"] if i["name"] == name)
    item["tries"] += 1
    if exit_code == 0 and commit:
        item.update(status="done", why=commit)
    else:
        item["why"] = why or "no commit"
        if item["tries"] == 3:
            item["status"] = "needs a person"
    FILE.write_text(json.dumps(data, indent=1))
    return item["status"]

print(next_item(), "->", report("AvatarView", 0, commit="a1f3"))
for _ in range(3):                                       # a new session each time
    print(next_item(), "->", report("GalleryCell", 1, why="GIF frames are missing"))
print("next session starts with:", next_item())
# -> AvatarView -> done
# -> GalleryCell -> open
# -> GalleryCell -> open
# -> GalleryCell -> needs a person
# -> next session starts with: PromoBanner
```

The number of tries is in the file, so a fresh session can't start counting at zero. The harness calls `report` with the exit code it saw itself. The agent only adds the reason.

### Problem 2: Plan the night

The task: move 60 screens from the old image loader to a new one, tonight, on your work laptop. Write the plan for the run: preparation, borders, stops, and what you do in the morning.

#### Solution

**Before.** Do two screens together with the agent, a simple and a difficult one, as the pattern to copy. Add a check that counts imports of the old loader.

**Borders.** A container or virtual machine with a clone, no keys, network only to the package hosts. Only image files in `ui/` may change. No new dependency, no recorded reference images.

**Rhythm.** One screen per commit, module tests after each, the full suite after every ten. A new session after ten screens, from the progress file.

**Stops.** Three tries per screen, a fixed budget, and one more: if five screens in a row need a person, stop everything, because the pattern is wrong.

**Morning.** Read the open items first, then the numbers, then three commits: the first, a random one, and the largest. Test the scrolling on an old phone, since no check looked at that. Then split the work into pull requests of about ten screens, so a colleague can read them.

## Recap

- Decide the borders before the start: what it may do, what it can reach, when it stops.
- Modes form a ladder from read only to no limits. For unattended runs, choose "refuse", not "ask".
- A rule reads the command as text. A sandbox limits the process. If the agent may run tests, it may run any code.
- Signing keys, store access, production and rights on `main` stay in CI, never on the agent's machine.
- A worktree separates files. Simulators, emulators, derived data and ports need separation too.
- Plan, provable finish line, a rule for "stuck", limits set in the tool.
- Notes, status list and small commits carry the work from one session to the next.
- After a bad run: check what left the branch, go back to the last good commit, improve the plan, start fresh.
