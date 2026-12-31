---
title: "CPU, Memory and Load"
summary: "Read a slow Linux machine correctly: what load average really counts, why little free memory is normal, how limits throttle or kill you, and a ten-command check that finds the bottleneck."
level: core
tags: [linux, performance, cpu, memory, cgroups, oom]
checked: 2026-12-27
---

## Overview

A report server with 4 CPUs is slow, and the monitor shows a load of 31. The order for a machine with 8 CPUs is already written. Then somebody logs in and looks.

```text
$ uptime
 05:56:48 up 22 min,  load average: 31.32, 17.78, 7.94
$ mpstat 5 1
...
             CPU    %usr   %sys %iowait  %steal   %idle
Average:     all    8.40   4.23    0.00    0.00   86.81
$ ps -eo pid,stat,wchan:22,args | awk '$2 ~ /^D/' | head -2
 3235 D    percpu_rwsem_wait      bash -c echo report >> fr/1
 3236 D    percpu_rwsem_wait      bash -c echo report >> fr/2
```

The CPUs had nothing to do. A backup tool had frozen a filesystem to take a snapshot, and died before it could unfreeze it. About 30 processes were waiting to write. On Linux, processes that wait like this count as load, so more CPUs wouldn't help.

This page teaches you to read a machine before you change it. There are four resources: CPU, memory, disk and network. For each you ask how busy it is, whether work waits for it, and whether there are errors.

Interviewers give you exactly this: "a server is slow, you have a shell, go". They listen for an order in your steps, and for the classic mistakes: load as CPU use, "free" memory as the memory you have left, and a container that is slow although its CPU graph looks calm.

## How it works under the hood

### What load average counts

The load average is the average number of tasks that are **running, waiting for a CPU, or in uninterruptible sleep**. That last state is `D`: the task waits inside the kernel, usually for a disk or a network filesystem.

The three numbers are averages over about 1, 5 and 15 minutes. They fade slowly, so after a sudden change the first number needs a few minutes to tell the truth. Read them as a direction: `31, 18, 8` is getting worse, `8, 18, 31` is recovering.

Compare the number with the count of CPUs (`nproc`):

- Load 4 on 4 CPUs, all in state `R`: fully used, nobody waits long.
- Load 12 on 4 CPUs, all in state `R`: on average 8 tasks wait for their turn.
- Load 31 on 4 idle CPUs: look for state `D`.

So load says that something is waiting. It doesn't say for what.

### Where CPU time goes

`top` and `mpstat` split the time of each CPU:

| State | Meaning | High value points to |
| --- | --- | --- |
| `us` | Your programs | Real work, or a busy loop |
| `sy` | The kernel, for your programs | Many small reads, forks, network |
| `wa` | Idle, while a disk request is open | Slow disk, but see below |
| `si` | Network packet handling (in `vmstat`, `si` means swap in) | Very many small packets |
| `st` | Steal: the VM wanted to run, the host said no | Noisy neighbour, often also a used-up CPU allowance |
| `id` | Idle | Nothing, or everybody waits |

**iowait** is a weak signal. It's a kind of idle time. If another program keeps the CPU busy, the same slow disk shows a `wa` of 0. And in the opening it was 0 too, because the kernel counts only some of the waits in state `D` there.

**Steal** exists only in virtual machines. If it stays above a few percent, no change inside your machine will fix it. On AWS, small burstable types such as t3 earn credits, and in standard mode they fall back to a low baseline when the credits are gone: 20% per vCPU for a `t3.medium`. T3 starts in unlimited mode by default, which costs money instead of speed.

Averages hide a single busy CPU. This machine looks half idle, and one program is at its limit:

```text
$ mpstat -P ALL 4 1 | grep Average
Average:  CPU    %usr   %sys   %soft   %idle
Average:  all   51.95   2.98    1.43   43.65
Average:    0   27.83   4.19    2.22   65.76
Average:    1   32.76   3.94    2.96   60.34
Average:    2  100.00   0.00    0.00    0.00
Average:    3   47.88   3.74    0.50   47.88
```

CPU 2 runs one thread that can't be split. More CPUs don't make it faster. A faster CPU or better code does.

### Memory: free is not what you have left

Linux uses spare memory to keep file content, the **page cache**. The second read of a 1.5 GB file took 0.19 seconds in a test, the first 0.61. This memory looks used, but the kernel can give most of it back at once.

```text
$ free -h
               total        used        free      shared  buff/cache   available
Mem:            15Gi       3.1Gi       478Mi        82Mi        12Gi        12Gi
```

Only 478 MB are free, and the machine is perfectly healthy. The column to read is **available**: an estimate of what new programs can get without swapping.

There are two kinds of memory, and they behave differently under pressure:

- **File-backed**: page cache and program code. It can be dropped and read again.
- **Anonymous**: the heap and stack of your programs. It has no copy on disk. It can only go to **swap**, or stay.

Per process, `VSZ` is the address space it has reserved, and `RSS` is what is really in memory. A process that asked for 8 GB and never touched it shows a `VSZ` of 8.4 GB and an `RSS` of 12 MB. Linux gives out promises first and real memory at first use. This is called **overcommit**.

Because of it, asking for memory almost never fails. The bill comes later, when somebody touches a page and there's nothing left.

### Swap, and the OOM killer

**Swap** is disk space for anonymous memory. A little of it is useful: pages that nobody has touched for days move out. Active swapping is terrible, because each access waits for a disk. In `vmstat`, the columns `si` and `so` show it. If they stay above 0, the machine is short of memory.

When nothing can be freed, the kernel calls the **OOM killer** (out of memory). It gives each process a score, mostly by its memory use, and kills the highest with `SIGKILL`. The victim is often the biggest program, not the guilty one: the database dies because a small script leaked.

`OOMScoreAdjust=` in a systemd unit shifts the score from -1000 (never) to 1000 (first).

### cgroups: limits for a group of processes

A **cgroup** counts and limits the resources of a group. Containers and systemd services are cgroups. Current systems use version 2, where each group is a folder with small files:

| File | Meaning |
| --- | --- |
| `memory.max` | Hard limit. Above it: OOM kill **inside** the group |
| `memory.high` | Soft limit: slow the group down, no kill. Set it below `max` to get a warning |
| `cpu.max` | Quota and period, such as `50000 100000` for half a CPU |
| `cpu.weight` | Share when CPUs are short. 100 is normal |
| `memory.events`, `cpu.stat` | Counters: how often you were killed or throttled |

The two hard limits fail in very different ways. Too much memory: you're dead. Too much CPU: you're **throttled**, which means that all threads of the group stop until the next period begins, 100 ms by default.

Throttling is hard to see. A task that needs 30 ms of CPU ran again and again in a container with half a CPU. That's 50 ms of quota in each 100 ms. In a test the task took 61 ms on average and up to 97 ms, and 18 of 25 periods were throttled. Yet the CPU graph of such a container says 50%, which looks calm.

```mermaid
flowchart TD
  A["Period of 100 ms starts"] --> B["4 threads run at once"]
  B --> C["Limit 1 CPU: 100 ms quota used after 25 ms"]
  C --> D["All threads stand still for 75 ms"]
  D --> A
```

> [!NOTE]
> The page cache a container creates counts against its memory limit too. A container with a limit of 128 MB that wrote a 600 MB file showed 127 MB in use and lived on, because the kernel drops cache first. So "95% of the limit" isn't an alarm by itself. Look at the anonymous part, `anon` in `memory.stat`.

### PSI: how much time is lost

Pressure Stall Information answers the question directly: for what share of time did tasks wait for a resource?

```text
$ cat /proc/pressure/cpu /proc/pressure/io
some avg10=16.11 avg60=28.70 avg300=24.01 total=181661022
full avg10=0.00 avg60=0.00 avg300=0.00 total=0
some avg10=0.67 avg60=0.97 avg300=1.08 total=13963640
full avg10=0.31 avg60=0.43 avg300=0.47 total=8403118
```

`some` means that at least one task was waiting, `full` that every task that had something to do was waiting, so nothing useful happened. The first line says: in the last 10 seconds, somebody waited for a CPU 16% of the time. Each cgroup has the same files, for example `memory.pressure`.

It's a better alert than a use percentage. 95% CPU with no pressure is good value for your money. 60% with high pressure means that users wait.

> [!NOTE]
> **Coming from mobile or backend:** on a phone, you count dropped frames, not CPU percent, because dropped frames are what the user feels. PSI is the same idea for a server.

## In practice

### Ten commands for a slow machine

This order goes from cheap and broad to specific. It takes about two minutes and changes nothing.

| Command | You look for |
| --- | --- |
| `uptime` | Load, its direction, a recent reboot |
| `sudo dmesg -T \| tail` | OOM kills, disk errors |
| `top`, then `1` | One hot process, one hot CPU, steal |
| `vmstat 1 5` | `r` above the CPU count, `si`/`so` above 0 |
| `free -m` | `available`, not `free` |
| `ps -eo pid,stat,wchan:20,args` | State `D`: who waits, and where |
| `iostat -xz 1 3` | `r_await`, `w_await` in ms, queue length |
| `cat /proc/pressure/*` | Which resource costs time |
| `ss -s` | Thousands of connections in one state |
| `journalctl -p err -S -1h` | What the services say |

Ignore the first line of `vmstat` and the first block of `iostat`. They're averages since boot.

In `iostat`, look at `r_await` and `w_await`, the time of one request. Under 1 to 2 ms is good for an SSD, 20 ms is slow. The column `%util` misleads on SSDs and cloud disks: they serve many requests in parallel, so 100% only means "never idle".

### The USE method

For each resource, check **U**tilisation, **S**aturation and **E**rrors. Brendan Gregg described this method, and it's worth using by name, because it stops you from jumping to a favourite.

| Resource | Busy? | Waiting? |
| --- | --- | --- |
| CPU | `mpstat -P ALL 1` | `r` in `vmstat`, CPU pressure |
| Memory | `available` in `free` | `si`/`so`, memory pressure |
| Disk | `iostat -xz 1` | `aqu-sz`, `await`, I/O pressure |
| Network | `sar -n DEV 1` | Drops in `ip -s link`, retransmits in `nstat` |

For errors, read `dmesg` for the hardware, and the counters of drops for the network. If all four are quiet, stop looking at the machine. The time is lost in a lock, in a pool, or in another service.

### Prove an OOM kill

```text
$ sudo dmesg -T | grep -E 'oom-kill|Killed process'
oom-kill:constraint=CONSTRAINT_MEMCG,...,task=python,pid=20132,uid=0
Memory cgroup out of memory: Killed process 20132 (python) total-vm:141000kB,
  anon-rss:130404kB, file-rss:5040kB, shmem-rss:0kB, UID:0 ... oom_score_adj:0
```

`CONSTRAINT_MEMCG` and "Memory cgroup" mean that a **limit** was reached. The machine may have had plenty. If you see `CONSTRAINT_NONE` and only "Out of memory", the whole machine had run out.

`anon-rss` is what the process really held: 130,404 kB are 127 MiB, and the limit was 128 MiB.

systemd logs it as well: `Failed with result 'oom-kill'` in `journalctl -u shop`. After an automatic restart, `systemctl status` shows only the new run. While the service or container runs, its cgroup v2 folder has the counters:

```bash
cg=/sys/fs/cgroup/system.slice/shop.service
grep oom_kill $cg/memory.events
grep -E 'nr_periods|nr_throttled' $cg/cpu.stat
cat $cg/cpu.pressure
```

A restart makes a new group, and the counters begin at 0 again. So send them to your monitoring.

### Tell the program about its limit

A runtime that doesn't know its limit makes bad choices. In a container with a limit of 1 CPU on a machine with 4, Python still sees 4:

```text
$ docker run --rm --cpus 1 python:3.14-slim \
    python -c "import os; print(os.process_cpu_count())"
4
```

If you start one worker per CPU, you get four for one CPU, and each burst ends in throttling. Set the number of workers yourself. The JVM reads the limits of its container, and Go does so for the CPU since 1.25.

For memory, a garbage-collected runtime needs a heap limit well below the container's limit, because threads, buffers and native libraries need memory too. 70 to 75% is a common start.

## Pitfalls and interview traps

> [!TRAP]
> **"Load 8 on 8 CPUs means 100% CPU."** Only if all of them are in state `R`. The same number can come from eight processes that wait for a dead network disk, with idle CPUs.

> [!TRAP]
> **"Only 400 MB free, we need more memory."** The page cache fills the rest on purpose. Look at `available`, at swapping, and at memory pressure.

> [!TRAP]
> **"CPU is at 40%, so it's not the CPU."** One thread at 100% on a machine with 8 CPUs shows as 12.5%. And a throttled container shows a calm average. Look per CPU, and at `nr_throttled`.

> [!TRAP]
> **The killed process is the guilty one.** The kernel takes the biggest. In the kernel log, read the table of all processes above the kill, and compare it with a normal day.

## Interview questions

### Q1. What does the load average mean?

It's the average number of tasks that are running, waiting for a CPU, or in uninterruptible sleep, over about 1, 5 and 15 minutes. The last group is special to Linux. Those tasks wait inside the kernel, mostly for storage.

So I read it in two steps. First I compare it with the number of CPUs. A load of 4 is full for 4 CPUs and nothing for 64. Then I ask which kind it is. If the CPUs are busy, tasks compete for them. If the CPUs are idle, the tasks are in state `D`, and I look for a slow disk or a hanging network filesystem.

The three numbers together show the direction. `31, 18, 8` means that it started a few minutes ago.

I wouldn't alert on load alone. It tells me that something waits, but not what, and not whether a user notices.

### Q2. A server is slow. You have a shell. What are your first steps?

I look before I touch. `uptime` for load and direction, `dmesg` for kills and disk errors, then `top` with one line per CPU.

That splits the problem. If CPUs are busy, I find the process, and with `pidstat` or a profiler the function. If they're idle and the load is high, I list processes in state `D` and check `iostat`. If memory is short, I see it in `available` and in the swap columns of `vmstat`. If everything is quiet, the time is lost somewhere else: a lock, a full connection pool, a slow dependency.

At the same time I ask what changed: a deploy, a job that started, more traffic. This often beats all commands.

And I ask who is affected. If users suffer now, I take the machine out of the load balancer or roll back first, keep the evidence, and study it later.

### Q3. `free` shows almost no free memory. Is that a problem?

Usually not. Linux uses empty memory for the page cache, so files that were read stay in memory. When a program needs the space, the kernel drops the clean parts of the cache at once.

The number I look at is `available`. It's the kernel's estimate of what programs can still get without swapping. If the machine has 16 GB, 400 MB free and 12 GB available, it's healthy.

A real shortage looks different: `available` is low, `si` and `so` in `vmstat` stay above zero, memory pressure rises, and the disk gets busy with reads, because the kernel throws away program code and cache that it needs again a moment later. That state is called thrashing. The machine is alive but hardly does any work.

So my alert would be on `available` and on pressure, never on `free`.

### Q4. What is iowait, and why can it mislead you?

iowait is the share of time in which a CPU was idle while at least one request to a disk was open. So it's a form of idle time. The CPU could have done other work, if there had been any.

It misleads in both directions. If I start a CPU-heavy job next to a slow disk, iowait goes down to zero, and the disk is as slow as before. On a machine with many CPUs, one process that waits for a disk makes only a few percent. And some waits, such as a frozen filesystem, don't count at all.

So I take it as a hint and check the disk directly: `iostat -xz 1` for the time per request and the queue. I check processes in state `D`, and `/proc/pressure/io`, which tells me how much time was really lost.

### Q5. How does the OOM killer choose its victim?

When the kernel can't free any more memory, it must kill something to survive. Each process has a score, mainly from the memory it uses. `oom_score_adj` shifts it, from -1000 for "never" to 1000 for "first". The highest score gets `SIGKILL`.

So the victim is usually the biggest process, not the one that caused it. On a mixed server that's typically the database.

There are two situations. In one, the whole machine is out of memory. In the other, a cgroup reached its own `memory.max`, and only processes inside that group are candidates. The kernel log says which: "Memory cgroup out of memory" for a limit.

I use limits per service to turn the first case into the second. A leaking worker then kills only itself and restarts, and the database next to it never notices.

### Q6. What is CPU steal, and what do you do when it's high?

Steal is the time in which my virtual machine was ready to run, but the host gave the physical CPU to somebody else. I see it as `st` in `top`.

There are two reasons. The host is shared by too many busy machines. Or my machine has a limited CPU allowance, and it's used up. Burstable types in the cloud work like that: they collect credits while idle, spend them in a burst, and then may get only a small baseline.

I can't fix it from inside. First I check the credit balance in the provider's metrics. If that's the reason, the type is wrong for this load, and I move to one with a fixed CPU share. If it isn't, I replace the instance, or stop and start it, which normally moves it to another host. A plain reboot doesn't, and a stop loses the data on local instance disks.

I also check it in every "it's slower since the weekend" case, because the program looks innocent and its own CPU use even goes down.

### Q7. A container is slow, but its CPU graph shows only 50%. What could it be?

My first suspect is throttling. A CPU limit is a budget for each period of 100 ms. With a limit of half a CPU, the container may use 50 ms and then stands still until the next period. The average is 50%, and each request that needs more than the budget waits.

It gets worse with threads. Four busy threads use the budget of one full CPU in 25 ms, and then all four stop for 75 ms. In the latency graph I see steps, and the p99 suffers most.

The proof is in `cpu.stat` of the cgroup: `nr_throttled` compared with `nr_periods`. In Prometheus, the container metrics have the same counters.

Then I fix the cause. The number of threads must match the limit. Or I raise the limit, or remove it and keep a guaranteed share, so the service can use CPUs that are idle anyway. For services that users wait for, many teams choose that.

### Q8. What is wrong with this capacity decision?

```text
Host: 32 GB RAM, "used" 9 GB, "buff/cache" 22 GB, "available" 21 GB
Load: 3 on 8 CPUs, no swap, disk reads: almost none
Ticket: "Memory is 97% full. Please approve 64 GB."
```

The ticket counts the page cache as used. Programs need 9 GB. The 22 GB of cache are there because nobody else wanted the memory, and 21 GB are available.

Nothing else shows a shortage. There's no swapping and no reading from disk. In fact, almost no reads means that the cache does its job.

With 64 GB, the graph would soon show 97% again, because the cache would grow.

I'd fix the graph first: show `available` and memory pressure. Then I'd ask the opposite question. If programs need 9 GB, would 16 GB be enough? Before I shrink, I'd look at the data that is read regularly. If the active files need 15 GB of cache, a smaller machine would start to read from disk, and the database would feel it. A test for a day answers that better than a formula.

### Q9. Should a server have swap?

A small amount, yes, in most cases. It gives the kernel a place for memory that nobody has touched for days, and it turns a sudden kill into a slow-down that an alert can catch. Cloud images often come without any.

It's not extra memory. A service that really works from swap is so slow that for the user it's down, only without a clean failure. So I watch swap **activity**, `si` and `so`, not how full it is. A full but quiet swap is fine.

For some systems I switch it off for the service: databases and caches with tight latency, where a page from disk destroys the p99. `MemorySwapMax=0` in the unit does that for one service only.

Kubernetes nodes traditionally ran without swap. Newer versions can use it, after tests.

### Q10. You see 40 processes in state D. What do you do, and why can't you just kill them?

State `D` means that they wait inside the kernel for something that must not be interrupted. A signal, `SIGKILL` included, is handled only when that wait ends. So killing them often does nothing now. Some waits, on NFS for example, do accept `SIGKILL`, so I may try it once.

I find out what they share. `ps -eo pid,stat,wchan:30,args` shows the kernel function they sleep in, and `/proc/PID/stack` the whole path, as root. A name with `nfs` points to a network filesystem whose server is gone. Names with `ext4` or `xfs` point to a disk. The kernel log often helps too: after two minutes it writes "blocked for more than 120 seconds".

Then I fix the thing they wait for: bring the file server back, check the volume, unfreeze a filesystem. They then continue, or die from the signal that has been waiting.

If the storage never returns, only a reboot clears them. For network mounts I'd think about timeouts and soft mounts, with the risk of errors in programs that don't expect them.

### Q11. At 3 am, one of 20 identical API servers has five times the latency of the others. How do you proceed?

I take it out of the load balancer first. Nineteen can carry the traffic, and users are safe. I keep the machine alive, because it's my evidence.

Then I compare it with a healthy one, side by side: same version, same config, same traffic? Then the resources. The interesting candidates are the ones that differ between machines: steal from a noisy host, a disk that is slowly dying, one CPU busy with network interrupts, an agent or a forgotten debug process that runs only here.

If the comparison finds steal or a bad disk, I replace the machine. It isn't my job to repair hardware I rent. If it finds nothing, I put a little traffic back and profile.

In the morning I'd ask why a person had to do this. A load balancer that counts latency, and automatic replacement of outliers, would have handled it. But such automation needs a maximum, so that a bad release doesn't remove all twenty.

> [!SENIOR]
> The comparison with a healthy twin is the strongest tool in a fleet. Say it early. It replaces ten theories with one list of differences.

### Q12. Finance asks you to cut the compute bill by 30%. The average CPU use is 15%. How do you go on?

15% on average looks like a lot of waste, but the average is the wrong number to size by. I look at the peak hours, at p95 per service, and at what else limits the machine: memory, connections, network.

Then I sort. Some machines are simply too large and can go one size down. Some services are only big because of memory, so another instance family fits better. Some need the reserve for a peak, and there I look at autoscaling, or at moving batch jobs into the quiet hours of the same machines.

I change one service at a time, and I define before what "worse" means: latency at the peak, pressure, throttling, errors. If one crosses its line, I go back.

And I'd be honest about the reserve. If one of three zones fails, the other two must carry 50% more each. This reserve isn't waste, and I'd show its price separately, so that finance and engineering decide on it together.

> [!SENIOR]
> Give the target back as a choice: "20% without risk in four weeks, 30% if we accept no reserve for a zone failure in the test systems." That's a decision somebody can take.

## Problem solving

### Problem 1: Throttled or not?

A service has a limit of 2 CPUs (`cpu.max` is `200000 100000`). It runs 8 threads. A request splits its work over all 8 threads, and each thread needs 40 ms of CPU. The host has 16 CPUs and is quiet. How long does a request take? What if the pool had 2 threads for the same total work? What do you change?

#### Solution

The total work is 8 times 40 ms, which is 320 ms of CPU. The quota is 200 ms in each period of 100 ms.

**With 8 threads.** They use 8 ms of CPU in every ms, so the 200 ms are gone after 25 ms. Then everything stands still until 100 ms. In the second period, 120 ms of work are left, which takes 15 ms. The request ends at about 115 ms. During 75 ms of that, nothing ran, and other requests in this container stood still too.

**With 2 threads.** They use exactly 2 CPUs and are never throttled. 320 ms of work take 160 ms.

So for this one request, 8 threads are faster: 115 against 160 ms. Under steady load that changes. Both versions can do at most 2 CPUs of work per second, but the first one does it in bursts with long pauses, and small requests get stuck behind them.

What to change depends on the goal. If latency matters and the host has idle CPUs, raise or remove the limit, so a request needs about 40 ms. If the limit must stay, use 2 to 4 threads and expect calm, predictable times. Either way, watch `nr_throttled`.

### Problem 2: Read this machine

```text
$ nproc
8
$ vmstat 1 3
 r  b   swpd   free   buff  cache   si   so    bi    bo   us sy id wa st
 2  1 412000 180000   9000 310000    0    0   120    80    9  4 85  2  0
 1  9 890000  96000   1200 140000 5200 9100 61000  9400    4 11 22 63  0
 2 11 960000  91000   1100 131000 6100 8800 66000  9100    3 12 19 66  0
```

The numbers are made up for this exercise, but the pattern is typical. What is the problem, what isn't, and what do you do first?

#### Solution

Skip the first line. It's the average since boot, and it shows that this machine is normally fine.

The CPU isn't the problem: only 1 or 2 tasks run on 8 CPUs. The disk looks guilty with 66% `wa` and a lot of reads. But `si` and `so` are thousands of KB per second, and the cache has shrunk to 131 MB. The machine is **out of memory**. It writes heap pages to swap and reads program code and data back all the time. The disk is only the victim.

First step: find who grew, with `ps -eo pid,rss,args --sort=-rss | head`, and compare it with what is normal. If it's a batch job, stop that job. If it's the main service, restart it, after taking a heap dump if one is possible in this state.

Then prevent it. Give each service a `MemoryMax`, so that one can't push all others into swap. Alert on memory pressure or on `so` above 0 for five minutes. A faster disk would only hide the problem for a while.

## Recap

- Load counts tasks that run, wait for a CPU, or sit in state `D`. Compare it with `nproc`, then ask which kind.
- iowait is idle time. Check the disk itself with `iostat`, and look for state `D`.
- `available` is the memory you have left. `free` is just memory nobody uses.
- Swap activity (`si`, `so`) is the alarm, not swap that is filled.
- The OOM killer takes the biggest process. "Memory cgroup" in the message means a limit was hit.
- `memory.max` kills, `memory.high` slows down, `cpu.max` stops all threads until the next period.
- A calm average can hide one full CPU or a throttled container. Look per CPU and at `nr_throttled`.
- Pressure (PSI) tells how much time is lost. It makes the better alert.
- Go through CPU, memory, disk and network: busy, waiting, errors. If all are quiet, look outside the machine.
