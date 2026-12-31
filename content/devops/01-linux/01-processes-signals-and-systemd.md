---
title: "Processes, Signals and systemd"
summary: "How a program starts, stops and dies on Linux: parents and children, zombies, signals, exit codes, and how systemd decides that your service has failed."
level: core
tags: [linux, processes, signals, systemd, journald]
checked: 2026-12-27
---

## Overview

A delivery service gets a new release every day. Each time, it stops cleanly, finishes its open work, starts again, and answers its health check. Each time, the on-call phone rings.

```text
systemd[1]: Stopping dispatch.service - Delivery dispatch API...
run[354]: SIGTERM received, 3 deliveries in flight
run[354]: drained, bye
systemd[1]: dispatch.service: Main process exited, code=exited, status=143/n/a
systemd[1]: dispatch.service: Failed with result 'exit-code'.
systemd[1]: dispatch.service: Triggering OnFailure= dependencies.
```

The program did everything right. It ended with exit code 143, and systemd counts every code except 0 as a failure. One line in the unit file fixes it: `SuccessExitStatus=143`. But you only find that line if you know what 143 says, who sent the signal, and who judges the result.

That is what this page is about. A **process** is a running program with its own memory. A **signal** is a small message that asks it to stop, reload or die. An **exit code** is the number it leaves behind. **systemd** is the program that starts your services, watches them, and restarts them by your rules.

Interviewers like this topic because containers and Kubernetes stand on it. They ask what a zombie is, why `kill -9` is a bad first step, what 137 means, and what happens between "stop" and "stopped".

## How it works under the hood

### Fork, exec, wait

Linux starts programs in two steps. **fork** makes a copy of the running process: same code, same memory, new number. **exec** then replaces the program inside that copy with another one. The number, the open files and the environment stay.

You can watch a shell do it. This is `strace`, which prints the calls a program makes to the kernel, for `bash -c 'ls /srv; :'`:

```text
25686 execve("/usr/bin/bash", ["bash", "-c", "ls /srv; :"], ...) = 0
25686 clone(child_stack=NULL, flags=...|SIGCHLD, ...) = 25687
25686 wait4(-1,  <unfinished ...>
25687 execve("/usr/bin/ls", ["ls", "/srv"], ...) = 0
25687 exit_group(0)
25686 <... wait4 resumed>[{WIFEXITED(s) && WEXITSTATUS(s) == 0}], ...) = 25687
```

`clone` is the call behind fork. The third step is **wait**: the parent asks how the child ended. That answer is the exit code you see in `$?`.

Fork doesn't really copy the memory. Parent and child share the pages until one of them writes, and only then is that page copied. This is called **copy-on-write**. It's why Redis can fork to save a snapshot of 10 GB in a moment, and also why its memory grows while many keys change during the save.

A **thread** is made with the same kind of call (`clone`, or its newer form `clone3`), with flags that say "share". So threads of a process share memory and open files, and the kernel schedules each one separately. `ps -L -p PID` lists them.

### Zombies and orphans

A child that has ended isn't gone at once. The kernel keeps its number and exit code until the parent calls wait. In that time it is a **zombie**, state `Z`:

```text
    PID    PPID STAT COMMAND
      7       1 S    perl -e my $p=fork; ... sleep 20
      9       7 Z     \_ [sleep] <defunct>
```

A zombie uses no CPU and almost no memory. It holds one line in the process table. You can't kill it, because it's already dead: `kill -9 9` reports success here and changes nothing. The bug is in the parent, which never asks.

A few zombies are harmless. Thousands are not, because the number of processes is limited. In a container limited to 50 processes, a Python script that started `true` again and again without waiting stopped at number 50:

```text
50 [Errno 11] Resource temporarily unavailable
```

The program was not busy at all. It had no process numbers left.

An **orphan** is the opposite: the child lives and the parent has died. The kernel gives the orphan a new parent, normally process number 1. That one must wait for all the children it inherits. systemd does. A shell script or your API as process 1 in a container often doesn't.

### Signals

| Signal | Usual meaning | Can the program catch it? |
| --- | --- | --- |
| `SIGTERM` (15) | Please stop. The default of `kill` | Yes |
| `SIGINT` (2) | Ctrl+C | Yes |
| `SIGHUP` (1) | Terminal closed. Many servers use it as "reload" | Yes |
| `SIGKILL` (9) | The kernel removes the process now | No |
| `SIGCHLD` (17) | A child has ended | Yes |

For each signal a process has a **handler** (its own function), ignores it, or gets the default action. For `SIGTERM` the default is to die.

A handler for `SIGTERM` is your chance for a **graceful stop**: take no new work, finish what is open, close connections, exit. `SIGKILL` gives no chance. No code runs, buffers aren't written, lock files and temporary folders stay behind.

Two exceptions surprise people:

- **State `D`.** A process that waits inside the kernel, usually for a disk or a network filesystem, may not react even to `SIGKILL` until that wait ends.
- **Process 1 in its own namespace.** The kernel drops signals for which it has no handler. A container that runs plain `sleep 600` ignores `kill -TERM 1`, and `docker stop` needs its full 10 seconds and then uses `SIGKILL`.

> [!NOTE]
> **Coming from mobile or backend:** iOS and Android give your app a few seconds in the background and may then kill it without a word. `SIGTERM` followed by `SIGKILL` is the same deal. The difference is that on a server you choose the number of seconds.

### Exit codes

The exit code is one byte. 0 is success, everything else is failure, and a few values have a fixed meaning by habit of the shell:

| Code | Meaning | First thing to check |
| --- | --- | --- |
| 1, 2 | The program reported an error | Its own log |
| 126 | Found, but can't be executed | `chmod +x`, wrong first line |
| 127 | Command not found | `PATH`, spelling, missing package |
| 130 | 128 + 2: ended by Ctrl+C | Who pressed it |
| 137 | 128 + 9: `SIGKILL` | Out of memory, or a stop timeout |
| 143 | 128 + 15: `SIGTERM` | A normal stop, most of the time |

The formula **128 + signal number** is what a shell shows. The kernel itself keeps two separate facts: "exited with a code" or "killed by a signal". systemd sees that difference and prints it: `code=exited, status=143` in one case, `code=killed, status=9/KILL` in the other.

Now the opening is clear. A Node process without a handler is killed **by** `SIGTERM`, and systemd counts that as a clean stop. A Java program catches the signal, runs its shutdown hooks, and exits **with** the number 143. For systemd, that is just some number that isn't 0.

### What systemd does with a service

systemd is process 1 on almost every Linux server. You describe a service in a **unit file**, and systemd runs this small machine:

```mermaid
stateDiagram-v2
  [*] --> active: start
  active --> deactivating: stop sends SIGTERM
  deactivating --> inactive: clean exit
  deactivating --> failed: timeout, then SIGKILL
  active --> failed: crash
  failed --> active: Restart, after RestartSec
```

Each service lives in its own **cgroup**, a group of processes the kernel accounts and limits together. So systemd knows all the children, also those that tried to hide by forking twice. A stop reaches every one of them.

The defaults matter, because most units never change them:

| Setting | Default | Effect |
| --- | --- | --- |
| `Restart=` | `no` | A crashed service stays down |
| `RestartSec=` | 100 ms | Restarts come very quickly |
| Start limit | 5 starts in 10 s | Then systemd gives up |
| `TimeoutStopSec=` | 90 s | Then `SIGKILL` |

`Restart=on-failure` restarts after a bad exit code, a crash or a kill. `always` also restarts after a clean exit. Neither restarts a service that you stopped with `systemctl stop`.

### The journal

Everything a service prints to standard output or error goes to **journald**, with the unit name, the process number and the time attached. That's why a service shouldn't write its own log files.

Two limits are worth knowing. The journal survives a reboot only if it's kept on disk. systemd 259 and newer do that by default. Older versions do it only if the folder `/var/log/journal` exists or `Storage=persistent` is set. `journalctl --list-boots` shows how far back yours goes. And journald drops messages when one service sends more than 10,000 in 30 seconds, by default. You then see a line `Suppressed ... messages`, usually exactly in the minutes you care about.

## In practice

### A unit file with reasons

`/etc/systemd/system/dispatch.service`:

```ini
[Unit]
Description=Delivery dispatch API
Wants=network-online.target
After=network-online.target
# Never give up: a database that is away for 10 minutes must not end us
StartLimitIntervalSec=0

[Service]
Type=exec
User=dispatch
EnvironmentFile=/etc/dispatch/env
ExecStart=/opt/dispatch/bin/server
Restart=always
RestartSec=1
RestartSteps=4
RestartMaxDelaySec=16
TimeoutStopSec=40
SuccessExitStatus=143
MemoryMax=700M

[Install]
WantedBy=multi-user.target
```

`RestartSteps` and `RestartMaxDelaySec` (systemd 254 or newer) make the pause grow. In a test with a program that always failed, the starts came at second 44, 45, 47, 51 and 59: pauses of 1, 2, 4 and 8 seconds. Ten servers that lost one database don't all hammer it ten times a second.

`Type=exec` is a small thing with a large effect. With the default `Type=simple`, `systemctl start` says yes before it knows that the program exists:

```text
Type=simple, wrong path in ExecStart:  systemctl start  -> exit 0
Type=exec,   wrong path in ExecStart:  systemctl start  -> exit 1
```

A deploy script with `simple` reports success for a service that never ran. If your program can say "I'm ready", `Type=notify` is better still: systemd waits for that message.

### Read a failure in four commands

```bash
systemctl status dispatch            # state, last exit, last lines
journalctl -u dispatch -n 100 --no-pager
journalctl -u dispatch -b -1         # the boot before this one
systemctl show dispatch -p Result -p ExecMainStatus -p NRestarts
```

If systemd has already restarted the service, the last command says `Result=success` again, because it describes the new run. Then only the journal knows how the old one ended:

```bash
journalctl -u dispatch | grep -E 'Main process exited|Failed with result'
```

The status number tells you who failed. Numbers from 200 to about 245, with a name in capitals, come from systemd itself, **before** your program ran:

```text
e200.service: Main process exited, code=exited, status=200/CHDIR
e203.service: Main process exited, code=exited, status=203/EXEC
e217.service: Main process exited, code=exited, status=217/USER
```

`CHDIR` is a missing working directory, `EXEC` a wrong path or a file without the execute right, `USER` a user that doesn't exist. Nothing in your application's log can explain these. 255 is different: systemd prints `255/EXCEPTION`, but usually your own program ended with `exit(-1)`.

### Who killed my process?

The victim of a `SIGKILL` can't log it. But for other signals you can attach and wait:

```bash
sudo strace -f -e trace=signal -p "$PID"
```

```text
--- SIGTERM {si_signo=SIGTERM, si_code=SI_USER, si_pid=24756, si_uid=0} ---
+++ killed by SIGTERM +++
```

`si_pid` is the sender and `si_uid` its user. Then `ps -o args -p 24756` names the deploy script, the cron job or the colleague. For kills by the kernel, look in its own log: `journalctl -k | grep -i 'killed process'`.

### A job every night

Timers replace cron where you want logs, limits and a visible last result:

```ini
# report.timer, starts report.service
[Timer]
OnCalendar=*-*-* 02:30:00
RandomizedDelaySec=10m
Persistent=true

[Install]
WantedBy=timers.target
```

`Persistent=true` runs a missed job after the machine comes back. The random delay stops fifty servers from starting at the same second. `systemd-analyze calendar 'Mon..Fri 02:30'` prints when a rule fires next, before you trust it.

## Pitfalls and interview traps

> [!TRAP]
> **`kill -9` as the first step.** It skips every clean-up: open orders, buffers, lock files. Send `SIGTERM`, wait as long as the program needs, and only then `SIGKILL`. And before you kill a stuck process, take a stack dump. Afterwards the evidence is gone.

> [!TRAP]
> **Trying to kill a zombie.** It's dead already. Fix or restart its parent. When the parent ends, process 1 inherits the zombie and clears it.

> [!TRAP]
> **A shell script between systemd or Docker and the app.** In a container, only process 1 gets the signal. With a plain start script that's the shell, and the app never hears `SIGTERM`. systemd signals both, but it judges the exit code of the shell. Write `exec /opt/app/server` as the last line, and the app takes the place of the shell.

> [!TRAP]
> **`systemctl start` returned 0, so it runs.** With `Type=simple` that only means that systemd forked. Check the health address, or use `Type=exec` or `notify`.

> [!TRAP]
> **137 always means out of memory.** It means `SIGKILL`, and any sender can do that. A stop that took longer than its timeout ends with 137 too. Look for the kernel's message before you raise the memory.

> [!TRAP]
> **The service stays down after five quick crashes.** That's the start limit. The last log line says `Start request repeated too quickly`, but the reason is in the first crash, further up.

## Interview questions

### Q1. What is the difference between a process and a thread?

A process is a running program with its own memory, its own open files and its own number. Normally no other process can read its memory. A thread is a line of execution inside a process. All threads of one process share memory and files.

On Linux both are created by the same family of kernel calls, `clone`. For a thread, the flags say "share", and the kernel schedules threads and processes in the same way.

In practice this decides how things fail. If one thread corrupts memory or crashes hard, the whole process is gone. If one worker process crashes, the others continue. That's why Nginx runs several workers, and why browsers put websites in separate processes.

Threads are cheaper to start and to talk to each other, but they need locks. Processes are safer and cost more memory.

### Q2. What happens when you type `ls` in a shell and press Enter?

The shell reads the line, splits it into words, and looks for `ls`: first as an alias, function or built-in, then in each folder of `PATH`.

It then forks. The child is a copy of the shell with the same environment and the same open files. If there is a `>`, the child opens the file and puts it in the place of standard output. Then the child calls exec, and the program `ls` replaces the shell's code.

The parent shell waits. `ls` reads the directory, writes to file descriptor 1, and exits. The kernel stores the exit code, wakes the parent, and the shell puts the code in `$?` and prints the next prompt.

The nice consequence is that `ls` knows nothing about redirection. The shell prepared it between fork and exec.

### Q3. What is a zombie process, and what do you do about it?

A zombie is a process that has ended but whose parent hasn't asked for its exit code. The kernel keeps the entry so that the answer isn't lost. It uses no CPU and almost no memory, only a process number.

I can't kill it, because it's already dead. I look at the parent with `ps -o pid,ppid,stat,args`. The parent has a bug: it starts children and never waits for them.

One or two zombies don't matter. A growing number does, because at the limit no new process can start, and the error is "Resource temporarily unavailable" on a machine that looks idle.

The quick fix is to restart the parent. Then process 1 inherits the zombies and clears them. In containers I use a small init, such as `docker run --init`, because the app as process 1 usually doesn't clear children it didn't start.

### Q4. What is the difference between SIGTERM and SIGKILL?

`SIGTERM` is a request. The program can catch it, stop taking work, finish open requests, close its connections and exit. If it has no handler, it dies at once.

`SIGKILL` isn't delivered to the program at all. The kernel removes the process. No handler, no clean-up, no last log line.

So every good supervisor does both in order: `SIGTERM`, a waiting time, then `SIGKILL`. systemd waits 90 seconds by default, Docker 10, Kubernetes 30. My job is to make the program finish inside that time, and to set the time longer than my slowest normal request.

One detail: a process in state `D`, waiting inside the kernel for a disk, may not even react to `SIGKILL` until the disk answers.

### Q5. A container exits with code 137. What do you think of?

137 is 128 plus 9, so the process got `SIGKILL`. The question is who sent it.

The most common sender is the kernel, because the container went over its memory limit. Docker then shows `OOMKilled: true`, and the kernel log has a line `Memory cgroup out of memory: Killed process`.

The second is a stop that took too long. The runtime sent `SIGTERM`, the app didn't react, and after the waiting time came `SIGKILL`. If I see 137 at every deploy and never in between, that's my first guess. Often the app never got the signal, because a shell was process 1.

The third is a person or a script with `kill -9`.

So I check the kernel log and the time first. Raising the memory limit fixes only the first case. For the second I fix the signal handling.

### Q6. How does systemd decide that a service has failed, and what does it do then?

It watches the main process. A clean end is exit code 0, or death by one of a few signals like `SIGTERM`. Everything else is a failure: another exit code, a crash, a kill, a timeout at start or stop.

Then `Restart=` decides. `on-failure` restarts it, `always` also after a clean end, and the default is `no`. It waits `RestartSec`, 100 milliseconds by default.

There's a brake: after five starts in ten seconds it gives up, and the unit stays `failed`. For a service that waits for a database, I switch that off with `StartLimitIntervalSec=0` and let the delay grow, so it comes back alone.

If the program ends with 143 after a clean stop, as Java does, I add `SuccessExitStatus=143`. Otherwise each deploy looks like a failure and people learn to ignore the alert.

### Q7. What is wrong with this unit file?

```ini
[Service]
ExecStart=/bin/sh -c "cd /opt/shop; ./start.sh > /var/log/shop.log 2>&1 &"
Restart=always
TimeoutStopSec=600
```

The main error is the `&`. The shell puts the app in the background and exits with 0. For systemd the service has ended, so it stops what is left in the group and starts again, in a circle, until the start limit.

The rest:

- No `User=`, so everything runs as root.
- The output goes to a file. `systemctl status` shows nothing, and nobody rotates that file.
- `cd` in a shell hides a missing folder. `WorkingDirectory=` would fail clearly.
- `TimeoutStopSec=600` means that a stuck stop blocks a deploy for ten minutes.
- There's no `[Install]` part, so it can't be enabled for the next boot.

I'd write the real program in `ExecStart` with its full path, no shell, `Type=exec`, a user, and let the journal take the output.

### Q8. What is special about process 1?

It's the first process the kernel starts, and it lives as long as the system. Everything else descends from it.

It has two duties. It adopts orphans, so it must wait for children it never started, or zombies pile up. And it brings the services up and stops them in order.

It also has a protection. The kernel doesn't deliver a signal to process 1 if it has no handler for it. Inside its own container, not even `kill -9 1` works.

That matters in containers, where my app is process 1. Without a handler for `SIGTERM`, a stop does nothing until the timeout, and then the kill comes. So I install a handler, or put a small init in front of the app that passes signals on and clears zombies.

### Q9. You start a job over SSH, the connection drops, and the job is gone. Why, and what do you do instead?

When the terminal closes, the kernel and the shell send `SIGHUP` to the processes of that session. The default action is to die.

`nohup` makes the program ignore `SIGHUP`. `tmux` keeps the terminal itself alive on the server, so I can come back and look. Both are fine for a one-time job that I watch.

For anything that matters I'd use `sudo systemd-run --unit=reindex /opt/shop/reindex`. The job then runs outside of my session, in its own cgroup, with its output in the journal, and I can give it a memory limit. If it should run again tomorrow, it becomes a service with a timer.

A process in `tmux` for six months is a warning sign. After the next reboot it's gone, and nobody remembers how it was started.

### Q10. How do you give a service a graceful stop that really works under load?

I follow the request through the stop. First, new traffic must stop coming: the load balancer has to take this instance out. That takes some seconds, so after `SIGTERM` the app keeps accepting for a short time and only its readiness check says no.

Then the app closes the listening port, finishes open requests, returns unfinished jobs to the queue, and closes the database connections. Everything has a limit inside the app that is shorter than the supervisor's limit.

The numbers must fit: the slowest normal request, plus the waiting time for the load balancer, plus a reserve, must be less than `TimeoutStopSec` or the Kubernetes grace period.

And I test it. I run a constant load, restart the service, and count failed requests. I also check that the exit is not 137.

> [!SENIOR]
> Add that a graceful stop is comfort, not safety. A machine can lose power at any time. So jobs must be safe to run twice, and data must be correct after a `SIGKILL`. If the design needs the clean stop to be correct, the design is wrong.

### Q11. At 3 am a service restarts every two minutes, and its log only shows normal starts. How do you go on?

A log that just stops means that the process was ended from outside. `systemctl show -p NRestarts` tells me whether systemd restarts it. How the last run ended is in the journal, in the line `Failed with result`: `signal`, `oom-kill`, `timeout` or `watchdog`. The current status doesn't help, because it describes the new, healthy run.

If it's `SIGKILL`, I read the kernel log for an out-of-memory kill. If memory is fine, I look at who acts every two minutes: `systemctl list-timers`, crontabs, a deploy agent, a health check that restarts what it thinks is dead. A `SIGTERM` from outside looks harmless: the journal only says `Deactivated successfully`. Then `strace` on the process shows me the sender's process number.

At the same time I protect the users. Is there a second instance? Can I roll back the last change? Can I stop the restarter?

What I don't do is raise limits and go back to bed. I note the times, keep the journal of this window, and write down what I changed, because the morning shift starts with exactly that.

### Q12. Your team has 40 services, and each has its own hand-written unit file. What would you change?

I'd first look at how they differ, because the differences are the risk. Usually a third has no memory limit, some run as root, and stop times are defaults nobody chose.

Then I'd define one template with safe values: `Type=exec`, own user, `Restart=always` with a growing delay, a stop time, a memory limit, and the usual protection like `NoNewPrivileges` and `ProtectSystem=strict`. A tool such as Ansible renders it from a few values per service. Teams may change a value, but in the repository, with a reason.

A check in the pipeline runs `systemd-analyze verify`. It finds misspelled keys, which systemd otherwise only ignores with a warning. For those it still ends with exit code 0, so the check must fail on any output.

I'd move services over in small groups, starting with the least important. A new memory limit on a service that always used more is an outage, so I measure for a week first. I'd also ask whether 40 services by hand is still the right platform.

> [!SENIOR]
> Name the cost of the change itself. A standard is worth it if it removes a class of incident. Say which one, and how you'd see in three months that it happened less.

## Problem solving

### Problem 1: The stop that takes 90 seconds

Each deploy of a worker waits exactly 90 seconds at "stop". The journal says `State 'stop-sigterm' timed out. Killing.` The start script is this. What happens, and how do you fix it?

```bash
#!/bin/bash
trap 'echo "stopping"; cleanup_tmp; exit 0' TERM
/opt/worker/bin/run --queue parcels
```

#### Solution

90 seconds is the default `TimeoutStopSec`, so something ignores `SIGTERM`. There are two processes: the script and `run`. systemd sends `SIGTERM` to both, because they are in one cgroup.

The script has a trap, but bash runs a trap only after the current foreground command has ended. So it waits for `run`. If `run` ignores the signal or drains a long job, the script waits too, and both are killed at second 90.

First find out which one hangs: `systemctl status` lists the processes that are still in the group. Then:

1. Remove the shell from the chain. Put the clean-up in `ExecStopPost=`, which runs after every end, also after a kill. Then `ExecStart=/opt/worker/bin/run --queue parcels`.
2. Teach `run` to handle `SIGTERM`: take no new job, finish or return the current one.
3. If one job may take three minutes, set `TimeoutStopSec=200`. A long value with a reason is fine. An accidental one is not.

If the script must stay, start the program in the background and use `wait`. A trap interrupts `wait` at once, and the handler can then pass the signal on with `kill "$pid"`.

### Problem 2: Read the evidence

You find these lines, each from a different service. Say in one sentence what happened and what you'd do next.

```text
A: Main process exited, code=exited, status=203/EXEC
B: Main process exited, code=killed, status=9/KILL
C: Main process exited, code=exited, status=127/n/a
D: Start request repeated too quickly.
```

#### Solution

**A.** systemd could not execute the program: wrong path, no execute right, or a first line that names a missing interpreter. Run `ls -l` on the path from `systemctl cat`.

**B.** Somebody sent `SIGKILL`. Check `journalctl -k` for an out-of-memory kill at the same second. If there's a `stop-sigterm timed out` line just before, it was systemd itself.

**C.** 127 is "command not found" from a shell. So the unit starts a shell or a script, and a command inside is missing. systemd gives a service a short `PATH`, without your personal folders. Use full paths.

**D.** Five starts within ten seconds failed. This line is only the end. Go up to the first failure, fix it, then `systemctl reset-failed` and start.

## Recap

- Programs start with fork and exec. The parent must wait for the exit code, or the child stays as a zombie.
- A zombie can't be killed. Fix or restart its parent. An orphan is adopted by process 1.
- `SIGTERM` asks, `SIGKILL` doesn't. Always in that order, with enough time between.
- 128 + signal number: 137 is `SIGKILL`, 143 is `SIGTERM`. 137 is not always memory.
- systemd counts every exit code except 0 as a failure. Use `SuccessExitStatus=143` for programs that report it after a clean stop.
- Defaults to know: no restart, 100 ms pause, five starts in ten seconds, 90 seconds to stop.
- Status 200 to 245 with a name such as `EXEC` means that your program never ran.
- After a restart, `systemctl status` describes the new run. The journal has the end of the old one.
- `Type=simple` reports success too early. Prefer `exec` or `notify`.
- As process 1 in a container, handle `SIGTERM` yourself or use a small init.
