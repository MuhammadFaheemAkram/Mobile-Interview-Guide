---
title: Registries and Image Security
summary: "Tags that move, digests that don't, what to do with 4,418 scanner findings, and how to run, sign and clean up images so that a bad day stays small."
level: senior
tags: [registry, image-security, scanning, sbom, signing]
checked: 2026-12-27
---

## Overview

Version 2.4.2 has a bug, so the team rolls back to 2.4.1. Four of the six servers are fine. The other two still show the bug, and all six say the same thing: `shop:2.4.1`. After twenty minutes somebody asks for the digest as well:

```text
server-1  shop:2.4.1  sha256:ade7b26f3009...
server-5  shop:2.4.1  sha256:4eaf5b93e281...
```

Last week someone had added the change that later broke 2.4.2, built again and pushed it to the same tag. Servers 1 to 4 had the first image on disk and didn't ask again. Servers 5 and 6 are new, so they pulled the tag and got the second one.

A **tag** is a name that can point to something else tomorrow. A **digest** is the hash of the content and can never mean anything else. Most problems with image delivery come from treating the first like the second.

A **registry** is the server that stores images and hands them out: Docker Hub, GitHub's registry, Amazon ECR and so on. Your clusters trust it completely, so it's part of your security. This page covers how images get from build to production, which base to stand on, what to do with a scanner's long list, how to run the result with few rights, and how to clean up.

Interviewers ask "your scanner reports 300 vulnerabilities, what now?" very often. They want to hear a method, not "we fix them all".

## How it works under the hood

### What a push and a pull do

A registry is a simple HTTP service. It stores **blobs**, which are layers and configs named by their hash, and **manifests**, the lists that say which blobs form an image. A tag is one small entry: name to manifest digest.

A push asks for each layer "do you have this hash?" and sends only what's missing. The manifest comes last, and then the tag points to it. So moving a tag is cheap, silent, and possible for everyone with push rights:

```text
$ docker push registry.example.com/shop:2.4.1
2.4.1: digest: sha256:ade7b26f3009...
$ docker push registry.example.com/shop:2.4.1      # another image, same tag
2.4.1: digest: sha256:4eaf5b93e281...
```

No warning, no history. A server that has the tag on its disk doesn't notice, because "I have this name" is normally enough. That's true for `docker run`, for Compose, and for Kubernetes with `IfNotPresent`, its default for every tag except `latest`.

### Names for people, digests for machines

Use both. The tag tells a person what it is, and the digest decides what runs:

```text
registry.example.com/shop:2.4.1@sha256:ade7b26f30096ab6f71b6c3bbf73e65b...
```

If both are given, the digest wins. Your pipeline gets the digest from the build and writes it into the deployment.

Then forbid overwriting. ECR, Google's Artifact Registry, Harbor, GitLab and Docker Hub can make tags **immutable**: a second push to `2.4.1` is refused. Turn it on for release tags. Moving names such as `latest` can live in a separate repository for development.

### Promotion: move the name, not the bytes

**Promotion** means that the image that passed the tests goes to the next environment, unchanged. If each environment builds its own image, production runs something that nobody tested.

```mermaid
flowchart TD
  A["CI builds once, gets a digest"] --> B["Tests and scan on this digest"]
  B --> C["Staging deploys the digest"]
  C --> D["Production deploys the same digest"]
```

Often promotion is only a commit that writes the digest into the production configuration. If you also want a separate production registry, copy the image on the server side. This took a tenth of a second in my test, because no layer moved:

```bash
docker buildx imagetools create \
  -t registry.example.com/shop:production \
  registry.example.com/shop@sha256:4eaf5b93e281...
```

A separate production registry has a real advantage: only the release pipeline can write to it, and production can pull only from it. A laptop with push rights for development can't change what production runs.

### What a scanner knows, and what it doesn't

A scanner makes a list of the packages in the image, from the package databases of the distribution and from files such as `package.json` or the build information in a Go binary. Then it compares names and versions with a list of known vulnerabilities (**CVEs**).

It does **not** know if your program ever calls the bad code. It doesn't find your own bugs. And it can't see a library that someone copied in without a package record.

I scanned some official images on 27 December 2026 with Trivy:

| Image | Findings | Critical or high | With a fix |
| --- | --- | --- | --- |
| `node:24` | 4,418 | 660 | 50 |
| `node:24-slim` | 242 | 35 | 28 |
| `node:24-alpine` | 41 | 26 | 40 |
| `debian:13-slim` | 228 | 52 | 0 |
| distroless static, Debian 13 | 0 | 0 | 0 |

Your numbers will differ next week, but the picture stays:

- **The base decides.** One word, `-slim`, removes 94% of the list. The full image has compilers and libraries for everything.
- **Most findings have no fix yet.** You can't patch `debian:13-slim` to zero today. Debian has looked at many of them and decided that they're minor or not reachable.
- **Few findings can also mean little information.** Alpine's list names only problems that it has fixed. An open one doesn't show up.

### Three hundred findings: a method

Sort before you fix. Each question makes the list shorter:

1. **Is there a fix?** Update the base and rebuild. This is routine work and should happen every week without a meeting.
2. **Do we need the package at all?** What isn't there needs no patch.
3. **Is it being used in attacks?** The American agency CISA publishes a list of vulnerabilities that attackers really use, called **KEV**. **EPSS** is a daily estimate of how likely an attack is in the next 30 days. These beat the CVSS score, which describes how bad it could be and not how likely.
4. **Can it be reached here?** A hole in an image parser matters in a photo upload service, and hardly in a batch job without input from outside.
5. **What's left gets an owner and a date,** or a written exception that ends by itself.

Question 2 gave the nicest result. In a Node service on `node:24-slim`, all 28 findings with a fix were in the packages of **npm itself**, which comes with the base. The running service starts `node` and never npm. Removing npm in the last stage took "fixable" from 28 to 0:

```dockerfile
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm \
    /usr/local/bin/npx /opt/yarn-v*
```

The image doesn't get smaller, because the files are still in a lower layer. But the program can't run them any more, and the scanner looks at the final view of the files.

### Which base to stand on

| Base | You get | You pay |
| --- | --- | --- |
| Debian or Ubuntu slim | Familiar, glibc, a shell | A long list of open findings |
| Alpine | Small, few packages | musl, test compiled parts |
| Distroless (Google) | No shell, no package manager | Debugging needs other tools |
| Hardened images | Few findings, fast patches, SBOM | A supplier you depend on |

**Hardened images** are rebuilt by a company as soon as a fix exists. In December 2026, Docker's are free in a community edition, with paid levels that promise a time for patches. Chainguard gives a few images for free and sells the rest.

Suppliers change their terms. In August 2025 Bitnami stopped publishing its free images on Docker Hub in the old way and moved the old ones to an archive without updates. Teams that pulled `bitnami/...` directly in production had an urgent project. So copy the images that you depend on into your own registry, and know what you'd use instead.

### Signatures, provenance and SBOMs

Three documents can be attached to an image. Each answers another question:

| Document | Question it answers |
| --- | --- |
| **Signature** | Did our pipeline release this, or somebody else? |
| **Provenance** | From which commit and with which builder was it made? |
| **SBOM** | What's inside? A list of all packages and versions |

A digest proves that the content is what you asked for. It doesn't prove that you asked for the right thing. That's the signature's job.

**Cosign**, from the Sigstore project, is the common tool. In CI it needs no key that could leak: the job proves who it is with a short-lived identity token, gets a certificate for a few minutes, signs, and the event is written to a public log. Docker's older system, Docker Content Trust, is at its end: it left the command line in version 29, and Docker planned to switch its server off in December 2026.

A signature that nobody checks is decoration. The check belongs where images start: an admission policy in Kubernetes that refuses images without a valid signature from your pipeline.

## In practice

### Run it with almost no rights

Even a perfect image can have a bug that lets somebody run commands. These flags decide what they can do then:

```bash
docker run -d --name shop \
  --user 10001 --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory 256m --pids-limit 200 \
  registry.example.com/shop@sha256:ade7b26f3009...
```

What the process sees inside such a container:

```text
CapEff:      0000000000000000
CapBnd:      0000000000000000
NoNewPrivs:  1
touch: /x: Read-only file system
```

- **`--user`** with a number. An intruder isn't root, and Kubernetes can check a number.
- **`--read-only`** stops tools from being written next to your code. `/tmp` stays writable, in memory.
- **`--cap-drop ALL`** removes the 14 pieces of root's power that Docker leaves by default. A web service needs none. In Docker, a normal user may even listen on port 80, so `NET_BIND_SERVICE` isn't needed for that.
- **`no-new-privileges`** makes `sudo` and similar programs useless inside.

In Kubernetes the same settings are fields of the `securityContext`, and the access control page of the Kubernetes section shows how to demand them for a whole namespace.

### A gate that people don't hate

```bash
trivy image --ignore-unfixed --severity HIGH,CRITICAL --exit-code 1 \
  registry.example.com/shop@sha256:4eaf5b93e281...
```

`--ignore-unfixed` is the important option. With it, `debian:13-slim` passes, although it has 52 high or critical findings, because nobody can do anything about them today. The Node image fails until npm is gone or updated. A gate must only stop people for something that they can change.

Scan in two places. In CI, for what's new. And every day in the registry or the cluster, for what's already running: an image that was clean in March isn't in June, although nobody touched it.

> [!NOTE]
> A scanner runs with access to your images and often to CI secrets, so it's a target. In March 2026 attackers released a changed version of Trivy and moved the tags of its GitHub Action to steal secrets. Pin the scanner by digest or commit too. The page on securing the pipeline has the details.

### Ask an image what's in it

BuildKit can attach an SBOM while it builds, and you can read it without pulling the image:

```bash
docker buildx build --sbom=true --provenance=mode=max \
  -t registry.example.com/shop:2.4.2 --push .
docker buildx imagetools inspect registry.example.com/shop:2.4.2 \
  --format '{{json .SBOM}}' \
  | jq -r '.SPDX.packages[] | "\(.name) \(.versionInfo)"'
```

```text
base-files 13.8+deb13u8
ca-certificates 20250419+deb13u1
netbase 6.5
stdlib go1.27.5
tzdata 2026f-0+deb13u1
...
```

For an image with several platforms, choose one first: `.["linux/amd64"].SPDX`.

`stdlib go1.27.5` is worth a look: a hole in Go's own library is in your binary, and only a new build removes it. When the next big hole makes the news, the question is "which of our 200 images contain it, and which of them are running?". With SBOMs in one searchable place, it takes minutes.

### Sign and verify

In a GitHub Actions job with `id-token: write`, no key is involved:

```bash
cosign sign --yes registry.example.com/shop@sha256:ade7b26f3009...

cosign verify registry.example.com/shop@sha256:ade7b26f3009... \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity \
  https://github.com/example/shop/.github/workflows/release.yml@refs/heads/main
```

The last value is the point. "Is it signed?" is a weak question, because anybody can sign. "Was it signed by the release workflow on `main` of our repository?" is the strong one. Sign the digest, never a tag.

### Pull limits and a cache of your own

Docker Hub counts pulls. In December 2026 it allows 100 in six hours for each IPv4 address without a login, and 200 for a free account. Behind one NAT address, a whole office or cluster shares those 100. The error is `429 Too Many Requests`, and it comes at the worst time: when many new nodes start at once.

- **Log in** for pulls in CI and on nodes. Paid accounts have no such limit.
- **Use a pull-through cache**: your own registry fetches an image once and serves it from then on. ECR and Harbor can do it.
- **Copy important bases** into your registry and build from there. Then an outage or a deleted image outside doesn't stop your deploys.

### Clean up without cutting the branch you sit on

Each build adds an image. Forty builds a day with 80 MB of new layers are over 1 TB a year. Registries have **lifecycle rules** for this. For ECR, "delete images without a tag, keep one":

```json
{
  "rules": [{
    "rulePriority": 1,
    "description": "Keep only one untagged image",
    "selection": {
      "tagStatus": "untagged",
      "countType": "imageCountMoreThan",
      "countNumber": 1
    },
    "action": { "type": "expire" }
  }]
}
```

Use this rule only with immutable tags. If a tag can move, the old image loses its name, and the rule deletes it while servers still run it by digest.

The other danger is a rule that only counts. "Keep the newest 50" deletes the image of a service that nobody deployed for months. It runs happily until its node is replaced. Then the new node can't pull, and the service is down because of a cleanup two weeks ago. So keep releases by their own tag pattern, and compare with what's running before you delete.

If you run a registry yourself, deleting is only the first half. On a test registry I deleted all images, and the storage stayed at 87 MB. Only after `registry garbage-collect` was it 0.3 MB. Run that while nobody pushes, because it can remove layers of a push that isn't finished.

## Pitfalls and interview traps

> [!TRAP]
> **"We deploy version tags, not latest, so we know what runs."** Only if the registry refuses to overwrite them. Otherwise `2.4.1` is as movable as `latest`, just with more confidence.

> [!TRAP]
> **Zero findings means secure.** The scanner compares package lists. It says nothing about your own code, about secrets in the image, or about a program that was copied in without a package record.

> [!TRAP]
> **Blocking every critical finding.** If there's no fix, the build is red and nobody can make it green. People then add a general exception, and that one also hides the finding that mattered.

> [!TRAP]
> **Signing everything and verifying nothing.** The signature protects only at the place where something refuses to start without it.

> [!SENIOR]
> Talk about time, not about counts. "From a published fix to all production services: 4 days, and it was 60" is a number that shows real security. "We have 312 open findings" says nothing, because it changes with the scanner and the base. Then name how you got there: few bases, automatic update requests, rebuilds every week, and a list of what runs.

## Interview questions

### Q1. What is the difference between a tag and a digest?

A tag is a name in a registry that points to an image, and it can be moved. A digest is the SHA-256 hash of the image's manifest. If any byte changes, it's another digest. So a tag says what somebody meant, and a digest says exactly what it is.

The difference shows in incidents. Two servers can both run `shop:2.4.1` and have different code, because one pulled before the tag was moved and the other after. With an image already on disk, most systems don't ask the registry again.

I use tags for people and digests for deployment. The pipeline takes the digest that the build returned and writes it into the manifest. And I switch on immutable tags in the registry, so a release number can't be overwritten even by mistake.

### Q2. How do you move an image from test to production?

I build it once, and from then on it doesn't change. CI builds from a commit, pushes, and gets the digest. Tests, scan and staging all use that digest. Promotion is then a small change in the production configuration that names the same digest, with an approval where we need one.

Everything that differs between environments, like addresses and passwords, comes from outside at start time. If somebody says "but production needs another build", there's usually a setting baked into the image that should be a variable.

With higher demands I use a second registry for production. Only the release pipeline may copy into it, and production can pull only from there.

The benefit appears in a rollback: the previous digest is still there, it was tested, and nothing has to be built while the site is down.

### Q3. The scanner reports 300 vulnerabilities in your image. What do you do?

I don't start with number one. I sort.

First, which of them have a fix? Those usually disappear with a newer base image and a rebuild, and that should be a weekly routine. Second, which packages do we need at all? Often most of the list comes from tools in a full base image. A slim or distroless base, or removing a package manager from the last stage, takes away a large part.

For the rest I look at risk: is it on CISA's list of exploited vulnerabilities, what's its EPSS value, and can someone reach the code in our service? A critical score in a library that we never call can wait. A medium one in the parser for uploads maybe can't.

What stays gets an owner and a date, or an exception with an end date. In CI I block only high and critical findings that have a fix. And I scan running images every day, since new findings appear for old images.

### Q4. What makes distroless or hardened images more secure, and what do they cost?

They contain less. No shell, no package manager, few libraries. So there are fewer packages that can have a hole, and somebody who gets in finds no tools. It isn't a wall, though: the attacker still has whatever the program itself can do.

Hardened images go one step further. A supplier rebuilds them quickly when a fix appears, signs them and adds a package list. That moves work from my team to theirs.

The costs: debugging without a shell needs other habits, such as debug containers. Builds that install packages in the last stage have to be changed. And I depend on a supplier, whose terms can change, as Bitnami's users saw in 2025.

I'd choose them for services on the internet and where an auditor counts findings. For an internal tool, a slim Debian with weekly rebuilds is fine.

### Q5. Why should a container not run as root if it's isolated anyway?

Because the isolation is made for a normal case, and root helps in every abnormal one. By default, user 0 in the container is user 0 of the host. If there's a bug in the kernel or in the runtime, or if somebody mounted a host folder, root inside can do much more with it. Several real escapes were stopped or limited by a normal user or by user namespaces.

Inside the container it matters too. Root can change the app's code, install tools and read files that belong to others.

In nearly all cases it costs nothing. I put a numeric `USER` in the Dockerfile, leave the code owned by root so the app can't change it, and give the app only the folders that it writes.

Then I add the rest: no capabilities, no new privileges, a read-only root filesystem. If an image insists on root, I want to know why, and often there's a variant without it.

### Q6. What is wrong with this part of a deployment script?

```bash
docker build -t registry.example.com/shop:latest .
docker push registry.example.com/shop:latest
ssh deploy@web1 "docker pull registry.example.com/shop:latest \
  && docker rm -f shop && docker run -d --name shop --privileged \
  registry.example.com/shop:latest"
```

`latest` is overwritten by each build, so after a bad deploy there's nothing to go back to, and nobody can say which commit is running. If two people run the script at the same time, one deploys the other's image.

There's no test and no scan between build and push, and it runs from somebody's machine with uncommitted files in it.

`--privileged` gives the app the whole host. `docker rm -f` kills the old container without a clean stop, before we know that the new one works.

I'd let CI build with the commit as tag, take the digest, test it, and deploy that digest. On the server: start without `--privileged`, as a normal user, wait for the health check, and keep the previous digest in a file, so that a rollback is one command.

### Q7. What is an SBOM good for? Isn't it just paperwork?

It can be, if it's a file that nobody opens. It becomes useful on one particular day: a serious hole in a common library is published, and everyone asks "are we affected?".

Without a list, people search through repositories, and they miss what came in through base images and indirect dependencies. With an SBOM for each image in a searchable store, and a list of the digests that are running, it's one query. Then we know which ten services to rebuild and who owns them.

It has limits. It's only as good as the tool that made it, so statically linked C code or a copied file may be missing. It shows presence and not danger. A **VEX** statement can add "we have it, and it isn't exploitable here because of this".

I'd create it in the build, attach it to the image by digest, and test the query once before the bad day. Some customers and laws ask for it as well.

### Q8. What does signing an image protect against, and what not?

It protects against an image that didn't come from us: somebody with stolen registry rights pushes a changed image, or a developer deploys from a laptop. If the cluster accepts only images signed by our release workflow, both fail.

It doesn't protect against bad content that our own pipeline built. If a dependency is poisoned or a bad commit is merged, the pipeline signs it like everything else. So signing goes together with reviews, pinned dependencies and a protected pipeline.

The modern way needs no stored key. The CI job gets a short-lived certificate for its identity, and the signature says "this repository, this workflow, this branch". The check must compare that identity. Only checking that some signature exists is worthless.

In practice I'd start with verification in warning mode, look for a few weeks at what would be refused, sign the third-party images that we've copied, and then switch it to block. With a documented way around it for emergencies.

### Q9. On a busy morning, new nodes can't start Pods, and the error says 429 from Docker Hub. What now, and what next month?

429 means that we've used up the pull limit. Without login Docker Hub counts by address, and all our nodes leave through one NAT address, so together they have 100 pulls in six hours.

Now: I add credentials of a paid account as a pull secret, or if the image is somewhere in our own registry or on an old node, I push it to our registry and change the reference. I also stop whatever downloads again and again, like CI jobs on fresh machines or nodes that are replaced in a loop. A restart with the image already on the node only checks the version, and Docker Hub doesn't count that.

Next month: no production Pod pulls from a public registry directly. A pull-through cache or a scheduled copy in our own registry serves all external images. An admission rule allows only our registry's address.

I'd write it up as an availability problem, not as a limit problem. We had a hard dependency on somebody else's free service in our scaling path.

### Q10. How do you clean up a registry with 40,000 images safely?

First I find out what must stay. Everything that runs now in any cluster, by digest. The last releases of each service, for a rollback. And whatever a contract makes us keep.

Then I give classes of images different tags: releases like `v2.4.1`, builds from branches with a prefix. The lifecycle rules can now be different: branch builds go after 14 days, images without tags after a few days, releases stay for the last 30 or for a year.

I use the preview function of the registry and compare its list with the running digests. The dangerous case is an old, stable service. Its image is far down in the list by age, and it's deleted while the service runs. Nobody notices until a node is replaced.

After the first run I check the storage number, since on a self-hosted registry the space only comes back with garbage collection.

### Q11. An image with a critical hole is running in 30 services, and the fix came out an hour ago. How do you lead this?

I'd run it as an incident with one person in charge. First question: are we being attacked, and how exposed are we? I sort the 30 by exposure: open to the internet and reachable input first, internal jobs last.

For the exposed ones I look for something that helps in minutes, like a rule in the web application firewall, switching a feature off, or less network access. In parallel, the base image gets the fix. If all services use two or three common bases, one change creates 30 update requests, tests run, and the teams only approve.

Then deploys by the usual path, with canary, even now. A broken emergency deploy is an incident too.

I report by numbers: 30 affected, 12 done, 5 exposed ones finished first. Afterwards we measure the time from fix to production and ask what took longest. Usually it isn't the build, it's finding owners.

## Problem solving

### Problem 1: The exception that became permanent

A team has a file with 180 ignored CVE numbers, two years old. The scanner is green. How do you find out if this is a problem, and what do you put in its place?

#### Solution

First measure what the file hides. Scan the current image without it, only findings that have a fix. In a file of this age, many entries are for packages that aren't in the image any more, and some have had a fix for a long time.

Sort the 180 into three groups:

1. **No longer found.** Delete the lines. Usually that's the largest group.
2. **Fix exists.** Update the base or package, rebuild, delete the line.
3. **Real exceptions.** Each one gets a reason, an owner and an end date.

For group 3 look first at the ones on the KEV list. If one is there and the service is reachable, it's today's work.

Then make the bad state impossible to repeat. The scanner's ignore file should have an expiry date for each entry, so that an exception ends by itself and the build turns red. `--ignore-unfixed` removes the reason for most of the entries. And a new base each week removes the rest before anybody has to argue about it.

Report it without blame. A list like this grows when a gate stops people for things that they can't fix.

## Recap

- A tag can move, a digest can't. Deploy digests and make release tags immutable.
- Build once. Promotion changes a reference and never the image.
- The base image decides most of the findings. Slim removed 94% of them in one word.
- Sort findings: fix available, package needed, used in attacks, reachable. The rest gets an owner and an end date.
- Block only what people can fix, and scan running images every day.
- Run as a numeric user with no capabilities, no new privileges and a read-only filesystem.
- SBOM says what's inside, provenance says where it came from, a signature says who released it. Something must check them.
- Don't let production pull from public registries. Limits, outages and changed terms become yours.
- Clean up by class of image, and never delete a digest that is running.
