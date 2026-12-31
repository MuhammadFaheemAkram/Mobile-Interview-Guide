---
title: Git Workflows and Releases
summary: "How a team shares one main branch: short branches, merge or squash, the merge queue, tags, hotfixes, and why a reverted merge doesn't come back when you merge it again."
level: core
tags: [git, trunk-based, releases, merge-queue, hotfix]
checked: 2026-12-27
---

## Overview

Gift cards were merged, broke the checkout, and were reverted ten minutes later. Two days after that, the developer fixes the rounding bug on the same branch, opens a new pull request, and merges it. All checks are green. In production there are still no gift cards.

```text
$ git merge --no-ff gift-cards
Merge made by the 'ort' strategy.
 rounding.py | 1 +
 1 file changed, 1 insertion(+)
...
$ ls
app.py  other.txt  rounding.py
```

The branch has three commits, and only the last one arrived. `gift_cards.py` and `routes.py` are missing, and Git printed no warning. From Git's point of view nothing is wrong: the first two commits were merged two days ago, and later somebody deleted those lines on purpose.

A **Git workflow** is the set of agreements around such moments: how long a branch lives, how it enters `main`, who or what must agree, how a version gets its name, and how a fix reaches users when `main` has already moved on.

Interviewers rarely ask for commands alone. They ask how your team releases, and then change one thing: a bug in an old version, forty people instead of four, two green pull requests that break together. This page starts with what a merge really compares, because most of the surprises come from there.

## How it works under the hood

### A commit points back, a branch points forward

A **commit** is a snapshot of all files plus the id of its parent. The id is a hash of the content, the parent, the message, the author and the time. Change any of these and you have a different commit, even if the files are the same.

A **branch** is only a name that points at one commit. It moves when you commit. A **tag** is a name that should not move.

When you merge, Git looks for the **merge base**: the newest commit that both sides share. Then it compares three snapshots: the base, yours and theirs. A change that only one side made is taken. If both sides changed the same lines, you get a conflict.

Now the gift cards make sense. After the first merge, the old commits are part of `main`, so the merge base moved forward to the tip of the old branch. Seen from there, `main` deleted two files and the branch only added `rounding.py`. Both changes are taken.

### Three ways to organise a team

| Workflow | Long-lived branches | Fits |
| --- | --- | --- |
| Trunk-based | `main` only, branches of a day or two | Services, web, teams with good tests |
| Release branches | `main` plus one branch per supported version | Mobile apps, libraries, installed software |
| Git-flow | `main`, `develop`, release, hotfix | Rare today: scheduled releases with a test phase |

**Trunk-based development** means that everybody merges small changes into one branch, at least every day or two, and that this branch can always be released. Unfinished work is hidden behind a **feature flag**, a setting that decides at run time if the code is used.

**Release branches** exist because you can't always move users to the newest version. An app in review or a library with version 2 customers needs a place for fixes. The branch starts from `main` at the release, receives only fixes, and is never merged back as a whole.

> [!NOTE]
> **Coming from mobile or backend:** you probably cut a release branch, because testing and the store review need a build that stands still. A service has no review and one running version, so that branch buys nothing there. If both live in one company, it's normal that the app uses release branches and the API doesn't.

### Merge, squash or rebase

These are three ways to put a branch on `main`, and they leave different history.

| Method | What lands on `main` | You pay with |
| --- | --- | --- |
| Merge commit | All commits plus one that joins the two lines | A busier log, and `-m 1` when you revert |
| Squash | One new commit with the whole change | Lost steps, and trouble for branches built on top |
| Rebase | Each commit again, with new ids | Every single commit must work alone |

**Squash** is a good default for teams with small pull requests: one pull request, one commit, one simple revert. The rough "fix typo" commits disappear.

Squash and rebase create **new** commits. The commit that your checks tested on the branch is not the commit on `main`. That's why the pipeline has to run again on `main`, and why images should be tagged with the commit of `main`.

### Two green pull requests, one red main

One pull request renames `total` to `total_with_tax`. Another, opened the same morning, adds a file that calls `total`. They touch different files, so there is no conflict:

```text
$ git merge --no-ff receipt
Merge made by the 'ort' strategy.
 receipt.py | 2 ++
$ python3 receipt.py
ImportError: cannot import name 'total' from 'prices'
```

Each was tested against the old `main`. Nobody tested them together. This is a **semantic conflict**: Git sees text, not meaning.

You can require that a branch is up to date before it merges. With five merges a day that works. With fifty, everybody updates, waits for the checks, and finds that somebody else was faster.

A **merge queue** solves it by testing what `main` *would* look like. You press merge, your change joins the queue, and the checks run on a temporary branch: `main`, plus the changes ahead of you, plus yours.

```mermaid
flowchart TD
  A["Queue: 1, 2, 3"] --> B["Test main + 1 + 2"]
  B -->|green| C["1 and 2 reach main"]
  B -->|red| D["2 leaves the queue"]
  D --> E["Test main + 1 + 3"]
```

The tests of several positions run at the same time, so the queue is not slow by nature. But one failure throws away the work behind it. **Flaky tests** (tests that sometimes fail without a reason in the change) hurt a queue far more than they hurt a single pull request.

In GitHub the workflow must also listen to the `merge_group` event, or the required check never reports and nothing merges. For private repositories the queue needs GitHub Enterprise Cloud. GitLab calls it **merge trains**, from the Premium tier.

### Rules on main

A **protected branch** turns the agreements into something the server enforces. A short list is enough:

- No direct pushes and no force pushes. That includes admins, or at least it leaves a trace.
- One approval, and a second look by the owners of risky folders: the pipeline itself, migrations, access rules. A `CODEOWNERS` file maps folders to teams.
- A few required checks with stable names.
- New commits remove an old approval. Otherwise someone can approve a clean change and merge a different one.

Every required check is a promise to keep it fast and honest. A rule that people must bypass once a week teaches them to bypass.

### Names for versions

A **version** answers one question: what exactly is running? The strict answer is a commit id. People need something they can say aloud, so we add a tag.

For a library or an API that others install, use **semantic versioning**, `MAJOR.MINOR.PATCH`: breaking change, new feature, fix. The number is a promise to the people who upgrade.

For a service that you deploy ten times a day, nobody upgrades, so the promise has no reader. A date plus a short commit id, such as `2026.12.27-60f8a51`, says more. Whatever you choose, put it in the image, in the logs and in the health answer of the service.

Use **annotated** tags for releases (`git tag -a v2.5.0 -m "2.5.0"`). They store who and when, and `git describe` uses them by default.

### One repository or many

A **monorepo** holds many projects in one repository. A change to a shared library and all its users is one commit, one review, one test run. That's the whole attraction, and it's a large one.

The bill comes in the pipeline. Without extra work, a changed comment in the web app builds the backend. So you need to build only what is affected, and that includes projects which *depend* on what changed. Folder filters are enough for five projects. For fifty you need a build tool that knows the graph, such as Bazel, Nx or Gradle.

Many repositories give each team freedom and its own access rights. You pay in shared changes: one library fix becomes twelve pull requests, and versions drift apart.

> [!SENIOR]
> Don't present this as a matter of taste. Ask how often one change must touch two projects. If the answer is "every week", separate repositories turn one change into a release plan. If it is "twice a year", a monorepo solves a problem you don't have.

## In practice

### Bring back a reverted merge

The merge was undone with `git revert -m 1`. The `-m 1` says "keep the first parent", so the result looks like `main` before the merge. To get the feature back, revert the revert:

```text
$ git revert --no-edit 1933583
[main 34b1044] Reapply "Merge gift-cards"
 2 files changed, 2 insertions(+)
$ ls
app.py  gift_cards.py  other.txt  rounding.py  routes.py
```

In a team, do it on the fixed branch: merge `main` into it, then revert the revert there. One pull request now holds the feature and the fix, and the checks test what will really land. Git 2.43 and newer call such a commit "Reapply".

With squash merges this trap is much rarer. The old commits never became part of `main`, so the merge base didn't move, and merging the branch again brings everything. It returns if somebody merged `main` into the branch between the squash and the revert, because that moves the base too.

### A hotfix, and the fix that got lost

Version 2.4.0 is live, `main` has new features, and customers are charged twice. Branch from the **tag**, not from `main`, and fix only that:

```bash
git switch -c release/2.4 v2.4.0
# fix, test, commit, then:
git tag -a v2.4.1 -m "2.4.1"
```

Three weeks later version 2.5.0 goes out and charges twice again, because the fix never reached `main`. One command would have shown it:

```text
$ git cherry -v main release/2.4
+ e5fef50... Fix double charge
```

`git cherry` compares the content of commits, not their ids. A `+` means "not on `main`", or changed while it was copied. Copy the fix over with `-x`, which writes the original id into the message:

```text
$ git cherry-pick -x release/2.4
$ git cherry -v main release/2.4
- e5fef50... Fix double charge
```

The safer order is the other way round: fix on `main` first, then cherry-pick to the release branch. Then a forgotten step leaves the *old* version broken, and the customer who reported it will tell you. Run `git cherry` in the release pipeline too, and let it fail when a `+` has no explanation.

### A branch that was built on a squashed branch

You wrote `search-ui` on top of `search`. Then `search` was squashed into `main`. A plain `git rebase main` now stops with conflicts, since it tries to replay the two old commits that `main` already has in another form.

Tell Git where your own work starts:

```text
$ git rebase --onto main search search-ui
Successfully rebased and updated refs/heads/search-ui.
$ git log --oneline
6fd3dd7 Search UI
aa1bd55 Add search (#41)
8ab1b73 Start
```

Read it as: take what is in `search-ui` but not in `search`, and put it on `main`.

### Which projects did this branch change?

Two dots or three dots is a small difference with a large bill. Here `main` got a change in `api/` after the branch started, and the branch only touched `web/`:

```text
$ git diff --name-only main..HEAD
api/a
web/w
$ git diff --name-only main...HEAD
web/w
```

Two dots compare the two tips. Three dots compare your branch with the merge base, which is "what did I change". A pipeline that uses two dots builds projects that nobody touched.

It also needs enough history. Pipelines often fetch only the last commit, and then you see this:

```text
$ git describe --tags
fatal: No names found, cannot describe anything.
```

In GitHub Actions, `actions/checkout` needs `fetch-depth: 0` for the full history with tags.

### Find the merge that broke it

The test passed six merges ago and fails today. `git bisect` does a binary search, and with a script it does it alone:

```bash
git bisect start --first-parent HEAD HEAD~6
git bisect run ./ci/check-totals.sh
git bisect reset
```

`--first-parent` looks only at the merges on `main`, so a broken work-in-progress commit inside a branch can't confuse it. In a test with 64 commits, six runs were enough. That is the practical reward for small merges: the answer is a change of 80 lines, not of 3,000.

## Pitfalls and interview traps

> [!TRAP]
> **Merging a branch again after its merge was reverted.** Only the new commits arrive, without any warning. Revert the revert first, on the branch, and test the sum.

> [!TRAP]
> **A hotfix that never reaches main.** The next release brings the bug back, and customers notice before you do. Fix on `main` and cherry-pick, or check with `git cherry -v main release/2.4`.

> [!TRAP]
> **Moving a tag that others already have.** `git fetch --tags` refuses it with "would clobber existing tag", so your colleague keeps the old commit under the same name. A build machine with a fresh clone gets the new one. Publish a new number instead.

> [!TRAP]
> **"Green pull requests mean a green main."** Each was tested against an older `main`. You need the checks on `main` as well, and a merge queue once this happens often.

> [!TRAP]
> **`git push --force` on a shared branch.** It deletes a colleague's commits on the server. `--force-with-lease` refuses if the server changed since your last fetch. But a background fetch in your editor weakens it, so add `--force-if-includes`.

## Interview questions

### Q1. What is trunk-based development, and what does it need to work?

Everybody merges small changes into one main branch, usually within a day or two, and that branch can be released at any time. There are no long-lived feature branches.

The benefit is that work is combined while it is small. Two people find out on the same day that they changed the same thing, not two weeks later.

It needs three things. Automatic checks that finish in about ten minutes, because everyone depends on `main`. A way to hide unfinished work, usually feature flags. And the habit of splitting work into steps that are safe alone, for example first the new table, then the code that writes to it, then the screen.

Without tests it is dangerous, since every merge can break everybody. So I would build the checks first and shorten the branches after that.

### Q2. Merge commit, squash or rebase: which one do you choose?

For most service teams I choose squash. One pull request becomes one commit, the log of `main` reads like a list of changes, and a revert is one simple command.

A merge commit keeps the single steps and the exact commits that were tested. I like it for large changes where the steps help a reader later. The price is a busier log and `-m 1` when you revert.

Rebase gives a straight line with all steps. It works only if each commit builds and passes the tests alone, otherwise `git bisect` stops at broken ones. Few teams have that discipline.

More important than the choice is that the repository allows only one method. And squash needs small pull requests: one commit with 4,000 lines helps nobody.

### Q3. A bug is live in version 2.4, and main already has unfinished work for 2.5. What do you do?

If we can turn the feature off with a flag or go back to 2.3, I do that first. Then users are safe and I have time.

Next I fix it on `main` with a test that fails without the fix. Then I create a branch from the tag `v2.4.0`, not from `main`, and cherry-pick the fix with `-x` so the message names the original commit. The normal pipeline builds it, and I tag `v2.4.1`.

If the fix is so urgent that I start on the release branch, I open the pull request for `main` in the same hour. A fix that lives only on the release branch comes back as a bug in 2.5. I check it with `git cherry -v main release/2.4`.

For a service that deploys from `main` all day, this is not needed. There I revert or fix on `main` and deploy.

### Q4. You reverted a merge. Later you merge the same branch again, and most of the feature is missing. Why?

Because Git compares with the merge base, the newest common commit. After the first merge, the old commits are part of `main`, so the merge base is the tip of the old branch. From there, `main` removed the feature through the revert, and the branch only added the new fix. Git takes both, so the feature stays removed.

The solution is to revert the revert commit and add the fix on top, best in one pull request, so the checks see the complete result.

With squash merges it normally doesn't happen, because the old commits never became part of `main`. The exception is a branch that merged `main` in before the revert.

After any second attempt I look at the file list of the pull request. If it shows one file and I expect ten, something is wrong.

### Q5. What does a merge queue do, and when do you need one?

It tests the state that `main` will have, before `main` has it. My change is tested together with everything that is ahead of it in the queue. If it passes, it goes in. If it fails, it leaves the queue and the others are tested again without it.

It solves the case where two pull requests are green alone and red together, for example one renames a function and the other calls the old name.

I would add it when that really hurts: many merges a day, or a pipeline so long that "update your branch first" becomes a race. For a team of four it's extra waiting.

Before that I'd fix flaky tests. In a queue, one random failure restarts the tests of everybody behind it, so a small annoyance becomes a traffic jam.

### Q6. What is the difference between git revert and git reset?

`git revert` adds a new commit that does the opposite of an old one. History stays, everybody can pull normally, and the log shows what happened. That's the tool for anything already on a shared branch.

`git reset` moves the branch name to another commit. On my own machine, before pushing, it's fine for cleaning up. On a shared branch it needs a force push, and colleagues who still have the old commits will bring them back with their next push.

If I reset too far, the commits are not gone at once. `git reflog` lists where the branch was, and I can go back.

One more point: a revert is only a commit. It still has to go through the pipeline. When production is broken, deploying the previous image is faster, and the revert follows so that the next deploy doesn't bring the bug back.

### Q7. What is wrong with this release script?

```bash
git checkout main
git pull
docker build -t registry.example.com/shop:latest .
docker push registry.example.com/shop:latest
git tag -f stable && git push -f origin stable
```

Nobody can say afterwards what was released. It takes whatever is on `main` in that second, on one person's machine, tested or not. Files that aren't committed can end up in the image too.

`latest` is overwritten each time, so there is no previous image to go back to. The tag `stable` moves, so it says nothing about last week, and people who fetched it before keep the old position.

I would let the pipeline build one image for each commit on `main`, after the checks, and tag it with the commit id. A release is then a pointer: "production runs this digest". For people I add an annotated tag such as `v2.5.0` that never moves. Going back means deploying the digest from before.

### Q8. How do you version a backend service, a library and a mobile app?

I ask who reads the number.

A library has users who decide when to upgrade, so it gets semantic versioning. The major number warns them about breaking changes. A wrong minor release breaks other people's builds, so the pipeline should compare the public interface with the last version.

A backend service has nobody who upgrades. I use the commit id, often with a date, and show it in the health endpoint and in every log line. The API contract has its own version, such as `/v2`, and that one changes very rarely.

A mobile app needs two numbers: a marketing version for people and a build number that always goes up, because the stores demand it. The backend should receive that version in a header, since old apps stay in use for months and we want to know how many.

### Q9. Monorepo or many repositories?

It depends on how often one change touches several projects. If the API, the web client and a shared schema change together every week, a monorepo makes that one pull request. In separate repositories it's three, in the right order, with versions in between.

The cost is tooling. The pipeline must build only what is affected, including the projects that depend on the changed one. Access rights are per repository in most tools, so secret projects don't fit. And one broken `main` stops more people.

I'd keep separate repositories when teams release independently and share little, or when outsiders get access to one part.

If the pain is only version drift of one library, a bot that opens upgrade pull requests is much cheaper than a move.

### Q10. How do you keep feature flags from becoming a mess?

I separate the kinds. A **release flag** hides unfinished work and lives for days or weeks. An **operations flag** turns off an expensive feature under load and may live for years. A **permission** decides what a customer has paid for, and doesn't belong in the flag tool at all.

For release flags I set an owner and an end date when the flag is created. The task to remove it is created on the same day. A weekly job lists the ones that are too old, and a team with many old flags removes some before it adds new ones.

Two more rules. The default in the code must be the safe value, because the flag service can be down. And I log changes to flags like deployments, since a flag flipped at 14:03 is a change to production, but it isn't in Git. During an incident that is the first thing I look for.

### Q11. Your team of forty merges once a week, and merge day is painful. How do you change that?

I'd first measure where the time goes: how old branches are when they merge, how long a review waits, how long the checks take. Usually the review waits a day and the checks take forty minutes, so people collect work into large branches. The long branches are the result, not the cause.

So I start with the checks and get them near ten minutes. Then I agree with the teams on reviews within a few hours, which only works for small changes. A flag library with one simple example makes "merge half of it" possible.

I'd try it with one willing team for a month and show numbers: age of branches, conflicts, failed releases. Then the others.

Two things I would not do: forbid long branches by rule before the checks are fast, or start with a merge queue. A queue in front of a forty-minute flaky pipeline makes everything worse.

> [!SENIOR]
> Add the cultural part: who reverts a red `main`, and does anybody need permission? In healthy teams everyone may revert anything without asking, after about fifteen minutes without a fix.

### Q12. An API key was committed and pushed. A colleague offers to rewrite the history. What do you do?

First, make the key useless. I revoke it or rotate it now. Bots scan public repositories, and even in a private one the key is in every clone, in the pipeline's caches and maybe in logs. Rewriting history doesn't take it back from any of them.

Then I look at the access log of that key, to see if somebody used it.

After that, the rewrite is optional. In a public repository I may do it to keep scanners quiet, with `git filter-repo`. It changes the id of every later commit, so all open branches and clones have to be redone, and the hosting service may still serve the old commit under its id for a while. In a private repository I'd usually leave the dead key where it is.

Finally I prevent the next one: secret scanning that blocks the push, and short-lived credentials, so there is less to leak.

## Problem solving

### Problem 1: Which releases contain the fix?

Support asks: "The double charge was fixed in commit `e5fef50`. Which released versions have the fix, and which customers must upgrade?" The fix was made on `release/2.4` and copied to `main` with `cherry-pick -x`. Tags are `v2.4.0`, `v2.4.1`, `v2.5.0`.

#### Solution

The obvious command answers only half of the question:

```bash
git tag --contains e5fef50
```

It prints `v2.4.1` and nothing else. The copy on `main` is another commit with another id, so tags on `main` can never show up here.

Find the copies through the line that `-x` wrote, then ask again for each of them:

```bash
git log --all --format=%h --grep "cherry picked from commit e5fef50"
git tag --contains 55a2a3b
```

In our history the second command prints nothing: the copy came after `v2.5.0`. So 2.4.0 and **2.5.0** still charge twice, and only 2.4.1 is safe. "Upgrade to the newest version" would be wrong advice today. A 2.5.1 is needed.

What to say beyond the commands:

- Without `-x` you can only search by message or compare content with `git cherry`.
- This is a good reason to fix on `main` first. Then every later tag on `main` contains the fix.

### Problem 2: Pick a workflow for a delivery company

A company has a backend (deployed several times a day), a courier app for iOS and Android (released every two weeks), and a routing library that three partner companies install. All 25 engineers share one process today: a `develop` branch and a release every two weeks. The backend team complains. What do you propose?

#### Solution

The mistake is one process for three products with different ways to reach users.

| Product | Branches | Version | A fix goes |
| --- | --- | --- | --- |
| Backend | `main` only | Commit id | Forward on `main` |
| Courier app | `main` plus `release/x` | 5.12.0 and build number | `main`, then cherry-pick |
| Library | `main` plus one per supported major | Semantic | `main`, then to each supported major |

`develop` disappears. It holds changes that are finished and not released, which is waiting work with extra merges.

The order of steps matters:

1. Backend first. It has the pain and the least risk: protected `main`, fast checks, deploy on each merge, flags for unfinished work.
2. Then the app: cut `release/5.12` from `main` every two weeks. Only fixes go in after the cut.
3. The library last, after asking the partners how long they need a major version. Two supported majors are a promise that costs work every month.

The shared risk is the API: the backend now changes daily, while couriers may run an app that is six weeks old. So add contract tests with the requests of the oldest supported app, and measure which versions are in use before you remove a field.

## Recap

- A merge compares three snapshots: the merge base, yours and theirs. Most surprises are a merge base that isn't where you thought.
- After a reverted merge, revert the revert, then add the fix.
- Trunk-based fits services. Release branches fit software whose users decide when to upgrade.
- Squash gives one commit per pull request. Allow one method per repository.
- Two green pull requests can break `main` together. A merge queue tests the sum, if your tests aren't flaky.
- Fix on `main` first, then cherry-pick with `-x`. `git cherry` finds what was forgotten.
- Tags don't move. Services are identified by commit, libraries by semantic versions.
- For "what did this branch change", use three dots and enough history.
- Everyone may revert a red `main`, without asking.
