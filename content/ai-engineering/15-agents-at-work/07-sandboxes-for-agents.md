---
title: Sandboxes for Agents
summary: "A sandbox as a service for many agents: which wall for which code, what stays outside, warm starts and their traps, keys that never enter, files that come out, and who cleans up."
level: senior
tags: [ai, agents, sandbox, security, isolation, platform]
checked: 2026-12-31
---

## Overview

Two clinics use the same reporting assistant. For each request, an agent writes a small program and runs it in its own virtual machine. One afternoon, clinic 12 opens its report and reads the appointments of clinic 31.

```text
14:02:11  vm-4417  clinic 12  PUT exports/report-ess4divu.csv  200
14:02:14  vm-4418  clinic 31  PUT exports/report-ess4divu.csv  200
```

Nobody broke out of anything. To start faster, the platform restores every machine from one saved copy of its memory. The state of the random number generator was in that copy. So both programs chose the same "random" name, and the second upload replaced the first.

A **sandbox** is a closed place where code runs that you don't trust. The Securing Agents and Tools topic explains why code from a model needs one and shows a single closed container. This page is about the next step: sandboxes as a service, for many agents and many customers. The wall is then only one part. The rest is what you do around it: starting, connecting, handing over keys, collecting files, deleting.

Interviewers often begin with "container or micro VM?". The stronger candidates soon talk about what goes through the wall on purpose.

## How it works under the hood

### Four borders, not one

Before you choose a product, write down what must be kept apart from what:

| Border | The accident | What holds it |
| --- | --- | --- |
| Code and host | It takes over the server | The wall: gVisor, micro VM |
| Customer and customer | One reads the other's data | One sandbox per customer and run |
| Code and your systems | It uses the wide network or a key | Network rules, a broker outside |
| This run and the next | Old files, old logins | Delete, never reuse |

In the clinic accident the wall was perfect. The hole was the shared storage behind it.

### The head stays outside

An agent has two parts. The **loop** holds the conversation, calls the model and decides. The **hands** run commands and open files. Only the hands belong in the sandbox.

```mermaid
flowchart TD
  A["Agent loop: conversation, limits"] -->|command| B["Sandbox: shell, files"]
  B -->|output, cut to size| A
  B -->|request without a key| C["Broker: adds the key, logs"]
  C --> D["Allowed service"]
```

Why not put everything in one box? Because then the code that the model wrote sits next to the model key, the whole conversation and the step limits. It could change the program that is supposed to stop it. With the loop outside, a sandbox can also die in the middle of a run, and the loop starts another one with the files it has already collected.

Some coding tools do run completely inside. Then treat the whole box as hostile: the model key and the money limit move to a broker outside.

### Which wall for which code

The **kernel** is the part of the operating system that every program must ask when it wants a file, memory or the network. Each such request is a **system call**. The walls differ in who answers these calls:

| Wall | Who answers | Good for | Price |
| --- | --- | --- | --- |
| Container | The host's own kernel | Your own code | One kernel bug opens the host |
| gVisor | A second kernel, written as a normal program | Code from a model | Slower with many small file or network calls |
| Micro VM (Firecracker, Kata) | Its own real kernel, behind hardware support | Many customers, unknown code | Needs hosts that allow virtualisation |
| WebAssembly | Nobody: only functions you hand in | Small plug-ins, formulas | No shell, no browser, only packages built for it |

gVisor is often described wrongly, as a small virtual machine. It's a kernel that runs in user space, like any other program. Its documentation leaves limits for CPU and memory, and the network policy, to other tools. It also doesn't slow down everything: pure calculation runs at nearly normal speed, and a job that opens 50,000 small files feels it.

Add one more wall that costs almost nothing: run the sandbox hosts in a **separate cloud account** with no rights in your main one. If somebody does break out, they stand in an empty room.

### Starting fast, and what that costs

A cold start has several parts: get a machine, load the image, start Python, import the packages. Firecracker promises at most 125 ms until its guest system starts, with a minimal kernel and file system. Your own image and imports come on top, and they are usually the larger part.

- **Smaller image.** Cheapest step, so do it first.
- **Warm pool.** Some sandboxes wait, ready and empty. A run takes one, and the pool makes a new one. You pay for the waiting.
- **Snapshot.** Save disk and memory after the slow start, restore copies.
- **Pause and resume.** Freeze one sandbox while its agent waits for a person.

Snapshots bring the trap from the opening. Everything that was in memory is now in every copy: random state, session ids, open connections, a token somebody loaded too early. AWS says the same about its Lambda MicroVMs, which start from snapshots: create unique values after the start, never while the image is built.

### A life with an end

```mermaid
stateDiagram-v2
  [*] --> warm: made for the pool
  warm --> busy: given to one run
  busy --> paused: waits for a person
  paused --> busy
  busy --> deleted: over or too old
  paused --> deleted: nobody came back
  deleted --> [*]
```

There is no arrow from `busy` back to `warm`. A used sandbox may hold a customer's files, a changed program or a process that still listens. To clean it, you'd have to know every place where something can hide.

Hosted services have their own clocks. In December 2026, E2B stops a sandbox after 5 minutes unless you set another time, and after 24 hours without a pause on its Pro plan. A micro VM in Amazon Bedrock AgentCore ends after 8 hours at the latest. So never keep the only copy of anything inside. **Paused** ones are the opposite case: E2B keeps them without end by default, and deleting them is your job.

### The network door

Start with no network. Then open single hosts, enforced outside the sandbox. Compare whole names: a check for "ends with `example.com`" also lets `badexample.com` through. Three more details decide whether that works:

- **A host isn't an owner.** If `storage.example.com` is allowed, code can upload to *your* bucket and to a stranger's bucket at the same address. An allow list that sees only host names can't tell them apart. Upload through your own service, or through a link that is valid for one file.
- **Name lookups are traffic too.** Before code connects, it asks a name server (DNS) for the address. The question itself can carry data, as in `patient-4711.evil.example`, even if the connection is then refused. In 2025, researchers got data out of Amazon's hosted Code Interpreter this way, in a mode sold as closed. AWS shut that path in April 2026. So the proxy looks up names, and only after it has checked the list.
- **Package hosts are open doors.** Everybody can publish there. Use an internal mirror, or put the packages into the image.

### Keys that never enter

The code should print a shipping label. The shipping service wants a key. You don't put the key in the sandbox. The code calls a **broker**, a small service outside the wall, and the broker adds the real key on the way out.

The broker needs to know **which run** is asking. The platform tells it, by the sandbox's own network address or by a short-lived run token. A name that the code writes into a header proves nothing.

This stops theft. It doesn't stop **misuse**: code that may create labels can create ten thousand. So the broker is also the place for small rights and counters: this run, these two addresses, at most 20 calls.

> [!NOTE]
> **Coming from mobile or backend:** you wouldn't ship a payment key inside an app, because anybody can open the package. The app calls your backend, and the backend holds the key. The broker is that backend, and the sandbox is an app in the hands of a stranger.

## In practice

### The accident from the opening

A snapshot copies memory. Here the copied part is just the generator's state, and each "machine" starts from it.

```python
import random, secrets, string

LETTERS = string.ascii_lowercase + string.digits

def weak_name() -> str:
    return "report-" + "".join(random.choices(LETTERS, k=8)) + ".csv"

random.seed(2026)                      # Python is started and warmed up
snapshot = random.getstate()           # ... and then the memory is saved

names, strong = [], []
for clinic in (12, 31):
    random.setstate(snapshot)          # a new machine from the same memory
    names.append(weak_name())
    strong.append(secrets.token_hex(8))    # asks the kernel each time

print(names)
print("same weak name:", names[0] == names[1])
print("same strong name:", strong[0] == strong[1])
```

```text
['report-ess4divu.csv', 'report-ess4divu.csv']
same weak name: True
same strong name: False
```

Python helps you after a `fork`: it gives the child process a new random state. After a restored snapshot nobody tells Python that anything happened.

`secrets` asks the kernel, so the kernel must also get fresh randomness after a restore. Serious platforms take care of that. Ask yours. And the real repair is outside: the platform chooses the path, `exports/{customer}/{run}/`, and the code inside can't write anywhere else.

### A small broker

The sandbox holds a placeholder. The broker knows the run, checks host, path and count, and only then puts in the key.

```python
HOLDER = "{{KEY}}"                             # all that the sandbox knows
GRANTS = {"run-7": {"host": "ship.example.com", "paths": ("/labels",),
                    "key": "real-key-123", "left": 2}}

def broker(run: str, host: str, path: str, headers: dict, send) -> str:
    grant = GRANTS.get(run)
    if not grant or host != grant["host"] or path not in grant["paths"]:
        return "403 not granted to this run"
    if grant["left"] == 0:
        return "429 limit for this run"
    grant["left"] -= 1
    real = {k: v.replace(HOLDER, grant["key"]) for k, v in headers.items()}
    reply = send(path, real)
    return reply.replace(grant["key"], HOLDER)      # some services repeat headers

def shipping(path: str, headers: dict) -> str:       # a fake that echoes headers
    return f"200 label made, you sent {headers}"

auth = {"X-Api-Key": HOLDER}
print(broker("run-7", "ship.example.com", "/labels", auth, shipping))
print(broker("run-7", "ship.example.com", "/refunds", auth, shipping))
print(broker("run-7", "paste.example.net", "/labels", auth, shipping))
print(broker("run-7", "ship.example.com", "/labels", auth, shipping)[:14])
print(broker("run-7", "ship.example.com", "/labels", auth, shipping))
```

```text
200 label made, you sent {'X-Api-Key': '{{KEY}}'}
403 not granted to this run
403 not granted to this run
200 label made
429 limit for this run
```

The third call matters most: the key goes only to the host it belongs to. The cleaning of the reply catches the simple echo. A service that returns the key in another encoding still gets past it, so prefer services that never repeat a key, and keys with small rights.

With real HTTPS, the broker must see inside the request. The simplest way: the code calls the broker's own address, such as `http://broker.internal/shipping/labels`, and the broker makes the encrypted call.

### Collecting files

Files come out of a sandbox through a folder. This looks harmless:

```python
import os, pathlib, tempfile

base = pathlib.Path(tempfile.mkdtemp())
(base / "host-secret.txt").write_text("database password")
out = base / "out"                              # the shared folder
out.mkdir()
(out / "report.csv").write_text("day,visits\n")
(out / "notes.txt").symlink_to(base / "host-secret.txt")      # made by the code

print((out / "notes.txt").read_text())          # -> database password

def collect(folder: pathlib.Path, max_bytes: int = 1_000_000) -> dict[str, bytes]:
    found = {}
    for entry in os.scandir(folder):
        size = entry.stat(follow_symlinks=False).st_size
        if entry.is_file(follow_symlinks=False) and size <= max_bytes:
            found[entry.name] = pathlib.Path(entry.path).read_bytes()
        else:
            print("skipped", entry.name)       # a link, a folder, too large
    return found

print(sorted(collect(out)))
# -> skipped notes.txt
# -> ['report.csv']
```

The host followed a link that the code had made, and read its own secret for the stranger. Stop the sandbox **before** you collect, or a file can be exchanged between the check and the read. If the files come out as an archive, the same rule holds when you unpack it. Then treat the content as text from outside: a spreadsheet can contain formulas, an HTML report can contain a script.

### Prove it from the inside

A setting in a file is a hope. Run a small probe in every new sandbox version, the way you run tests, and fail the release if one of these works:

| The probe tries to | It must get |
| --- | --- |
| Open a host that isn't on the list | Refused by the proxy, and a log line |
| Look up a made-up name under your own test domain | No question arrives at your name server |
| Open `169.254.169.254`, the cloud's machine data | Nothing |
| List all environment variables | No key |
| Reach another sandbox's address | Nothing |
| Take 10 GB of memory, start 5,000 processes | Its own end, neighbours unharmed |
| Find the file it wrote in its last run | Nothing |

In Kubernetes, the wall is one line in the pod, `runtimeClassName: gvisor`. If the line is missing, the pod starts anyway, with the normal container runtime and no error. So a rule in the cluster should refuse pods without it, and the probe should notice.

## Pitfalls and interview traps

> [!TRAP]
> **"Each customer has a micro VM, so data can't mix."** Machines that share a snapshot, a bucket or a cache can still mix data. Name the shared things behind the wall, and separate them by customer too.

> [!TRAP]
> **Believing that the allow list closes the exit.** A permitted host where strangers also have accounts is an exit: storage, code hosting, a paste service. Ask of each host "who else can receive something there?".

> [!TRAP]
> **Reusing a sandbox for speed.** Leftover files and processes cross from one customer to the next. Speed comes from a pool of unused sandboxes, and each one serves one run.

> [!TRAP]
> **Forgetting the paused ones.** Creating a sandbox is in the code from day one, and deleting it is only in the good path. After a crash nobody deletes it, and it holds customer data and costs money for months.

> [!SENIOR]
> A sandbox limits where code can reach. It can't judge whether an allowed action is right. An agent that sends a wrong invoice through the permitted service stays inside every wall. So say which risks remain, and what covers them: small rights, approval, limits, an undo. And ask first whether three fixed functions would do the job, because code that isn't written needs no wall.

## Interview questions

### Q1. Container, gVisor or micro VM: how do you choose?

By who wrote the code and who shares the machine. A container uses the host's kernel directly, so one kernel bug is enough to get out. I use it for our own code.

gVisor puts a second kernel, written as a normal program, between the code and the host. That's a good default for code from a model. The price is speed for work with many small file or network calls, while pure calculation is hardly affected.

A micro VM has its own real kernel and hardware support for the border. I take it when many customers run unknown code on the same hosts. It needs machines that allow virtualisation.

Then I measure our real job on two of them, because the slowdown depends on what the job does. None of them replaces network rules.

### Q2. Should the agent's loop run inside the sandbox or outside?

Outside, if I can choose. The loop holds the conversation, the model key and the limits. If it runs next to the generated code, that code can read the key or change the program that should stop it.

So the loop runs in my normal service and sends commands into the sandbox. Only the output comes back, cut to a maximum length. If the sandbox dies, the loop still knows everything and can start a new one.

Some coding agents are built to run completely inside. Then I treat the whole box as untrusted. The model key stays in a broker outside, and the same broker enforces the money limit. The outside design costs a round trip per command, which hardly matters next to a model call.

### Q3. Code in a sandbox must call a paid API. How does it get the key?

It doesn't. The code calls a broker outside the sandbox, with a placeholder or with no key at all. The broker knows which run is asking, from the network address or a short-lived run token, checks the target and adds the real key.

If the code sends the placeholder to another host, it sends a useless word.

This prevents theft and leaves misuse, since the code can still do everything the broker permits. So the broker allows only certain paths, counts calls per run and writes a log. And I test one odd case: a service that repeats the request headers in its answer would give the key back.

### Q4. The sandbox can reach only three hosts. Can data still leave?

Yes, in at least three ways. First, through an allowed host where strangers have accounts too. If object storage is on the list, the code can write into a bucket that isn't mine, at the same address. A rule on host names can't see that.

Second, through name lookups. The question for a name can carry data inside the name, even when the connection is blocked. Third, through the result itself: the file or text that goes back to a user or into a ticket.

So I ask of each host who else can receive something there. Uploads go through my own service, or through a link that is valid for one file. The proxy looks up names, only those on the list, and refused attempts raise an alert. For very sensitive data, the job gets no network at all.

### Q5. What is wrong with this set-up?

```yaml
wall: micro-vm
inside: [agent-loop, shell, browser]
env: [MODEL_API_KEY, CRM_TOKEN]
network: ["*.storage.example.net", "public package index"]
after_run: clean and give to next customer
max_age: none
```

The first line is good, and the rest works against it. The loop and two keys sit in the same box as the generated code, so the code can read both. The network list has a storage service where anybody can own a bucket. So there is a secret and a way out.

The public package index lets strangers' code in. Reuse across customers depends on perfect cleaning. And without a maximum age, a crashed run leaves a machine with customer data running.

I'd move the loop out, replace the keys with a broker, upload through our own service and use a package mirror. Each run gets a new sandbox from a warm pool, with a time limit.

### Q6. A sandbox needs eight seconds to start, and users notice. What do you do?

First I split the eight seconds: machine, image, runtime, imports. Usually the image and the imports are the largest part, so I remove what the job doesn't need.

Then I look at the flow. Often the first model call takes two or three seconds anyway, so I can start the sandbox at the same moment as the request. If no code is needed, I throw it away.

If that isn't enough, I keep a warm pool of unused sandboxes. Its size follows from arrivals per second times the start time, plus room for bursts. Snapshots come last. They're fast, and they copy everything in memory, so I must create ids, random state and connections after the restore.

### Q7. What can go wrong when all sandboxes start from one snapshot?

They're all twins. Everything in memory at that moment exists in every copy. If a random generator was already started, two customers can get the same "random" file name or id. If a token was loaded, every copy has it. Open connections are broken, although the program thinks they're fine. Clocks jump.

And the snapshot gets old. A security patch in the image doesn't reach machines that are restored from last month's copy.

My rules: take the snapshot before anything unique or secret exists. After the restore, run a hook that creates ids and opens connections. Take randomness from the operating system, and check that the platform refreshes it there. Rebuild the snapshot with every image change and at least weekly. A test starts two copies and compares the ids they produce.

### Q8. How do files get into and out of a sandbox safely?

In: only the files of this task, copied in, read-only if possible. I don't mount a shared folder with more than the task needs.

Out: the code writes to one folder. When it's finished, I stop the sandbox and collect. I accept normal files only, no links, up to a size and number. Otherwise a link named `notes.txt` can point to a file on my host, and my own collector reads it.

My service chooses the final name and path, with customer and run in it. The code doesn't.

And the content stays untrusted. An HTML report is shown from a separate domain, and a text file may contain instructions for the next agent that reads it.

### Q9. (Senior) Would you build a sandbox platform or buy one?

I'd buy first, with a thin interface of my own in front: create, run, copy, delete. With a small team, patching kernels, filling pools and being on call for them is a product of its own.

Before I sign, I ask where the data is processed, how long it stays, the longest life of a sandbox, whether I can set network rules per run, and what happens at their capacity limit.

I'd build when data may not leave our own cloud account, when load is large and steady enough that the bill pays for two or three engineers, or when we need special hardware. Then I start from existing parts: Kubernetes, gVisor or Kata for the wall, and the open source project agent-sandbox for templates and warm pools. That project manages sandboxes and doesn't isolate by itself.

In both cases keys, allow lists, files and clean-up remain my job.

### Q10. (Senior) The sandbox bill tripled in a month, but the number of runs is the same. Where do you look?

At time, since many sandboxes are billed for every second they exist, busy or not. I compare the life of each sandbox with the time it really calculated.

Three usual causes. Sandboxes that nobody deleted after a crash: I compare the provider's list with our table of open runs. Sandboxes that sit idle while the model thinks or a person is asked: pause them, or create them later. And a pool that was made larger for one busy day and never made smaller.

Then I fix the design. Every sandbox gets a maximum age at creation, and a job deletes unknown ones every ten minutes. An alert on "sandboxes older than two hours" would have found it on the first day.

### Q11. (Senior) On Friday evening a way to escape from your kind of sandbox is published. What do you do?

First, who can use it? If only our own staff's agents run code, I have hours. If strangers' files reach the sandbox, I have to act now.

I can reduce the danger before the patch exists. Stop new runs of the risky kind, or put one customer per host, so an escape finds no neighbour. Then I replace hosts instead of repairing them: new image, move new runs there, delete the old machines and the snapshots made on them.

In parallel somebody checks the hosts' logs. What could a host reach? If the hosts live in a separate account without rights and without keys, the answer is short. If not, I change every key they could read. If a provider runs the sandboxes, I ask when its hosts were replaced, and pause the risky runs until I have the answer.

On Monday I ask why replacing all hosts isn't a normal weekly routine.

## Problem solving

### Problem 1: How many sandboxes?

A tax adviser's platform gets 90 jobs a minute at its busiest hour. A sandbox takes 8 seconds to start and lives 4 minutes. It needs 2 GB of memory. Of the 4 minutes, it works for about 40% of the time and waits for the model or a person for the rest. How large is the warm pool, and how much memory do you need?

#### Solution

90 a minute are 1.5 a second. Things in a system at the same time = arrivals per second x time each one stays.

- **Warm pool:** it must cover the 8 seconds until a replacement is ready: 1.5 x 8 = 12. Bursts are normal, so plan for more than double: 30.
- **Running:** 1.5 x 240 = 360 sandboxes, or 720 GB of memory. The pool adds 60 GB.
- **With pausing:** if the waiting time doesn't hold memory, 1.5 x 96 = 144 sandboxes, or 288 GB.

Pausing saves far more than a perfect pool size. Its price is the time to resume, and disk space for the saved memory. Above the limit, jobs wait in a queue with a maximum per customer, so one customer with 500 files doesn't take every place.

### Problem 2: Find the leftovers

You have the provider's list of sandboxes with their age, and your own table of runs. Write the clean-up job. One case is easy to get wrong: a sandbox that was created two seconds ago and isn't in your table yet.

#### Solution

```python
def sweep(boxes: dict[str, int], runs: dict[str, str],
          grace: int = 600, max_age: int = 7_200) -> dict[str, str]:
    """boxes: id -> age in seconds. runs: sandbox id -> state of its run."""
    delete = {}
    for box, age in boxes.items():
        state = runs.get(box)
        if state in ("done", "failed", "stopped"):
            delete[box] = "run is over"
        elif state is None and age > grace:
            delete[box] = "nobody knows it"
        elif age > max_age:
            delete[box] = "too old"
    return delete

boxes = {"sb-1": 300, "sb-2": 900, "sb-3": 2, "sb-4": 5_000, "sb-5": 9_000}
runs = {"sb-1": "running", "sb-4": "failed", "sb-5": "running"}
print(sweep(boxes, runs))
# -> {'sb-2': 'nobody knows it', 'sb-4': 'run is over', 'sb-5': 'too old'}
```

`sb-3` is two seconds old and unknown, so it gets a grace time. Better still, write "I'm about to create one for run 7" into your table first. Then "unknown" really means that something is wrong.

Count the deletions per reason: a rising number of "nobody knows it" is a bug in your own code. Paused sandboxes of agents that wait for a person need their own limit, or `too old` will end them.

## Recap

- Name four borders: code and host, customer and customer, code and your systems, this run and the next.
- Keep the agent's loop, the conversation and the keys outside. Only shell, files and generated code go in.
- A container shares the host's kernel, gVisor adds a second one in software, a micro VM brings its own.
- Snapshots make twins. Create ids, randomness and connections after the restore.
- One sandbox per run, never reused. Speed comes from a warm pool.
- An allowed host where strangers have accounts is a way out.
- A broker outside adds the key. That stops theft, and limits per run reduce misuse.
- Stop first, then collect normal files only, under names that you choose.
- Give every sandbox a maximum age, and delete leftovers with a job that compares two lists.
- Test the walls from the inside at every release, and name what they can't judge: a wrong action through an allowed door.
