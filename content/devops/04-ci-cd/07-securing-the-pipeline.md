---
title: Securing the Pipeline
summary: "The build system runs strangers' code next to your keys. How recent attacks got in, and how to limit, pin, verify and clean up."
level: senior
tags: [security, ci-cd, supply-chain, github-actions, slsa]
checked: 2026-12-27
---

## Overview

Two runs of the same workflow, on Friday and on Monday. The workflow file didn't change, and both runs are green. This line is from the set-up part of each log:

```text
Fri  Download action repository 'acme-tools/scan-action@v2'
     (SHA:5016b7005eeecb97259e3291d9a9b1cc5149c25d)
Mon  Download action repository 'acme-tools/scan-action@v2'
     (SHA:34853157ac985be0d9f2aad82a77e98e56a819c1)
```

The name is the same, and the code is not. Someone moved the tag `v2` to another commit, and on Monday that commit ran with the same cloud key and the same token as on Friday. It may be a normal update. It may also be how a team loses all its secrets in one night.

A pipeline is an unusual machine. It downloads thousands of packages written by strangers, runs them, and has the rights to publish your software and to change production. For an attacker it's a better target than the server: one step reaches every customer.

A **supply-chain attack** uses this. The attacker doesn't break into your system. They change something you trust and pull in by yourself: a package, an action, a base image, an editor extension.

Interviewers ask how you'd limit the damage, what pinning does and doesn't solve, what provenance proves, and what you'd do on the morning when an action you use is in the news.

## How it works under the hood

### Three questions about every job

You can judge any pipeline with three questions. Ask them for each job, not for the workflow as a whole:

1. **Whose code runs here?** Your code, a colleague's branch, a stranger's fork, an action, the install scripts of 900 packages.
2. **What can this job reach?** Tokens, secrets, a cloud role, the cache, the internal network.
3. **What does the next stage believe?** If it takes an image or a cache entry from this job without a check, the job's problem moves on.

A job that runs foreign code **and** holds strong rights is the dangerous one. Most of the work is to split that job in two.

```mermaid
flowchart TD
  A["Test job: foreign code, no rights"] --> B{"Green?"}
  B -->|yes| C["Build job: may write one image"]
  C --> D["Signed record: who built it, from what"]
  D --> E["Deploy job: short cloud role"]
  E --> F["Cluster checks the record"]
```

### How attacks came in, 2025 and 2026

These cases have official reports. Read the last column first:

| When | What happened | What it teaches |
| --- | --- | --- |
| March 2025 | Action `tj-actions/changed-files` was changed and exposed CI secrets | A tag isn't a version |
| Sept 2025 | Shai-Hulud: an npm worm in over 500 packages stole tokens and published as its victims | Install scripts run with your keys |
| March 2026 | Trivy: 76 of 77 tags of its scan action were moved, bad releases followed | An incomplete rotation is no rotation |
| March 2026 | Two bad `axios` versions pulled in a remote access trojan | A new version can wait some days |
| May 2026 | A poisoned editor extension took a GitHub employee's token, about 4,300 internal repositories were copied | Laptops are part of the chain |
| Aug 2026 | ChainDrop: over 400 npm packages, some published through real CI identities | Valid provenance doesn't mean harmless |

The Trivy case is worth telling in an interview, because the tool was a **security scanner**. After an earlier break-in, the project replaced its secrets, but not all at the same moment. One old token was still valid, and with it the attacker read the new ones. The bad action tags were live for about twelve hours.

### Pinning, and what it leaves open

A tag such as `@v4` is a pointer that its owner can move. A full commit hash can't point to anything else. The same idea has different names:

| What you use | Movable | Fixed |
| --- | --- | --- |
| Action | `@v4` | 40-character commit, or a workflow lock file |
| Image | `node:24-slim` | `node@sha256:...` |
| Package | `^4.17.0` | Lock file with hashes, installed with `npm ci` |
| Tool from a script | `curl .../latest` | A version and a checksum you stored |

Pinning means that a change needs a pull request. It has three holes that a senior candidate should name:

- **An action inside an action.** You pin A to a commit, and A itself uses `B@v1`. In the Trivy case, an old but correct pin of the scan action could still pull in the bad set-up action. GitHub's workflow lock file, general since October 2026, records these inner actions too.
- **Things downloaded at run time.** A pinned action may still fetch "the latest" tool when it starts.
- **A hash of the wrong thing.** On GitHub, a commit from a fork can be reached through the address of the original repository. In the Trivy case, a release workflow was changed to such a commit of `actions/checkout`. So check that a hash belongs to a real release of the project, and let a bot make these changes.

And a pin has a cost: you also stop getting security fixes. Without a bot that proposes updates, you stay on old versions with known holes.

### Waiting on purpose

Most bad versions are found within hours or a few days. So don't be the first to install:

```ini
# .npmrc
ignore-scripts=true
min-release-age=7
```

`min-release-age` counts in days and needs a recent npm 11 or 12. `uv` has `exclude-newer = "1 week"`, and pnpm 11 waits one day by default. CISA gave exactly these two npm settings as advice after the axios case.

The first line stops **install scripts**: commands that a package may run on your machine the moment it's installed. npm 12, from July 2026, doesn't run them unless you approve the package.

You need a way around the wait for urgent security fixes. Make it a named exception for one package, with a review.

### What an untrusted pull request may touch

For a public repository, a pull request from a fork is code from a stranger. GitHub's `pull_request` event is built for it: read-only token, no secrets.

`pull_request_target` is different. It runs in the context of **your** repository, with secrets, and it was made for harmless jobs such as adding a label. The classic hole is a workflow that uses this event and then checks out and builds the stranger's code. Now their build script runs next to your keys.

GitHub has closed much of it in 2026. Since 2 December, public repositories block this event unless a policy allows it, and `actions/checkout` refuses to fetch fork code there. It's still possible to switch both off, and people do so when "the preview build stopped working".

### Caches carry trust

A cache looks like a speed trick. It's also a channel from one job to the next. If a job with a stranger's code can write an entry that the release job reads later, the stranger has put files into your release. This is **cache poisoning**.

GitHub gives low-trust events only read access to the default branch's cache since June 2026. Your own part is simple: the job that builds the release should not restore a cache from jobs that ran other people's code. Two extra minutes are a fair price for a clean release build.

### Provenance, signatures and SBOM

Three words that get mixed up:

- A **signature** says: this identity signed exactly these bytes.
- **Provenance** says: these bytes were built from this commit, by this workflow, on this platform. It's a signed statement about the build.
- An **SBOM** (software bill of materials) says: these packages are inside. The two common formats are CycloneDX and SPDX.

**SLSA** (say "salsa") is a scale for how much you can believe a build:

| Build level | What you have | What it stops |
| --- | --- | --- |
| L1 | Provenance exists | Mistakes, "which commit is this?" |
| L2 | Signed, made by a hosted build platform | Changes after the build |
| L3 | A hardened platform, builds isolated from each other | Changes during the build |

GitHub's attestations give L2. You reach L3 when the build itself lives in a shared reusable workflow that the calling team can't change.

None of this helps until somebody **checks**. A signature that no one verifies is decoration. The check belongs where the image is used: in the deploy job or in the cluster's admission policy.

> [!SENIOR]
> Say what provenance doesn't prove. It tells you where a package was built, not that the source is good. In August 2026, malicious npm packages came out of real CI identities, so their provenance could be valid. Provenance answers "is this really from them?", and never "are they all right?"

## In practice

### Splitting rights by job

```yaml
name: release
on: { push: { branches: [main] } }
permissions: {}                      # every job asks for what it needs

jobs:
  test:                              # runs foreign code, may do nothing else
    runs-on: ubuntu-26.04
    permissions: { contents: read }
    steps:
      - uses: actions/checkout@v7
        with: { persist-credentials: false }
      - run: npm ci --ignore-scripts
      - run: npm test
```

`persist-credentials: false` matters more than it looks. By default, the checkout step leaves the repository token on disk for later `git` commands. Every package script that runs afterwards could read it.

The second job may write one image and sign a statement about it. It has no cloud role:

```yaml
  image:
    needs: test
    runs-on: ubuntu-26.04
    permissions:
      contents: read
      packages: write
      id-token: write
      attestations: write
      artifact-metadata: write       # for the storage record in GitHub
    outputs: { digest: "${{ steps.push.outputs.digest }}" }
    steps:
      - uses: actions/checkout@v7
        with: { persist-credentials: false }
      - run: echo "$TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
        env: { TOKEN: "${{ github.token }}" }
      - id: push
        uses: docker/build-push-action@v7
        with: { push: true, tags: "ghcr.io/acme/orders:${{ github.sha }}" }
      - uses: actions/attest@v4
        with:
          subject-name: ghcr.io/acme/orders
          subject-digest: ${{ steps.push.outputs.digest }}
          push-to-registry: true
```

The tags here are for reading. In a real repository, lock them with a lock file or full hashes.

The deploy job then checks before it uses:

```bash
gh attestation verify "oci://ghcr.io/acme/orders@$DIGEST" \
  --repo acme/orders \
  --signer-workflow acme/orders/.github/workflows/release.yml \
  --source-ref refs/heads/main
```

Without the last two flags, any workflow on any branch of the repository could have made the image. The question isn't only "is it signed?" but "is it signed by the one workflow that I trust?"

### Finding what can move

```bash
grep -rhoE 'uses:[[:space:]]*[^[:space:]#]+' .github/workflows \
  | awk '{print $2}' | sort | uniq -c | sort -rn \
  | awk '{ pinned = ($2 ~ /@[0-9a-f]{40}$/) ? "commit" : "MOVABLE";
           print $1, pinned, $2 }'
```

```text
3 MOVABLE actions/checkout@v7
1 MOVABLE docker/build-push-action@v7
1 commit astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951
1 MOVABLE actions/attest@v4
```

Look at small actions with one maintainer first. A 20-line shell script of your own is often safer than an action that saves you those lines.

### Install from the lock file, or fail

`npm ci` installs exactly what the lock file says. If a package has other content under the same version, its hash is different, and the install stops with `EINTEGRITY`. `npm install` may update the lock file on the way, so it has no place in a pipeline. Other languages have the same: `uv sync --locked`, `go.sum`, `pip install --require-hashes`.

### Secrets in the log

The runner replaces known secret values in the log with `***`. It searches for the exact text. A changed form passes:

```text
token=***
b64=czNjcmV0LXZhbHVl
```

The second line is the same secret in base64, and anyone can decode it. The same happens with URL encoding, with a secret that is one field of a JSON text, and with a value printed over two lines. So masking is a safety net for accidents. Never print the environment, never use `set -x` near a secret, and store one value per secret.

### The morning when it's in the news

"The action `x/scan` was compromised between 18:00 and 06:00." What you need is a list of runs, not an opinion:

```bash
gh run list --repo acme/orders --limit 200 \
  --created "2026-03-19..2026-03-20" \
  --json databaseId,workflowName,createdAt
gh run view 1234567890 --log | grep "Download action repository"
```

Then, in this order:

1. **Stop new runs.** Block the action for the whole organisation, or stop the affected workflows.
2. **List the runs** in the time window, plus some hours on each side, and the commit that each one downloaded.
3. **For each run, list what it could reach:** repository, organisation and environment secrets, the token, the cloud role.
4. **Replace all of it, together.** First revoke, then issue new ones, from a clean machine. If one old token survives, it can read the new ones.
5. **Look for use:** cloud audit logs, new packages or releases, new deploy keys, new workflow files, commits by bots.
6. **Check what you shipped** in that time. Rebuild it from a known commit.

With OIDC the list in step 4 is much shorter, because there is no stored cloud key. But the attacker had the role **during** the job, so step 5 stays.

> [!NOTE]
> **Coming from mobile or backend:** your signing key and store API key are pipeline secrets too, and worse ones. An upload key can be reset with the store, but a build that went out under your name can't be called back from phones. Keep signing in its own job, with its own environment and approval.

## Pitfalls and interview traps

> [!TRAP]
> **"We scan our images, so the supply chain is covered."** A scanner finds known vulnerabilities in honest software. A fresh malicious package has no entry in any database.

> [!TRAP]
> **"We use OIDC, so there is nothing to steal."** There's nothing to steal **later**. Code that runs inside the deploy job can use the role right now. Keep foreign code out of that job.

> [!TRAP]
> **A self-hosted runner for a public repository.** A stranger's pull request then runs on a machine in your network, and what it leaves behind meets the next job. Use hosted runners there. For private work, use a fresh runner for each job.

> [!TRAP]
> **Rotating secrets one by one over a week.** While one old credential works, assume that the attacker reads the new ones as you create them.

## Interview questions

### Q1. Why is a CI/CD pipeline an attractive target?

Because it combines two things that we keep apart everywhere else. It runs code from many strangers, such as packages, actions and base images, and it holds strong rights: it can publish our software and change production.

An attacker who breaks into one server has one server. An attacker who changes the build reaches every customer through an update that we sign ourselves. It's also quiet. The build stays green, and few people read build logs.

So I treat it as a production system. Rights are split per job, credentials are short, changes to workflow files need a review from the owners, and there is an audit log that somebody looks at.

### Q2. Why isn't a version tag enough when you use a third-party action?

Because a tag is only a name for a commit, and the owner, or someone who stole the owner's account, can move it. My workflow file doesn't change, no review happens, and the next run executes new code with my secrets. It has happened: in March 2026, 76 of 77 tags of a popular scanner action were moved to code that stole credentials.

A full commit hash can't be moved. I write the version as a comment next to it, and a bot proposes updates.

It has gaps. The action may use other actions by tag, or download a tool at run time. GitHub's workflow lock file covers the first gap. For the rest I need fewer actions, and less power in the job that runs them.

The price is work: without update pull requests that people really read, we'd miss security fixes.

### Q3. What is the difference between a signature, provenance and an SBOM?

A signature says who signed these exact bytes, and that they haven't changed since. Provenance is a signed statement about how they were made: which repository, which commit, which workflow, on which build platform. An SBOM is the list of ingredients: the packages and versions inside.

They answer different questions. "Is this image really ours?" is the signature. "Was it built from main by our release workflow, or on someone's laptop?" is provenance. "A library has a critical bug, which of our 80 services contain it?" is the SBOM.

None of them says that the software is good. A malicious package can be signed, have correct provenance and list its ingredients honestly.

And they only have value if something reads them. I'd make the cluster refuse images without provenance from our workflow, and load the SBOMs into a place where we can search them.

### Q4. A pull request from a fork needs a preview build with a cloud key. How do you do that safely?

I don't give the key to the job that builds the fork's code. I split it.

The first workflow runs on `pull_request`. It has a read-only token and no secrets. It builds the stranger's code and saves the result as an artifact.

The second workflow runs afterwards in our context, with the cloud role. It never checks out or executes the fork's code. It takes the artifact as plain data, checks its size and type, and uploads static files to a separate preview account and domain. The role can write there and nowhere else.

I also ask for an approval from a maintainer before the first workflow runs for new contributors.

What I avoid is `pull_request_target` with a checkout of the fork. It's the easy solution that people find in old posts, and it runs a stranger's build script next to our secrets. GitHub blocks much of it by default now.

### Q5. What is wrong with this workflow?

```yaml
name: preview
on: pull_request_target
jobs:
  preview:
    runs-on: ubuntu-26.04
    steps:
      - uses: actions/checkout@v7
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          allow-unsafe-pr-checkout: true
      - run: npm ci && npm run build
      - run: ./ops/upload-preview.sh
        env:
          CLOUD_KEY: ${{ secrets.CLOUD_KEY }}
```

It runs a stranger's code with our rights. `pull_request_target` runs in the context of our repository, so secrets are available. The checkout then takes the code of the pull request, and the option with "unsafe" in its name switches off the protection that would have stopped it.

After that, `npm ci` and `npm run build` execute whatever the author wrote in `package.json`. The key is only in the environment of the last step, but that doesn't save us: the script `ops/upload-preview.sh` also comes from the pull request, and earlier steps can change anything on the machine.

There is no `permissions` block either, so the token may have more rights than needed.

I'd build in a `pull_request` workflow without secrets, and upload the result in a second one that never runs the fork's code.

### Q6. What is dependency confusion, and how do you prevent it?

A company has an internal package, for example `acme-billing`, in a private registry. If the build tool also asks the public registry for the same name, someone can publish a package with that name and a higher version there. The tool sees a newer version and installs the public one.

The fix is to leave no doubt about the source. I use a scope or namespace that we own publicly, such as `@acme/billing`, and tie that scope to the private registry. In Python, I bind internal packages to one index and avoid the extra-index option, which mixes sources. A proxy registry can also block public packages that carry an internal name.

A lock file with hashes protects existing builds, since a different package has a different hash. The danger is the moment when someone updates.

### Q7. Your pipeline prints `***` in place of secrets. Is that enough protection?

No. It's a net for accidents, and it has big holes. The runner looks for the exact text of the secret. If a tool prints it in base64, URL-encoded, split over lines or as part of a larger JSON value, it isn't recognised.

It also does nothing against intent. Code that runs in the job can send the value over the network and never print it.

So the real protection is earlier. A job gets only the secrets that it needs, and only the step that needs them sees them in its environment. Long-lived keys are replaced by OIDC roles where possible. One value is one secret, never a JSON file with ten of them.

If a secret did appear in a log, I treat it as leaked. I rotate it first and delete the log second.

### Q8. What would you change first in a pipeline that has one job for everything?

I'd look at the rights before the speed. One job means that the unit tests and 900 packages run in the same place as the production credentials.

The first change is a cut in three. Tests get read access and nothing else. The image job may push one image. The deploy job has the cloud role, runs only our own small script, and takes the image by its digest. The production environment protects this last job, so a branch can't start it.

Second, I set the default token to read-only for the repository and remove secrets that nobody uses. There are always some.

Third, I replace stored cloud keys with OIDC, with a trust rule for exactly this repository and environment.

Pinning, provenance and SBOMs come after that. The split limits the damage when one of them fails, and it needs no new tool.

### Q9. A dependency we use was malicious for five hours last night. Lead the first hour.

First I want facts: which versions, which hours, and what the code did. I use the maintainer's advisory, not social media.

In parallel, one person blocks the version in our registry proxy or with an override, so that no new build takes it. Another searches: lock files on all branches, SBOMs of running images, and CI runs in that time window. Laptops count too, because developers install packages there.

If nobody installed it, we write that down and stop. If someone did, we treat every secret that machine or job could read as stolen. We revoke them all in one go from a clean machine, then create new ones. After that we search the cloud and Git audit logs for actions with the old ones.

I name one person who decides and one who writes the timeline, and I tell the security lead and management in the first 30 minutes, with what we know and don't know. If customer data could be affected, legal joins now, not tomorrow.

> [!SENIOR]
> The strong part of this answer is "how do you know who installed it?" If the honest answer today is "we'd have to ask everyone", say that you'd fix this before the next case: central proxy, stored SBOMs, build logs kept for long enough.

### Q10. Pinning and waiting days for updates also delays security fixes. How do you balance it?

I separate two flows. Normal updates wait: a bot opens pull requests only for versions older than, say, seven days, grouped once a week. Nothing is lost by getting a new minor version later.

Security fixes go on a fast lane. If an advisory affects a package that we really use and expose, a person may skip the wait for that one version. They read the change first, because "urgent fix" is also a good disguise.

To decide what's urgent, I look at reach, not only at the score. A critical bug in a tool that runs only in tests can take the normal way. A medium one in the parser that faces the internet may not.

I'd also measure how long a normal update takes to get in. If that grows to months, the pins have become a debt.

### Q11. How would you bring 80 repositories to a safe baseline without stopping the teams?

I'd begin with settings that nobody notices and that work everywhere: read-only default token, two-factor sign-in, protected main branches, secret scanning with push protection. That's an organisation setting and one announcement.

Then I'd measure. A script lists for each repository the movable actions, the long-lived cloud keys and the workflows that use dangerous events. It gives me an order, and the public repositories and those that deploy to production come first.

Next, the platform team builds one release workflow with split jobs, locked actions, OIDC and provenance. Teams call it in ten lines. It has to be faster and simpler than what they have, or they won't move.

Only then do I enforce: first a warning for some weeks, then a block for new repositories, then for all, with a documented exception that ends by date.

I'd report one number each month: the count of long-lived cloud keys in CI.

## Problem solving

### Problem 1: How far could it reach?

An organisation uses a lint action at `@v1`. It was malicious from 18:00 to 06:00. These jobs ran in that time. For each: what do you rotate, and what else do you check?

1. Lint on a pull request: `contents: read`, no secrets, checkout with default settings.
2. A build job with lint as a step: `packages: write`, a stored `NPM_TOKEN` in the step that publishes.
3. A deploy job with lint as a step: OIDC role for production, valid for one hour.

#### Solution

1. **Little to rotate.** The job token ends with the job. For a private repository, the source code itself could have been copied, so check it for secrets in old commits. Those count as leaked.
2. **Rotate `NPM_TOKEN`,** even though only one step had it. The bad code ran on the same machine before that step and could wait for it or change files. Check the registry for versions that you didn't publish, and compare the images of that night with a clean rebuild.
3. **There's no key to rotate, but this is the worst case.** The code could act as the production role for up to an hour. Go through the audit log for that role session: new users, new keys, changed policies, data that was read. Anything it created survives the hour.

Then fix the design. A lint step has no reason to be in jobs 2 and 3.

### Problem 2: The preview build stopped

In December 2026 a public project's preview workflow stopped working, because `pull_request_target` is now blocked by default. A pull request proposes to allow the event again in the settings and to set `allow-unsafe-pr-checkout: true`. "It's only a preview key." What do you answer?

#### Solution

No, and here is another way that isn't much more work.

The preview key can be used by anyone who opens a pull request, as soon as this is merged. "Only preview" often means the same cloud account, a bucket on our domain, or a bill without a limit. The token of the run may also write to the repository or its packages.

The replacement has two workflows. `pull_request` builds without secrets and uploads an artifact. A second workflow, started when the first one ends, downloads it, treats it as data, and publishes it to a preview bucket on a separate domain with an OIDC role that can write only there.

## Recap

- For each job ask: whose code runs here, what can it reach, and who believes its output?
- Split test, build and deploy. Foreign code and strong rights never share a job.
- Tags move. Lock actions, images and packages, and know the gaps: inner actions, run-time downloads, hashes from forks.
- Wait some days before you take a new version, and keep a reviewed fast lane for security fixes.
- `pull_request` is for strangers' code. Never build a fork under `pull_request_target`.
- A release build shouldn't restore a cache that less trusted jobs could write.
- Signature: who. Provenance: how it was built. SBOM: what is inside. None of them says "harmless".
- A check at deploy time gives signatures their value.
- After a compromise: block, list runs, list reach, revoke everything together, then search for use.
