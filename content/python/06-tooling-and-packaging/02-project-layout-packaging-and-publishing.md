---
title: Project Layout, Packaging and Publishing
summary: "Where files go in a Python repository, what wheels and sdists contain, and how to version and publish shared packages safely from CI or a monorepo."
level: advanced
tags: [python, packaging, wheels, monorepo, publishing]
checked: 2026-12-23
---

## Overview

**Packaging** means turning a folder of Python code into one file that a tool can install somewhere else. That file is called a **wheel**. **Publishing** means uploading it to an index: PyPI for the public, or a private index inside a company.

You may never publish to PyPI. You still use these ideas every day:

- Your tests import your code because the project is installed into its own environment.
- Commands such as `uvicorn` and `pytest` exist because their packages declare entry points.
- A Docker build is slow, or needs a C compiler, because a wheel is missing.
- Several services share code, and someone has to decide how.

Interviewers use the topic to check whether you can set up a repository that a team can live with, and whether you can ship shared code without breaking others.

> [!TIP]
> **Coming from Swift, Kotlin or Dart:** a wheel is close to an `.aar` file: built once, unpacked by the consumer. SwiftPM and pub usually ship **source** that your build compiles. Python consumers never compile pure Python packages. They only unpack them.

## How it works under the hood

### Distribution name and import name are different things

There are two meanings of "package" in Python:

- A **distribution package** is what you install: `uv add pillow`.
- An **import package** is a folder with Python modules: `import PIL`.

The names often match, but nothing forces them to. In your own projects keep them the same, apart from `-` and `_`. The project `orders-api` contains the folder `orders_api`, because a dash is not legal in an `import` statement.

### Flat layout or src layout

```text
flat layout              src layout
orders-api/              orders-api/
  pyproject.toml           pyproject.toml
  orders_api/              src/
    __init__.py              orders_api/
    main.py                    __init__.py
  tests/                       main.py
    test_orders.py         tests/
                             test_orders.py
```

The difference is what Python can import **by accident**. Python often puts the current folder on its import path. In the flat layout, `import orders_api` then works from the repository root even when the project is not installed.

That sounds handy, but it hides mistakes. Your tests may import the source folder while the wheel you ship is missing a file. With `src/`, the import works only if the project is installed, so tests use what users get.

| | Flat | `src/` |
| --- | --- | --- |
| Works without installing | Yes | No |
| Catches packaging mistakes | Often not | Yes, when tests use a normal install |
| Root files importable by accident | Yes | No |
| Good for | Small apps, scripts | Libraries, most services |

### Editable installs

If the project must be installed, do you reinstall after each edit? No. An **editable install** puts a small pointer in `site-packages` instead of a copy. The pointer is often a `.pth` file: a text file with a path that Python adds to `sys.path` at start-up. Your edits are live.

`uv sync` installs your own project this way if `pyproject.toml` has a `[build-system]` table. For a production image, `uv sync --no-editable` installs a real copy, so the source folder is not needed at run time.

### Frontends and backends

Building has two halves with a standard interface between them (PEP 517):

- The **frontend** is the command you run: `uv build`, `pip install .`, `python -m build`.
- The **backend** does the work: it reads your files and writes the wheel.

```toml
[build-system]
requires = ["uv_build>=0.14.0,<0.15"]
build-backend = "uv_build"
```

The frontend creates a temporary environment, installs what `requires` lists, and calls the backend.

| Backend | Choose it when |
| --- | --- |
| `uv_build` | Pure Python, standard layout, little configuration |
| `hatchling` | Pure Python with plugins or custom build steps |
| `setuptools` | Existing projects, C extensions |
| `maturin` | Rust extensions through PyO3 |

`setup.py` is not dead: setuptools still reads it for extension modules and old projects. What you should no longer do is run it as a command, such as `python setup.py install`.

### Wheels and sdists

| | Wheel (`.whl`) | Sdist (`.tar.gz`) |
| --- | --- | --- |
| Holds | Files ready to install | Source, plus what is needed to build |
| To install | Unzip into `site-packages` | Build a wheel first, then install it |
| Runs package code at install | No | Yes, the build backend and its scripts |
| Needs a compiler | Never | If it has C or Rust code |

A wheel is a zip file with a strict name. The name says where it can run:

```text
shared_auth-1.4.0-py3-none-any.whl
numlib-2.1.0-cp313-cp313-manylinux_2_28_x86_64.whl
name  -version-python-abi-platform
```

- `py3-none-any`: pure Python, runs anywhere.
- `cp313-cp313`: built for CPython 3.13 and its binary interface (**ABI**).
- `manylinux_2_28_x86_64`: Linux with glibc 2.28 or newer, on Intel or AMD.

The installer picks the best wheel that matches the machine. If none matches, it falls back to the sdist and tries to compile. This is why a brand-new Python version, or Alpine Linux (which uses musl instead of glibc), can turn a ten-second install into a ten-minute one.

Inside each wheel is a `.dist-info` folder with the metadata: name, version, requirements, entry points and a hash of every file. The files import, but the metadata is what makes them a *package*.

### Entry points

An **entry point** is a named reference to a Python object, stored in the metadata. There are two common uses.

```toml
[project.scripts]
orders-admin = "orders_api.cli:main"

[project.entry-points."orders.exporters"]
csv = "orders_api.exporters.csv:run"
```

- `project.scripts` creates a command. At install time, a small file `bin/orders-admin` is written that imports `orders_api.cli` and calls `main()`.
- Any other group is a **plugin registry**. An application asks "who has registered under `orders.exporters`?" and loads them. pytest finds its plugins in this way.

### From code to index

```mermaid
flowchart TD
  A["Source and pyproject.toml"] -->|uv build| B["Sdist and wheel"]
  B -->|smoke test| C["Clean environment"]
  C -->|uv publish| D["Index: PyPI or private"]
  D -->|uv add| E["Other projects"]
```

On PyPI a released file is final. You can't upload a different file under the same name, even after deleting it. A bad release is **yanked** instead: resolvers skip it, except when a user has pinned exactly that version. Then you publish a new version.

### Versioning

Python versions follow PEP 440, not strictly semantic versioning. `1.4.0rc1` and `1.4.0.post1` are valid. The usual schemes are:

- **SemVer style** (`2.3.1`): major for breaking changes, minor for features, patch for fixes. It fits libraries.
- **CalVer** (`2026.12.1`): says when it was released. It fits applications and data packages.
- **Commit hash or build number**: normal for a service that is deployed and never installed by others.

Keep the version in one place. Put it in `pyproject.toml`, change it with `uv version --bump minor`, and read it at run time from the installed metadata.

### Private indexes

```toml
[[tool.uv.index]]
name = "company"
url = "https://packages.example.com/simple/"
publish-url = "https://packages.example.com/upload/"
explicit = true

[tool.uv.sources]
company-auth = { index = "company" }
```

`explicit = true` means only packages listed in `sources` may come from this index. The other direction matters more: `company-auth` can **never** come from PyPI, so nobody can hijack the name. Credentials stay out of the file. For this index uv reads `UV_INDEX_COMPANY_USERNAME` and `UV_INDEX_COMPANY_PASSWORD`.

### Trusted publishing

The old way to publish from CI was a long-lived API token in the CI secrets. If it leaks, an attacker can publish as you until someone notices.

With **trusted publishing**, no secret is stored:

```mermaid
sequenceDiagram
  participant CI as CI job
  participant ID as CI identity service
  participant PyPI as PyPI
  CI->>ID: Who am I?
  ID-->>CI: Signed identity token
  CI->>PyPI: Here is my identity token
  PyPI->>PyPI: Check repo, workflow, environment
  PyPI-->>CI: Upload token for 15 minutes
  CI->>PyPI: Upload wheel and sdist
```

You tell PyPI once which repository and workflow may publish. The mechanism is **OIDC** (OpenID Connect), a standard way for one service to prove an identity to another. Cloud deploys use the same idea.

### Monorepos with workspaces

A **monorepo** keeps several services and shared libraries in one git repository. A uv **workspace** gives every member its own `pyproject.toml`, and one shared `uv.lock` at the root.

```text
shop/
  pyproject.toml        [tool.uv.workspace]
  uv.lock
  services/orders-api/
  services/billing-worker/
  libs/shared-auth/
```

One lock means one version of each library everywhere. That is the benefit and also the limit: two members can't use incompatible versions of Pydantic.

## Code examples

### See the difference between the layouts

This creates both layouts in a temporary folder and tries a plain import from the project root.

```python
import subprocess
import sys
import tempfile
from pathlib import Path


def try_import(root: Path) -> str:
    done = subprocess.run(
        [sys.executable, "-c", "import billing; print('imported')"],
        cwd=root, capture_output=True, text=True,
    )
    return (done.stdout or done.stderr).strip().splitlines()[-1]


with tempfile.TemporaryDirectory() as folder:
    for layout, base in (("flat", "."), ("src", "src")):
        root = Path(folder) / layout
        package = root / base / "billing"
        package.mkdir(parents=True)
        (package / "__init__.py").touch()
        print(f"{layout}: {try_import(root)}")
# -> flat: imported
# -> src: ModuleNotFoundError: No module named 'billing'
```

The project was never installed. The flat layout worked by luck. The `src/` layout told the truth.

### Set up a workspace

```toml
# pyproject.toml at the root
[tool.uv.workspace]
members = ["services/*", "libs/*"]
```

```toml
# services/orders-api/pyproject.toml
[project]
name = "orders-api"
version = "0.1.0"
requires-python = ">=3.13"
dependencies = ["fastapi>=0.165", "shared-auth"]

[tool.uv.sources]
shared-auth = { workspace = true }

[build-system]
requires = ["uv_build>=0.14.0,<0.15"]
build-backend = "uv_build"
```

```bash
uv run --package orders-api pytest services/orders-api
uv sync --package orders-api --locked --no-dev
```

The library is editable inside the workspace, so a change in `shared-auth` is visible to the service at once. The last command installs one service with only what it needs, which is what its Docker image should contain.

### Read your own version

```python
from importlib.metadata import PackageNotFoundError, version


def app_version(distribution: str) -> str:
    try:
        return version(distribution)
    except PackageNotFoundError:
        return "0.0.0+unknown"  # running from source, not installed


print(app_version("orders-api"))  # -> 0.0.0+unknown
```

Use the **distribution** name here, not the import name. The value can go into `FastAPI(version=...)`, logs and the health endpoint.

### Load plugins through entry points

To show what an installed plugin looks like on disk, this example writes the files by hand. In real life the wheel brings them.

```python
import sys
import tempfile
from importlib.metadata import entry_points, version
from pathlib import Path

with tempfile.TemporaryDirectory() as folder:
    site = Path(folder)
    (site / "csv_export.py").write_text("def run(rows): return ','.join(rows)\n")
    info = site / "csv_export-1.2.0.dist-info"
    info.mkdir()
    (info / "METADATA").write_text(
        "Metadata-Version: 2.4\nName: csv-export\nVersion: 1.2.0\n"
    )
    (info / "entry_points.txt").write_text(
        "[orders.exporters]\ncsv = csv_export:run\n"
    )
    sys.path.insert(0, folder)

    print(version("csv-export"))  # -> 1.2.0
    for plugin in entry_points(group="orders.exporters"):
        export = plugin.load()  # imports csv_export now, not earlier
        print(plugin.name, export(["a", "b"]))  # -> csv a,b
```

The application never imports `csv_export` by name. Installing another package is enough to add a format.

### Publish from GitHub Actions

```yaml
on:
  push:
    tags: ["v*"]
jobs:
  build:
    runs-on: ubuntu-latest
    permissions: { contents: read }
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10.4.2
      - run: uv build --no-sources
      - run: uv run --isolated --no-project --with dist/*.whl tests/smoke.py
      - uses: actions/upload-artifact@v7
        with: { name: dist, path: dist/ }
  publish:
    needs: build
    runs-on: ubuntu-latest
    environment: pypi
    permissions: { id-token: write }
    steps:
      - uses: astral-sh/setup-uv@v10.4.2
      - uses: actions/download-artifact@v8
        with: { name: dist, path: dist/ }
      - run: uv publish
```

- `id-token: write` lets the job ask for its identity token. Only the publish job has it, so build scripts can't publish.
- The smoke test installs the wheel in a clean environment and imports it. It catches missing files.
- `--no-sources` ignores `[tool.uv.sources]`, so the build sees what outside users will see.
- In a real workflow, pin each action to a full commit hash, because tags can be moved.

## Pitfalls and interview traps

> [!TRAP]
> "My service has no `[build-system]`, and tests can't import it." Without that table uv treats the project as a set of scripts and does not install it. Add the table (and `src/`), instead of adding `sys.path.append` or setting `PYTHONPATH` everywhere.

> [!TRAP]
> Opening data files with a path relative to the working folder, such as `open("templates/mail.html")`. It works in the repository and fails once installed or started from another folder. Use `importlib.resources`, shown in Problem 1.

> [!TRAP]
> "Installing a package runs no code, it only copies files." True for a wheel, false for an sdist, where the build backend runs code. `uv sync --no-build --no-install-project` installs your dependencies and refuses any that has no wheel. Your own project is then built in a second `uv sync`.

> [!WARNING]
> Workspaces do not isolate imports. All members can share one environment, so `billing-worker` can import a library that only `orders-api` declared. It works on a laptop and fails in the worker's image. Test each member with `uv run --isolated --package NAME`.

> [!TRAP]
> A generic import name such as `utils`, `common` or `app` in a package that you share. Two installed distributions with the same top-level name overwrite each other's files. Prefix it: `shop_common`.

## Interview questions

### Q1. What is the difference between a module, a package and a distribution?

A module is one `.py` file. An import package is a folder of modules that you can import as one name. A distribution is the thing you install from an index, with a name, a version and metadata, and it can contain one or more import packages. The names can differ: you install `pillow` but import `PIL`, and you install `pyjwt` but import `jwt`. This matters in practice when an import fails and you need to find out what to install, or when you read a version with `importlib.metadata`, which wants the distribution name. In our own projects I keep the names equal, except for dashes and underscores.

### Q2. src layout or flat layout: which one do you choose?

I choose `src/` for libraries and for most services. In the flat layout, Python can import the package simply because I'm standing in the repository root. So tests can pass although the built wheel misses a file. With `src/`, the import works only when the project is installed, so tests check something closer to what we ship. It also keeps root files such as scripts and config off the import path.

The cost is one install step, and uv does that for me. For a tiny internal script, or an existing flat project without problems, I would not change it. Moving every file breaks git history and open branches for a small gain.

### Q3. What is a wheel and how is it different from an sdist?

A wheel is a built package: a zip file with the files exactly as they go into `site-packages`, plus metadata. Installing it is basically unzipping, so it's fast and runs none of the package's code. An sdist is the source archive. The installer must first build a wheel from it, which runs the build backend and may need a C or Rust compiler.

I publish both. The wheel is for nearly everyone. The sdist is for platforms I did not build for, and for people such as Linux distributors who must build from source. If a project has compiled code, I need one wheel per platform and Python version, or a stable-ABI wheel that covers several Python versions.

### Q4. After upgrading the Docker base image to a new Python, pip install takes ten minutes. Why?

Probably some packages have no wheel for that Python version yet, so pip downloads the sdist and compiles it. The log says "Building wheel for ...". The same happens after moving to Alpine, because it uses musl, and `manylinux` wheels need glibc. They need `musllinux` wheels.

I'd first find which packages are being built. Then the options are: upgrade them to a release that has wheels, stay on the previous Python for a few months, or build the wheels once in CI and store them in our private index. For the step that installs dependencies in CI, I'd also add uv's `--no-build` or pip's `--only-binary :all:`, so a missing wheel is a clear error and not a slow surprise.

### Q5. How does typing `uvicorn` start a Python program?

Its package declares a script entry point: a command name, a module and a function, like `uvicorn = "uvicorn.main:main"`. When the wheel is installed, the installer writes a small executable file into the environment's `bin` folder. That file starts with the path of the environment's Python, imports the module and calls the function.

That explains two things people run into. The command works without activation if you call it by its full path. And it breaks if you move the environment to another folder, because the path inside is absolute. For my own project I declare `[project.scripts]` for admin commands, instead of telling people to run a file by its path.

### Q6. What is an editable install, and when should you not use one?

It installs the project's metadata normally, but instead of copying the code it leaves a pointer to the source folder. Edits are visible at the next start, without reinstalling. That's what I want on a laptop and what `uv sync` does by default.

I don't use it in production or for the final test of a package. In an image, the environment would depend on a source folder that must stay in the same place. And an editable install can't prove that the wheel is complete: a template that was forgotten in the build is still found in the source folder. So in the release pipeline I build the wheel, install it into a clean environment and run a short smoke test against it.

### Q7. What is wrong with this package configuration?

```toml
[project]
name = "company-auth"
version = "1.4.0"
requires-python = "==3.13.2"
dependencies = ["fastapi==0.166.0", "pyjwt==2.13.0", "pytest>=9"]
```

It's a library that behaves like an application. The exact pins mean every service must use the same FastAPI and PyJWT patch versions, so two libraries written like this can hardly be used together. A security fix in PyJWT would need a new release of our library first. `requires-python` with an exact patch version blocks every other Python, including the next security release. And `pytest` is a development tool, so it would be installed in production everywhere.

I'd use ranges such as `fastapi>=0.160` and `pyjwt>=2.10,<3`, `requires-python = ">=3.12"`, and move pytest to a dependency group. The exact versions belong in the lock file used by the library's own CI. I'd also add a `[build-system]` table.

### Q8. How do you version an internal library?

SemVer style, with a written definition of what "breaking" means for us: a removed or renamed public function, a new required argument, a changed exception type, or a raised minimum Python version. Everything not exported on purpose is private, so I keep a small public surface in `__init__.py`.

For a breaking change I deprecate first. The old function stays for a release or two and raises a `DeprecationWarning`. Then I remove it in a major version, with a short migration note. The version lives in one place, `pyproject.toml`, and CI refuses to publish if the git tag and the version differ. Services themselves don't need SemVer. For them the commit hash is more useful, because the question is "what is running?".

### Q9. A bad version of your library is on the index. What do you do?

I don't try to replace the file. On PyPI that is impossible, and on a private index that allows it, it's harmful: lock files hold hashes, so every existing install would start to fail. I **yank** the release. Resolvers then skip it for new installs, while services that have pinned it can still build. Next I publish a fixed version, usually a patch release that reverts the change, because a revert is faster and safer than a new fix. Then I tell the teams, and check who already locked the bad version.

If the release leaked a secret or is malicious, yanking is not enough. I delete it, rotate the secret at once and treat it as a security incident, because copies may already exist.

### Q10. Explain trusted publishing. Why is it better than an API token?

The CI platform gives each job a signed, short-lived identity token that says which repository, workflow and environment it runs in. PyPI is configured to trust one such combination. The job exchanges its identity token for an upload token that lives for 15 minutes. So no long-lived secret is stored in CI that could leak from a log, a compromised action or an old laptop.

It does not solve everything. Anyone who can change that workflow or push the release tag can still publish. So I protect the release environment with required reviewers, restrict who can create tags, and keep the build in a separate job without the `id-token` permission, because build steps run third-party code.

> [!SENIOR]
> Name what is left after the fix. "Trusted publishing moves the trust from a secret to our repository rules" shows that you see the whole chain, not only the feature.

### Q11. Three services need the same authentication code. How do you share it?

There are three choices. **Copy it**: fine for thirty lines that rarely change, bad for security code, because a fix must be made three times. **Publish an internal library**: each service upgrades when it wants. The price is release work, and old versions stay in production for months. **Workspace in a monorepo**: one change updates the library and all services together, and CI shows at once what breaks. The price is that all services move at the same speed and share dependency versions.

If one team owns the three services, I'd use a workspace. If several teams with separate release rhythms use it, I'd publish a package. I also keep the library small. Token validation belongs there. Business rules about orders do not, or the library slowly becomes a shared monolith.

### Q12. What are the limits of a uv workspace? When would you avoid it?

There is one lock file and one `requires-python` range that suits all members. So if a data job needs an old NumPy while a service needs the new one, a single workspace gets painful. You can declare conflicting groups, but it becomes complex. Also, Python can't stop a member from importing a package that only another member declared, so missing dependencies stay hidden until deployment.

I avoid it when projects have different owners and lifecycles, or truly conflicting dependencies. In that case they can still live in the same repository with separate lock files, connected by path dependencies. The second problem I handle in CI by syncing each service alone, with `uv sync --package NAME`, and running its tests in that environment.

### Q13. Your monorepo CI takes 40 minutes on every pull request. What would you change?

First I'd measure where the time goes, because the answer is often not what people think. The biggest win is usually to test only what a change can affect: map changed files to workspace members, add everything that depends on them, and run those tests. A change to the lock file or root config still runs everything. I'd keep a full run on the main branch, to catch mistakes in that logic.

Then the usual steps: cache uv's downloads with the lock file as the key, run members as parallel jobs, and split slow integration tests from unit tests. I'd set a target, for example ten minutes at the 95th percentile, and watch it, because CI time always grows back.

> [!SENIOR]
> Talk about the cost for people too. A 40-minute check leads to bigger pull requests and more context switching. That is a better argument for spending a week on CI than the price of the machines.

### Q14. How do you organise the folders inside a FastAPI service?

By layer (`routers/`, `models/`, `schemas/`, `services/`) or by feature (`orders/`, `payments/`, each with its own router, models and logic). By layer is easy to understand in a small service. When it grows, one change touches five folders, and boundaries disappear. By feature keeps related code together, and shows which part depends on which.

I start by layer when there are only a few endpoints, and move to features when I see two or three clear business areas. In both cases `main.py` only assembles the app, configuration has one module, and database set-up another. More important than the choice is that everybody follows it, and that a tool checks the import rules, not only reviewers.

## Problem solving

### Problem 1: The template that disappeared

A service sends emails with a template stored next to the code. It works in development. In the Docker image, which installs a wheel, it fails with `FileNotFoundError: mailer/welcome.txt`. The code is `open("src/mailer/welcome.txt")`. Explain and fix it.

#### Solution

The path is relative to the **working folder** of the process, not to the Python file. In the image there is no `src/` folder; the package lives in `site-packages`. The code should ask Python where the package is, with `importlib.resources`.

```python
import sys
import tempfile
from importlib.resources import files
from pathlib import Path

with tempfile.TemporaryDirectory() as folder:
    # Stand-in for an installed package in site-packages.
    package = Path(folder) / "mailer"
    package.mkdir()
    (package / "__init__.py").touch()
    (package / "welcome.txt").write_text("Hello {name}!")
    sys.path.insert(0, folder)

    template = files("mailer").joinpath("welcome.txt")
    print(template.read_text(encoding="utf-8").format(name="Sara"))
    # -> Hello Sara!
```

There is a second possible cause: the file is not in the wheel at all. Check with `python -m zipfile -l dist/*.whl`. `uv_build` includes files inside the module folder. setuptools may need `package-data` settings. To stop it from coming back, add a smoke test in CI that installs the wheel in a clean environment and renders one email.

### Problem 2: Which members must be tested?

You have a monorepo. Given the internal dependencies between members and a list of changed files, return the members whose tests must run. A change to `uv.lock` or the root `pyproject.toml` affects everybody.

#### Solution

Turn the dependency map around, so each member knows who **uses** it. Then start from the changed members and walk upwards.

```python
from collections import defaultdict, deque

MEMBERS = {
    "libs/shared-db": [],
    "libs/shared-auth": ["libs/shared-db"],
    "services/orders-api": ["libs/shared-auth"],
    "services/billing-worker": ["libs/shared-db"],
    "services/docs-site": [],
}
GLOBAL_FILES = {"uv.lock", "pyproject.toml"}


def affected(changed_files: list[str]) -> list[str]:
    if GLOBAL_FILES & set(changed_files):
        return sorted(MEMBERS)
    used_by = defaultdict(set)
    for member, needs in MEMBERS.items():
        for dependency in needs:
            used_by[dependency].add(member)

    start = {m for m in MEMBERS for f in changed_files if f.startswith(m + "/")}
    seen, queue = set(start), deque(start)
    while queue:
        for user in used_by[queue.popleft()] - seen:
            seen.add(user)
            queue.append(user)
    return sorted(seen)


print(affected(["libs/shared-auth/src/shared_auth/jwt.py"]))
# -> ['libs/shared-auth', 'services/orders-api']
print(affected(["services/docs-site/README.md"]))  # -> ['services/docs-site']
print(len(affected(["uv.lock"])))  # -> 5
```

It is a breadth-first search, so the work grows with the number of members plus their links. The `+ "/"` matters: without it, `libs/shared-db-tools` would also match `libs/shared-db`.

A good follow-up is "what about a file that belongs to no member?", such as a CI script. The safe default is to test everything for an unknown path, and to list the harmless ones, such as `README.md`, explicitly.

## Recap

- The install name (distribution) and the import name can differ. Keep them the same in your own code.
- `src/` makes imports work only when the project is installed, so packaging mistakes show up early.
- A wheel is a zip that is unpacked. An sdist must be built, which runs code and may need a compiler.
- Wheel names carry Python, ABI and platform. No match means a slow source build.
- Entry points create commands and plugin systems from metadata.
- Libraries publish wide ranges. Applications pin with a lock file.
- Released files are final: yank a bad one and publish a new version.
- Trusted publishing replaces stored tokens with a 15-minute token tied to one workflow.
- A workspace shares one lock file. It fits one team and one rhythm, and it does not isolate imports.
- Load data files with `importlib.resources`, never with a path relative to the working folder.
