---
title: Images and Dockerfiles
summary: "What an image is made of, why one chown can add 114 MB, and Dockerfiles for Node, Go and Java that build fast, stay small, stop cleanly and leak nothing."
level: core
tags: [docker, dockerfile, buildkit, images, multi-stage]
checked: 2026-12-27
---

## Overview

A pull request with the title "Don't run as root" gets three quick approvals. It adds two lines at the end of a Node service's Dockerfile:

```dockerfile
RUN chown -R node:node /app
USER node
```

The next deploy takes longer. `docker history` shows where the time went:

```text
114MB   RUN /bin/sh -c chown -R node:node /app
36.9kB  COPY . .
147MB   RUN /bin/sh -c npm ci
```

Not one byte of content changed, and the image grew by 114 MB. A layer stores whole files, and a file with a new owner is a new file. So every file in `node_modules` is now in the image twice.

A **Dockerfile** is a list of steps, and each step that touches files leaves a **layer**: the set of files that it changed. An **image** is those layers plus a small settings file. Nearly every question about slow builds, large images and leaked secrets becomes easy once you ask: "what did this step write, and when does it have to run again?"

Interviewers love this subject because they can put ten lines on the screen and ask what's wrong. They look for cache order, multi-stage builds, signals, secrets and the right base image. The Docker topic in the Python track shows a complete Python image with uv. This page covers the machinery below and the other languages.

## How it works under the hood

### An image is a list of hashes

There's no single "image file". A registry holds small documents that point to each other:

```mermaid
flowchart TD
  I["Index: one entry per platform"] --> M["Manifest for linux/amd64"]
  M --> C["Config: command, user, environment"]
  M --> L["Layers: compressed archives"]
```

Each arrow is a **digest**: the SHA-256 hash of what it points to. This has useful results:

- The digest of the index covers everything below it. Change one byte in a layer and the digest changes.
- A layer that the server already has is never downloaded again, whichever image it came with.
- `docker pull` on an ARM server and on an x86 server can use the same name and get different content.

### A layer stores whole files

A step's layer holds each file that it added or changed, complete, and a marker for each file that it deleted. That gives three rules:

- `chown`, `chmod` and even `touch` copy the file into a new layer.
- `rm` in a later step makes nothing smaller, and the old bytes can still be read.
- Creating and deleting in **one** `RUN` leaves nothing behind.

The repair for the pull request above is to give files the right owner when they arrive. `COPY --chown=node:node` does it without a second copy. Even better is to leave the code owned by root, because an app that can't write its own code is harder to abuse. It needs read access only.

### When a step runs again

The builder is called **BuildKit**. Before a step it asks if the same step already ran on the same input. For `RUN` it compares the text of the command and the `ARG` and `ENV` values that the command could read. For `COPY` it compares the content of the files. After the first miss, all steps that depend on it run again.

So the order is: base, tools, list of dependencies, install, code. On the test machine, a one-line change in a small TypeScript service took 9.5 seconds to build with `COPY . .` before `npm install`, and 3.7 seconds with the order below. A real project with hundreds of packages feels this far more.

Two consequences are asked often. `RUN apt-get upgrade` has the same text every day, so it comes from the cache and upgrades nothing. And `RUN apt-get update` in its own step gives you an old package list later, so write `apt-get update && apt-get install -y ...` in one step.

### Stages are a graph, not a list

Each `FROM` starts a **stage**. The last stage becomes the image, and it takes from the others only what you `COPY --from`. BuildKit looks at the last stage and works backwards: stages that nobody needs are skipped, and stages that don't depend on each other run at the same time.

That makes stages useful for more than size. A `test` stage can run in CI with `docker build --target test .`, from the same file and the same dependencies.

### Two sizes, and which one counts

`docker images` now prints two numbers:

```text
IMAGE           DISK USAGE   CONTENT SIZE
node:24         1.65GB       427MB
node:24-slim    333MB        83.9MB
```

**Content size** is the compressed data: what travels from the registry and what it stores. **Disk usage** also counts the unpacked files. For deploy speed, compare content size, and only the layers that change. An 84 MB image whose base is already on the server costs you the 2 MB on top.

### ENTRYPOINT and CMD

Both say what starts. `ENTRYPOINT` is the program, `CMD` is its default arguments. Whatever you type after the image name replaces `CMD` only.

| Dockerfile | `docker run img` | `docker run img list` |
| --- | --- | --- |
| `CMD ["shop"]` | `shop` | `list` |
| `ENTRYPOINT ["shop"]` and `CMD ["--help"]` | `shop --help` | `shop list` |
| `ENTRYPOINT shop` (shell form) | `shop` | `shop`, `list` is lost |

For a service I use `CMD` alone in the JSON form, so that a colleague can start a shell in the image without extra flags. For a command-line tool `ENTRYPOINT` is nicer. In Kubernetes, `command` replaces `ENTRYPOINT` and `args` replaces `CMD`.

The JSON form (**exec form**) runs the program directly. So there's no shell to replace variables: `CMD ["echo", "$P"]` prints `$P`.

### Process 1 and the ten seconds

`docker stop` sends `SIGTERM` to process 1, waits ten seconds and then sends `SIGKILL`. Process 1 is special: the kernel ignores a signal for which it has no handler. I built the same small Node server in different ways and stopped each one:

| How it starts | Process 1 | Time to stop | Exit code |
| --- | --- | --- | --- |
| JSON form, no handler | `node` | 10.2 s | 137 |
| JSON form, with handler | `node` | 0.1 s | 0 |
| Shell form, Debian base, with handler | `/bin/sh` | 10.1 s | 137 |
| Shell form, Alpine base, with handler | `node` | 0.1 s | 0 |
| JSON form, no handler, `--init` | `docker-init` | 0.1 s | 143 |

Rows 3 and 4 are the interesting pair. Alpine's shell replaces itself with a single simple command, Debian's doesn't. So the same Dockerfile line stops cleanly on one base and is killed on the other. Don't depend on it: use the JSON form **and** handle `SIGTERM`.

A handler matters more than the ten seconds. It's what lets the server finish the requests it already accepted.

## Code examples

### Node: three stages

```dockerfile
# syntax=docker/dockerfile:1
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

FROM deps AS build
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER 1000
EXPOSE 8080
CMD ["node", "dist/server.js"]
```

- `npm ci` installs exactly the lock file and fails if it doesn't match `package.json`. `npm install` may change versions.
- The **cache mount** keeps npm's downloads between builds, outside the image. When the lock file changes, only new packages are fetched.
- `npm prune --omit=dev` removes TypeScript, the linter and the test runner before the copy.
- `CMD` calls `node`, not `npm start`. With `npm` in front, npm is process 1 and passes the signal on. In my test the server stopped, but the container ended with exit code 1, which looks like a crash.

For this service, the single-stage version with `npm install` and all tools was 137 MB to download. This one is 84 MB, and nearly all of it is the base.

### The ignore file

`.dockerignore` decides what the builder may see at all. For Node it's short and important:

```text
.git
node_modules
dist
.env*
Dockerfile*
```

Without the second line, `COPY . .` puts your laptop's `node_modules` over the ones from the image, with binaries for the wrong system. Without `.env*`, your local passwords are in a layer.

### Go: a binary and almost nothing else

```dockerfile
# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod ./
RUN go mod download
COPY . .
ARG TARGETOS TARGETARCH
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w" -o /out/shop .

FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/shop /shop
EXPOSE 8080
ENTRYPOINT ["/shop"]
```

Add `go.sum` to the first `COPY` once you have dependencies. The result is 3.4 MB to download. The build image is 76 MB, and none of it is in the result.

`CGO_ENABLED=0` makes a program that needs no C library, so it runs on an empty base. Why not `FROM scratch`, which is really empty? The distroless base adds the things you'd otherwise miss one by one: root certificates for HTTPS, time zone data, a user that isn't root, and `/tmp`.

There's no shell inside. `docker exec shop sh` answers `"sh": executable file not found`. Then you enter from the host with `nsenter`, or attach a debug container in Kubernetes.

### Java: ship a runtime, not a compiler

```dockerfile
FROM eclipse-temurin:25-jdk AS build
WORKDIR /src
COPY Shop.java ./
RUN javac -d /out Shop.java
RUN jlink --add-modules java.base,jdk.httpserver \
      --strip-debug --no-man-pages --no-header-files \
      --compress zip-6 --output /jre

FROM debian:13-slim
COPY --from=build /jre /opt/jre
COPY --from=build /out /app
USER 10001
CMD ["/opt/jre/bin/java", "-XX:MaxRAMPercentage=75", "-cp", "/app", "Shop"]
```

`jlink` builds a Java runtime with only the modules you name. For this tiny server the image is 53 MB to download. With the ready-made `eclipse-temurin:25-jre` as the last stage it's 117 MB.

Is it worth it? For one service, often not: the ready-made runtime gets security updates with a simple rebuild, and `jlink` needs the right module list. The step that always pays is not shipping the JDK.

In a real project, the build stage runs Maven or Gradle with a cache mount for `/root/.m2` or `/root/.gradle`. Copy the libraries and your own classes as two layers. A single fat jar of 80 MB is sent again for every changed line.

Two Java details for operations: exit code 143 after `docker stop` is a clean stop here, because the JVM runs its shutdown hooks and then reports the signal. And give the heap a share of the limit, as in the last line, because the default is a quarter.

### A secret that isn't in the image

A build that needs a token is where secrets leak. BuildKit even warns about the common way:

```text
SecretsUsedInArgOrEnv: Do not use ARG or ENV instructions
for sensitive data (ARG "NPM_TOKEN") (line 3)
```

I built that version with a harmless value and deleted the file in the next step. `docker history --no-trunc` still printed `ARG NPM_TOKEN=tok_harmless_example`, and the deleted `.npmrc` was complete in its layer. The right way:

```dockerfile
# syntax=docker/dockerfile:1
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN --mount=type=secret,id=npm_token,env=NPM_TOKEN npm ci
```

```bash
export NPM_TOKEN      # set by the CI system, never typed here
docker build --secret id=npm_token,env=NPM_TOKEN -t shop .
```

The committed `.npmrc` holds a line that ends in `_authToken=${NPM_TOKEN}`, and npm fills in the variable when it runs. The value exists for one step and is in no layer and no history. A secret can also come from a file with `src=`, but then a newline at the end of the file becomes part of the token.

### Two processors, one name

Laptops are often ARM, and many servers are too, because they are cheaper to rent. One command builds both and pushes one index:

```bash
docker buildx build --platform linux/amd64,linux/arm64 \
  -t registry.example.com/shop:4f2c9e1 --push .
```

There are two ways to get the second one. **Emulation** runs the other processor's programs through QEMU: it works for everything and is slow for compilers. **Cross-compiling** runs the compiler natively and only changes its output.

The Go file above does the second. `--platform=$BUILDPLATFORM` keeps the build stage on your own processor, and `TARGETARCH` tells Go what to produce. Both platforms together took 11 seconds. For languages that can't cross-compile, build each platform on its own native runner and join them with `docker buildx imagetools create`.

### The same input, the same digest

Build one commit twice and you normally get two digests, because layers contain file times. If you want to prove that an image came from a commit, make the build **reproducible**:

```bash
docker buildx build --no-cache --provenance=false \
  --build-arg SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) \
  -o type=oci,dest=shop.tar,rewrite-timestamp=true .
```

Two such builds of the Go service gave the same digest. Without the two time settings, they didn't. It also needs fixed inputs: a base image pinned by digest and a lock file. A step like `apt-get install curl` takes today's version, so it breaks the promise.

> [!SENIOR]
> Few teams need equal digests. Most need the smaller promise: a rebuild next month doesn't surprise anyone. Pin the base as `node:24-slim@sha256:...`, commit lock files, and let a bot open the update requests. Then say what it costs: somebody must merge them, or your pinned base collects security holes.

## Pitfalls and interview traps

> [!TRAP]
> **`chown -R` or `chmod -R` as its own step.** It copies every file it touches into a new layer. Set the owner with `COPY --chown`, or switch the user before the install step.

> [!TRAP]
> **`EXPOSE` opens a port.** It doesn't. It's a note for readers and tools. `-p` publishes a port, and the app must listen on `0.0.0.0`. If it listens on `127.0.0.1` inside the container, `curl localhost` on the server says `Connection reset by peer`, and a client outside gets `Connection refused`.

> [!TRAP]
> **Build secrets in `ARG`.** They look temporary and are saved in the image's history. Everyone who can pull the image can read them. Use a secret mount, and change any token that was ever in an `ARG`.

> [!TRAP]
> **"Alpine is always the best small base."** It uses musl, a different C library. Node and Python packages with compiled parts may need other builds, and DNS and memory behave slightly differently. Choose it after a test. For a static Go binary the question doesn't exist.

## Interview questions

### Q1. What is a container image layer, and why should I care?

A layer is the set of files that one build step added, changed or deleted, packed as a compressed archive and named by its hash. An image is a list of layers plus a config with the command, user and environment.

I care for three reasons. Speed: a layer that didn't change is taken from the cache in a build and isn't downloaded again in a deploy. Size: a layer stores whole files, so changing the owner of a large folder doubles it, and deleting in a later step saves nothing. And secrets: a file that a later layer deleted is still in the earlier one.

So I order steps from "changes rarely" to "changes always", clean up in the same step, and use several stages so the final image has only what runs.

### Q2. What is the difference between ENTRYPOINT and CMD?

`ENTRYPOINT` is the program that always runs, `CMD` is what's used when the caller gives nothing: a default command, or default arguments if there's an entrypoint. Arguments after the image name replace `CMD`. To replace the entrypoint you need the `--entrypoint` flag.

For a service I normally use only `CMD`, for a command-line tool an `ENTRYPOINT` plus `CMD ["--help"]`.

More important than the choice is the form. As a JSON array the program starts directly and is process 1. As plain text it starts through `/bin/sh -c`. Then the shell may keep process 1 and swallow the stop signal, and with a shell-form entrypoint the arguments of the caller are lost.

In Kubernetes, `command` stands for the entrypoint and `args` for the command. People mix those up a lot.

### Q3. Why use a multi-stage build?

Because building and running need different things. To build I need compilers, dev dependencies and source code. To run I need the result and a runtime. With stages, the first ones have all the tools and the last one copies only the output.

The effect depends on the language. A small Go service goes from a build image of 76 MB to about 3 MB. A Node service loses its dev dependencies. A Java service ships a runtime without the compiler.

Smaller is the visible part. The other part is safety: no compiler, no package token in an old layer, fewer packages for a scanner to report.

Stages also organise the work. I can stop at a `test` stage in CI, and BuildKit runs independent stages in parallel. The rule to remember is that compiled parts must match the final base: same C library, same processor.

### Q4. What is wrong with this Dockerfile?

```dockerfile
FROM node:24
WORKDIR /app
COPY . .
ARG NPM_TOKEN
RUN npm install
RUN npm run build
RUN rm -rf .npmrc node_modules/typescript
CMD npm start
```

The worst one first: the token is an `ARG`, so it's stored in the image history, and the `.npmrc` that a later step deletes is still in its layer. I'd use a secret mount and change the token now.

`COPY . .` comes before the install, so each code change reinstalls everything. The package files should be copied first. `npm install` should be `npm ci`, so the lock file decides.

The `rm` saves nothing, because it's a new layer. Dev tools must stay in a build stage.

At run time: it's the full image, several times larger than slim. It runs as root. `CMD` uses a shell and npm in front of Node, so signals and exit codes are unreliable.

I'd write three stages, end with `USER 1000` and `CMD ["node", "dist/server.js"]`, and add a `.dockerignore`.

### Q5. A deploy always takes ten seconds longer than it should, and a few requests fail. What do you check?

Ten seconds is Docker's default waiting time between `SIGTERM` and `SIGKILL`. So I think the process never reacts to the signal, and the last requests are cut off.

First I look at process 1 in the running container, with `cat /proc/1/cmdline`. If it's a shell, the Dockerfile uses the shell form or a start script. I change it to the JSON form, or end the script with `exec`.

If process 1 is the app, it probably has no handler. For process 1 the kernel ignores a `SIGTERM` without a handler, so even a plain Node server waits for the kill. I add one that stops accepting connections, finishes the open requests and exits.

If I can't change the program, `--init` puts a small init process in front. It passes signals on and collects dead child processes. The app then dies at once, but it still doesn't finish its requests.

### Q6. The build cache works on my laptop, but every CI build starts from zero. What can we do?

CI runners are usually fresh machines, so the local cache is empty. The cache has to live somewhere else.

BuildKit can export it. `--cache-to type=registry` with `--cache-from` stores layers next to the image. GitHub's own cache works too. With `mode=max` the layers of earlier stages are saved as well, which matters because the expensive install is there and not in the final image.

One thing surprises people: cache mounts, like npm's download folder, aren't part of that export. Only layers are. So after a lock file change, CI downloads everything again, unless the runner has a disk that survives.

If builds are frequent, I'd compare that with a builder that stays: a self-hosted BuildKit or a paid remote builder with a warm disk. Then I must look after its disk space and make sure that untrusted pull requests don't share it with release builds.

### Q7. How do you build an image for ARM and x86?

With `docker buildx build --platform linux/amd64,linux/arm64`. The result is one name that points to an index, and each server pulls the entry for its processor.

How the second one is built decides the speed. With emulation, every program in the build runs through QEMU. It's easy, and compiling can take many times longer. Languages that cross-compile, like Go, avoid that: the build stage runs on the native processor, and only the target is different. For the rest I use two native runners and join the results.

Two checks before a move to ARM servers: does every dependency with compiled parts exist for ARM, and is every base image and sidecar multi-platform? The usual error is `exec format error`, which means that the wrong architecture was started.

And I run the tests on both. A build that works isn't proof that the program does.

### Q8. Slim, Alpine, distroless or scratch: how do you choose?

I start from what the program needs. A static Go or Rust binary needs nearly nothing, so distroless static. It adds certificates, time zones and a normal user to an empty base. Real `scratch` saves about 2 MB and brings small surprises.

For Node, Python or Java my default is a Debian slim variant. It uses glibc, so compiled packages work, and people can open a shell.

Alpine is smaller but uses musl. I take it when I've tested our compiled dependencies on it.

Distroless for the language runtimes, or a hardened image, is the next step when security findings or rules demand it. The cost is debugging without a shell, so the team has to learn debug containers first.

At company level I prefer two or three bases for all services over the perfect base for each one. Shared layers, one update path, one set of findings.

### Q9. Should we pin base images by digest?

A tag like `node:24-slim` is a moving name. That's good for updates and bad for certainty: the same commit can build differently next week, and nobody sees the change in a review.

With `node:24-slim@sha256:...` the base only changes through a commit. I can see it, test it and revert it. I'd do it for production services.

The danger is the other side: a pinned base gets no security updates by itself. So I only pin together with a bot that opens an update request for each new digest, tests that run on it, and automatic merging when they pass. Without that, a floating tag and a weekly rebuild is the safer choice.

For the built image, the deploy should always use the digest or a tag that can't be moved. That's a separate question, and there I have no doubts.

### Q10. Forty teams write their own Dockerfiles. How do you raise the quality without becoming the bottleneck?

I'd look at the data first: which bases, how many run as root, how many use the shell form, average build time, size of changed layers. A linter such as hadolint and a script over all repositories give that in a day.

Then I'd offer a path that's easier than writing your own: a template per language with stages, cache, non-root user and labels, and a reusable build job in CI. For simple services, buildpacks or a language tool that needs no Dockerfile at all can be right.

Updates are the real reason to have few bases. When a hole appears in OpenSSL, I want one change that flows out as pull requests, and a page that shows who has merged it.

Rules come last and gently: warnings first, then errors for new services, exceptions with an owner and a date. I wouldn't demand that everybody uses our base. If the template is good, most teams will, and the others have to meet the same few checks.

### Q11. Can you prove which commit an image was built from?

There are three levels. The simple one is a label or tag with the commit hash. It helps people, but anybody who can push can write any label.

The second is **provenance**: the builder records which source, which base images and which parameters were used, and attaches this record to the image. BuildKit adds a minimal one by default. With a signature from the CI system, I can check that our pipeline on our repository made it. For most companies that's the right level.

The third is a reproducible build. Anyone can build the commit again and must get the same digest. It needs pinned inputs and fixed timestamps, and it catches even a hacked build server. I'd do that for software that others install and must trust, not for every internal service.

In an incident I use level one, because it's in every log line. For release decisions I trust level two.

## Problem solving

### Problem 1: The cache that never hits

A team moved `package.json` before the code, but each CI build still reinstalls everything, and even local builds do it each time. The top of the file:

```dockerfile
FROM node:24-slim
ARG BUILD_NUMBER
ENV APP_VERSION=$BUILD_NUMBER
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
```

Why, and how do you fix it?

#### Solution

`BUILD_NUMBER` is different in each build. A `RUN` can read `ARG` and `ENV` values, so BuildKit counts them as part of its input. The two package files are still `CACHED`, because `COPY` compares only files. But `RUN npm ci` has a new input every time and runs again.

With `ARG` alone it would be the same, even though `npm ci` never uses the number.

Prove it with plain output, and look at the first step that isn't `CACHED`:

```bash
docker build --progress=plain --build-arg BUILD_NUMBER=2 . 2>&1 | grep -E 'CACHED|npm'
```

Move both lines to the end, after the last expensive step:

```dockerfile
COPY . .
ARG BUILD_NUMBER
ENV APP_VERSION=$BUILD_NUMBER
```

Now only the settings change per build, and settings take no space. If CI is still slow after that, its runners start empty, and you need an exported cache.

Better still, think about who needs the number. If the platform sets `APP_VERSION` at deploy time, the image doesn't need it, and two builds of one commit can be the same image.

### Problem 2: The start script that loses jobs

A worker is started by `start.sh`, which is the `CMD`. After `docker stop`, half-processed jobs are left behind. The script:

```bash
#!/bin/bash
echo "starting $(date)"
python -m worker | tee /var/log/worker.log
```

Find the problems and rewrite it.

#### Solution

There are three:

1. **Signals.** Bash is process 1. It waits for the pipe and doesn't pass `SIGTERM` to Python. After ten seconds everything is killed.
2. **Exit code.** The result of a pipe is the result of `tee`. If Python crashes, the script still ends with 0, and the platform thinks that all is well.
3. **Log file in the container.** It grows in the writable layer until the disk is full, and it's gone with the container.

Containers log to standard output, and the platform collects it. So `tee` isn't needed, and without it `exec` is possible:

```bash
#!/bin/bash
set -euo pipefail
echo "starting $(date)"
exec python -m worker
```

`exec` replaces bash, so Python becomes process 1. The worker needs a `SIGTERM` handler that finishes the current job. Then test it like a deploy: `docker stop` must return quickly, and `docker inspect -f '{{.State.ExitCode}}'` must print 0. If one job takes longer than ten seconds, raise the waiting time with `docker stop -t 60`, or make the job able to restart.

## Recap

- An image is an index, manifests, a config and layers, all named by hash.
- A layer stores whole files. `chown -R` doubles them, and a later `rm` frees nothing.
- Order steps from rare to frequent changes. After the first miss, everything that depends on it runs again.
- Stages separate building from running. The final one gets the result, a runtime and a normal user.
- Use the JSON form and handle `SIGTERM`. Shell form behaves differently on Debian and Alpine.
- Build secrets go through `--mount=type=secret`. `ARG`, `ENV` and deleted files stay readable.
- Cache mounts stay on the builder. For fresh CI machines, export the layer cache.
- Pin bases by digest only together with a bot that updates them.
- Compare download size and changed layers, not the total on disk.
