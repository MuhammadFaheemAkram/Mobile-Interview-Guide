---
title: Configuration and Secrets
summary: "How one build runs safely in every environment: typed settings checked at start-up, secrets that can be rotated, feature flags, and what to do after a leak."
level: advanced
tags: [configuration, secrets, pydantic-settings, security, feature-flags]
checked: 2026-12-23
---

## Overview

**Configuration** is everything that changes between your laptop, staging and production while the code stays the same: the database address, the log level, the size of a pool.

A **secret** is a piece of configuration that gives access to something: a database password, an API key, a signing key. If a stranger reads your log level, nothing happens. If a stranger reads your payment key, you have an incident.

Interviewers like this topic because it looks easy. The follow-up questions are where candidates separate: what happens when a value is missing, how do you change a password while 40 processes use it, and what do you do in the first ten minutes after a key reaches GitHub.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** in a mobile app, configuration is usually chosen at **build** time, with schemes, flavours or `--dart-define`. On a server you build once and choose at **start** time. The other difference is trust: anybody can unpack an app, so an app can't keep a secret. A server can.

## How it works under the hood

### One build, many environments

A well-known list of rules for services, the **Twelve-Factor App**, says: keep configuration in the environment, outside the code. The test is simple. Could you publish the repository today without exposing any credential?

```mermaid
flowchart TD
  A["One image, tag 3f9c2d1"] --> B["Staging"]
  A --> C["Production"]
  D["Staging settings and secrets"] --> B
  E["Production settings and secrets"] --> C
```

The image that passed the tests in staging is exactly the image that goes to production. If you build a new one for production, you release something that nobody tested.

### Where does each value belong?

| Kind | Example | Where it lives |
| --- | --- | --- |
| Constant | Page size limit, tax rules | Code, reviewed like code |
| Setting | Log level, service URL, pool size | Environment, versioned in the deploy repository |
| Secret | Database password, API key | Secret manager |
| Feature flag | New checkout on or off | Flag service or a table |
| Business data | A shop's opening hours | Database, with an admin screen |

Not everything should be a setting. Each one is a new way for two environments to differ, and a combination that nobody tested. If a value is the same everywhere and never changes without a code review, a constant is better.

### What an environment variable really is

When Linux starts a process, it gives it a list of `NAME=value` texts. Python copies them into `os.environ`. This explains the behaviour:

- **Everything is text.** `"False"` is a non-empty string, so it is true in an `if`.
- **It is fixed at start.** Nobody can change it from outside. A new value needs a new process.
- **Child processes inherit it.** A tool started with `subprocess` sees your secrets too.
- **It isn't hidden.** On Linux the same user and root can read `/proc/PID/environ`, and some error reporters attach all variables to a crash.

Environment variables are still the normal choice, since every language and platform supports them. You only need to know the weak points.

### Where pydantic-settings looks

The first source that has the value wins:

1. Arguments to `Settings(...)`, used in tests
2. Environment variables
3. The `.env` file
4. Files in `secrets_dir`, one file per value
5. The default in the class

So a real environment variable beats the `.env` file. That is what you want: a forgotten `.env` in an image can't override production.

### How a secret reaches the app

A **secret manager** (AWS Secrets Manager, Google Secret Manager, HashiCorp Vault) stores secrets encrypted, controls who may read each one, keeps versions and writes an access log.

But then the app needs a password to reach the secret manager, doesn't it? It doesn't. The platform gives the workload an **identity**: an IAM role on AWS, a service account on Google Cloud. The cloud can prove which container is asking, so no first secret exists.

```mermaid
sequenceDiagram
  participant P as Platform
  participant A as App
  participant S as Secret manager
  P->>A: Start with role orders-api
  A->>S: Read orders/db, signed by role
  S->>S: Is this role allowed?
  S-->>A: Value, version 7
  A->>A: Connect to the database
```

The value can travel in three ways, and the difference matters when it changes:

| Way | New value arrives | Notes |
| --- | --- | --- |
| Environment variable | On restart | Simplest. ECS and Kubernetes can fill it for you |
| Mounted file | While running, if you read it again | Kubernetes volumes, Cloud Run volumes |
| Fetched by the app | When your cache expires | Most flexible, but the manager must be up |

> [!WARNING]
> A Kubernetes `Secret` is only base64 text, which is encoding and not encryption. By default it is stored unencrypted in the cluster's database. Turn on encryption at rest, and limit who may read Secrets.

### Rotation: always two valid values

**Rotation** means replacing a secret, on a schedule or after a problem. If you change the password in one step, every process that still holds the old one fails. So there must be a time when **both** are valid:

```mermaid
flowchart LR
  A["Create new"] --> B["Accept both"]
  B --> C["Use new"]
  C --> D["Check old is unused"]
  D --> E["Remove old"]
```

For a database this means two users with the same rights, for example `app_a` and `app_b`. While the app uses one, you change the password of the other. AWS calls this **alternating users**.

The best secret is one that expires by itself. Roles and OIDC give credentials for minutes or hours, so there is less to rotate and less to leak.

### Feature flags

A **feature flag** is a switch that you change **while the app runs**. It separates two events that people mix: *deploy* (the code is on the server) and *release* (users see it).

| Type | Example | Lifetime |
| --- | --- | --- |
| Release | New checkout for 10% of users | Days or weeks, then delete |
| Operations | Turn off recommendations under load | Permanent |
| Experiment | Button text A or B | Until the result |
| Permission | Export for premium customers | Permanent, really a product rule |

Flags cost something: each one doubles the number of paths through that code. A release flag needs an owner and a date for its removal.

## Code examples

### Settings that check themselves

Group related values, limit them, and add rules for production. `__` in a variable name goes one level into the nested model:

```python
from typing import Literal, Self

from pydantic import BaseModel, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Database(BaseModel):
    host: str
    password: SecretStr
    pool_size: int = Field(5, ge=1, le=50)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_nested_delimiter="__", hide_input_in_errors=True,
    )

    environment: Literal["local", "staging", "production"]
    db: Database
    debug: bool = False

    @model_validator(mode="after")
    def safe_in_production(self) -> Self:
        if self.environment == "production" and self.debug:
            raise ValueError("DEBUG must be off in production")
        return self
```

`environment` has no default on purpose. A default of `"local"` would let a badly configured production server start with local behaviour.

```python
import os

os.environ |= {"ENVIRONMENT": "production", "DB__HOST": "db.example.com",
               "DB__PASSWORD": "not-a-real-one", "DB__POOL_SIZE": "10"}
settings = Settings()
print(settings.db)
# -> host='db.example.com' password=SecretStr('**********') pool_size=10
```

Now three mistakes at once. The app must refuse to start, and say everything that is wrong:

```python
from pydantic import ValidationError

os.environ |= {"ENVIRONMENT": "prod", "DB__POOL_SIZE": "500"}
del os.environ["DB__HOST"]
try:
    Settings()
except ValidationError as error:
    for e in error.errors(include_url=False, include_input=False):
        print(".".join(map(str, e["loc"])), "->", e["msg"])
```

```text
environment -> Input should be 'local', 'staging' or 'production'
db.host -> Field required
db.pool_size -> Input should be less than or equal to 50
```

This is **fail fast**. In a rolling deploy the new process never becomes ready, and the old one keeps serving. Without the check, the mistake waits inside the code until the first customer needs that value.

### Seeing the order of the sources

One value from each place. Each later source fills only what is still missing:

```python
import os
import tempfile
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

folder = Path(tempfile.mkdtemp())
(folder / ".env").write_text("REGION=env-file\nCOLOUR=env-file\n")
(folder / "secrets").mkdir()
for name in ("region", "colour", "token"):
    (folder / "secrets" / name).write_text("secret-file")
os.environ["REGION"] = "environment"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=folder / ".env", secrets_dir=folder / "secrets"
    )
    region: str
    colour: str
    token: str
    tier: str = "default"


print(Settings())
# -> region='environment' colour='env-file' token='secret-file' tier='default'
print(Settings(region="argument").region)  # -> argument
```

`secrets_dir` fits Docker and Kubernetes secrets, which appear as files such as `/run/secrets/token`.

### Settings in FastAPI

Create the object once, and get it through a dependency, so that a test can replace it:

```python
from functools import lru_cache
from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    support_email: str = "help@example.com"


@lru_cache
def get_settings() -> Settings:
    return Settings()


app = FastAPI()


@app.get("/support")
def support(settings: Annotated[Settings, Depends(get_settings)]):
    return settings.support_email


client = TestClient(app)
print(client.get("/support").json())  # -> help@example.com
app.dependency_overrides[get_settings] = lambda: Settings(support_email="t@test")
print(client.get("/support").json())  # -> t@test
```

A lazy function has one risk: the check runs at the first request, not at start. So also call `get_settings()` in the lifespan or in `create_app()`.

### Accepting two secrets during a rotation

Two services share a secret and sign their messages with it. The receiver accepts a **list**, with the current one first:

```python
import hashlib
import hmac


def sign(body: bytes, secret: str) -> str:
    return hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def verify(body: bytes, signature: str, secrets: list[str]) -> bool:
    return any(
        hmac.compare_digest(sign(body, secret), signature)
        for secret in secrets
    )


body = b'{"order": 7}'
from_old_sender = sign(body, "old-secret")
print(verify(body, from_old_sender, ["old-secret"]))                # -> True
print(verify(body, from_old_sender, ["new-secret", "old-secret"]))  # -> True
print(verify(body, from_old_sender, ["new-secret"]))                # -> False
```

The order of the deploys is the real answer: first the receiver accepts both, then the sender signs with the new one, then the receiver forgets the old one. Add a counter for messages that used the old secret, so you know when the last step is safe.

### A new database password without a restart

SQLAlchemy can ask for the password each time it opens a **new** connection. The `do_connect` event runs just before:

```python
import os
from sqlalchemy import create_engine, event, text

engine = create_engine(os.environ["DATABASE_URL_SYNC"], pool_recycle=900)


def current_password() -> str:  # in real code: from a cache of a few minutes
    print("asked for the password")
    return "from-the-secret-manager"


@event.listens_for(engine, "do_connect")
def add_password(dialect, record, args, params):
    params["password"] = current_password()


for _ in range(2):
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
engine.dispose()  # pretend that the connections were recycled
with engine.connect() as conn:
    conn.execute(text("SELECT 1"))
```

```text
asked for the password
asked for the password
```

Three uses, two questions: the second use took a connection from the pool. Postgres checks the password only when a connection opens, so existing connections continue after a change. `pool_recycle` replaces them within 15 minutes.

For an async engine, listen on `engine.sync_engine`. The same hook works for short-lived database tokens from a cloud role.

## Pitfalls and interview traps

> [!TRAP]
> **`bool(os.environ["DEBUG"])`.** Any non-empty text is true, so `DEBUG=false` turns debugging **on**. Pydantic reads `false`, `0`, `no` and `off` correctly.

> [!TRAP]
> **The settings error that prints a password.** By default a Pydantic error shows the wrong input. A typo in `DATABASE_URL` can then write the URL, with the password, to the logs. Set `hide_input_in_errors=True` on every settings class.

> [!TRAP]
> **A default for a secret.** `jwt_secret: str = "change-me"` means that a missing variable isn't an error. The service runs in production with a key that anyone can read in the repository. Secrets never have defaults.

> [!TRAP]
> **A list in an environment variable.** For `origins: list[str]`, pydantic-settings expects JSON: `["https://a.example.com"]`. The text `a,b` raises a `SettingsError` at start.

> [!TRAP]
> **`if settings.environment == "production"` all over the code.** Staging then never runs the production path. Give each behaviour its own setting, such as `send_real_emails`, and check the environment name only for safety rules.

> [!TRAP]
> **Deleting the commit after a leak.** The key is still in clones, forks, caches and perhaps with a bot. Deleting hides the problem and fixes nothing. Revoke first.

## Interview questions

### Q1. What is the difference between configuration and a secret, and where do you keep each?

Configuration is what changes between environments. A secret is configuration that gives somebody access.

Normal settings can be visible. I keep them in the deploy repository, so that changes get a review and have a history. Secrets go to a secret manager with access rules and an access log. The repository holds only the name of the secret.

In the app both come through one typed settings object. The code doesn't care where a value came from, but secrets have the type `SecretStr`, so they don't appear when somebody prints the object.

### Q2. Why use environment variables, and what are their weak points?

They work with every language and platform, they keep values out of the code, and the same image runs everywhere.

The weak points come from how they work. They are text, so I need parsing. They are fixed at start, so a new value needs a restart. Child processes inherit them. And they can leak through a debug page, a crash report or a `docker inspect`.

For most services I accept that, with typed settings and a scrubber in the error reporter. For very sensitive keys I prefer a mounted file, or a service such as KMS that signs for me, so that my process never holds the key.

### Q3. What does this print?

```python
import os

os.environ["DEBUG"] = "False"
os.environ["WORKERS"] = "4"

print(bool(os.environ["DEBUG"]))
print(os.environ["WORKERS"] * 2)
print(os.environ.get("REGION") or "eu-west-1")
```

```text
True
44
eu-west-1
```

Values in `os.environ` are always strings. `"False"` isn't empty, so it is true. `"4" * 2` repeats the text.

The third line hides a smaller trap. With `or`, an empty variable also gives the default. `os.environ.get("REGION", "eu-west-1")` gives the default only when the variable is missing, and returns an empty string when it is set but empty.

I avoid all three by reading the environment in one place, with types.

### Q4. In what order does pydantic-settings read its sources?

Arguments first, then environment variables, then the `.env` file, then the secrets directory, then the defaults. The first one that has the value wins.

It is useful in practice. In tests I pass arguments. On my laptop the `.env` file fills the values. In production the platform sets real variables, which win over a file that somebody copied into the image by mistake.

I can change the order or add a source with `settings_customise_sources`, for example a YAML file or AWS Secrets Manager. I do that rarely. With many sources, "where does this value come from?" becomes a real question during an incident.

### Q5. Why should an application refuse to start when a setting is wrong?

Because the alternative is a failure at a random later time. If the payment key is missing, the service starts, the health check is green, the deploy finishes, and the first customer who pays gets a `500`.

When the check runs at start, the new version never becomes ready. A rolling deploy stops by itself, and the old version keeps serving. The person who made the mistake sees it within a minute.

I also report all problems at once, not only the first one, and I hide the values in the message.

There is a limit. I check that values exist and have the right form. I don't refuse to start because an external service is slow today, or my service can't restart during somebody else's outage.

### Q6. How do you handle the `.env` file in a team?

It is for local development only. It is in `.gitignore` and in `.dockerignore`, so that it reaches neither the repository nor the image.

I commit a `.env.example` with every name and harmless values. To stop it from getting old, a small test in CI creates `Settings(_env_file=".env.example")`. If somebody adds a setting and forgets the example, the test fails.

Local values should be harmless: a database in Docker, test keys from the payment provider. Nobody needs a production password on a laptop. If a shared development secret is needed, people fetch it from the secret manager with their own login, not from a chat message.

### Q7. What is wrong with this code?

```python
class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env")
    database_url: str = "postgresql://admin:admin@localhost/shop"
    payment_key: str = "test-key-123"
    debug: bool = True


settings = Settings()
logger.info("Starting with %s", settings.model_dump())
```

The defaults are the main problem. If production loses a variable, the app starts with the test payment key and in debug mode, and nobody notices. Required values should have no default, and `debug` should be `False` unless somebody turns it on.

The log line writes every secret to the log system, where far more people can read it. The keys are plain `str`, so nothing hides them. I use `SecretStr` and log only a few safe fields.

`settings = Settings()` at import time is less serious. It makes tests harder, because importing the module already needs a full environment.

And the app connects as `admin`. It should have its own database user with only the rights it needs.

### Q8. Why use a secret manager? The platform can already set variables.

The variable is only the last step of delivery. The questions are who can see the value, who changed it, and how it is replaced.

A secret manager gives encryption, permissions for each secret, versions, an access log and automatic rotation for some databases. If a value is typed into a deploy screen by hand, there is no history, and people keep copies in chat.

The app proves who it is with its role, so there is no first password to protect. Usually the platform reads the secret and gives it to my container as a variable. The code stays simple, and I still get the control.

The cost is small, on AWS about $0.40 per secret each month plus calls. For a single server with two secrets, a file that only the service user can read is an honest start.

### Q9. How do you change the database password without downtime?

I need a moment when both passwords work. A Postgres user normally has one password, so I use two users, `app_a` and `app_b`, that are members of the same role. That role owns the rights.

The app runs as `app_a`. I give `app_b` a new password, store it as the current secret, and do a rolling restart. During the rollout both users work. When no connection from `app_a` remains, which I see in `pg_stat_activity`, I change its password too. Next time the roles are reversed.

With one user it is also possible, because open connections continue after a password change. But a process that opens a **new** connection with the old value fails. The app must then read the secret again and retry.

I automate it and run it often. A rotation that happens once in three years is an outage with a date.

> [!SENIOR]
> Mention ownership. If `app_a` created the tables, `app_b` can't change them. Migrations should run as a separate owner role, and the app users should only read and write.

### Q10. A cloud key was pushed to a public GitHub repository ten minutes ago. What do you do?

**First, revoke it.** Bots scan public commits all the time, so I treat it as used. I create a new key, deploy it and turn off the old one. If it gives wide access, I turn it off at once and accept a short outage.

**Second, look at what happened.** The provider's audit log shows calls from that key since the commit: new users, new machines, data that was read. An attacker often creates a second way in, so revoking the key may not be enough.

**Third, tell people.** Security, my lead, and legal or the client if data may be affected. Early, with facts, and without blaming anybody.

**Then clean up.** Rewriting the history is worth little after the key is dead, since clones, forks and cached pages remain.

**Last, prevent it.** A secret scanner before each commit, push protection on the repository, and above all a short-lived role in place of a key.

> [!SENIOR]
> Say which decision you would make alone. "I revoke a leaked production key immediately, and explain the short outage afterwards" is better than waiting for a meeting. Then describe the review without blame: why was a permanent key on a laptop at all?

### Q11. What is a feature flag, and how is it different from a setting?

A setting is read at start, belongs to the deployment and is the same for all users. A flag is read for each request, can change in seconds, and can be different per user.

I use flags to put unfinished work on the main branch safely, to release to 5% of users first, and as a switch to turn off an expensive feature during an incident.

The danger is the leftovers. Old flags create paths that nobody tests. So each release flag gets an owner, a removal date and a ticket on the day it is created.

The app must also work when the flag service is down. I keep the last known values in memory, and each flag has a safe default in code, usually "off".

### Q12. It works in staging and fails in production. How do you make the environments more alike?

First I find the difference. I compare the settings of both by name, and look at what is missing or has another form. I log a safe summary at start: version, environment, and which optional features are on.

Then I reduce the possible differences:

- The same image in both, never a separate build.
- Settings in version control, with a shared base and a small file per environment. The difference is then visible in a review.
- The pipeline loads the production settings into the `Settings` class **before** the deploy, with fake values for secrets.
- The same types of services: real Postgres in staging, not SQLite.

They will never be identical. Data size and traffic are different, so I still use a canary for risky changes.

### Q13. The mobile team wants to put a third-party API key in the app. What do you say?

The key won't be secret. Anyone can unpack the app or watch its traffic with a proxy on their own phone. Hiding the text only slows them down by an hour.

So I ask what the key can do. Some keys are made to be public, such as a maps key that is limited to our bundle id and has a quota. Those can go in the app, with the limits switched on.

If the key costs money or reads data, it stays on the server. The app calls our API with the user's token, and our API calls the provider. There we can check permissions, limit each user, log and rotate the key without an app release.

If the call must go directly to the provider, for example a large upload, the server gives a token that works for a few minutes and for one action.

### Q14. You join a company where ten services keep secrets in `.env` files on servers and in old commits. What is your plan?

I start with the risk, not with the tool.

**Week one:** I list the secrets, where they are and what each one can do. A scanner over the git history helps. I rotate the dangerous ones first: anything in a repository, payment keys, cloud keys with wide rights. I also turn on scanning for new commits, so that the problem stops growing.

**Next:** I choose the secret manager of the cloud that we already use, and move **one** service completely, with a role, its secrets, a rolling restart and a tested rotation. I write down the steps.

**Then:** the other teams move their services with that guide, the most sensitive ones first. Each move ends with a rotation, because the old value has been in too many places.

**At the end:** direct access to production files is removed, and rotation is a routine.

I would show progress as a simple number: how many long-lived secrets remain. The slow part is people, so the new way must be easier than the old one.

> [!SENIOR]
> Name the trade-off. A secret manager is a new dependency at start-up. If it is down, running services continue, but new ones can't start. That is acceptable for most companies, but you should have said it before the incident does.

## Problem solving

### Problem 1: Rename a setting without breaking a deploy

`SMTP_URL` must become `MAIL_URL` in 12 environments. The configuration lives in another repository and is deployed separately. How do you do it without a moment when a service can't start?

#### Solution

It is expand and contract again. For a while the code accepts both names:

```python
import os
from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    mail_url: str = Field(
        validation_alias=AliasChoices("MAIL_URL", "SMTP_URL")
    )


os.environ["SMTP_URL"] = "old-name"
print(Settings().mail_url)  # -> old-name
os.environ["MAIL_URL"] = "new-name"
print(Settings().mail_url)  # -> new-name
```

1. Release the code that accepts both. The new name wins.
2. Add `MAIL_URL` in all environments, and keep `SMTP_URL`.
3. Log a warning when only the old name is set. Wait until it is silent.
4. Remove the old name from the code, then from the environments.

Keep `SMTP_URL` in the environments until the end, because a rollback to the old code still needs it.

### Problem 2: A cached secret that recovers

The app calls a partner with an API key that is rotated every day. Write a small provider. It must not call the secret manager for each request, and after a `401` it must fetch the new key once.

#### Solution

```python
import time
from collections.abc import Callable


class CachedSecret:
    def __init__(self, fetch: Callable[[], str], ttl: float = 300):
        self.fetch, self.ttl = fetch, ttl
        self.value: str | None = None
        self.expires = 0.0

    def get(self) -> str:
        if self.value is None or time.monotonic() >= self.expires:
            self.value = self.fetch()
            self.expires = time.monotonic() + self.ttl
        return self.value

    def refused(self, used: str) -> None:
        if used == self.value:  # nobody has refreshed it yet
            self.value = None


def call_partner(secret: CachedSecret, send: Callable[[str], int]) -> int:
    key = secret.get()
    status = send(key)
    if status == 401:
        secret.refused(key)
        status = send(secret.get())  # one retry, never a loop
    return status


versions = iter(["key-1", "key-2"])
secret = CachedSecret(lambda: next(versions))
print(call_partner(secret, lambda key: 200))                            # -> 200
print(call_partner(secret, lambda key: 200 if key == "key-2" else 401))  # -> 200
```

Three details to say out loud:

- `refused` compares the key first. If 50 requests fail together, the ones that come late don't throw away the fresh key.
- There is one retry. With a key that is truly invalid, a loop would send useless traffic to the partner.
- If the secret manager is down when the time expires, it is better to keep using the old value and log an error than to fail.

With threads, put a lock around the fetch, so that only one of them asks the manager.

## Recap

- Build once, configure at start. The image that passed staging is the one that goes to production.
- Constants in code, settings in the environment, secrets in a manager, flags in a flag service.
- Environment variables are text, fixed at start and inherited by child processes.
- pydantic-settings order: arguments, environment, `.env`, secrets directory, defaults.
- Fail at start with all errors at once. No defaults for secrets, `SecretStr` for their type, and `hide_input_in_errors=True`.
- Apps prove who they are with a role, so there is no first secret. Prefer credentials that expire.
- Rotation needs a time when two values are valid: accept both, switch, check, remove.
- After a leak: revoke first, then investigate, tell people, clean up and prevent.
- A flag separates deploy from release. Give it an owner, a safe default and a removal date.
- A key inside a mobile app is public. Keep it on the server.
