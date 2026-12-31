---
title: Docker for Python Services
summary: "How image layers and the build cache work, how to write a small, safe multi-stage image with uv, and why signals, users and health checks decide how it behaves in production."
level: core
tags: [docker, containers, uv, deployment, compose]
checked: 2026-12-23
---

## Overview

A **container image** is a packed folder of files plus a few settings: your code, its libraries, Python itself, the small Linux files it needs, and the command to start. A **container** is a normal Linux process started from that image, with its own view of files, network and process list.

It solves one problem well: the thing you tested is the thing you run. The server no longer needs the right Python version or the right system library. It only needs a container runtime.

Interviewers ask about Docker because almost every backend team ships this way, and because a Dockerfile shows quickly if someone understands it or copied it. The usual topics are build speed, image size, running as root, and why the app is killed instead of stopped during a deploy.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** an image is close to a signed `.ipa` or `.apk`: one versioned file that moves from test to production without being rebuilt. The difference is that you also ship the runtime and part of the operating system, so you are now responsible for their security updates.

## How it works under the hood

### A container is a process, not a small machine

A virtual machine has its own kernel. A container shares the kernel of the host. Three Linux features create the separation:

- **Namespaces** limit what the process can see: its own process list, network and mounts.
- **Cgroups** limit what it can use: memory and CPU.
- A **layered filesystem** gives it the files of the image, plus one thin writable layer on top.

The writable layer disappears when the container is removed. So data that must survive goes to a database, object storage or a **volume**, which is a folder managed outside the container.

### Layers and the build cache

Each `RUN`, `COPY` and `ADD` instruction creates a **layer**: the files that changed in that step. Layers never change after they are built. Images that start from the same base share its layers on disk and over the network.

Before it runs an instruction, the builder asks: did I do exactly this before, on top of exactly the same layers?

| Instruction | The cached layer is reused when |
| --- | --- |
| `RUN` | The command text is the same |
| `COPY`, `ADD` | The content of the copied files is the same |
| Any | Every instruction before it was reused too |

The last row is the important one. **After the first miss, everything below it is built again.** So put what changes rarely at the top and what changes in every commit at the bottom.

```mermaid
flowchart TD
  A["Base image: changes monthly"] --> B["uv.lock: changes weekly"]
  B --> C["Install dependencies: slow"]
  C --> D["Your code: every commit"]
  D --> E["Install your package: fast"]
```

The `RUN` row of the table has a hidden effect too. `RUN apt-get upgrade` looks the same every day, so the cached layer from last month is reused and no update happens.

### Deleting a file does not make the image smaller

A later layer can only hide a file from an earlier one. The bytes are still in the image, and anyone who has the image can read them. This matters for size, and even more for secrets.

So clean up in the same `RUN` that created the mess, or use a multi-stage build.

### Multi-stage builds

A Dockerfile may have several `FROM` lines. Each one starts a new stage, and only the last stage becomes the image. The first stage holds compilers and uv. The last one copies only the finished virtual environment.

### PID 1 and signals

The first process in a container has process id 1, and Linux treats PID 1 in a special way: **a signal that it has no handler for is ignored**. For a normal process, `SIGTERM` without a handler means "die".

`docker stop` sends `SIGTERM` to PID 1, waits 10 seconds, then sends `SIGKILL`. Two common mistakes follow:

- **Shell form.** `CMD uvicorn shop.main:app` starts `/bin/sh -c "..."`. On a Debian base, the shell is PID 1 and your server is its child. The shell doesn't pass the signal on, so Uvicorn never hears about the shutdown.
- **A plain script.** A worker script with no signal handler, running as PID 1, ignores `SIGTERM`.

Both end in the same way: ten seconds of waiting, then a hard kill in the middle of requests or jobs.

Use the **exec form**, a JSON array: `CMD ["uvicorn", "shop.main:app"]`. There is no shell, so Uvicorn is PID 1, and it has its own handlers.

PID 1 also has to clean up finished child processes. If your app starts many subprocesses, run the container with `docker run --init`, which puts a very small init program in front.

### Which base image?

| Base | Size to download | Good for |
| --- | --- | --- |
| `python:3.14-slim-trixie` | about 44 MB | The default choice |
| `python:3.14-trixie` | about 417 MB | Build stages that need compilers |
| `python:3.14-alpine` | about 18 MB | Pure Python apps, with care |
| Distroless Python | small, no shell | Strict security, separate debug image |

These are compressed sizes for x86-64 in December 2026. `trixie` is Debian 13. Write it in the tag: `3.14-slim` alone moves to a new Debian release one day, and that can break a build.

**Alpine** uses another C library, musl, where Debian uses glibc. Compiled Python packages need a separate wheel for it (`musllinux`). Many big packages publish one now, but if yours doesn't, the build compiles C or Rust code from source. That is slow and needs compilers. For most services the 26 MB are not worth it.

**Distroless** images have no shell and no package manager. An attacker has fewer tools, and so do you at 3 a.m. Also check the Python version: it is the one of the Debian release, not the one you choose.

## Code examples

### Seeing the cache rule

A small model of the builder. The key of a layer depends on the key before it, on the instruction and on the files:

```python
import hashlib


def build(steps, files, cache):
    """Return the steps that had to run. `cache` keeps keys between builds."""
    key, ran = "", []
    for instruction, inputs in steps:
        content = "".join(files[name] for name in inputs)
        key = hashlib.sha256(f"{key}{instruction}{content}".encode()).hexdigest()
        if key not in cache:
            cache.add(key)
            ran.append(instruction)
    return ran
```

Now build twice with two orders of the same Dockerfile. Between the builds only the code changes:

```python
naive = [("COPY . .", ["code", "lock"]), ("RUN uv sync", [])]
better = [
    ("COPY uv.lock .", ["lock"]),
    ("RUN uv sync", []),
    ("COPY src src", ["code"]),
]

for name, steps in [("naive", naive), ("better", better)]:
    cache = set()
    build(steps, {"code": "v1", "lock": "a"}, cache)
    print(name, build(steps, {"code": "v2", "lock": "a"}, cache))
```

```text
naive ['COPY . .', 'RUN uv sync']
better ['COPY src src']
```

In the first version, one changed line of code installs every library again.

### The build stage

This assumes a project with a `src` folder, a build backend and a committed `uv.lock`:

```dockerfile
# syntax=docker/dockerfile:1
FROM python:3.14-slim-trixie AS builder
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /bin/
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=0 UV_NO_DEV=1
WORKDIR /app

# 1. libraries only: rebuilt when these two files change
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --locked --no-install-project

# 2. our own package: rebuilt on every commit, takes a second
COPY . .
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-editable
```

Line by line, the parts people ask about:

- `--mount=type=cache` keeps uv's download cache between builds. It is not part of the image. When the lock file changes, only the new packages are downloaded.
- `--mount=type=bind` lets the step read two files without making a `COPY` layer.
- `UV_COMPILE_BYTECODE=1` creates the `.pyc` files now, so the first start is faster. The container user often can't write them later.
- `UV_PYTHON_DOWNLOADS=0` forces uv to use the Python of the image. Both stages must have the same one.
- `--no-editable` installs your package into the environment as real files, so the final image doesn't need the source folder.

### The final stage

```dockerfile
FROM python:3.14-slim-trixie
RUN groupadd --system --gid 999 app \
 && useradd --system --gid 999 --uid 999 --no-create-home app
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1
WORKDIR /app

COPY --from=builder /app/.venv /app/.venv
COPY alembic.ini ./
COPY migrations ./migrations

USER 999:999
EXPOSE 8000
CMD ["uvicorn", "shop.main:app", "--host", "0.0.0.0", "--port", "8000"]
```

- The environment must be copied to the **same path**. Its scripts contain the full path `/app/.venv/bin/python`.
- The files belong to root, and the app runs as user 999. So a bug in the app can't change its own code.
- A number in `USER` helps on Kubernetes. Its `runAsNonRoot` check can't verify a name.
- `--host 0.0.0.0` is needed because `127.0.0.1` inside the container is only the container itself.
- `PYTHONUNBUFFERED=1` sends each line of output at once. Without it the last logs before a crash can be lost.
- `EXPOSE` is only documentation. Publishing a port is `docker run -p 8000:8000`.

### Keep the context small

The builder first receives your project folder, called the **build context**. `.dockerignore` keeps things out of it:

```text
.git
.venv
**/__pycache__
.env*
tests
Dockerfile
compose.yaml
```

`.venv` is important: `COPY . .` would copy a macOS environment over the Linux one. `.env*` is more important: it would put your local secrets into a layer.

### A health check without curl

The slim image has no `curl`. Python can do it:

```python
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer


class App(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.path == "/healthz" else 503)
        self.end_headers()

    def log_message(self, *args):
        pass


server = HTTPServer(("127.0.0.1", 0), App)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}"

# this call is the whole check: urlopen raises on 4xx, 5xx and timeouts
print(urllib.request.urlopen(f"{base}/healthz", timeout=2).status)  # -> 200
try:
    urllib.request.urlopen(f"{base}/broken", timeout=2)
except OSError as e:
    print(e)  # -> HTTP Error 503: Service Unavailable
```

Put the `urlopen` line in a small module, `shop/healthcheck.py`, with port 8000. An exception makes Python exit with code 1, and that is what Docker looks at:

```dockerfile
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s \
  CMD ["python", "-m", "shop.healthcheck"]
```

Know its limits. Docker alone only **marks** the container as unhealthy and doesn't restart it. Compose uses the status for start order. Kubernetes ignores `HEALTHCHECK` completely and uses its own probes.

### A worker that stops when asked

A web server has signal handlers. Your own worker script needs them:

```python
import os
import signal
import threading

stop = threading.Event()
signal.signal(signal.SIGTERM, lambda signum, frame: stop.set())

jobs = iter(range(100))
while not stop.is_set():
    job = next(jobs)
    print("finished job", job)
    if job == 1:
        os.kill(os.getpid(), signal.SIGTERM)  # what `docker stop` does
    stop.wait(0.01)  # an interruptible sleep between jobs

print("clean exit")
```

```text
finished job 0
finished job 1
clean exit
```

The handler only sets a flag. The loop finishes the current job and then leaves.

### Compose for local development

**Compose** starts several containers with one command. First the database, with a check that says when it is ready:

```yaml
services:
  db:
    image: postgres:19-trixie
    environment:
      POSTGRES_PASSWORD: dev-only
      POSTGRES_DB: shop
    volumes: ["pgdata:/var/lib/postgresql"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U postgres -d shop"]
      interval: 2s
      timeout: 3s
      retries: 15

volumes:
  pgdata:
```

Then migrations run once, and the API starts only after they succeed:

```yaml
x-app: &app
  build: .
  environment:
    DATABASE_URL: postgresql+asyncpg://postgres:dev-only@db:5432/shop

services:
  migrate:
    <<: *app
    command: ["alembic", "upgrade", "head"]
    depends_on:
      db: { condition: service_healthy }
  api:
    <<: *app
    ports: ["127.0.0.1:8000:8000"]
    depends_on:
      migrate: { condition: service_completed_successfully }
    develop:
      watch:
        - { action: rebuild, path: ./src }
```

- The host name is `db`, the service name. `localhost` would mean the API container itself.
- `127.0.0.1:8000:8000` opens the port only on your machine. `8000:8000` opens it to the whole network.
- `docker compose watch` rebuilds when code changes. With good layer order it takes a few seconds.

> [!WARNING]
> Since version 18 the Postgres image stores data in a folder named after the version, and the volume belongs at `/var/lib/postgresql`. Older examples use `/var/lib/postgresql/data`. Copied to a newer image, that line leaves you with a database that doesn't start.

## Pitfalls and interview traps

> [!TRAP]
> **A secret in `ARG`, `ENV` or a copied file.** All of them stay in the image, even if a later step deletes them. For a private package index use a secret mount: `RUN --mount=type=secret,id=index_token,env=UV_INDEX_CORP_PASSWORD uv sync ...`. It exists only during that step.

> [!TRAP]
> **`&&` in front of the server.** `CMD alembic upgrade head && uvicorn ...` has a shell as PID 1, so signals are lost. It also runs the migration once per container. Run migrations as a separate step. If you really need a start script, end it with `exec uvicorn ...`, so that the server replaces the shell.

> [!TRAP]
> **`exec format error` on the server.** A Mac with Apple silicon builds ARM images by default, and the server is often x86-64. Build with `docker buildx build --platform linux/amd64`, or better, let CI build.

> [!TRAP]
> **Deploying `latest`.** You can't tell what is running, and you can't go back. Tag images with the git commit and deploy exactly that tag or its digest.

> [!TRAP]
> **"Containers are isolated, so root is fine."** Root in the container is root for the shared kernel too, unless user namespaces are used. With a kernel bug or a careless mount, it can become root on the host.

## Interview questions

### Q1. What is the difference between an image and a container?

An image is a read-only package: files in layers, plus settings such as the start command, environment and user. A container is a running process created from it, with one writable layer on top. From one image I can start a hundred containers.

The writable layer is temporary. When the container is removed, it is gone. So the app must not keep uploads or a SQLite file inside. I treat containers as replaceable: state goes to Postgres, Redis or object storage.

This is also why nobody should fix a problem inside a running container. The change disappears with the next deploy. The fix belongs in the Dockerfile.

### Q2. How is a container different from a virtual machine?

A virtual machine has its own kernel on virtual hardware. It is strongly isolated, needs more memory, and usually starts in many seconds. A container is a process on the host's kernel. Namespaces limit what it sees, and cgroups limit what it uses. It starts in well under a second and costs little more than the process itself.

The price is weaker isolation, because all containers share one kernel. That is fine for my own services. For code from strangers I would add a stronger border, such as a small virtual machine per task or gVisor.

In practice we use both: the cloud gives us virtual machines, and containers run on them.

### Q3. Our build takes six minutes, even for a one-line change. How do you fix it?

I look at the order of the Dockerfile first. If `COPY . .` stands before the install step, every code change invalidates the layer cache and all libraries install again. I copy only `pyproject.toml` and `uv.lock` first, install the dependencies, and copy the code after that.

Then I add a cache mount for uv, so that a change in the lock file downloads only the new packages.

Next is `.dockerignore`. A large `.git` or `.venv` makes the context slow to send and can invalidate the cache for no reason.

Finally I check CI. A fresh runner has an empty cache, so a perfect Dockerfile is still slow there until the cache is stored in the registry or in the CI system.

### Q4. What does a multi-stage build give you?

It separates what I need to build from what I need to run. The first stage has uv, and compilers if a package needs them. The last stage starts from a clean slim image and copies only the virtual environment.

The result is smaller, so it is pulled faster when a new server starts. It is also safer: no compiler, no package manager of ours, no source folder, no build secrets in old layers.

For Python there are two rules. Both stages need the same Python version and the same Debian release, because compiled packages depend on them. And the environment has to be at the same path, because its scripts contain that path.

### Q5. Slim, Alpine or distroless?

My default is `slim`. It is Debian with glibc, so the normal `manylinux` wheels work, and it is small enough.

Alpine is smaller by about 26 MB, but it uses musl. If one dependency has no `musllinux` wheel, the build compiles it from source. I have to add compilers, and builds get slow. I would use it when all dependencies are known to work and size really matters.

Distroless removes the shell and the package manager. This reduces what an attacker can use and what a scanner reports. But I can't open a shell in it, the Python version follows Debian, and the team needs another way to debug.

Size is mostly decided by the libraries anyway. pandas and its friends weigh much more than the base image.

### Q6. What is wrong with this Dockerfile?

```dockerfile
FROM python:latest
COPY . .
ENV DB_PASSWORD=hunter2
RUN pip install -r requirements.txt
CMD uvicorn main:app
```

Many things, in this order of importance:

- The password is in the image, for everyone who can pull it. It must come from the environment at run time, and this one must be changed now.
- `CMD` uses the shell form, so Uvicorn doesn't get `SIGTERM` and every deploy kills requests.
- Uvicorn listens on `127.0.0.1`, so nobody outside the container can reach it.
- It runs as root.
- `COPY . .` before the install breaks the cache, and without `.dockerignore` it can also copy `.env`.
- `latest` gives another Python version one day without warning, and `requirements.txt` may have no exact versions. The same commit can produce two different images.
- The full image is about ten times larger to download than slim.

### Q7. During every deploy the container takes ten seconds to stop, and some requests fail. Why?

Ten seconds is the default time between `SIGTERM` and `SIGKILL` in Docker, so I am quite sure the process ignores `SIGTERM`.

The most common cause is the shell form of `CMD`, or a start script that calls the server without `exec`. The shell is PID 1 and doesn't forward signals. I check with `docker exec <name> cat /proc/1/cmdline`. If it shows `sh`, that is the bug.

The second cause is a script without a handler. For PID 1 the kernel ignores signals that have no handler, so even plain Python doesn't stop.

If PID 1 is Uvicorn and it is still slow, then a long request or a WebSocket keeps it open. Then I set `--timeout-graceful-shutdown` below the limit of the platform.

### Q8. How do you handle secrets in Docker?

I split them in two: secrets for the build and secrets for the running app.

A build may need a token for a private package index. I pass it with `--mount=type=secret`. It is available in one `RUN` step and is never written to a layer. `ARG` is wrong here, because its value can be seen in the image history.

At run time the image contains no secrets at all. The platform injects them as environment variables or mounted files, from a secret manager. So the same image runs in staging and production, and rotating a password needs no new build.

If a secret was ever in an image, deleting the tag is not enough. I treat it as leaked and rotate it.

### Q9. The container is killed and the exit code is 137. What do you do?

137 is 128 plus 9, so the process got `SIGKILL`. There are two usual senders. One is the kernel, because the container passed its memory limit. The other is `docker stop` after the waiting time.

`docker inspect` shows `OOMKilled`. False isn't proof, so I also search the host's kernel log for `Memory cgroup out of memory`. If it was memory, I look at the memory over time. A slow climb is a leak. A sudden jump is one large request or a job that loads a whole file. A high level from the start is often too many workers: each one is a full copy of the app.

Then I fix that cause and set the limit with some room. I would not simply double it, because a leak only takes longer to reach the new limit.

If both say no and it happens during deploys, it is the signal problem. A clean stop after `SIGTERM` gives 0 or 143.

### Q10. How do you know that the image you tested is the one in production?

I build once. CI builds the image from a commit, tests and scans it, and pushes it with the commit hash as its tag. Staging and production use that same image. Only the configuration is different.

A tag can be moved, so the strict version is the **digest**, a hash of the content, such as `shop@sha256:...`. If I deploy the digest, nobody can replace the content behind it.

I also make the app say who it is. The build passes the commit hash, and the health endpoint or the logs show it. Then in an incident the first question, "which version is running?", has an answer in seconds.

> [!SENIOR]
> Mention the other side of pinning. If you pin the base image by digest, you also stop getting its security fixes. So pinning needs a bot that opens an update pull request, and somebody who merges it.

### Q11. How do you make a container more secure?

I start with what matters most: a non-root user, no secrets in the image, and a small base that is rebuilt often. Most findings of a scanner are old system packages, and a weekly rebuild on a fresh base fixes many of them without work.

Then I reduce rights at run time: a read-only filesystem with a temporary folder for `/tmp`, no Linux capabilities, and no new privileges.

```bash
docker run --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges --memory 512m shop:4f2c9e1
```

I scan in CI and stop the build for critical problems that have a fix. Without the "has a fix" rule, people learn to ignore the scanner.

And I never mount the Docker socket into an app container. Whoever has that socket controls the host.

### Q12. One process per container: why, and when do you break the rule?

The platform watches PID 1. If the container has one job, then "the process died", "restart it" and "it needs more memory" all have a clear meaning. API, worker and scheduler can be scaled separately, and logs don't mix.

I use one image for all three and change only the command. So the worker always has the same code as the API.

Two exceptions are fine for me. Uvicorn with several workers on one plain server is several processes, but it is one service with one supervisor. And a small helper that belongs to the app, such as a log shipper, can run next to it, although I prefer a second container.

What I avoid is a process manager that runs Nginx, the API and Redis in one container. When Redis dies there, the platform sees a healthy container.

### Q13. The team has 40 services, each with its own Dockerfile, all a bit different. What would you do?

First I would measure if it hurts: build times, scanner results, how many run as root, how many have old Python. That gives an order and an argument.

Then I'd offer one good template with the project generator: multi-stage, uv, non-root, exec form. I'd move two services with their owners, so the template meets reality, and write down what we learned.

A shared company base image is the next step. It helps with certificates and quick security updates. The risk is that one team becomes the bottleneck and the image grows with everyone's wishes. So it needs an owner, versions and automatic update pull requests.

Rules go into CI as a linter such as `hadolint`, first as warnings, later as errors for new services. I wouldn't force a rewrite of services that nobody touches, except for the ones running as root and reachable from the internet.

### Q14. When would you not use Docker?

When it solves no problem I have. One API on one server with systemd, uv and a lock file works well, uses less memory, and has fewer parts to learn. uv even brings the right Python version. Serverless platforms often accept plain code too.

I'd choose containers when several people or services share servers, when system libraries matter, when the platform expects images, or when we need fast scaling and rollback.

The cost is real: a registry, base image updates, network rules, and debugging one level deeper. For a small product I would start simple. Since the app reads its configuration from the environment and starts with one command, adding a Dockerfile later is an afternoon of work.

## Problem solving

### Problem 1: The 1.4 GB image

A service with FastAPI and SQLAlchemy has an image of 1.4 GB. Its Dockerfile uses `python:3.14`, installs `build-essential`, runs `pip install`, and then has the line `RUN apt-get purge -y build-essential && rm -rf /root/.cache`. The size didn't change after that line was added. Explain why, and bring it down.

#### Solution

The purge runs in its own layer. It can only hide the files of the earlier layers, and their bytes stay in the image. So the line even adds a little.

First look, don't guess. `docker history shop:latest` shows the size of each layer, and `docker run --rm shop:latest du -sh /app /usr/lib` shows what is inside.

Then, in order of effect:

1. **Base image.** The full image has compilers and headers for many languages. Slim removes most of it.
2. **Multi-stage.** Compilers live only in the first stage. The final stage gets the virtual environment.
3. **No dev dependencies.** `UV_NO_DEV=1` leaves out pytest, mypy and their friends.
4. **`.dockerignore`.** Check that `.git`, test data and local files are out.
5. **The libraries themselves.** `du -sh .venv/lib/python3.14/site-packages/* | sort -h | tail` often shows one large package that is used in one place.

Do steps 1 and 2 first and measure again. In a typical API without data science packages they do most of the work. Then stop: going from 200 MB to 150 MB changes nothing that a user or a teammate can feel.

### Problem 2: It works in Compose, but not on the first start

A developer clones the project and runs `docker compose up`. The API exits with `connection refused` to Postgres. The second `up` works. A teammate suggests `sleep 10` in the start script. What is happening, and what do you propose?

#### Solution

On the first start Postgres creates its data folder, which takes a few seconds. `depends_on: [db]` waits only until the container is **started**, not until the database accepts connections. On the second start the data exists, so Postgres is faster.

`sleep 10` is a guess. It is too short on a slow laptop and a waste on a fast one. It also needs a shell script, which brings back the signal problem.

Fix the order with facts:

- Give `db` a `healthcheck` with `pg_isready -h 127.0.0.1`. Without `-h` it can say yes to the temporary server of the first start.
- Use `depends_on` with `condition: service_healthy`.
- Run migrations in a separate one-time service, and let the API wait for `service_completed_successfully`.

Then add the part that matters in production, where no Compose file helps. The database can restart at any time, so the app must survive it. Use `pool_pre_ping=True` on the engine, answer `503` quickly while the database is away, and recover without a restart when it is back. Start order is a comfort for development. Reconnecting is a requirement.

## Recap

- An image is a versioned package of files and settings. A container is a normal process with limits.
- After the first cache miss, every later layer is rebuilt. Install dependencies before you copy the code.
- A later layer can't remove bytes or secrets from an earlier one. Use multi-stage builds and secret mounts.
- Use the same base in both stages, copy the environment to the same path, and run as a numeric non-root user.
- Use the JSON form of `CMD`. PID 1 ignores signals without a handler, and a shell doesn't pass them on.
- `slim` is the default base. Alpine needs `musllinux` wheels, distroless has no shell.
- Exit code 137 means `SIGKILL`: out of memory, or a stop that took too long.
- Build once, tag with the commit, and deploy the same image everywhere.
