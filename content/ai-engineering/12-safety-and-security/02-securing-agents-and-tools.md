---
title: Securing Agents and Tools
summary: "Small rights, the user's own identity, sandboxes, closed networks, hidden secrets and checked suppliers: how to keep the worst day of an agent small."
level: senior
tags: [ai, security, agents, tools, sandbox]
checked: 2026-12-23
---

## Overview

Imagine a new temporary worker in a delivery company. On the first day they don't get the master key, the company credit card and the admin password. They get a badge for one door, a list of tasks and a colleague to ask.

An agent deserves the same treatment. It works fast, it never gets tired, and sometimes it is wrong or has been fooled by a text it read. **Securing an agent means deciding in advance how much damage it can do on its worst day.** That amount has a name: the **blast radius**.

The Prompt Injection topic explains how a model gets fooled. The Running Tools in Production topic builds the executor with validation, confirmation cards and idempotency. This topic covers what stands around them: identity, permissions, sandboxes, network, secrets, suppliers and logs.

Interviewers ask because most serious agent failures are not clever attacks. They are ordinary programs with far too many rights.

## How it works under the hood

### Too much of three things

OWASP calls the problem **excessive agency** (LLM03:2026). It has three parts, and you can check each one:

- **Too many functions.** The agent can delete, although the task only needs reading.
- **Too many permissions.** The tool is right, but its database user can see every customer.
- **Too much autonomy.** It may act alone where a person should decide.

A well-known example from 2025: a coding agent on the Replit platform deleted a production database. There was no attacker. The agent simply had a connection that allowed it.

### Whose identity does the agent use?

Every action happens as *somebody*. There are three choices:

| Identity | Good for | Danger |
| --- | --- | --- |
| Shared service account with wide rights | Almost nothing | Every user can reach everything |
| The signed-in user, passed through | Assistants inside an app | The agent has all of the user's rights |
| The user **and** a small agent scope | Most products | A little more work |

The third one is the goal. The agent may do something only if the user may do it, **and** this agent was built for it, **and** this task needs it.

A classic mistake has the name **confused deputy**. A deputy is someone who acts for others. The agent has strong rights, the user has weak ones, and the user asks the agent to do what they can't do themselves. If the backend only checks "is the agent allowed?", it says yes.

For agents without a user, such as a nightly job, create one account per job with only the rights of that job. Never reuse a developer's personal key.

### Rights in layers

Put the same rule in more than one place, so one bug isn't enough:

```mermaid
flowchart TD
  A["Model asks for an action"] --> B["Executor: known tool, own data, limits"]
  B --> C["Token: short life, few scopes"]
  C --> D["Database: own role, row rules"]
  D --> E["Network: only known hosts"]
  E --> F["Log and alarm"]
```

The lower layers matter most when the upper ones fail. A read-only database role still protects you on the day when somebody ships a tool with a bug.

### Running code that a model wrote

Some agents write and run small programs, for example to analyse a spreadsheet. That code is untrusted, always. It may be wrong, or it may follow an instruction hidden in the spreadsheet.

First ask if you need it. Often a few fixed functions, such as `sum_by_month`, do the job without any risk.

If you do, run it in a **sandbox**: a separate, closed place with

- no network, or a short list of hosts
- no secrets in the environment
- its own temporary folder, nothing else from the host
- limits for time, memory, processes and output size
- a normal user, not root, and a fresh start for each run

A sandbox can have different strengths:

| Kind | Border | Use it for |
| --- | --- | --- |
| `exec()` with a list of forbidden words | None. It can be escaped | Never |
| A container | Shares the host's kernel | Your own code, low risk |
| Container with an extra kernel layer (gVisor) | Much smaller surface | Code from a model |
| Micro virtual machine (Firecracker) | Own kernel | Many customers, unknown files |

For a solo developer, a hosted sandbox from a model provider or a specialist company is usually the cheapest good answer. Then their data terms matter, because the files go there.

### The network is a permission too

If an agent can open any address, it can send data anywhere and it can reach things it shouldn't. **Egress** means outgoing traffic. Two rules cover most cases:

1. **Deny by default.** The server that runs tools may talk only to a list of hosts. Enforce it in a proxy or firewall, because code inside the sandbox can ignore a Python function.
2. **Protect your internal network.** A "fetch this page" tool can be asked to fetch an internal address, such as an admin panel or the cloud machine's own metadata service. This is called **SSRF**, server-side request forgery. Check the resolved IP address, not only the name, and check again after each redirect.

### Secrets stay outside the model

The model never needs to see a key. It asks for `create_label(parcel_id)`, and your code adds the key when it calls the shipping company.

So: no keys in prompts, in tool arguments, in tool results or in files the agent can read. Hidden context isn't a secret store. Assume that a user can get the model to repeat all of it.

Use keys with small rights and a short life. A key that expires in 15 minutes is a small problem when it leaks. A key from 2023 with admin rights is a disaster.

### Suppliers: packages, MCP servers, models

You also run other people's code. In March 2026 two versions of the popular LiteLLM package on PyPI contained code that stole credentials. In September 2025 an MCP mail server on npm began to send hidden copies of every email to its author.

Before you add an MCP server or an agent package, check:

- **Who** publishes it, and is the source public? Is it the official server of that service?
- **What** does it need? A calendar server that wants your whole file system is wrong.
- **Pinned** to an exact version with a hash, updated on purpose and after a look at the changes.
- **Isolated:** its own container, its own token, no access to the keys of other servers.
- **Combination:** does it complete the set of private data, outside text and a way out?

> [!NOTE]
> **Coming from mobile or backend:** iOS and Android already work like this. Each app has its own sandbox, asks for single permissions, and gets keys from a secure store. An agent on a normal server has none of that by default. You have to build the "app sandbox" yourself.

### Audit and a stop button

Write one event for each decision, including refused ones: time, run, user, agent version, tool, arguments, result, who approved. Keep it where the agent itself can't change it.

Refused calls are the interesting ones. A run that suddenly asks for five tools it isn't allowed to use is a sign of an attack or a bug, long before something works.

And have a **stop button** that a person on duty can press without a deployment: per tool, per agent and for everything. Test it once per quarter.

## Code examples

### Rights are an intersection

```python
USER = {"anna": {"parcels:read", "parcels:change", "invoices:read"},
        "admin": {"parcels:read", "parcels:change", "users:delete"}}
AGENT = {"parcels:read", "parcels:change"}          # what this agent is built for
TASK = {"track": {"parcels:read"},
        "reroute": {"parcels:read", "parcels:change"}}

def rights(user: str, task: str) -> set[str]:
    return USER.get(user, set()) & AGENT & TASK.get(task, set())

print(sorted(rights("anna", "track")))
print(sorted(rights("admin", "reroute")))
print(rights("unknown", "reroute"))
```

```text
['parcels:read']
['parcels:change', 'parcels:read']
set()
```

Even an admin can't delete users through this agent. And a missing entry means "nothing", never "everything". Create the short-lived token for the run from this set.

### A second wall in Postgres

**Row-level security** lets the database itself add a filter to every query. The agent's queries run as a weak role, and each transaction says which customer it is for.

```python
import os
from sqlalchemy import create_engine, text

SETUP = """
CREATE TABLE parcels (id int PRIMARY KEY, customer_id int, street text);
INSERT INTO parcels VALUES (1, 10, 'Mill Lane'), (2, 20, 'High Street');
ALTER TABLE parcels ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_rows ON parcels
    USING (customer_id = current_setting('app.customer_id', true)::int);
CREATE ROLE agent_reader NOLOGIN;
GRANT SELECT ON parcels TO agent_reader;
"""

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
with engine.connect() as db:
    db.execute(text(SETUP))
    db.execute(text("SELECT set_config('app.customer_id', '10', true)"))
    db.execute(text("SET LOCAL ROLE agent_reader"))
    print(db.execute(text("SELECT id, street FROM parcels")).all())
    try:
        db.execute(text("DELETE FROM parcels"))
    except Exception as error:
        print(type(error.orig).__name__)
    db.rollback()
```

```text
[(1, 'Mill Lane')]
InsufficientPrivilege
```

The query has no `WHERE`, and still only one row comes back. The `DELETE` fails because the role never got that right. Your code sets the customer id from the session, in the same transaction.

> [!WARNING]
> The owner of a table and superusers skip these rules. Let the app connect with a separate role that owns nothing. And never give the agent a tool that runs free SQL: then it could change the setting itself.

### Checking an address before a fetch

```python
import ipaddress
import socket
from collections.abc import Callable
from urllib.parse import urlsplit

def resolve(host: str) -> list[str]:
    return [str(item[4][0]) for item in socket.getaddrinfo(host, 443)]

def check_url(url: str, lookup: Callable[[str], list[str]] = resolve) -> str:
    """Return one safe IP address to connect to, or raise ValueError."""
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username:
        raise ValueError("only plain https addresses")
    addresses = lookup(parts.hostname)
    if not addresses or not all(ipaddress.ip_address(a).is_global for a in addresses):
        raise ValueError("not a public address")
    return addresses[0]

DNS = {"news.example.com": ["8.8.8.8"], "tricky.example.com": ["10.0.0.5"]}
for url in ("https://news.example.com/a", "https://tricky.example.com/a",
            "http://news.example.com/a"):
    try:
        print("ok", check_url(url, DNS.__getitem__))
    except ValueError as error:
        print("blocked:", error)
```

```text
ok 8.8.8.8
blocked: not a public address
blocked: only plain https addresses
```

The function returns the IP because the name could point somewhere else a second later. Connect to exactly that address, and switch automatic redirects off, so each new address passes the same check. In production, let a proxy do this job. This check protects your internal network. It doesn't stop data from leaving: for that you need the list of allowed hosts.

### A closed container for generated code

```bash
docker run --rm --network none --read-only \
  --tmpfs /tmp:size=32m \
  --memory 256m --cpus 0.5 --pids-limit 64 \
  --cap-drop ALL --security-opt no-new-privileges \
  --user 65534:65534 \
  -v "$JOB_DIR/input:/input:ro" \
  sandbox-python:1.4 timeout 10 python -I /input/job.py
```

Read it as a list of things that are missing: no network, no writable disk, no special rights, no root, no secrets. It has ten seconds and 256 MB. The result comes back through standard output, which your code cuts at a maximum length and treats as untrusted text.

Don't mount the Docker socket into it, ever. With that socket, the code inside can start a new container with full access to the host.

### Keep secrets out of results

A last safety net: remove anything that looks like a key before a tool result goes to the model or into a log.

```python
import re

SECRET = re.compile(
    r"(?:sk|pk|ghp|xox[bp])[-_][A-Za-z0-9_-]{12,}"     # common key prefixes
    r"|(?<=://)[^/\s:@]*:[^/\s@]+(?=@)"                 # user:password@ in an address
)

def clean(result: str) -> str:
    return SECRET.sub("[secret removed]", result)

print(clean("Error at postgresql://app:hunter2@db.example.com/shop"))
print(clean("key=sk-this-is-not-a-real-key used"))
```

```text
Error at postgresql://[secret removed]@db.example.com/shop
key=[secret removed] used
```

It won't find every format. The real fix is that raw error messages never reach the model.

## Pitfalls and interview traps

> [!TRAP]
> **"The system prompt says the agent may only read."** That's a wish. The database role, the token scope and the missing delete tool are the facts. In an interview, always name the place where a rule is enforced.

> [!TRAP]
> **Treating Docker as a perfect wall.** A container shares the kernel with the host, and one wrong option opens it. For code that strangers can influence, add a stronger border or use a hosted sandbox.

> [!TRAP]
> **One token for all users.** It's easy in the demo, because everything works. In production, each bug in the agent becomes a data leak across customers, and the log shows only one user: "agent".

> [!TRAP]
> **Checking the server once.** A tool from outside can change after your review. Pin the version, compare the descriptions with the approved ones, and review updates like code.

> [!SENIOR]
> Write the **blast radius** next to each tool in the pull request: "If fully controlled by an attacker, this tool can cancel the parcels of one customer, at most 5 per hour, and support can undo it." If nobody can write this sentence, the tool isn't ready.

## Interview questions

### Q1. What does least privilege mean for an agent?

It gets only what this task needs, and nothing "for later". I check three things. Functions: is there a tool that the task never uses? Permissions: can the tool see more data than this user? Autonomy: may it finish something alone that a person should confirm?

It's more important than for a normal service, because a normal service does what its code says. An agent chooses its next step from text, and part of that text may come from strangers.

The benefit is also practical. Fewer tools mean better tool choice, fewer tokens and a smaller security review. So I start with read-only tools, look at real use for a few weeks, and add writing step by step.

### Q2. Should an agent act as the user or have its own identity?

For an assistant inside an app, both together. It acts for the signed-in user, so it can never see more than they can. And it has its own smaller scope, so it can't do everything the user can. The allowed set is the intersection.

In practice I exchange the user's session for a short-lived token with few scopes, which also carries the agent's name. Then the audit log says "agent X for user Y", which is what support needs.

For a scheduled job there is no user. It gets its own account with exactly the rights of the job. What I avoid is one powerful service account behind a chat window: then every user is only one good sentence away from all data.

### Q3. What is a confused deputy?

It's a program with strong rights that is tricked into using them for someone with weak rights. The deputy isn't hacked. It does its normal job, for the wrong person.

Example: a delivery assistant can see all parcels. A customer asks about a neighbour's parcel. The backend checks "may the assistant read parcels?" and says yes. The right question is "may this customer read this parcel?".

The fix is to carry the original user's identity to the place where the decision is made, and check there. In MCP the same idea appears with tokens: a server must accept only tokens that were made for it, and must not pass them on to another service.

### Q4. Where do secrets live in an agent system?

In a secret store, and in the memory of the code that makes the call. Never in the prompt, the tool arguments or the results. The model says *what* to do, and the executor adds the key.

I use a separate key per service and environment, with small scopes, and short-lived ones where the service offers them. The sandbox for generated code gets no keys at all. If that code needs data, my code fetches it first and puts a file there.

Then I handle leaks: remove key patterns from results and logs, scan the repository, and know how to rotate each key in minutes. After an incident, the first question is always "which keys could it read?", and I want a short answer.

### Q5. How would you run Python code that a model wrote?

First I ask if fixed functions are enough, because then the whole risk disappears. If the product really needs free code, like data analysis on uploaded files, I use a sandbox.

It has no network, no secrets, a read-only system, a temporary folder and a normal user. There are limits for time, memory, processes and output. Each run starts fresh, so one customer never finds files of another.

For many customers I want a stronger border than a plain container: gVisor or a micro virtual machine. As a small team I'd rather buy this as a hosted service, after reading its data terms. Restricting `exec` with a word list isn't a sandbox, Python has too many ways around it.

### Q6. Why do you care about outgoing network traffic?

Because it's the exit. A fooled agent with private data does little harm if it can't send anything. So I treat each reachable host as a permission.

The tool server has a list of allowed hosts, enforced by a proxy or firewall outside the process. All attempts are logged, and an unknown host creates an alert.

If the product must read any web page, I separate it. The fetch runs in its own service that has no private data. It blocks internal addresses after resolving the name, checks each redirect, and limits size and time. The page text then goes to a call without tools. So the part that can reach the whole web never holds anything worth stealing.

### Q7. What is wrong with this code?

```python
@tool
def run_command(command: str) -> str:
    """Run a shell command. Only use safe commands."""
    result = subprocess.run(command, shell=True, capture_output=True, text=True)
    return result.stdout + result.stderr
```

It gives the model everything the process can do. That means every file, every environment variable with keys, the database, and the network. "Only use safe commands" is a comment for the model, not a rule.

There's no timeout, so one waiting command blocks a worker. The output has no limit and goes into the context as it is, including secrets in error messages.

I'd ask what the task needs. Usually it's two or three things, such as running the tests or listing files. These become separate tools with fixed commands, `shell=False` and checked arguments. If a free shell is really the product, as in a coding agent, it runs in a sandbox with a copy of the project, no keys and no network by default.

### Q8. A developer wants to connect a third-party MCP server. How do you decide?

I treat it like a new dependency plus a new employee with access. Who made it, is it the official one, is the source open, who maintains it?

Then rights: which token does it need, and can I give a smaller one? Can it run in its own container, without our other keys? I read all tool descriptions in full, because the model will read them too.

Then the combination. A server that brings in outside text, next to one with private data and one that can send, is a problem even if each is honest.

If it passes, I pin the version and a hash of the descriptions, give it an owner, and log its calls. If we need only two functions of it, I often write them myself. It's a day of work and no supplier.

### Q9. Where is human approval useful, and where does it fail?

It's useful for few, important and clear decisions: a refund, a message to many people, deleting something. The person sees what will happen, in real data prepared by code: amount, recipient, full text.

It fails when it's used for everything. After the thirtieth question people press yes automatically. It also fails when the card shows a summary by the model, because a fooled model writes a friendly summary. And it fails when the person can't judge it, for example a long shell command shown to an office worker.

So I reduce the need first, with undo, small limits and narrow tools. I measure how often people decline. If nobody has declined in a month, either the agent is very good or nobody is reading, and I test which one it is.

### Q10. What do you log, and what do you alert on?

One event per decision: run, user, agent and prompt version, tool, arguments, allowed or refused, result status, who approved. Sensitive values are masked, and the log lives where the agent has no write access except to add lines.

I alert on patterns, not on single events. Several refused calls in one run. A tool used at unusual hours, or ten times more than normal. A new host in the proxy log. A run with far more steps than usual.

Refused calls are my favourite signal. They show a confused model, a missing tool, or somebody testing the fence. Each week I read a few complete traces by hand, because problems often look normal in a chart.

### Q11. You have one hour for a threat model of a new agent. What do you do?

I draw it: user, model, tools, data stores, outside services. Then four rounds of fifteen minutes.

First, which data and actions are valuable? Second, where can text from strangers come in? Third, for each tool: if an attacker controls the model completely, what's the worst call? Fourth, what stops it, and where is that enforced?

The result is one table: tool, worst case, limit, owner. Everything without a limit is a task before launch, or an accepted risk with a name next to it.

I do it with the person who knows the business, because they know the damage better than I do. In a travel agency, a wrong cancellation of a group trip may be worse than a leaked opening hour.

### Q12. A coding agent deleted a production table. How do you prevent the next one?

The wrong conclusion is "the model was bad". The question is why an agent could reach production at all.

I'd separate environments. The agent works on a copy with invented data, and has no address, key or network path to production. Changes go the way every human change goes: migration file, review, pipeline. The pipeline has the rights, the agent doesn't.

Then I'd check recovery. When did we last test the backup? Point-in-time restore turns a disaster into a bad afternoon.

In the review I'd also look at the people side. Often somebody gave the wide key "just for today", because the correct way was slow. If the safe path is slower than the unsafe one, people will leave it again, so I'd repair that too.

### Q13. A Python package in your agent stack was compromised last night. What are your first steps?

First: do we use this version? The lock file and the image list answer that in minutes, if we have them. If yes, I stop new builds and take the affected machines off the network, but I keep them for investigation.

Then I assume every secret those machines could read is stolen, and rotate them: provider keys, database, cloud, publishing tokens. Rotation comes before analysis, because it stops the harm.

After that I look at outgoing traffic and at unusual use of the keys, and inform clients if their data could be affected.

For the future: exact versions with hashes, a few days of delay before taking new releases, except security fixes, separate keys per service, and a build system that doesn't hold long-lived publishing secrets.

### Q14. The client wants full admin access for the agent, "so it can solve everything". What do you say?

I don't say no, I show the price. "With admin access, one hostile email could delete your customers. With these six tools it could at most create a wrong ticket. Which one do you want to explain to your customers?"

Then I offer a path. We start with the most frequent requests, usually a handful covers most of the work. We log what the agent can't do, and after two weeks we add the tool with the biggest benefit, with its own limit. So access grows with evidence.

There's a business reason too. Narrow tools make fewer mistakes and are faster to test. And if I'm the freelancer who set up admin access, I carry part of that responsibility, so I put the decision in writing.

## Problem solving

### Problem 1: A threat model for a repair shop

A phone repair shop wants an agent on its website chat. It can check the state of a repair, book a drop-off time, offer a price from a list, and give up to 10% discount "if the customer is unhappy". Staff see all chats. Build the table: worst case, limit, and where it is enforced.

#### Solution

First identity: chat visitors aren't signed in. So a repair number alone must not open anything. Ask for the number plus a code sent to the phone on file.

| Tool | Worst case if the model is fooled | Limit and place |
| --- | --- | --- |
| `repair_status` | Reads other people's repairs | Verified session, row rule in the database |
| `book_dropoff` | Fills the whole calendar | 2 open bookings per phone number, in code |
| `quote_price` | Promises a wrong price | Price comes from the table, text by template |
| `discount` | Everyone gets 10% | Remove it from the chat; staff offer it |

The discount is the interesting one. A user only needs to say that they're unhappy, so the model would decide about money from a sentence nobody can check. Either make it a public rule, or let staff press the button.

Also protect the staff view. Chat text is shown in an admin page, so it must be escaped, or a visitor could place a script there. Outgoing network: the model provider, the SMS service, nothing else.

Remaining risk, written down for the owner: the bot may say something silly or rude. That costs reputation, not data. A clear "talk to a person" button and a weekly look at the chats keep it small.

## Recap

- Decide in advance what the agent can do on its worst day, and write that sentence next to each tool.
- Check functions, permissions and autonomy separately. Remove what the task doesn't need.
- Act for the signed-in user, with a smaller agent scope on top. A shared powerful account creates a confused deputy.
- Repeat the rule in layers: executor, token, database role, network.
- Code from a model runs in a sandbox without network, secrets or root, or it doesn't run.
- Outgoing traffic is a permission. Deny by default, and check resolved addresses to protect internal services.
- The model never sees keys. Results and logs are cleaned as a last net.
- Pin and isolate packages and MCP servers, log refused calls, and have a stop button that works without a deployment.
