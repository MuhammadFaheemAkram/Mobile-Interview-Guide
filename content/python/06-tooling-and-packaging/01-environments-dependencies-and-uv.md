---
title: Environments, Dependencies and uv
summary: "How virtual environments, pyproject.toml, version specifiers and lock files fit together, and how to run a Python project with uv from laptop to production."
level: core
tags: [python, uv, dependencies, packaging, lock-files]
checked: 2026-12-23
---

## Overview

A Python program needs three things to run: an interpreter, your code, and the libraries your code imports. Python has no built-in link between a project folder and its libraries. You create that link yourself with a **virtual environment**: a private folder of installed packages for one project.

On top of that sit three more ideas:

- **`pyproject.toml`** says what you want ("FastAPI, 0.165 or newer").
- A **lock file** says exactly what you got ("FastAPI 0.168.4, with this hash").
- A **tool** keeps the two and the environment in step. Today that is often **uv**.

Interviewers ask about this because it separates people who have shipped Python from people who have only written it. "It works on my machine", a broken deploy after an unrelated release, and a stolen token from a bad package are all dependency problems.

> [!TIP]
> **Coming from Swift, Kotlin or Dart:** `pyproject.toml` plays the role of `pubspec.yaml` or `Package.swift`, and `uv.lock` that of `pubspec.lock` or `Package.resolved`. The new part is the environment. Dart resolves packages per project automatically. Python's basic installer, pip, puts packages into whichever environment is active, and does not write a lock file by default.

## How it works under the hood

### What a virtual environment is

A virtual environment is a normal folder, usually `.venv`, with three important parts:

| Part | Purpose |
| --- | --- |
| `bin/python` | A link to (or copy of) a real interpreter |
| `lib/python3.X/site-packages` | Packages installed for this project |
| `pyvenv.cfg` | A small file that says where the real Python lives |

When `.venv/bin/python` starts, it finds `pyvenv.cfg` one folder up. That tells it to take the **standard library** from the real Python, and **third-party packages** from this environment only. There is no container and no copy of the whole of Python.

**Activating** an environment only changes your shell: it puts `.venv/bin` first on `PATH`, so `python` means the environment's Python. It is a convenience. Running `.venv/bin/python` by its full path works exactly the same without activation, which is what servers do.

One environment holds **one version of each package**. If two libraries need incompatible versions of a third, they can't both be satisfied. This is where dependency conflicts come from.

> [!NOTE]
> On many Linux systems and with Homebrew, `pip install` outside an environment fails with `externally-managed-environment` (PEP 668). The system uses that Python for its own tools, so it protects it. The answer is to create an environment, not to pass `--break-system-packages`.

### What goes in pyproject.toml

`pyproject.toml` is the standard project file. The `[project]` table is defined by a standard, so uv, Poetry 2, pip and others all read it. Tool settings live under `[tool.<name>]`.

```toml
[project]
name = "orders-api"
version = "0.1.0"
requires-python = ">=3.13"
dependencies = [
    "fastapi>=0.165",
    "sqlalchemy[asyncio]>=2.1,<2.2",
    "uvicorn>=0.50",
    "uvloop>=0.21; sys_platform != 'win32'",
]

[project.optional-dependencies]
s3 = ["boto3>=1.40"]

[dependency-groups]
test = ["pytest>=9", "httpx>=0.28"]
lint = ["ruff>=0.17", "mypy>=2.5"]
dev = [{ include-group = "test" }, { include-group = "lint" }]
```

- `sqlalchemy[asyncio]` asks for an **extra**: an optional feature with its own dependencies.
- The part after `;` is an **environment marker**. The package is installed only where the condition is true.
- **Extras** (`optional-dependencies`) are published with your package, so users can ask for them.
- **Dependency groups** (PEP 735) are private to the repository: test, lint and docs tools. They never reach your users.

### Version specifiers

| Specifier | Accepts | Typical use |
| --- | --- | --- |
| `>=2.1` | 2.1 and anything newer | uv's default when adding |
| `>=2.1,<3` | Any 2.x from 2.1 | A clear upper limit |
| `~=2.1` | Same as `>=2.1,<3` | "Compatible release" |
| `~=2.1.4` | `>=2.1.4,<2.2` | Patch updates only |
| `==2.1.*` | Any 2.1 release | One minor series |
| `==2.1.10` | Exactly this version | Lock files, not libraries |

`~=` surprises people: the **last** number you write is the one allowed to grow. Remember that Python packages are not forced to follow semantic versioning. A minor release can break you, so tests matter more than the specifier.

### Resolving, locking and syncing

A **resolver** reads your requirements, then the requirements of each package they pull in, and searches for one version of everything that satisfies all of them. The result goes into the lock file, with a SHA-256 hash for each downloadable file.

```mermaid
flowchart TD
  A["pyproject.toml: what you want"] -->|uv lock| B["uv.lock: exact versions and hashes"]
  B -->|uv sync| C[".venv: installed packages"]
  C -->|uv run| D["Your app or tests"]
```

`uv.lock` is a **universal** lock: one file covers every operating system and every Python version in your `requires-python` range. Where platforms need different packages, the file stores markers. You commit it to git, and don't edit it by hand.

Two properties matter in production:

- **Reproducible**: the same lock file gives the same versions next month.
- **Verified**: if a downloaded file does not match its recorded hash, installation fails.

### The uv commands you need

`uv` is one fast binary that covers what used to need pip, venv, pip-tools, pyenv and pipx.

| Command | What it does |
| --- | --- |
| `uv init` | Creates a project |
| `uv add`, `uv remove` | Edits `pyproject.toml`, updates the lock, syncs |
| `uv lock` | Updates `uv.lock` only |
| `uv sync` | Makes `.venv` match the lock |
| `uv run CMD` | Locks and syncs if needed, then runs `CMD` |
| `uv tree` | Shows who depends on whom |
| `uv python install 3.14` | Downloads a Python version |
| `uvx ruff` | Runs a tool in a temporary environment |

Why is it fast? It is written in Rust and downloads in parallel. It also keeps one global cache and clones or hard-links files from it into each `.venv`, so a second project using the same package needs almost no work.

Two flags decide how strict a command is:

| Flag | If `pyproject.toml` and `uv.lock` disagree |
| --- | --- |
| none | uv updates the lock file |
| `--locked` | uv stops with an error |
| `--frozen` | uv uses the lock as it is and does not check |

Use `--locked` in CI: it catches a forgotten lock update.

### uv.lock, pylock.toml and requirements.txt

`uv.lock` and `poetry.lock` are each tool's own format. **`pylock.toml`** (PEP 751) is the standard format that several tools can install from. uv can export to it, but keeps `uv.lock` for projects because the standard can't express everything uv needs. pip's `pip lock` command and its support for reading `pylock.toml` are both recent and were introduced as experimental.

An old-style `requirements.txt` is only a list of arguments for pip. It can act as a lock if every line has `==` and a hash, but nothing forces that.

### Supply-chain basics

Installing a package means trusting its code with everything your process can reach: environment variables, tokens, source. In 2026, attackers published credential-stealing releases of two popular packages, `litellm` and `telnyx`. They were quarantined after about two and a half and just under four hours. Anyone who installed "latest" in that window was exposed. Projects with a lock file were not, unless they upgraded at that moment.

Four habits cover most of the risk:

- **Lock with hashes**, and install with `--locked`.
- **Cooldown**: ignore releases younger than a few days.
- **Audit**: check locked versions against known vulnerabilities.
- **Add fewer packages**, and check the name. Attackers register names with typos.

## Code examples

### Start a project and add dependencies

```bash
uv init orders-api
cd orders-api

uv add "fastapi>=0.165" "sqlalchemy[asyncio]>=2.1,<2.2" uvicorn
uv add --dev pytest ruff mypy

uv run pytest
```

You never create or activate `.venv` yourself: `uv add` and `uv run` do it. `--dev` means the `dev` group, the only one uv installs by default.

Recent uv versions create an installable package with a `src/` folder by default. Add `--no-package` for a plain folder of scripts.

### Install in CI and in production

```bash
# CI: fail if uv.lock is out of date, install the dev group too
uv sync --locked
uv run --locked pytest

# Production: no development tools
uv sync --locked --no-dev
.venv/bin/uvicorn orders_api.main:app --host 127.0.0.1 --port 8000
```

The server starts the program from `.venv/bin` directly. Nothing should resolve or download packages while a service restarts.

### Upgrade on purpose

```bash
uv lock --upgrade-package fastapi            # one package
uv lock --upgrade-package "fastapi==0.166.0" # to one version
uv lock --upgrade                            # everything allowed
uv tree --invert --package anyio             # who needs anyio?
```

### Set a cooldown

```toml
[tool.uv]
exclude-newer = "7 days"
exclude-newer-package = { my-company-lib = "0 days" }
```

The resolver now behaves as if younger releases did not exist. The second line removes the wait for a package you publish yourself. pip has `--uploaded-prior-to P7D`, and Poetry has `solver.min-release-age`.

### Prove what a virtual environment is

This creates an environment with the standard `venv` module and runs its Python by path, with no activation.

```python
import subprocess
import tempfile
import venv
from pathlib import Path

with tempfile.TemporaryDirectory() as folder:
    env = Path(folder) / ".venv"
    venv.create(env, with_pip=False)

    code = (
        "import sys, json;"
        "print(sys.prefix != sys.base_prefix);"
        "print(any('.venv' in p for p in sys.path));"
        "print('.venv' in json.__file__)"
    )
    subprocess.run([env / "bin" / "python", "-c", code], check=True)
    # -> True
    # -> True
    # -> False
```

Line one: `sys.prefix` is the environment, `sys.base_prefix` the real Python. Line two: the environment's `site-packages` is on the import path. Line three: `json` still comes from the real Python's standard library.

### Compare versions correctly

The `packaging` library implements the version rules, and pip uses it too.

```python
from packaging.specifiers import SpecifierSet
from packaging.version import Version

print("1.10" > "1.9", Version("1.10") > Version("1.9"))  # -> False True

candidates = ["2.0.9", "2.1.4", "2.1.6", "2.2.0", "3.0.0"]
for text in ("~=2.1", "~=2.1.4", "!=2.1.6,>=2.1"):
    allowed = SpecifierSet(text)
    print(text, [v for v in candidates if v in allowed])
# -> ~=2.1 ['2.1.4', '2.1.6', '2.2.0']
# -> ~=2.1.4 ['2.1.4', '2.1.6']
# -> !=2.1.6,>=2.1 ['2.1.4', '2.2.0', '3.0.0']
```

Never compare versions as strings: `"1.10"` sorts before `"1.9"`.

### A script that carries its own dependencies

A single-file script can declare what it needs in a comment block (PEP 723). `uv run report.py` reads it and builds a temporary environment.

```python
# /// script
# requires-python = ">=3.13"
# dependencies = ["rich>=14"]
# ///
from rich import print

print("[bold]Daily report[/bold]")
```

`uv add --script report.py rich` writes that block for you. This suits operations scripts that live outside any project.

## Pitfalls and interview traps

> [!TRAP]
> "`pip freeze > requirements.txt` is a lock file." It is a photo of one environment. It has no hashes, no markers for other platforms, and mixes your direct dependencies with everything they pulled in. It also includes anything you once installed by accident.

> [!TRAP]
> "The lock file protects people who install my library." It does not. Users of a library get the ranges in its `dependencies`, and their own resolver picks versions. The lock file only fixes your own development and CI.

> [!TRAP]
> Running `uv pip install something` inside a uv project. The package lands in `.venv` but not in `pyproject.toml` or the lock. Your code works until the next `uv sync` removes it. Use `uv add`.

> [!WARNING]
> Private package names can be hijacked. With pip's `--extra-index-url`, pip looks at all indexes and picks the best version, so an attacker can publish your internal name on PyPI with version 99. This is **dependency confusion**. uv by default stops at the first index that has the package.

> [!TRAP]
> Copying `.venv` to a server or into git. Scripts in `.venv/bin` contain absolute paths, and compiled packages are built for one system. Copy the lock file and create the environment there.

## Interview questions

### Q1. What is a virtual environment and why do you need one?

It's a private folder of installed packages for one project, with its own `python` command. Python packages install into an environment, not into a project, and an environment can hold only one version of each package. Without isolation, project A upgrading a shared library would break project B, or even a system tool that uses the same Python. It's a light mechanism: a link to the real interpreter, a `site-packages` folder and a `pyvenv.cfg` file. The standard library is still shared. In production I create one per service, even on a server that runs a single service, because it keeps us away from the system Python.

### Q2. What does activating an environment do? Is it needed on a server?

Activation only edits the current shell. It puts `.venv/bin` first on `PATH` and sets a variable called `VIRTUAL_ENV`, so typing `python` finds the environment's interpreter. Python itself does not care: it decides which packages to use from the location of the executable that was started. So on a server, in a systemd unit or a Dockerfile, I call `.venv/bin/uvicorn` by its full path. That is more explicit, and it avoids the common bug where a cron job runs with a different `PATH` and picks up the system Python.

### Q3. What is the difference between pyproject.toml and a lock file?

`pyproject.toml` holds intent: my direct dependencies with the ranges I believe work. The lock file holds the result: the exact version and hash of every package, including the indirect ones. People edit the first, and tools write the second. I need both. With only ranges, two installs a week apart can give different code. With only exact pins, nobody can tell which packages we chose and which just came along, so upgrades become guesswork. Both go into git, and CI installs with `uv sync --locked`, so a change to one without the other fails the build.

### Q4. What does this print?

```python
from packaging.specifiers import SpecifierSet

print("2.5.0" in SpecifierSet("~=2.1"))    # -> True
print("2.5.0" in SpecifierSet("~=2.1.0"))  # -> False
```

`~=` is the compatible release operator. It fixes everything except the last number you wrote. `~=2.1` fixes the `2` and lets the minor version grow, so 2.5.0 is accepted. `~=2.1.0` fixes `2.1` and only lets the patch grow, so 2.5.0 is refused. One extra `.0` changes the meaning a lot. In shared projects I often write `>=2.1,<3` because every reader understands it without knowing this rule.

### Q5. Optional dependencies or dependency groups: which one when?

Ask who needs them. **Optional dependencies**, also called extras, are for users of the package: `pip install orders-client[s3]` turns on an extra feature. They are written into the published metadata. **Dependency groups** are for people working in the repository: test tools, linters, docs. They are never published. Before PEP 735 many projects abused an extra called `dev` for this, so users could see the team's test tools. For a service that nobody installs as a library, I use only groups: `dev` for daily work, plus separate `test` and `lint` groups so a CI job can install just what it needs.

### Q6. Explain uv lock, uv sync and uv run. What do --locked and --frozen change?

`uv lock` resolves dependencies and writes `uv.lock`. `uv sync` makes the environment match the lock, and removes packages that are not in it. `uv run` does both if needed, then runs a command, so on a laptop I rarely call the others.

By default these commands repair a stale lock silently. `--locked` turns that into an error, which is what I want in CI. `--frozen` skips the check and trusts the lock file. That is useful in a Docker layer where only some project files are present. The risk of `--frozen` is that a dependency added to `pyproject.toml` but not locked is just missing, and you find out at run time.

### Q7. How would you choose between pip, Poetry and uv?

For a new project I'd choose uv. It is fast, it manages Python versions, environments and locking in one tool, and it uses the standard `[project]` table. pip is the baseline: it is available nearly everywhere and good for simple installs, but project management is not its job.

Poetry is mature and still actively developed. Since version 2 it also reads the standard `[project]` table, so the gap is smaller than people think. I would not migrate a healthy Poetry project only for speed, unless CI time really hurts. My rule is one tool per organisation if possible, because mixed tools cost more than any single choice.

> [!SENIOR]
> Mention the exit cost. With metadata in the standard tables, leaving uv or Poetry means replacing the lock file and some `[tool.*]` settings, not rewriting the project. That makes the choice reversible, so it doesn't deserve weeks of debate.

### Q8. What is wrong with this deploy script?

```bash
git pull
pip install -r requirements.txt --upgrade
systemctl restart orders-api
```

Several things. It upgrades on the production machine. If the file holds ranges, deploying one line of our code can also bring in new library versions that no test has seen. It installs into whichever Python `pip` belongs to, maybe the system one. It changes the environment while the old process is still running, so a late import can load a new file into an old process. And rollback is not possible, because the previous versions are not recorded.

I would lock dependencies, build a fresh environment or image in CI with `uv sync --locked --no-dev`, run tests against it, then switch to it. Rolling back means switching back to the previous build.

### Q9. The resolver says "no solution found". How do you handle it?

I read the message from the bottom up. uv prints a chain such as "your project depends on fastapi>=0.160 and starlette<0.30, but fastapi>=0.160 needs starlette>=0.46". So first I find which two requirements disagree, and who asked for each one.

Then I go through the options in order. Is one of the limits ours and out of date? Relax it. Does a newer version of the blocking library accept both? Upgrade it. Is there an alternative library? If the limit in someone else's package is simply too careful, I can force it with `override-dependencies` in `[tool.uv]`. I add a comment and a test, because an override says "I know better than the author". If two tools truly can't live together, I run them in separate environments, for example with `uvx`.

### Q10. Should you put upper bounds on dependencies?

It depends on whether it's an application or a library. An application has a lock file, so versions can't move by surprise. There I use a lower bound, and add an upper bound where I know the next version breaks us, or for a framework where minor versions carry breaking changes, like SQLAlchemy 2.1 to 2.2.

A library is different: its limits become everyone's problem. If my library says `pydantic<2.14` for no real reason, no project can use both it and the new Pydantic. So in libraries I cap only on known breakage, and I test in CI against both the lowest and the highest allowed versions. uv has `--resolution lowest-direct` for the first case.

### Q11. What does requires-python do, and how is it different from .python-version?

`requires-python = ">=3.12"` is a promise in the package metadata: this code supports 3.12 and newer. Installers refuse to use the package on an older Python, and uv resolves the lock so that it works for the whole range. `.python-version` is a local choice: which interpreter this repository uses for development, say 3.13. uv reads it, and downloads that version if it's missing.

For a service I keep them close, because we deploy one version only. A wide range has a real cost: the resolver must find versions that work on all of them. For a library I keep the range wide and run the tests on each version in a CI matrix, with `uv run --python 3.12 pytest` and so on.

### Q12. Two branches both changed uv.lock and git reports a conflict. What do you do?

I don't merge the lock file by hand. It is generated, and a hand-merged file could describe a set of versions that no resolver ever checked. I resolve the conflict in `pyproject.toml` first, because that is the human part. Then I take one side of `uv.lock` completely, for example the main branch version, and run `uv lock`. uv keeps the versions already in that file where they still fit and adds what's missing, so the change stays small. Then tests run. If I left conflict markers in the file, uv would stop with a parse error, so this can't slip through quietly.

### Q13. A critical vulnerability is announced in a library you use. Walk me through your response.

First, are we affected? I search our lock files for the package and version, since it may be an indirect dependency that nobody remembers. `uv tree --invert --package NAME` shows who brings it in. Then I check whether we use the vulnerable part and whether it's reachable from outside. That decides if this is tonight or this week.

The fix is usually `uv lock --upgrade-package NAME`, a small diff, tests and a normal deploy. If a parent package blocks the fixed version, I use an override as a temporary step and open an issue upstream. If we have a cooldown, a security fix needs an exception, so I set `exclude-newer-package` for that one package.

> [!SENIOR]
> Add the prevention step. Across many services, the slow part is finding who is affected. A scheduled job that audits every lock file (with `pip-audit` on an exported requirements file, or uv's own `uv audit`, which was introduced as a preview in June 2026) and automated upgrade pull requests turn a day of searching into minutes.

### Q14. How do you protect a team from malicious packages?

In layers, because no single control is enough. We install only from lock files with hashes, so nothing new arrives by itself. We set a cooldown of a few days, because most malicious releases are found within hours or days. New dependencies get a human look: do we need it, is it maintained, is the name exactly right?

Then we limit the damage. The CI job that runs tests on pull requests has no production secrets, since a bad package can read environment variables. Internal packages come from a private index that is set explicitly for those names. The trade-off is slower updates, so security fixes need a documented fast path. I'd also keep the number of dependencies low: twenty lines of our own code can be cheaper than one more package to trust.

### Q15. You have 30 services on requirements.txt files. How would you move them to uv?

I'd avoid a big-bang change. First I'd pick one low-risk service, and make the first step change the tool but not the versions. `uv add -r requirements.in -c requirements.txt` adds our direct dependencies, and uses the old pinned file as constraints, so the lock starts from the versions already running in production. If the versions and the tool change together, nobody can tell which one caused a failure.

Then I'd write a short template: `pyproject.toml`, CI steps, Dockerfile. I'd move services in small groups with their owners, starting with those that suffer most from slow or broken installs. I'd track two numbers: CI install time, and incidents caused by dependencies. A service that is due to be retired stays as it is.

## Problem solving

### Problem 1: Who brought this package in?

A scan reports a problem in `idna`, but nobody added it. Write a function that reads a `uv.lock` and prints every path from your project to that package. `uv.lock` is TOML, with one `[[package]]` table per package.

#### Solution

Build a map from each package to what it depends on, then walk from the project with depth-first search.

```python
import tomllib

LOCK = """
version = 1
[[package]]
name = "orders-api"
dependencies = [{ name = "fastapi" }, { name = "httpx" }]
[[package]]
name = "fastapi"
dependencies = [{ name = "starlette" }]
[[package]]
name = "starlette"
dependencies = [{ name = "anyio" }]
[[package]]
name = "httpx"
dependencies = [{ name = "anyio" }, { name = "idna" }]
[[package]]
name = "anyio"
dependencies = [{ name = "idna" }]
[[package]]
name = "idna"
"""
```

```python
def paths_to(lock_text: str, root: str, target: str) -> list[list[str]]:
    data = tomllib.loads(lock_text)
    graph = {
        pkg["name"]: [d["name"] for d in pkg.get("dependencies", [])]
        for pkg in data["package"]
    }
    found: list[list[str]] = []

    def walk(name: str, path: list[str]) -> None:
        if name in path:  # package cycles are legal, so guard against them
            return
        path = [*path, name]
        if name == target:
            found.append(path)
            return
        for child in graph.get(name, []):
            walk(child, path)

    walk(root, [])
    return found


for path in paths_to(LOCK, "orders-api", "idna"):
    print(" > ".join(path))
# -> orders-api > fastapi > starlette > anyio > idna
# -> orders-api > httpx > anyio > idna
# -> orders-api > httpx > idna
```

The number of paths can grow very quickly in a big graph. For real use, first keep only packages that can reach the target, or stop at the shortest path. In daily work `uv tree --invert --package idna` answers the same question. A real lock file can also hold two versions of one package for different platforms, so production code would use name plus version as the key.

### Problem 2: Passes locally, fails in CI

A developer adds caching. Tests pass on the laptop. CI fails with `ModuleNotFoundError: No module named 'redis'`. The CI job runs `uv sync --frozen`, then `uv run --frozen pytest`. The developer says "but it is in `pyproject.toml`". What happened, and what would you change?

#### Solution

The developer added `"redis>=8"` to `pyproject.toml` by hand and did not commit the new `uv.lock`. On the laptop, `uv run` quietly updated the lock and installed the package. In CI, `--frozen` told uv not to compare the two files, so it installed the old lock, which has no Redis.

- **Fix now**: run `uv lock` and commit `uv.lock` with the change.
- **Fix the process**: use `--locked` in CI. The job then stops at the install step with "The lockfile at `uv.lock` needs to be updated", which names the real problem.
- **Catch it earlier**: add the `uv-lock` pre-commit hook, and ask people to use `uv add`.

If `pyproject.toml` did **not** list `redis`, the cause would be different: someone ran `uv pip install redis`, or another package installed it on the laptop. The rule is the same: if you import it, declare it yourself.

## Recap

- A virtual environment is a folder with a link to Python and its own `site-packages`. Activation only changes `PATH`.
- One environment holds one version of each package, which is why conflicts exist.
- `pyproject.toml` is intent, the lock file is the exact result. Commit both.
- `~=2.1` allows 2.x, `~=2.1.0` allows only 2.1.x.
- Extras are for your users, dependency groups are for your team.
- `uv sync --locked` in CI, plus `--no-dev` in production. `--frozen` skips the safety check.
- Applications rely on the lock file. Libraries should keep wide ranges and cap only known breakage.
- Never resolve or upgrade during a deploy. Build once, test it, ship the same thing.
- Reduce supply-chain risk with hashes, a cooldown, audits and fewer packages.
