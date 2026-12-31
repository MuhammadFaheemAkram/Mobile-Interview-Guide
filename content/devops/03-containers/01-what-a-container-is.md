---
title: What a Container Is
summary: "A container is an ordinary Linux process with a limited view, a limited budget and its own files. See each part from the host, build one by hand, and know what the walls don't stop."
level: core
tags: [containers, linux, namespaces, cgroups, isolation]
checked: 2026-12-27
---

## Overview

A thumbnail job works on every laptop in the team. On the new server it gets one CPU and 512 MB, and it dies in the first second:

```text
$ docker run --cpus 1 --memory 512m thumbs:1.8
...
concurrent.futures.process.BrokenProcessPool: A child process
terminated abruptly, the process pool is not usable anymore
```

The code says `ProcessPoolExecutor()`, which means "one worker per CPU". The server has 32 CPUs, so 32 workers each decode a photo of 72 MB. The kernel kills one of them. The program asked how many CPUs the machine has, and it got the true answer.

That is the thing to understand about containers. A **container** is a normal Linux process, started with three extras:

- **Namespaces** limit what it can see.
- **Cgroups** limit how much it can use.
- An **image** gives it its own files.

Nothing inside is a small machine. There is one kernel, the host's, and some of the host still shows through.

Interviewers start with "what is a container?" and then keep pushing. What exactly is isolated? What is not? Who starts it? Why does `free` show 64 GB inside a container with 512 MB? Is it a security boundary? This page gives you answers that you can prove in a terminal.

## How it works under the hood

### Find a container from the host

Start Redis in a container and ask Docker for its process id on the host:

```bash
docker run -d --name cache --memory 256m redis:8
PID=$(docker inspect -f '{{.State.Pid}}' cache)
ps -o pid,ppid,uid,cmd -p $PID
docker exec cache cat /proc/1/comm
```

```text
  PID  PPID   UID CMD
 6463  6440   999 redis-server *:6379
redis-server
```

One process, two numbers. The host calls it 6463. Inside, it is process 1. If root on the host runs `kill -9 6463`, the container is gone, because there was never anything else.

The kernel is shared too. `uname -r` prints the same version on the host, in the Redis container and in an Alpine container. An image brings a distribution's **files**, never its kernel.

### Namespaces: what it can see

A **namespace** is a private copy of one kind of system list. Each process belongs to one namespace of each kind, and the kernel shows them as numbers:

```text
$ readlink /proc/$PID/ns/{pid,net,mnt,user}     # the container
pid:[4026532684]
net:[4026532685]
mnt:[4026532681]
user:[4026531837]
$ readlink /proc/self/ns/{pid,net,mnt,user}     # a host process
pid:[4026531836]
net:[4026531833]
mnt:[4026531832]
user:[4026531837]
```

Different number, different world. But the **user** namespace is the same. Docker doesn't separate users by default, so user 0 in the container is user 0 of the host. We come back to that.

| Namespace | Private copy of | Without it |
| --- | --- | --- |
| `pid` | Process list and numbers | You see and signal other apps |
| `net` | Interfaces, ports, routes | Two apps fight for port 8080 |
| `mnt` | Mounted filesystems | You see the host's files |
| `uts` | Host name | One name for all |
| `ipc` | Shared memory, semaphores | Apps can meet in memory |
| `cgroup` | The path of its own cgroup | You see the host's cgroup tree |
| `user` | User ids and what root may do | Root is the host's root |

An eighth kind, `time`, gives a container its own uptime clock and is rarely used. There is no namespace for CPUs, for total memory or for the kernel's own log. That's why `free` shows the server's memory, and many programs count the server's CPUs.

### Cgroups: what it can use

A **cgroup** (control group) is a folder in a kernel filesystem. You put process ids in it and write limits into its files. Docker makes one per container and turns your flags into those files:

| Flag | File in cgroup v2 | When it is reached |
| --- | --- | --- |
| `--memory 256m` | `memory.max` | The kernel kills a process in the group |
| `--cpus 0.5` | `cpu.max` as `50000 100000` | The group sleeps until the next period |
| `--pids-limit 200` | `pids.max` | `fork` fails |

The CPU line reads "50 ms of CPU time in every 100 ms". A process with four busy threads uses up its 50 ms in about 13 ms and then stands still for 87 ms. This is **throttling**. Average CPU looks low, and requests are slow.

Memory is different. CPU can be delayed, memory can't. So the kernel frees file cache first, and when that's not enough it ends a process. You see exit code 137, which is 128 plus signal 9.

Plain Docker lets the kernel choose one process. Kubernetes on cgroup v2 has, since 1.28, told the kernel to end **all** processes of the container together, so that no half-dead container stays behind.

> [!NOTE]
> Cgroup v1 used other names, such as `memory/memory.limit_in_bytes`. Docker 29 still supports v1 but calls it deprecated, and Kubernetes nodes refuse to start on it by default since 1.35. `stat -fc %T /sys/fs/cgroup` prints `cgroup2fs` on a v2 host.

### Layers: where its files come from

An image is a stack of read-only folders. The **overlay filesystem** shows them as one folder and puts a thin writable one on top:

```mermaid
flowchart TD
  A["What the process sees as /"] --> B["Writable layer: this container only"]
  B --> C["Layer 2: your code, read-only"]
  C --> D["Layer 1: base image, read-only"]
```

- **Reading** takes the first copy found from the top.
- **Changing** a file copies the whole file up first. This is called **copy-on-write**. Appending one line to a 2 GB file costs a 2 GB copy.
- **Deleting** puts a marker, a **whiteout**, in the top layer. The file below stays.

A hundred containers from one image share the same read-only files on disk and in the page cache. Each pays only for what it writes. Remove the container and the writable layer is gone.

### Who really starts it

"Docker runs the container" is a short version. Several programs pass the work on:

```mermaid
flowchart TD
  A["docker CLI or kubelet"] --> B["containerd: images and lifecycle"]
  B --> C["shim: one per container, stays"]
  C --> D["runc: sets up, then exits"]
  D --> E["Your process"]
```

- **dockerd** is Docker's own service: its API, builds and networks. Kubernetes doesn't need it. Its node agent, the kubelet, speaks to containerd directly.
- **containerd** pulls images, unpacks layers and keeps track of containers.
- **runc** creates the namespaces and the cgroup, starts your program and leaves. The rules for its input are a public standard from the Open Container Initiative (**OCI**).
- The **shim** is the parent that stays. It holds the output pipes and the exit code, so containerd can restart without killing your app. In Kubernetes, one shim serves a whole Pod.

Because the image and the runtime follow the OCI standard, an image built with Docker runs on containerd, CRI-O or Podman. "Kubernetes dropped Docker" never meant that your images stopped working.

### A container against a virtual machine

| | Container | Virtual machine |
| --- | --- | --- |
| Kernel | Shared with the host | Its own |
| The wall is | Kernel features | Virtual hardware |
| Start | A fraction of a second | Usually many seconds |
| Extra memory | A few MB | A whole system |
| Can run Windows on Linux | No | Yes |

On the test machine for this page, `docker run --rm alpine:3 true` took 0.24 seconds from command to finish, clean-up included. Nothing boots. A process starts.

The answer isn't "one or the other". Cloud containers nearly always run inside virtual machines. The VM separates customers, and the containers separate your services.

### What the walls don't stop

Three things get through more often than people expect.

**The kernel itself.** Every container talks to the same kernel through system calls. A bug there is a bug for all of them. Runtimes have bugs too: in November 2025 runc fixed three escapes at once (CVE-2025-31133, CVE-2025-52565 and CVE-2025-52881), and the fix was to update runc on every host.

**What you mount.** `-v /:/host` gives away the host. `-v /var/run/docker.sock:...` does the same with one more step, because whoever can talk to Docker can start a container that mounts `/`.

**`--privileged`.** It gives all capabilities and devices, and switches off most of the extra guards. Treat such a container as a process of root on the host.

The guards that a normal container has on top of namespaces are worth naming: a reduced set of **capabilities** (root's power cut into about 40 pieces, of which Docker leaves 14), a **seccomp** filter that refuses risky system calls, and on many systems an AppArmor or SELinux profile.

> [!SENIOR]
> For code you wrote, containers with sane settings are enough. For code that strangers send you, such as build jobs of customers or programs that an AI agent wrote, say that you'd add a second kernel: a small virtual machine per task (Firecracker, Kata Containers) or gVisor, which puts its own kernel in user space between the program and yours. Then name the price: slower system calls, more memory, more to operate.

## Code examples

### Build one by hand

You need a Linux machine that you can break, and root. First an "image": a folder with one program in it. BusyBox is a single file that contains a shell and small versions of the usual tools.

```bash
mkdir -p image/bin image/proc image/etc upper work root
id=$(docker create busybox:musl)
docker cp "$id":/bin/busybox image/bin/busybox && docker rm "$id"
echo welcome > image/etc/motd

mount -t overlay overlay \
  -o lowerdir=image,upperdir=upper,workdir=work root
```

`image` is the read-only layer, `upper` is the writable one, and `root` shows both together. Now a script that the container will run:

```bash
cat > root/demo.sh <<'X'
busybox mount -t proc proc /proc
busybox hostname tiny
busybox hostname
busybox ps
busybox ip addr
echo hello > /etc/new.txt
busybox rm /etc/motd
X

unshare --pid --fork --mount --uts --ipc --net \
  chroot root /bin/busybox sh -c 'export PATH=/bin; . /demo.sh'
```

`unshare` starts a program in new namespaces. `chroot` changes what it sees as `/`. The output:

```text
tiny
PID   USER     TIME  COMMAND
    1 0         0:00 /bin/busybox sh -c export PATH=/bin; . /demo.sh
    5 0         0:00 busybox ps
1: lo: <LOOPBACK> mtu 65536 qdisc noop state DOWN qlen 1000
    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00
```

It is process 1, it has its own name, it sees nobody else, and its only network interface is down. `hostname` on the host still prints the old name.

### Read what it left behind

The two layers show copy-on-write in plain files:

```text
$ find image upper -type f -o -type c | xargs ls -l
-rwxr-xr-x 1 root root 1239304 image/bin/busybox
-rw-r--r-- 1 root root       8 image/etc/motd
-rw-r--r-- 1 root root     146 upper/demo.sh
c--------- 2 root root    0, 0 upper/etc/motd
-rw-r--r-- 1 root root       6 upper/etc/new.txt
```

`motd` was deleted, and it is still in `image`. In `upper` there's a device file with the numbers 0, 0 under its name: the whiteout. This is the reason that a `RUN rm` in a Dockerfile never makes an image smaller. Clean up with `umount root`.

What does runc do better than these few lines? It uses `pivot_root`, so that the old root is really gone, where a root process can break out of `chroot`. It creates the cgroup, connects the network, drops capabilities and loads the seccomp filter.

### Ask what a runtime believes

A runtime chooses thread counts and heap size when it starts. In a container with one CPU on a 4-CPU host, this is what each one sees:

```text
$ docker run --rm --cpus 1 --memory 256m alpine:3 nproc
4
$ docker run ... python:3.14-slim python -c "import os; print(os.cpu_count())"
4
$ docker run ... golang:1.27-alpine      # runtime.GOMAXPROCS(0)
2
$ docker run ... eclipse-temurin:25-jre java -XshowSettings:system -version
    Effective CPU Count: 1
    Memory Limit: 256.00M
```

- **Java** reads both limits. By default it takes only a quarter of the memory limit as heap, so a 1 GB container gets a 256 MB heap. Set `-XX:MaxRAMPercentage=75` and measure.
- **Go** follows the CPU limit since 1.25, with a minimum of 2. It doesn't know the memory limit: set `GOMEMLIMIT` a bit below it.
- **Python** doesn't look at the limit. Give the number of workers yourself.
- **`nproc`** depends on the image. The BusyBox one above ignores the limit. GNU coreutils has read it since 9.8, on cgroup v2 only.

Don't learn this as a table for ever. Learn the check: run your base image with your limits and print what the runtime believes.

### Look inside a container that has no tools

The namespaces are files, so you can enter just one of them with the host's own tools:

```bash
nsenter -t $PID -n ss -tlnp      # the container's ports, the host's ss
nsenter -t $PID -n ip addr       # its interfaces
ls -l /proc/$PID/root/etc        # its files
```

This works when the image has no shell at all, and it explains what `docker exec` does: it starts one more process in the same namespaces and the same cgroup. A heavy command in `exec` uses the app's memory limit.

## Pitfalls and interview traps

> [!TRAP]
> **"A container is a lightweight virtual machine."** It's the most common wrong first sentence. A VM has its own kernel on virtual hardware. A container is a process on the host's kernel with limits. Start with the word "process" and everything after it gets easier.

> [!TRAP]
> **Sizing by what the machine shows.** `free`, `/proc/meminfo`, Python's `os.cpu_count()` and many "one worker per CPU" defaults read the host. The container is then throttled or killed on big servers and fine on laptops. Set the number of workers and the heap explicitly.

> [!TRAP]
> **Waiting for exit code 137.** With plain Docker, the kernel kills one process of the cgroup, usually the largest. If that's a worker and not process 1, the container goes on, or stops with exit code 1 and an odd message like the one above. Look for `Memory cgroup out of memory` in the host's kernel log.

> [!TRAP]
> **"Root in the container is a different root."** By default it's the same user 0. It has fewer capabilities, but a file it creates in a mounted folder belongs to the host's root. Only a user namespace makes it a different user.

> [!TRAP]
> **Mounting the Docker socket "read-only".** `:ro` protects the socket file from being replaced. You can still send any command through it. Read-only access to that socket is full access to the host.

## Interview questions

### Q1. What is a container?

It's an ordinary process on a Linux host, started with a restricted view and a limited budget. Namespaces decide what it sees: its own process list, network, mounts and host name. Cgroups decide how much CPU and memory it may use. And it gets its root filesystem from an image, which is a stack of read-only layers with one writable layer on top.

There's no guest kernel. If I run `ps` on the host, I see the process with a normal process id, and I can kill it from there.

The practical result is that a container starts in a fraction of a second and costs little more than the process itself. The price is that all containers share one kernel, so the wall between them is thinner than between virtual machines.

### Q2. What does a namespace do, and which ones do you know?

A namespace gives a process its own copy of one system list. In a new pid namespace the first process is number 1 and can't see the others. In a net namespace it has its own interfaces and ports, so ten containers can all listen on 8080. A mnt namespace has its own mounts, uts has the host name, ipc has shared memory, and cgroup hides the path of the control group.

The seventh I'd mention is the user namespace. It maps root in the container to a normal user on the host. Docker doesn't turn it on by default, and in Kubernetes it's a setting per Pod.

You can see them as links in `/proc/<pid>/ns`. Two containers that share a network, like those of one Kubernetes Pod, have the same number there.

### Q3. How does the kernel enforce a memory limit, and how is CPU different?

Both are cgroup settings, but one resource can wait and the other can't.

For CPU the container gets a quota per period, normally per 100 milliseconds. With half a CPU it may run 50 of them. When the quota is used, all its threads stop until the next period. The app isn't killed, it becomes slow in short bursts, so I look at throttling counters and not only at average CPU.

For memory there's nothing to wait for. The kernel first drops file cache of the group. If that doesn't help, the OOM killer ends a process inside the group with signal 9. Other containers aren't touched.

So a CPU limit that's too low costs latency, and a memory limit that's too low costs crashes. I leave more room for memory.

### Q4. `free -m` in my container shows 64 GB, but the limit is 512 MB. Is the limit broken?

No. `free` reads `/proc/meminfo`, and that file has no namespace. It describes the host. The limit is in the cgroup, and the kernel applies it whatever `free` says. In the container I'd read `/sys/fs/cgroup/memory.max` and `memory.current`, or use `docker stats` from outside.

It matters because programs make the same mistake. A tool that sizes its cache as "half of the memory" or starts one worker per CPU will take the numbers of the server. It works on a laptop and is killed on a 32-core host.

So for each runtime I check what it believes. Java and current Go read the CPU limit. Python's `os.cpu_count()` doesn't. Where I'm not sure, I set workers and heap by hand.

### Q5. What happens between `docker run` and the first line of my program?

The CLI sends the request to the Docker service. If the image isn't on the machine, containerd pulls the manifest and the missing layers and unpacks them. Then an overlay mount is prepared: the image's layers below, an empty writable layer on top.

Docker sets up the network: a namespace, a virtual cable to the bridge, an address, and rules for published ports.

Then a shim starts runc. Runc creates the other namespaces and the cgroup, switches the root filesystem, drops capabilities, loads the seccomp filter, changes to the configured user and replaces itself with my program. Runc is then finished. The shim stays as the parent, keeps the output and later reports the exit code.

On a warm machine all this takes a few hundred milliseconds. On a cold one the pull is nearly all of the time.

### Q6. What are Docker, containerd and runc, and which of them does Kubernetes need?

Runc is the small tool that creates one container from a description: namespaces, cgroup, capabilities, then start. Containerd is the service above it. It pulls images, manages layers, and starts and watches containers through runc. Docker is the product around that: the command line, the API, builds, networks, volumes and Compose.

Kubernetes needs a runtime that speaks its Container Runtime Interface. Containerd and CRI-O do. Docker Engine doesn't, so since version 1.24 it only works with an extra adapter.

For developers nothing changed. The image format is a standard, so what I build with Docker runs on a containerd node. What changes is the debugging: on the node I use `crictl`, because the `docker` command isn't there.

### Q7. Is a container a security boundary?

It's a useful one, but I wouldn't rely on it alone against hostile code. All containers share one kernel, so a kernel or runtime bug can open the wall. That isn't theory: runc has had several escapes, three of them fixed in November 2025.

Much more often the wall is opened by configuration. A privileged container, the Docker socket or a host folder mounted into the app, or root with too many capabilities.

For our own services I make it as thick as is cheap: non-root user, all capabilities dropped, no new privileges, read-only files, default seccomp, and hosts that get updates quickly. User namespaces where the platform supports them.

For code from outside I want another kernel in between: one small VM per tenant or job, or gVisor. The test is simple: who wrote the code that runs in there?

### Q8. What is wrong with this command?

```bash
docker run -d --name agent --privileged --pid host \
  -v /:/host -v /var/run/docker.sock:/var/run/docker.sock:ro \
  metrics-agent:latest
```

It's a container in name only. `--privileged` gives every capability and all devices. `--pid host` shows and lets it signal every process. The root folder of the host is mounted writable. And the socket allows it to start more containers like itself. The `:ro` there doesn't help, because commands still go through a socket that is mounted read-only.

On top of that, `latest` means we don't know which code gets these rights tomorrow.

A metrics agent does need to see the host, so I wouldn't just delete everything. I'd mount only `/proc` and `/sys` read-only, keep the pid view if it needs it, drop the socket or put a filtering proxy in front of it, remove `--privileged` and add single capabilities when something really fails. And I'd pin the image by digest.

### Q9. A service is fine on staging and restarts every few minutes in production with the same limits. Where do you look?

"Same limits" but another machine makes me think of defaults that read the host. Production servers are often bigger. More CPUs means more workers, more threads, more arenas in the memory allocator, and so more memory with the same traffic.

First I'd confirm how it dies: exit code, the container's last state, and the kernel log of the node for "Memory cgroup out of memory". The runtime's own `OOMKilled` flag can be missing although the kernel did it.

Then I'd count processes and threads in both places, for example `ls /proc/<pid>/task | wc -l`. If production has 32 workers and staging has 4, that's the cause.

The fix is a fixed number of workers, set in configuration and derived from the CPU limit. Raising the memory limit would hide it until someone buys bigger machines. I'd also make staging nodes the same type, or at least log the worker count at start.

### Q10. When would you choose a virtual machine instead?

When I need a different kernel or a stronger wall. A different kernel means Windows software, an old system, or a kernel module that I can't load on a shared host. A stronger wall means code that I don't control, or a rule that says two customers may not share a kernel.

Also when software expects a whole machine: a vendor's appliance with its own init system and licence tied to hardware.

For a normal service I choose containers, and they run on virtual machines anyway. So the real decision is how many tenants share one VM. For our own services, many. For customers' code, one.

The middle way has become normal: small VMs that start in well under a second and run one container each. Fargate is an example from the customer's side: I bring an image, and the provider gives each task its own isolated kernel.

### Q11. We want to run build jobs from external users on our cluster. What do you say to "they're in containers, so it's safe"?

I'd say that this is the case where a shared kernel isn't enough. A build job runs any code its author likes, and it often asks for more rights than a service, for example to build images inside the job.

My design would be: separate machines for these jobs, never next to production. Each job in its own small VM or a gVisor sandbox, used once and thrown away. No cloud credentials on those machines, and the metadata address blocked. Outgoing network only to what builds need. Limits for CPU, memory, processes, disk and time. Image builds without root, with BuildKit in rootless mode.

It costs more: start time per job, fewer jobs per server, one more platform to run. If the volume is small, I'd compare that with buying hosted runners, where this isolation is somebody's main job. I'd put both numbers next to each other before we build anything.

## Problem solving

### Problem 1: The folder nobody can delete

A developer runs a report tool in a container with `-v "$PWD/out:/out"`. Afterwards, on the Linux build server, the clean-up step of the pipeline fails with `Permission denied` on `out/report.pdf`. On a Mac it never happens. Explain it and give two fixes.

#### Solution

Two things belong to root here. The folder `out` didn't exist, so Docker created it, as root. And the tool ran as root, so the file is root's too. `ls -lnd out out/*` shows both:

```text
drwxr-xr-x 2 0 0  4096 out
-rw-r--r-- 1 0 0 48213 out/report.pdf
```

The folder is the part that hurts. On Linux, deleting a file needs write permission on its **folder**, not on the file. The pipeline's own user doesn't have that.

On a Mac, Docker Desktop runs a Linux VM, and its file sharing presents the files as your own user. The problem exists only on real Linux.

Fix 1, at run time: create the folder first, and start the container with the caller's ids.

```bash
mkdir -p out
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/out:/out" report:3
```

The tool must then not need a home folder or root. If it writes to `/tmp` only, that's fine.

Fix 2, avoid the shared folder: run the container, copy the file out, remove it. `docker cp` writes the result as the user who runs the command.

```bash
docker run --name rep report:3 && docker cp rep:/out/. ./out
docker rm rep
```

Not a fix: `sudo rm` in the pipeline, or `chmod 777` on the folder. The first hides the cause, the second lets every user of the server change your reports.

### Problem 2: Low CPU, slow answers

An API runs with `--cpus 1` on a 16-CPU host. Average CPU is 45%. Typical requests take 20 ms, and one in fifty takes more than 100 ms. The team wants to rewrite the slow query. What do you check first, and why?

#### Solution

The numbers fit throttling. The limit is counted per 100 ms period. Suppose 16 threads wake up together for a burst: they use the period's 100 ms of CPU in about 6 ms. Then every thread stops for the remaining 94 ms. A request that lands there waits, although the average over a minute is low.

Look at the counters of the cgroup, not at the graph of averages:

```bash
cat /sys/fs/cgroup/cpu.stat      # inside the container, cgroup v2
```

`nr_periods` counts periods with work, `nr_throttled` those where the quota ran out. A test loop with half a CPU on the machine for this page showed 9 of 11 periods throttled. If the share is large and grows during slow requests, you have the cause.

Then, in order:

1. Give the runtime the right number of threads, so that 16 don't race for one CPU.
2. Raise the CPU limit if the work is real.
3. Consider only guaranteeing CPU (`--cpu-shares`, or a request without a limit in Kubernetes), if the neighbours on that host are your own and you watch them.

Only when throttling is near zero is the slow query the next suspect.

## Recap

- A container is a process on the host's kernel. Namespaces limit its view, cgroups limit its budget, an image gives it files.
- CPU count, total memory and the kernel log aren't separated. Set workers and heap yourself, and check what the runtime believes.
- Too little CPU means throttling. Too little memory means that the kernel kills a process, not always process 1.
- Overlay layers: change means copy up, delete means a whiteout. The bytes below stay.
- containerd manages, runc sets up and leaves, the shim stays. Kubernetes doesn't need Docker, and your images still work.
- Root in a container is the host's user 0 unless user namespaces are on.
- `--privileged`, a mounted `/` and the Docker socket each give away the host.
- For code from strangers, add a second kernel: a small VM per job or gVisor.
