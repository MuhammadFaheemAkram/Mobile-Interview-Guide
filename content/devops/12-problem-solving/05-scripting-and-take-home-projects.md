---
title: Scripting and Take-Home Projects
summary: "Six scripting tasks as interviewers grow them step by step, with tested bash and Python, and three take-home projects with what a reviewer opens first, what costs points and how to use four hours."
level: advanced
tags: [scripting, bash, python, take-home, interview-practice]
checked: 2026-12-27
---

## Overview

A reviewer has 25 minutes for a take-home project that took somebody a weekend. The README says "just run `docker compose up`":

```text
$ git clone .../parcel-api && cd parcel-api && docker compose up
env file /home/dev/parcel-api/.env not found: stat /home/dev/parcel-api/.env:
no such file or directory
```

On the author's laptop it worked every time. The file `.env` was there, and `.gitignore` did its job and kept it out of Git. The author never tried the project from a fresh clone. Behind that error may be the best Terraform code of the week. The reviewer now has to guess what belongs in the file.

Two rounds are about this kind of work. In the **scripting round** you write 20 to 60 lines while someone watches, and the task grows: first it works, then the file is 40 GB, then a line is broken. In the **take-home** you get a few hours alone, then a call about your choices.

Both ask the same question: does this person write things that others can run at night? They look for clear input, honest exit codes, safe repetition, and a few sentences on what is missing. Clever one-liners count for little.

## How these rounds work

### The task grows on purpose

A candidate's report about a Google SRE interview describes this: a script that parses a file had to become production code, and a small ping script got a filter and more, step by step. It's one person's report, and a good model for practice. So don't build everything at once. Write the simple version, run it, and say what you'd do next.

| Step | You say or do |
| --- | --- |
| Ask | How big is the input? Can it be broken? Who reads the output? |
| Example | Three lines of input, and the output you expect |
| Simple version | It works for the example |
| Run it | With the example, then with an empty and a broken input |
| Grow | Size, errors, repetition, speed: one at a time |

The questions come first because they change the program. "A person reads it" allows a nice table. "A monitor reads it" means exit codes and one line.

### What they write down

```mermaid
flowchart TD
  A["Correct for the example"] --> B["Correct for bad input"]
  B --> C["Says when it can't know"]
  C --> D["Safe to run twice"]
  D --> E["Another person can change it"]
```

Many people stop after the first box. The third is the one that separates people who have been on call: a check that couldn't run must never look like a check that passed.

> [!NOTE]
> **Coming from mobile or backend:** you know this from form validation and network calls. The difference is that no user sits in front of a script. Nobody sees a strange number and tries again. What the script doesn't report, nobody knows.

## Six scripting tasks

Try each one first, with a timer at 20 minutes. All scripts here were run, and the bash ones pass ShellCheck.

### Task 1: Errors per hour, from a log that isn't clean

"Here is a log with one JSON object per line. Count the answers with a status of 500 or higher for each hour." Five minutes later: "The real file has 40 GB. Some lines are cut off. Old files are compressed."

#### Solution

The first version is fine as a first version:

```python
counts = {}
for line in open(sys.argv[1]).readlines():
    row = json.loads(line)
    if row["status"] >= 500:
        hour = row["time"][:13]
        counts[hour] = counts.get(hour, 0) + 1
print(counts)
```

`readlines()` loads everything into memory. With 700,000 lines the process needed 104 MB, and the version below 16 MB, however long the file is. And one broken line ends the program with a `JSONDecodeError`, after minutes of work.

Now separate three jobs: understand one line, count, read files.

```python
def parse(line):
    """Return (hour, status), or None when the line is unusable."""
    try:
        row = json.loads(line)
        return row["time"][:13], int(row["status"])
    except (ValueError, KeyError, TypeError):
        return None

def count(lines):
    errors, total, bad = Counter(), 0, 0
    for line in lines:
        total += 1
        parsed = parse(line)
        if parsed is None:
            bad += 1
        elif parsed[1] >= 500:
            errors[parsed[0]] += 1
    return errors, total, bad

def read(paths):
    for path in paths:
        opener = gzip.open if path.endswith(".gz") else open
        with opener(path, "rt", encoding="utf-8", errors="replace") as f:
            yield from f
```

`count` takes any list of lines, so a test needs no file. `read` hands over one line at a time. The last part decides what the caller learns. The paths and the limit of 1% come from `argparse`:

```python
    try:
        errors, total, bad = count(read(args.paths))
    except (OSError, EOFError, zlib.error) as e:
        print(f"cannot read: {e}", file=sys.stderr)
        return 2
    for hour, n in sorted(errors.items()):
        print(hour, n)
    print(f"{total} lines, {bad} unreadable", file=sys.stderr)
    return 1 if not total or bad / total * 100 > args.max_bad else 0
```

```text
2026-12-20T06 2448
2026-12-20T07 2509
2026-12-20T08 17527
2026-12-20T09 2566
1000001 lines, 1 unreadable
```

- **Skipping silently is the trap.** If a new release changes the log format, every line is unreadable and the report says "no errors". Above 1% broken lines, this one ends with 1. An empty file does too.
- Results go to standard output, remarks to standard error. So `| sort` still works.
- A half-copied `.gz` file gives an `EOFError`, a damaged one can give a `zlib.error`. Cut one in half and try it.

**The next question:** "And for 500 GB?" One process read about 60 MB a second here, so 500 GB would take more than two hours. Run it where the files are, one process per file, and add up the counters. Or ask why this isn't a metric.

### Task 2: Which of these addresses don't answer?

"A file has 41 addresses, one per line. Print the ones that aren't healthy." Then: "It takes too long." Then: "Now it runs from a timer."

#### Solution

One after the other took 23 seconds here, with one address that never answered. The work is only waiting, so do it in parallel. `xargs -P` is enough:

```bash
#!/usr/bin/env bash
set -euo pipefail

list=${1:?usage: check.sh FILE}
[[ -r $list ]] || { echo "can't read $list" >&2; exit 2; }
result=$(mktemp)
trap 'rm -f -- "$result"' EXIT

# A failed curl makes xargs return 123: expected, we judge the lines.
grep -vE '^[[:space:]]*(#|$)' "$list" |
  xargs -r -d '\n' -P 20 -n 1 curl -s -o /dev/null --max-time 3 \
    -w '%{http_code} %{time_total} %{url}\n' --url > "$result" || true

want=$(grep -cvE '^[[:space:]]*(#|$)' "$list" || true)
got=$(wc -l < "$result")
bad=$(awk '$1 != 200' "$result" | sort)

echo "$got of $want checked"
(( want > 0 && got == want )) || { echo "some checks never ran" >&2; exit 2; }
[[ -z $bad ]] || { printf '%s\n' "$bad"; exit 1; }
```

```text
41 of 41 checked
000 0.000066 http://127.0.0.1:18472/closed
000 3.001919 http://127.0.0.1:18471/17
301 0.500557 http://127.0.0.1:18471/23
503 0.514543 http://127.0.0.1:18471/8
```

Now it takes 3 seconds, as long as the slowest one. `000` means that no HTTP answer came. After 0 seconds it was refused, or the name or certificate is wrong. After 3 the script gave up. A `301` is listed too, because `curl` doesn't follow it here: ask if that's wanted.

- `--max-time` is the most important word in the script. Without it, one hanging server stops everything.
- `|| true` hides the error of `xargs`, and of everything else in that pipe. So the script compares `got` with `want`. An empty list isn't "all healthy" either.
- Exit code 0 means healthy, 1 means something is sick, 2 means "I don't know". A monitor needs the third one.

**The next question:** "Why 20 and not 1,000?" Each one is a process and a connection, and to the other side it looks like an attack. If all addresses belong to one server, even 20 may be too many.

### Task 3: Keep the last five releases

"Each deploy creates a folder like `20261221T101500Z` in `releases`, and `current` is a link to the live one. Delete all but the newest five."

#### Solution

The obvious one-liner, `ls -t | tail -n +6 | xargs rm -rf`, has a hidden bug: after a rollback, the live version isn't among the newest five. It deletes the running application.

```bash
#!/usr/bin/env bash
set -euo pipefail

base=${1:?usage: prune-releases.sh BASE KEEP [--delete]}
keep=${2:?usage: prune-releases.sh BASE KEEP [--delete]}
mode=${3:-}

die() { echo "error: $*" >&2; exit 2; }
[[ $keep =~ ^[1-9][0-9]?$ ]] || die "KEEP must be 1 to 99"
live=$(readlink -e -- "$base/current") || die "no valid 'current' link"
[[ ${live%/*} -ef $base/releases ]] || die "'current' isn't a release: $live"

found=$(find "$base/releases" -mindepth 1 -maxdepth 1 -type d \
  -regextype posix-extended -regex '.*/[0-9]{8}T[0-9]{6}Z' | sort -r)
mapfile -t releases <<< "$found"

for dir in "${releases[@]:keep}"; do
  if [[ $dir -ef $live ]]; then
    echo "keep   $dir (live)"
  elif [[ $mode == --delete ]]; then
    rm -rf -- "$dir"
    echo "gone   $dir"
  else
    echo "would  $dir"
  fi
done
```

With eight releases, a rollback to the 15th, and a folder `shared` next to them:

```text
$ prune-releases.sh /srv/app 5
would  /srv/app/releases/20261216T101500Z
keep   /srv/app/releases/20261215T101500Z (live)
would  /srv/app/releases/20261214T101500Z
```

- **Without `--delete` it only talks.** The safe way is the default.
- It touches only folders whose name has the right form. `shared` survives.
- It sorts by name, not by the time of the last change, because a copy or a restore changes that time.
- If it can't find out what is live, it does nothing. The check after `readlink` matters when `current` points to a folder **inside** a release, such as `public`. Without it, that release would look unused.

**The next question:** "How do you test it?" In a container that you throw away, with folders made by a loop. Never on a server first.

### Task 4: Wait until the new version is live

"The deploy command returns at once. Write the step that waits until version 2.8.0 is really there, and that fails after two minutes."

#### Solution

```bash
#!/usr/bin/env bash
set -euo pipefail

url=${1:?usage: wait-for-version.sh URL VERSION [SECONDS]}
want=${2:?usage: wait-for-version.sh URL VERSION [SECONDS]}
limit=${3:-120}
need=5 hits=0 seen=none

while (( SECONDS < limit )); do
  seen=$(curl -fsS --max-time 2 "$url" 2>/dev/null | jq -r '.version' 2>/dev/null) \
    || seen="no answer"
  if [[ $seen == "$want" ]]; then
    hits=$(( hits + 1 ))
    (( hits < need )) || { echo "ok: $want after ${SECONDS}s"; exit 0; }
  else
    (( hits == 0 )) || echo "back to '$seen' after $hits good answers" >&2
    hits=0
  fi
  sleep 1
done
echo "timeout after ${limit}s, last answer: $seen" >&2
exit 1
```

```text
back to '2.7.1' after 3 good answers
ok: 2.8.0 after 12s
```

The first line is the reason for `need=5`. During a rolling update, old and new copies answer in turn, so one good answer proves little.

Five aren't proof either. If one of four copies is still old and each request goes to a random one, five good answers in a row happen in 0.75^5, which is 24% of all tries. Say this, and say what is better: ask the system that knows, such as `kubectl rollout status`, and keep this script as a check from outside.

`SECONDS` is a counter built into bash. Counting loops instead would be wrong, because a try can take up to two extra seconds.

**The next question:** "What does the pipeline do when it ends with 1?" It should go back to the old version, and print the last answer. "Timeout" alone helps nobody.

### Task 5: How long were we really down?

"Here are the outages of November with start and end. What was our availability?" The list has overlaps, one outage that began in October, and one that is still open.

#### Solution

Adding up the parts that lie in November gives 2 hours and 10 minutes, and it's wrong. Two outages at the same time are one bad minute for the user, not two. So merge first:

```python
def downtime(outages, start, end):
    """Time inside [start, end) with at least one outage. end=None: still open."""
    clipped = []
    for begin, finish in outages:
        begin = max(begin, start)
        finish = min(finish or end, end)
        if begin < finish:
            clipped.append((begin, finish))

    total = timedelta()
    covered_until = start
    for begin, finish in sorted(clipped):
        if finish > covered_until:
            total += finish - max(begin, covered_until)
            covered_until = finish
    return total
```

```python
outages = [
    (at(31, 23, 40, month=10), at(1, 0, 20)),   # began in October: 20
    (at(9, 14, 0), at(9, 14, 50)),              # 50
    (at(9, 14, 10), at(9, 14, 30)),             # inside the first: 0
    (at(9, 14, 40), at(9, 15, 5)),              # overlaps: 15 more
    (at(30, 23, 45), None),                     # still open: 15
]
# 1:40:00 of downtime, 99.769%
```

Sort by start, then walk through once and remember how far you're already covered. That's O(n log n) for the sorting. The third outage is the classic trap: it ends **before** the one in front of it, so `covered_until` must never move back.

To test it, write a slow version that asks for every single minute, and compare both on 500 random lists. They agreed each time here. A simple second solution is a good test for a clever first one.

**The next question:** "Is that the availability our users saw?" No. An hour at night weighs as much as an hour at noon here, and half-broken counts as down. Failed requests divided by all requests is closer to the truth.

### Task 6: Clean up old preview environments through an API

"An internal API lists preview environments, page by page. Delete those whose pull request was closed more than seven days ago." Then: "The API sometimes says 429."

#### Solution

One function for all calls, with the rules for repeating:

```python
def call(method, path, tries=4):
    for attempt in range(1, tries + 1):
        request = urllib.request.Request(API + path, method=method)
        try:
            with urllib.request.urlopen(request, timeout=10) as reply:
                return json.loads(reply.read() or "null")
        except urllib.error.HTTPError as e:
            if method == "DELETE" and e.code == 404:
                return None                      # already gone: fine
            if (e.code != 429 and e.code < 500) or attempt == tries:
                raise
            wait = e.headers.get("Retry-After", "")
            time.sleep(min(int(wait), 60) if wait.isdigit() else 2**attempt)
        except OSError:                          # refused, reset, timed out
            if attempt == tries:
                raise
            time.sleep(2**attempt)

def environments():
    cursor = ""
    while cursor is not None:
        page = call("GET", "/environments?cursor=" + urllib.parse.quote(cursor))
        yield from page["items"]
        cursor = page["next"]
```

Then decide, and only after that act:

```python
def main():
    everything = list(environments())            # read all before deleting
    old = [e for e in everything if (e["closed_days"] or 0) > 7]
    print(f"{len(everything)} environments, {len(old)} to delete")
    if len(old) > len(everything) / 2:
        sys.exit("more than half: refusing, look at the data first")

    really = sys.argv[1:] == ["--delete"]
    for env in old:
        name = urllib.parse.quote(env["name"], safe="")
        if really:
            call("DELETE", "/environments/" + name)
        print("deleted" if really else "would delete", env["name"])
```

```text
12 environments, 4 to delete
would delete pr-401
would delete pr-403
...
```

- **Read everything first.** If an API uses page numbers and you delete while you read, the rest moves up. With 12 items and pages of five, deleting each page at once never saw items 6 to 10.
- `429` means "too fast". The header `Retry-After` can say for how long. A `400` or `403` gets no second try, because it won't change.
- The limit of one half protects you from a bug in the **other** system. On the day when `closed_days` is wrong for everybody, this script stops.
- Repeating a `DELETE` is safe, since the second one finds nothing. So a lost connection can be tried again too.

**The next question:** "Two of these run at once?" Both read, both delete, and the second gets 404s. Nothing bad happens. For a script that creates or pays, the answer would be different.

## Three take-home projects

Do one of these as practice, with a clock. Each is typical in size and in what it hides.

### Project 1: Put this small API into production (4 hours)

You get a parcel API in Python or Node with a Postgres database and a few tests. "Make it ready to run. We should be able to start it with one command, and a push should build and test it. Describe how you'd run it in the cloud, or write the code for it."

| The reviewer looks at | Good sign | Costs points |
| --- | --- | --- |
| First start | Works from a fresh clone | A missing file, a fixed port that is taken |
| Image | Small, not root, stops cleanly | `latest`, secrets in a layer |
| Pipeline | Turns red when a test fails | A `\|\| true` that hides the failure |
| Database | Migration as its own step | Tables created by hand |
| Cloud part | Private database, short README | Six modules for one service |

What it hides: the first start. The API is often faster than the database, so it needs a health check to wait for.

### Project 2: A queue with a worker, in Terraform (3 hours)

"Write a module for a queue with a dead-letter queue, a role for the worker, and one alarm. Use it for two environments. You don't need to run `apply`."

| The reviewer looks at | Good sign | Costs points |
| --- | --- | --- |
| Interface | Four or five inputs with descriptions | Thirty inputs, "for flexibility" |
| Rights | Receive and delete on this one queue | `sqs:*` on `*` |
| Numbers | Visibility timeout longer than the work | Defaults without a word |
| Alarm | Age of the oldest message, or anything in the dead-letter queue | Only the length of the main queue |
| Files | Lock file in Git, no state in Git | `terraform.tfstate` in the commit |

What it hides: the state. The file can contain passwords, and a reviewer who finds it may stop there. A small `terraform test` with a mock provider shows that you check your own work without an account.

### Project 3: The sick deployment (2 hours)

You get manifests that run in a local cluster, with five or six faults. "Make it healthy, and write the page that the person on call will read."

| The reviewer looks at | Good sign | Costs points |
| --- | --- | --- |
| Commits | One fault, one commit, one reason | One big commit "fixes" |
| Repairs | The cause | Probe deleted, limit removed |
| Page for on-call | Symptom, first safe step, whom to call | Description of the architecture |
| Honesty | "Two things I saw and didn't touch" | Silence about a strange setting |

What it hides: the easy way out. A failing liveness probe goes away when you delete it. The reviewer has planted that one on purpose.

### Four hours, honestly used

| Time | Do |
| --- | --- |
| 0:00 to 0:20 | Read twice, write down questions, send them or note your assumption |
| 0:20 to 0:50 | The thinnest path from start to end |
| 0:50 to 2:40 | The parts that were asked for, in their order |
| 2:40 to 3:10 | Break it: wrong input, stopped database, fresh clone |
| 3:10 to 3:50 | README |
| 3:50 to 4:00 | Read your own diff as a stranger |

Commit as you go. A history with ten small steps shows how you work, and it also proves the time you say you spent.

### Start it like a stranger

This script does what the reviewer does. It clones your last commit into an empty folder, so everything that lives only on your laptop is missing:

```bash
#!/usr/bin/env bash
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
copy=$(mktemp -d)
export COMPOSE_PROJECT_NAME="from-zero-$$"
trap 'docker compose down --volumes; rm -rf -- "$copy"' EXIT

git clone --quiet -- "$repo" "$copy/app"      # only what is committed
cd "$copy/app"
docker compose up --build --wait --wait-timeout 90
curl -fsS --max-time 5 http://localhost:8000/healthz
```

If the migration is a service that runs once and ends, let the API depend on it with `service_completed_successfully`. Otherwise `--wait` takes its end for a failure, even with exit code 0.

With the forgotten `.env` it fails with the message from the start of this page. The usual cure is a committed `.env.example` with harmless values, and a README line that says "copy it to `.env`". Better still, give the local setup defaults, so that no step is needed.

### A README that answers the call in advance

```text
# Parcel API

Start:    docker compose up --build    -> http://localhost:8000/healthz
Test:     docker compose run --rm api pytest
Needs:    Docker 29, nothing else. First start takes about a minute.

What I built        three lines
Decisions           why Fargate and not Kubernetes, why one NAT gateway
What I left out     alarms on the database, a second region, load test
Before production   the four things I'd do first, in order
Time                4 h 10 min
```

"What I left out" is the strongest part. It turns a gap from something the reviewer finds into something you decided. "Before production" is what most calls are about.

## Pitfalls and interview traps

> [!TRAP]
> **Silence while you type.** The interviewer can't give points for a thought. One sentence before each part is enough: "Now I handle the broken lines."

> [!TRAP]
> **A check that says "fine" when it didn't run.** Empty input, a missing file, a full disk: compare how many you wanted with how many you did, and use a separate exit code.

> [!TRAP]
> **Deleting by default.** A script that removes things should first show them. It needs a flag for the real run, a limit, and protection for what is in use.

> [!TRAP]
> **More than was asked.** Kubernetes, a service mesh and three dashboards for a service with two endpoints say that you can't choose. A small thing that works and a list of next steps say the opposite.

> [!TRAP]
> **Secrets in the history.** Removing a password in the next commit doesn't remove it from the repository. Check with `git log -p` before you send the link, and start a fresh repository if it's too late. If the password was real, change it.

> [!TRAP]
> **Lying about the time.** If they said four hours and you took nine, say nine. The commits show it, and the call is about trust.

## Interview questions

### Q1. You get a scripting task in an interview. How do you start?

I don't type for the first two or three minutes. I ask who uses the result, how large the input is, and whether it can be broken or empty. Then I write three lines of example input and the output I expect, and I ask if that's what they mean.

After that comes the simplest version that solves the example, and I run it at once. A running simple script is worth more than a half-finished good one.

Then I improve one thing at a time and say why: "This loads the whole file, so I change it to line by line." At the end I name what I'd still do with more time: tests, a log line, a limit.

I also say which language I take. Bash if it's mostly starting programs, Python as soon as there is data to understand.

### Q2. Your script reads a log file correctly. Now the file has 40 GB. What do you change?

First, memory. I read line by line and keep only the counters, never the whole file. Then the size of the file doesn't matter for memory, only the number of different keys. If I count by user id, that can still be millions, so I ask about it.

Second, errors. In 40 GB there will be cut and strange lines. I count them, skip them, report the number at the end, and fail if it's more than about 1%.

Third, time. I measure how many lines a second it does. For JSON, the parsing is usually the slow part. If the format is fixed, a cheap filter helps: look for the text `"status": 5` before parsing. The price is that broken lines among the others go unnoticed. Or split by file and use several processes.

And I ask if it's a one-time question. If somebody needs this number each day, it should be a metric, not a script that reads 40 GB.

### Q3. How do you write a script that deletes things, so that you'd dare to run it?

It shows its plan by default and deletes only with a flag. I read the list before the first real run.

It decides narrowly: only names of the expected form, only in one folder or with one tag. It finds out what is in use and leaves it alone. If it can't find out, it stops. A missing link to the live version isn't a reason to go on.

It has a limit. If the plan contains more than half of everything, or more than 50, a person must look. That catches bad data from another system, not only my own bugs.

A second run must be harmless. And it writes down what it deleted, with names, so that somebody can restore the right thing.

For data that can't be made again, I'd prefer two steps: mark or move first, and delete after a week.

### Q4. You must check 2,000 addresses, and each may take three seconds to fail. How do you do it?

In parallel, with a timeout. One after another could take 100 minutes if everything is down. The work is only waiting, so 50 at the same time are no problem for one machine. The worst case is then 2,000 / 50 x 3 seconds, which is two minutes.

For a quick answer I'd use `xargs -P 50` with `curl --max-time 3`. In Python I'd take a thread pool or asyncio with a semaphore.

Three details matter. The limit depends on the other side: if all addresses are one server, 50 parallel calls may be the outage that I'm looking for. The results go through one place, so that lines don't mix. And at the end I compare: 2,000 wanted, 2,000 done. If not, the result is "unknown", not "healthy".

If it runs every minute, I'd use an existing tool, such as the blackbox exporter for Prometheus.

### Q5. What is wrong with this step in a deploy script?

```bash
./deploy.sh
until curl -s https://api.example.com/health; do
  sleep 5
done
echo "deploy ok"
```

It says "ok" in nearly every case, and hangs for ever in the others.

`curl -s` ends with 0 for a `500` or `503` too, because it did get an answer. `-f` changes that. And there's no `--max-time`, so one connection that hangs stops the loop.

It asks the wrong question. The old version answers `/health` just as well, so the loop can end before the new one has started. I'd compare a version or commit in the answer, and want several good answers in a row.

It has no end. If the new version never comes, the pipeline waits until somebody cancels it. I'd set a limit of a few minutes and fail with the last answer in the message.

Also, nothing checks if `deploy.sh` itself failed. `set -euo pipefail` at the top is missing. On Kubernetes, `kubectl rollout status` with a timeout does most of this.

### Q6. How do you test a bash script?

In three layers. First ShellCheck in the pipeline. It costs nothing and finds missing quotes and many typical errors.

Second, I run it in a place that I can throw away. A container with folders and files made by a loop is enough for a clean-up script. I test the normal case, the empty case, a name with a space, and a second run.

Third, for scripts that call other programs, I put small fakes in front of the `PATH`: a `curl` that returns an error, a `kubectl` that writes down its arguments. Then I can test what happens when the other side fails, which is the part that matters. There are small frameworks for this, such as Bats.

If the logic needs more tests than that, it's a sign that it should be Python. I'd rather keep the bash part short: collect the arguments, start the program, pass on the exit code.

### Q7. What do you need to think about when a script calls an API with rate limits?

A `429` answer means that I'm too fast. I look at the header `Retry-After`. If it has a number, I wait that long, with an upper limit. If not, I wait longer after each try, with a random part, so that ten copies of the script don't come back together.

I repeat only what makes sense: `429`, `5xx` and network errors. A `400` or `403` is the same the next time.

Before I repeat a write, I ask if it's safe to do twice. Reading and deleting usually are. Creating isn't, so I send an idempotency key if the API knows one, or I look first if the thing exists.

And I try not to reach the limit. Larger pages, fewer calls, a short pause between them. My script often shares its limit with production, so a clean-up at noon could block real users.

### Q8. A 30-line script of yours is now used by six teams. What do you do?

I notice that it has become a product, and I decide whether I want that. Six teams depend on it, and the next small change can break them.

First, the basics: it gets its own repository or folder, a version, a few tests, a README and an owner that is a team, not me. Teams use a fixed version and not a link to the newest file.

Then I ask the six what they use it for. Often it's two different needs, and one of them exists already as a proper tool. In that case the best thing is to help them move and to delete the script.

If it stays, I agree on what is stable: arguments, output, exit codes. Everything else may change. And I'd probably rewrite it in Python or Go, because by now people want options.

What I avoid is saying yes to each wish. A script with 40 flags for six teams is a worse platform than none.

### Q9. How do you use four hours for a take-home project?

The first 20 minutes go into reading and questions. If nobody can answer, I write my assumption into the README.

Then I build the thinnest path that works from start to end: it starts, answers a request, and the pipeline runs one test. After an hour I have something that I could hand in. The rest of the time makes the parts better that they asked for, in their order.

I keep half an hour to break it: a wrong setting, a stopped database, and above all a start from a fresh clone in an empty folder. And 40 minutes for the README, because that's what people read first.

I stop at the agreed time and list what is missing, in the order in which I'd do it. A finished small thing with an honest list beats a big unfinished one. If I took longer, I say so.

### Q10. In the review call they ask: "What breaks first if this goes to production?" What do you answer?

I like this question, and I prepare it before I hand the project in. I'd give one concrete answer first, not a list.

For example: "The database connections. Each copy opens a pool of 20, and the small database allows about 100. At six copies, or during a deploy with old and new ones together, new connections are refused. I'd make the pool smaller and add an alert at 80%."

Then the second and third: there's one database without a tested restore, and nobody gets an alert if the queue grows.

I'd add what I would do in the first week, in order, and what I'd leave for later although it looks bad.

What they want to see is that I know the limits of my own work. "Nothing, it's production-ready" is the only really wrong answer.

### Q11. Someone reviews your project and asks why you didn't use Kubernetes. Your answer?

I'd say it without defending myself: "One small service and one database. A managed container service runs that with two copies, a health check and a rolling deploy. Kubernetes would add upgrades, add-ons and a lot of YAML, and nothing that this task needs."

Then I say what would change my mind: many services, a team that already runs clusters, or needs such as operators or special scheduling.

And I show that it isn't fear: "If you run Kubernetes here, moving is simple. The image is the same. I'd add a Deployment, a Service, probes and requests, and I can sketch it now."

It could also be that they simply want to hear whether I know it. So I ask: "Do you run it here, and how has it been?" That often leads to the best part of the call.

### Q12. Would you use an AI assistant for a take-home project?

I ask first, or read their rules. Some companies allow it, some forbid it, and some want to see how I use it. If they forbid it, that's the end of the question.

If it's allowed, I use it like at work: for a first draft of a workflow file, for test cases, for a look at my text. I don't hand in anything that I can't explain line by line, because the call after it is about exactly those lines.

I check its results the same way as my own: run it, break it, read the plan. Assistants like to add things, for example wide permissions so that it works, or options that don't exist in this version. A reviewer sees that quickly.

And I say it in the README in one sentence. It costs nothing, and hiding it could cost the job.

### Q13. You review take-home projects for your team. How do you make that fair?

I write the scoring list before I read the first project: five or six points, with an example of what is good, enough and too little. Two people score alone and then compare.

I test the task on a colleague first. If it takes them four hours, a stranger needs six, so I cut it. I tell candidates how long to spend, what I look at, and what I don't. I don't give extra points for extra hours, since that only measures who has free evenings.

It must never be real work for us. And I offer a choice: a shorter task on a call, for people with children or two jobs.

Each project gets a conversation of 30 minutes. There I learn more than from the code: what they left out and why, what they'd do with another day. And everybody who handed something in gets two or three honest sentences back.

## Problem solving

### Problem 1: The review before you send it

A friend shows you the repository for Project 1, one hour before the deadline. You see this:

```text
$ git ls-files
.github/workflows/ci.yml
Dockerfile
README.md
app.py
compose.yaml
infra/main.tf
infra/terraform.tfstate
k8s/deployment.yaml
requirements.txt
tests/test_app.py

$ cat README.md
# Parcel API
Run docker compose up. Kubernetes files are work in progress.

$ grep -A1 'run:' .github/workflows/ci.yml
      - run: pytest || echo "tests need a database, skipped"
      - run: docker build -t api:latest .
```

There's time for four changes. Which ones, and in which order?

#### Solution

1. **The state file.** It can contain the database password, and it says "I don't know Terraform in a team". Removing it in a new commit isn't enough, because the history keeps it. One hour before the deadline, a fresh repository is the quick way. If a real password was inside, change it as well. Add `*.tfstate*` to `.gitignore`, and **commit** `.terraform.lock.hcl`, which is missing.
2. **The pipeline that can't fail.** `pytest || echo` is always green. Start Postgres as a service in the job, or run the tests through Compose. If that takes too long, let the test job be honest and red, and explain it. A hidden failure is worse than a known one.
3. **`k8s/deployment.yaml`.** Delete it. Half-finished work that nobody asked for only brings questions. One README line, "on Kubernetes I would...", does the job.
4. **The README.** How to start and test, decisions, what is missing, what comes first before production, time. Fifteen minutes.

Last, start it once from a fresh clone. If that fails, everything above was for nothing, so it could also stand in first place.

The tag `latest` stays as it is and gets one sentence in the README. Knowing what **not** to fix in the last hour is part of the exercise.

## Recap

- Ask about size, broken input and the reader before you write. Then grow the script step by step.
- Read line by line, count what you skip, and fail when it's too much.
- "Couldn't check" is its own result. Compare wanted with done.
- Every network call has a timeout, every loop has an end.
- Clean-up scripts show first and delete with a flag. They protect what is live and have a limit.
- After a deploy, compare the version, several times in a row. `/health` alone also comes from the old copy.
- Merge overlapping times before you add them up.
- Read all pages of an API before you delete anything.
- Start your take-home from a fresh clone, like the reviewer does.
- The README names decisions, gaps, next steps and the real time.
