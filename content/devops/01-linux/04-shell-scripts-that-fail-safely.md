---
title: "Shell Scripts That Fail Safely"
summary: "Why scripts report success after a failure, what set -euo pipefail really catches and misses, and how to write a script that can be stopped, repeated and trusted."
level: core
tags: [bash, shell, scripting, automation, shellcheck]
checked: 2026-12-27
---

## Overview

A library loses its database and reaches for last night's backup. The job has been green for four months. The newest file has 20 bytes, and so has every other one.

```bash
#!/bin/bash
set -e
out=/backups/library-$(date +%F).sql.gz
pg_dump "$DATABASE_URL" | gzip > "$out"
echo "backup ok: $out"
```

The database password was changed in August. Since then, `pg_dump` fails each night and prints its error to a place nobody reads. `gzip` receives nothing, compresses nothing into a correct 20-byte file, and ends with 0. The exit code of a pipe is the exit code of its **last** command. So the author's `set -e`, "stop at the first error", never saw an error.

A shell script is a list of commands with some logic between them. It's the glue of operations: deploys, backups, clean-ups, start scripts, pipeline steps. It's quick to write, and by default it goes on after a failure, treats a typo as an empty text, and splits a file name at the space.

Interviewers ask you to write a small script, or show you one and ask what is wrong. They look for quotes, for error handling that you can explain, and for the moment when you say "this should not be bash".

## How it works under the hood

### The shell rewrites your line first

Before a command runs, the shell replaces variables and `$(...)`. If the result isn't in double quotes, it then splits it at spaces and expands `*`. The command only sees the result.

A folder has three files: `list.txt`, `summer` and `summer list.txt`. You want to delete the last one:

```text
$ f='summer list.txt'
$ rm $f
$ ls
summer list.txt
```

`rm` received two names and deleted the two wrong files. With `rm -- "$f"` it does what you mean. The `--` ends the options, so a file named `-r` is safe too.

So the rule is simple: **always write `"$var"` and `"$(command)"`**. For a list, use an array, which keeps each element whole:

```bash
opts=(--format=custom --exclude-table='audit_*')
pg_dump "${opts[@]}" library
```

### What the strict start does

Most good scripts begin with `set -euo pipefail`. These are three separate switches:

| Switch | Effect |
| --- | --- |
| `-e` | Exit when a command fails, with many exceptions |
| `-u` | Exit when an unset variable is used |
| `-o pipefail` | A pipe fails if any part of it fails |

With `pipefail`, the backup above stops with exit code 1. `-u` protects from the most expensive typo there is: `rm -rf "$BUILD_DIR/"*` with an empty `BUILD_DIR` means `rm -rf /*`. With `-u` you get `BUILD_DIR: unbound variable` in its place. But `-u` accepts a variable that is set and **empty**. This form refuses both, with a message:

```bash
: "${BUILD_DIR:?set BUILD_DIR}"
```

### What `set -e` doesn't see

This is the part that separates people who copied the line from people who know it. Each row was run with bash 5:

| Code | What happens |
| --- | --- |
| `false \| true` | Continues, without `pipefail` |
| `local v=$(cat /nope)` | Continues. `local` itself succeeded |
| `v=$(cat /nope)` | Stops, as expected |
| `echo "x $(cat /nope)"` | Continues. `echo` succeeded |
| `if deploy; then` | `-e` is off **inside** `deploy` |
| `deploy \|\| echo bad` | Also off inside `deploy` |
| `n=0; ((n++))` | Stops! The value 0 counts as "false" |
| `false & wait` | Continues. Use `wait "$pid"` |

The fifth row is the nasty one. A function that is used as a condition runs with the protection off, in all its lines:

```bash
set -e
backup() {
  cat /nope                    # fails
  echo "continued after error"
}
if backup; then echo "backup said yes"; fi
```

```text
cat: /nope: No such file or directory
continued after error
backup said yes
```

So treat `set -e` as a seat belt. It helps when you made a mistake. For the steps that matter, check the result yourself:

```bash
version=$(cat VERSION) || die "no VERSION file"
```

`die` is a small function you write: print to standard error, then `exit 1`.

### Exit codes that aren't errors

Some commands use a code other than 0 for a normal answer. `grep` ends with 1 when it finds nothing, and `diff` with 1 when files differ. With `-e`, the first line below ends the script on a day without errors in the log:

```bash
errors=$(grep -c ' 500 ' access.log)            # no match: exit 1
errors=$(grep -c ' 500 ' access.log || true)    # prints 0 and goes on
```

`|| true` also hides a real problem: for a missing file `grep` ends with 2. Where that matters, write `|| [ $? -eq 1 ]`.

And `head` closes the pipe as soon as it has enough. The writer before it then dies from `SIGPIPE`. In `seq 1000000 | head -1`, `seq` ends with 141, which is 128 + 13. With `pipefail` and `-e`, your script ends there.

### Clean up on every way out

A script can end by success, by an error, by Ctrl+C, or because systemd stops it. `trap ... EXIT` runs a command in all these cases:

```bash
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
```

In bash the trap also runs when the script is ended by `SIGTERM`, `SIGINT` or `SIGHUP`. In `dash`, which is `/bin/sh` on Debian and Ubuntu, it does **not** run after `SIGTERM`. And nothing runs after `SIGKILL`. So a script must also cope with the rubbish of its last run.

`mktemp` matters for safety as well. A fixed name such as `/tmp/backup.sql` can be prepared by another user, or shared by two runs at once.

### Safe to run twice

Scripts are repeated: by a retry in the pipeline, by a nervous person, by a timer. **Idempotent** means that a second run changes nothing and doesn't fail. You get there by describing the state you want, not the step:

| Step | Safe to repeat |
| --- | --- |
| `mkdir dir` | `mkdir -p dir` |
| `echo "$line" >> file` | `grep -qxF "$line" file \|\| echo "$line" >> file` |
| `useradd app` | `id app >/dev/null 2>&1 \|\| useradd app` |
| Write the target file | Write a temporary file, then `mv` |

Two runs at the **same time** are a different problem. `flock` solves it with a lock that the kernel releases when the process ends, even after `SIGKILL`. Programs that the script started hold the lock too, so it stays until the last one has ended. A home-made lock file stays behind after a crash, and then the job never runs again.

## In practice

### The backup, written to be trusted

First the preparation: settings, messages, the lock, and a folder that cleans itself up.

```bash
#!/usr/bin/env bash
set -Eeuo pipefail
shopt -s inherit_errexit

: "${PGHOST:?set PGHOST}" "${PGDATABASE:?set PGDATABASE}"
dir=${BACKUP_DIR:-/backups}
keep_days=14
final=$dir/library-$(date -u +%Y%m%dT%H%M%SZ).dump

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }
trap 'log "failed at line $LINENO: $BASH_COMMAND"' ERR

exec 9>"$dir/.lock"
flock -n 9 || { log "another backup is running"; exit 75; }

tmp=$(mktemp -d "$dir/.partial.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
```

- `inherit_errexit` makes `-e` work inside `$(...)` too. `-E` does the same for the `ERR` trap in functions.
- The temporary folder is on the same filesystem as the target, so the `mv` later is one atomic rename.
- The password comes from a `.pgpass` file, not from the command line. Arguments are visible to every local user in `ps`.

Then the work:

```bash
timeout 45m pg_dump --format=custom --file="$tmp/db"

# A backup counts only when something has read it.
tables=$(pg_restore --list "$tmp/db" | awk '/TABLE DATA/ {n++} END {print n+0}')
(( tables >= 3 )) || { log "only $tables tables in the dump"; exit 1; }

mv -- "$tmp/db" "$final"
find "$dir" -maxdepth 1 -name 'library-*.dump' -mtime +"$keep_days" -delete
log "ok $final: $tables tables, $(stat -c %s "$final") bytes"
```

The order is the design. Old backups are deleted only after a new one was checked. Three runs, one good, one with a wrong database name, one with an empty database:

```text
2026-12-27T06:01:32Z ok /backups/library-20261227T060132Z.dump: 3 tables, 3949 bytes
2026-12-27T06:01:32Z failed at line 19: timeout 45m pg_dump --format=custom ...
2026-12-27T06:01:32Z only 0 tables in the dump
```

A complete job also copies the file to another place, and tells a monitor "I succeeded". The monitor raises the alarm when this message **doesn't come**. An alert from the script itself can't report that the script never ran. And only a real restore, tried regularly, proves a backup.

### Many files, safely

Names can contain spaces and even line breaks. Let `find` hand them over directly:

```bash
find /srv/exports -name '*.csv' -mtime +30 -delete
find /srv/exports -name '*.csv' -exec gzip -- {} +
find /srv/images -name '*.png' -print0 | xargs -0 -P4 -n1 optipng -quiet
```

`-print0` and `-0` separate names with a zero byte, which can't be part of a name. `-P4` runs four at a time. If one of them fails, `xargs` ends with 123, so your script notices.

Before any deletion, run the same line with `-print` in the place of `-delete` and read it.

### Questions to a log

An access log has a path in column 5, a status in column 7 and a time in column 8. Which errors, and where?

```bash
awk '$7 >= 500 {n[$7" "$5]++} END {for (k in n) print n[k], k}' access.log |
  sort -rn
```

```text
50 502 /v1/menu
36 504 /v1/reports
25 502 /v1/orders
16 502 /healthz
```

The average time hides slow requests, so sort and take the 50th and 99th percentile:

```bash
awk '$5 == "/v1/orders" {print $8}' access.log | sort -n |
  awk '{v[NR]=$1} END {print v[int(NR*.5)], v[int(NR*.99)]}'
# 0.026 0.138
```

For JSON logs, use `jq` and never `grep` for fields. A broken line stops `jq`, and this form skips it:

```bash
jq -R 'fromjson? | select(.status == 504) | .ms' app.jsonl | sort -n | tail -3
```

### Retry with a limit

```bash
retry() {
  local tries=$1 pause=1 n; shift
  for (( n = 1; n <= tries; n++ )); do
    "$@" && return 0
    (( n < tries )) || break
    echo "try $n failed, waiting ${pause}s: $*" >&2
    sleep "$pause"; pause=$(( pause * 2 ))
  done
  return 1
}
retry 4 curl -fsS --max-time 5 https://api.example.com/healthz
```

`curl` needs `-f`, or a `500` counts as success. It needs `--max-time`, or it can wait for ever. Retry only what is safe to do twice.

### ShellCheck, and when to leave bash

**ShellCheck** reads a script and finds many mistakes without running it. Put it in the pipeline for every repository. It finds missing quotes, `cd` without a check, and `local v=$(...)`. It says nothing about the backup in the opening: a missing `pipefail` is yours to see.

Move to Python or Go when you see one of these:

- more than about 100 lines, or functions that return data
- lists of records, arithmetic with decimals, dates
- parsing JSON or YAML and changing it
- real error handling: "if it's a timeout, retry, if it's a 404, go on"
- you want unit tests

Bash is good at starting programs and joining them. It's bad at data. Python is the usual next step. Go fits when you want one file without a runtime on many machines.

## Pitfalls and interview traps

> [!TRAP]
> **`set -euo pipefail`, so all errors are handled.** It's off in every function called from `if`, `&&` or `||`, and `local v=$(...)` hides a failure. Say so when somebody shows you the line as a guarantee.

> [!TRAP]
> **`cd "$dir"` followed by `rm -rf *`.** If `cd` fails and the script goes on, you delete the folder you were in. Write `cd -- "$dir" || exit 1`, or better, give `rm` the full path.

> [!TRAP]
> **"It works in my terminal, but not in cron."** Cron starts with a short `PATH`, no login files, another folder, and `/bin/sh`. Use full paths or set `PATH` at the top, and never expect your own `.bashrc`.

> [!TRAP]
> **A loop with `ssh` handles only the first host.** `while read -r host; do ssh "$host" ...; done < hosts` lets `ssh` read the rest of the list as its input. Use `ssh -n`, or `</dev/null`.

> [!TRAP]
> **Changing a script while it runs.** Bash reads the file piece by piece. If a deploy overwrites it in place, the old run continues in the middle of the new text. Replace it with a rename, and put the code in a `main` function that is called in the last line.

## Interview questions

### Q1. What does `set -euo pipefail` do?

`-e` ends the script when a command fails. `-u` ends it when I use a variable that isn't set. `-o pipefail` makes a pipe fail if any command in it fails, and not only the last one.

I use it in every script, but I know its limits. `-e` ignores failures in conditions. If I call a function in an `if` or before `||`, the protection is off for the complete function. `local x=$(cmd)` hides the failure of `cmd`, because `local` succeeds. And `-u` doesn't complain about a variable that is set but empty.

`pipefail` can also be too strict. `grep` without a match returns 1, and `head` can make the command before it fail with 141.

So for the steps that matter, I check the result directly and give a clear message.

### Q2. Why do you put variables in double quotes?

Because the shell processes the value after it inserts it. Without quotes it splits the value at spaces and replaces `*` with file names. So `rm $file` with the value `summer list.txt` deletes `summer` and `list.txt`.

With quotes, the value stays one argument, whatever is in it. The same holds for `"$(command)"`, and for all arguments of a script I use `"$@"`, which keeps each one separate.

An empty variable is another case. `[ $name = admin ]` with an empty `name` becomes `[ = admin ]`, which prints an error and counts as "no".

If I want several arguments in one variable, I don't leave out the quotes. I use an array and `"${opts[@]}"`. ShellCheck reports each missing quote, so in a pipeline this error doesn't reach production.

### Q3. What is the exit code of `pg_dump db | gzip > db.gz` when `pg_dump` fails?

It's 0, because by default a pipe returns the code of its last command, and `gzip` was happy. It received nothing and wrote a valid empty archive of 20 bytes.

With `set -o pipefail` the pipe returns the code of the last command that failed, so here the code of `pg_dump`. In bash I can also read all of them from the array `PIPESTATUS`, directly after the pipe.

But a correct exit code isn't enough for a backup. The dump could be from the wrong database. So I also check the result: read the table list with `pg_restore --list`, compare the size with yesterday, and restore it into a test database on a schedule.

### Q4. How do you make sure that temporary files are removed when a script fails?

I create a folder with `mktemp -d` and set a trap right after it: `trap 'rm -rf -- "$tmp"' EXIT`. The trap runs at the end of the script, after an error with `set -e`, and in bash also after Ctrl+C or `SIGTERM`.

`mktemp` gives a name that nobody can guess and makes it private. A fixed name in `/tmp` is a risk, because two runs share it, or another user prepares a link there.

There are gaps. After `SIGKILL` or a power cut, no trap runs. So the next run must not be confused by old files, and a clean-up job removes what is older than a day. And if the script uses `/bin/sh`, I test the trap, because `dash` doesn't run it after `SIGTERM`.

### Q5. What does idempotent mean for a script, and how do you get there?

A second run ends in the same state as the first, without an error and without a second effect. This matters because scripts are repeated all the time, by retries, by timers, and by a person who isn't sure if it worked.

I write the wanted state, not the step. `mkdir -p` in place of `mkdir`. Add a line only if it isn't there. Create a user only if it doesn't exist. Write a whole file and rename it into place, rather than adding to it.

The hard part is a script that stops in the middle. For that I order the steps so that the visible switch comes last, for example the link to the new release. Everything before is preparation, and a rerun does it again.

For a whole server, I'd use a tool built on this idea, such as Ansible. It also shows what it would change.

### Q6. How do you prevent a cron job from running twice at the same time?

With `flock`. The simplest form is in the job line: `flock -n /run/lock/report.lock /opt/shop/report.sh`. If the lock is taken, the second run ends at once.

The lock belongs to an open file of the process, so the kernel releases it when the process and its children have ended, in any way. That's the advantage over a file that I create and check myself. Such a file stays after a crash, and then the job is blocked until somebody notices. Checking and creating are also two steps, and two processes can pass the check together.

With a systemd timer I don't need it, because a service that is still running isn't started a second time.

If the job runs on several servers, a local lock doesn't help. Then I need a lock in a shared place, such as a Postgres advisory lock, or only one scheduler.

I also ask why it overlaps. A job that needs longer every week will soon never finish.

### Q7. What is wrong with this clean-up script?

```bash
#!/bin/bash
cd $1
for f in $(ls *.csv); do
  rm $f
done
rm -rf $1/tmp/*
echo "cleaned"
```

If the folder doesn't exist, `cd` fails, and the script goes on. Then it deletes the CSV files of the folder it was **started** in. I would call that the serious bug.

Without an argument it's worse. `cd` goes to the home folder, and the last line becomes `rm -rf /tmp/*`.

`$(ls ...)` and `$f` without quotes break names with spaces. The script always says "cleaned" and ends with 0, whatever happened.

I'd write it in three lines, and add a second `find` for the `tmp` folder:

```bash
set -euo pipefail
dir=${1:?usage: cleanup DIR}
find "$dir" -maxdepth 1 -name '*.csv' -mtime +30 -delete
```

I'd ask about the 30 days, because deleting without an age is rarely what somebody wants. ShellCheck finds the `cd` and the quotes by itself.

### Q8. A script works when you run it and fails in cron. How do you find the reason?

The environment is different, so I look at that first. Cron doesn't read my profile. `PATH` is short, the working folder is the home of the user, the shell is `/bin/sh`, and there is no terminal and no SSH agent. Exit code 127 means that a command wasn't found, which is `PATH`.

To see it, I run the script with an empty environment: `env -i HOME="$HOME" PATH=/usr/bin:/bin /bin/sh -c '/opt/shop/report.sh'`. Usually it fails the same way.

Then I need the output. Cron sends it by mail, and on most servers that goes nowhere. So I redirect it to the journal with `systemd-cat`, or I replace cron with a systemd timer. That gives me logs, the last exit code and a stop time.

Two more reasons: the job runs as another user with other rights, and cron uses the time zone of the server, which is normally UTC.

### Q9. How do you process a million files, or files with strange names?

I let `find` do the work. `rm *` fails at a million, because the argument list for one command has a maximum size. And `for f in $(ls)` breaks at spaces.

`find dir -name '*.tmp' -delete` handles any number and any name. For another command, `-exec cmd {} +` puts many names in one call, which is much faster than one process per file.

For parallel work I use `find ... -print0 | xargs -0 -P8 -n50 cmd`. The zero byte can't be part of a name. Eight processes run at a time, and `xargs` returns 123 if one of them fails.

Then I think about the disk. Eight parallel jobs on a database server can hurt the users more than the slow version, so I start with `nice` and `ionice`, or outside the busy hours. And I print the list before I let it delete anything.

### Q10. How do you review a 400-line deploy script that everybody is afraid of?

I don't rewrite it first. I find out what it does, because a script of that age contains answers to old incidents.

I run ShellCheck and sort the results by danger: deleting with variables, missing checks, secrets in arguments. I fix those in small steps, each with its own review. Then I add what makes it visible: a log line before each step, a clear message at failure, and a dry-run mode that prints the commands.

Next I ask which parts are really bash. Starting programs can stay. The part that edits JSON or decides between ten cases moves into Python with tests. The part that creates servers belongs in Terraform.

In the end I'd like a script of 50 lines that calls tools with names. And I want two more people to have run it, because the fear itself is a risk: nobody dares a rollback at night with a tool they don't understand.

> [!SENIOR]
> Say how you'd do the change without stopping deploys: the old and the new path side by side for one service, the same input, then compare the result. A rewrite with a switch-over day is the version that fails.

### Q11. A clean-up script deleted the wrong folder on 12 servers. What do you do now, and what changes afterwards?

First I stop it: disable the timer or the pipeline, so that it doesn't reach the other machines. Then I look at what is gone and who needs it. If the data exists elsewhere, I replace the servers one by one, which is often faster and cleaner than repairing them. If it was the only copy, nobody writes to that disk any more, and we go to the snapshots.

I tell the people concerned early: what is missing, since when, and when the next message comes.

Afterwards I look for the reason behind the reason. The empty variable is the small part. The larger one is that a script could delete on all servers at once.

So: `${VAR:?}` for each path that is deleted, a check that the path begins as expected, a dry run in the pipeline, and one server first with a waiting time. The script gets a user that can delete only in its own folder. Then the next mistake has a border.

> [!SENIOR]
> Don't stop at "we added ShellCheck". An interviewer wants to hear about the size of the damage: canary first, narrow rights, and backups that this script can't reach.

### Q12. When do you use bash, and when Python or Go?

Bash when the job is to start programs in order and look at their exit codes: a container's start script, a pipeline step, 30 lines of glue. It's on every server and needs no installation.

Python when there is data. As soon as I parse JSON, compare dates, call an API with pages and errors, or want tests, bash gets long and fragile. In Python a wrong step raises an exception by default, while bash goes on by default. That difference alone often decides it for me. When Python starts other programs, I add `check=True` to `subprocess.run`, or a failure is ignored there too.

Go when the tool goes to many machines or many people. One file, no runtime, a fast start. That's good for a command-line tool for the whole company, and too much for a job of ten lines.

In a team I also ask who will maintain it. The best language is one that three people can fix at night.

## Problem solving

### Problem 1: Find the five problems

This script runs at the end of a pipeline. It says "deployed" every time. Which problems do you see, and how do you fix them?

```bash
#!/bin/sh
set -e
VERSION=$(cat version.txt | tr -d '\n')
deploy() {
  tar -xzf app-$VERSION.tgz -C /srv/shop
  curl http://localhost:8080/reload
}
deploy && echo "deployed $VERSION" || echo "failed"
```

#### Solution

1. **The exit code is always 0.** After `||`, the last command is `echo`, and it succeeds. The pipeline is green after a failed deploy. This is the worst one.
2. **`set -e` is off in `deploy`,** because the function is part of an `&&` list. If `tar` fails, `curl` still runs and decides alone.
3. **`curl` without `-f`** returns 0 for a `500` answer. Without `--max-time` it can hang.
4. **A missing `version.txt`** isn't noticed. The pipe returns the code of `tr`, and `VERSION` is empty.
5. **`tar` unpacks over the running app.** For a moment, old and new files are mixed, and a failure in the middle leaves both.

```bash
#!/usr/bin/env bash
set -euo pipefail
version=$(<version.txt)
release=/srv/shop/releases/${version:?version.txt is empty}
mkdir -p "$release"
tar -xzf "app-$version.tgz" -C "$release"
ln -sfn "$release" /srv/shop/current.new
mv -T /srv/shop/current.new /srv/shop/current
curl -fsS --max-time 10 http://localhost:8080/reload
echo "deployed $version"
```

No function, no `&&`, no `||`. Each line that fails ends the script with an error, and `deployed` is printed only at the end. The deploy topic in the Python track explains the switch with the link.

### Problem 2: The top error of the last hour

You have a JSON log with one object per line: `ts`, `level`, `path`, `status`, `ms`. A few lines are broken. Print the three combinations of path and status with the most errors since 11:00 UTC. Then say how you'd do it for 200 servers.

#### Solution

```bash
jq -rR --arg since '2026-12-27T11:00:00Z' '
  fromjson?
  | select(.level == "error" and .ts >= $since)
  | [.status, .path] | @tsv' app.jsonl | sort | uniq -c | sort -rn | head -3
```

- `-R` reads each line as text, and `fromjson?` skips the lines that aren't JSON.
- Times in this format can be compared as text, because they're all UTC and have the same length.
- `sort | uniq -c | sort -rn` is the classic way to count. `uniq` only joins neighbours, so the first `sort` is needed.

Under `pipefail`, `head -3` could make `sort` fail with 141 if there are very many lines. In a terminal nobody minds. In a script, use `awk 'NR <= 3'`, which reads to the end.

For 200 servers, don't loop over SSH in an incident. It's slow, some hosts don't answer, and the logs of machines that are already gone are missing. This is the moment for a central log system, where the same question is one query. The script is still the right tool for the one server that can't send its logs.

## Recap

- The exit code of a pipe is the last command's, unless `pipefail` is on.
- `set -euo pipefail` is a seat belt. It's off in functions called from `if`, `&&` and `||`, and `local v=$(...)` hides failures.
- Quote every `"$var"` and `"$(cmd)"`. Use arrays for lists of options.
- `${VAR:?message}` before you delete anything with that variable.
- `mktemp`, `trap ... EXIT`, and a rename as the last step.
- `flock` against two runs at once. The kernel releases it, even after a kill.
- `find -print0 | xargs -0` for any file name, `-print` before `-delete`.
- `curl -f --max-time`, always.
- Check results, not only exit codes, and alert when the success message is missing.
- ShellCheck in every pipeline. When data and logic grow, change to Python or Go.
