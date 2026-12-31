---
title: Building an MCP Server
summary: "A small MCP server for a repair shop on Postgres, built in steps: tools, errors, tests, user confirmation, sign-in for remote use, and deployment."
level: advanced
tags: [ai, mcp, python, postgres, oauth]
checked: 2026-12-23
---

## Overview

The Model Context Protocol topic explains the idea: one server offers tools, and any AI app can use them. Here we build one.

The example is a phone repair shop. Customers ask "Is my phone ready?" all day. The shop already has a Postgres database with its repairs. The shop's staff use a desktop AI app, and we want it to look up a repair, and to cancel one after a confirmation. Opening the server to the customers themselves comes in step 6.

In interviews this appears as a practical task ("write a small MCP server") or as a review ("what is missing before this goes live?"). A first tool is about ten lines. Interviewers look for the rest: clear errors, tests without a model, permission checks, confirmation, and a safe deployment.

Three terms from that topic: the **host** is the AI app, a **tool** is a function the model may call, and **stdio** and **Streamable HTTP** are the two ways to connect (a local child process, or a web service).

## How it works under the hood

### Four layers

```mermaid
flowchart TD
  H["Host with a model"] -->|"stdio or HTTP"| T["Tools: names, descriptions, limits"]
  T --> S["Service: rules and permissions"]
  S --> D["Postgres"]
```

Keep the **tool layer thin**. A tool translates: it takes simple arguments, calls the service, and turns the outcome into a short text or object that a model understands. The business rules live in the service, where your REST API can use them too.

> [!NOTE]
> **Coming from mobile or backend:** a tool function is like a FastAPI endpoint. The decorator registers it, type hints define the input, Pydantic validates it. The difference is the reader of your response: not a developer with documentation, but a model that decides its next step from your text.

### What the SDK does with your function

| You write | The SDK makes from it |
| --- | --- |
| Function name | Tool name |
| Docstring | Description that the model reads |
| Type hints and `Field` | Input schema and validation |
| Return type | Output schema and structured result |
| A `Context` parameter | Injected, hidden from the model |

So names, docstrings and types are not decoration. They are the interface.

### Three outcomes of a call

1. **Success**: the return value, as text for the model and as structured data for code.
2. **An expected failure**: you raise `ToolError("...")`. The model reads your message and can correct itself.
3. **A bug**: any other exception. The model sees only `Error executing tool X`. The details go to your log.

The third rule protects you. An exception text can hold a query, a host name or a password, and the model might repeat it to the user.

### What lives for how long

A database engine must be created once, not per call. The SDK has a **lifespan** function for that, the same idea as in FastAPI: code before `yield` runs at start, code after it at shutdown. Tools reach the yielded object through `Context`.

## Code examples

The examples build one server step by step. They use the official SDK, version 2 (`pip install "mcp[cli]"`), and SQLAlchemy.

### Step 1: The service

Nothing here knows about MCP.

```python
import asyncio, os
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

class Base(DeclarativeBase): ...

class Repair(Base):
    __tablename__ = "repairs"
    id: Mapped[int] = mapped_column(primary_key=True)
    phone: Mapped[str] = mapped_column(index=True)
    device: Mapped[str]
    status: Mapped[str] = mapped_column(default="waiting")

class RepairService:
    def __init__(self, sessions):
        self.sessions = sessions

    async def by_phone(self, phone: str, limit: int) -> list[Repair]:
        query = select(Repair).where(Repair.phone == phone).order_by(Repair.id.desc())
        async with self.sessions() as session:
            return list(await session.scalars(query.limit(limit)))

    async def cancel(self, repair_id: int) -> Repair | None:
        async with self.sessions.begin() as session:
            repair = await session.get(Repair, repair_id, with_for_update=True)
            if repair and repair.status == "waiting":
                repair.status = "cancelled"
            return repair
```

`cancel` is **idempotent**: calling it twice has the same effect as calling it once. That matters, because models and networks both repeat calls.

### Step 2: The server and its first tool

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated
from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field

@asynccontextmanager
async def lifespan(server: MCPServer) -> AsyncIterator[RepairService]:
    engine = create_async_engine(os.environ["DATABASE_URL"], pool_size=5)
    try:
        yield RepairService(async_sessionmaker(engine, expire_on_commit=False))
    finally:
        await engine.dispose()

mcp = MCPServer("repair-shop", lifespan=lifespan, log_level=None,
                instructions="Look up and cancel phone repairs of one shop.")

def service(ctx: Context) -> RepairService:
    return ctx.request_context.lifespan_context
```

Now the tool. Look at how much work the words do:

```python
class RepairInfo(BaseModel):
    repair_id: int
    device: str
    status: str

Phone = Annotated[str, Field(pattern=r"^\+\d{8,15}$",
                             description="With country code, e.g. +15550100123")]

@mcp.tool(annotations=ToolAnnotations(read_only_hint=True))
async def find_repairs(phone: Phone, ctx: Context) -> list[RepairInfo]:
    """Find the newest repairs of a customer by phone number (at most 5).

    Use this first when a customer asks about a repair and gives no repair id.
    """
    found = await service(ctx).by_phone(phone, limit=5)
    if not found:
        raise ToolError("No repairs. Ask the customer to check the number.")
    return [RepairInfo(repair_id=r.id, device=r.device, status=r.status) for r in found]
```

- The docstring says **when** to use the tool, not only what it does.
- The pattern stops a bad number before it reaches the database.
- The result has three fields, not the whole row. Fewer tokens, and no private columns by accident.
- "At most 5" protects the context from a customer with 400 repairs. The result is sent to the model again with every later call, so a long list costs money many times.

`log_level=None` only means that the SDK leaves the logging set-up to your app.

### Step 3: Test it in memory

`Client` accepts the server object directly. There is no process, port or model, so these tests are fast and always give the same result.

```python
from mcp import Client

async def seed():
    engine = create_async_engine(os.environ["DATABASE_URL"])
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(Repair.__table__.insert(), [
            {"phone": "+15550100123", "device": "Pixel 9", "status": "ready"},
            {"phone": "+15550100123", "device": "iPhone 15", "status": "waiting"}])
    await engine.dispose()

async def main():
    await seed()
    async with Client(mcp) as client:
        tool = (await client.list_tools()).tools[0]
        print(list(tool.input_schema["properties"]))
        ok = await client.call_tool("find_repairs", {"phone": "+15550100123"})
        print(ok.structured_content["result"][0])
        none = await client.call_tool("find_repairs", {"phone": "+15550100999"})
        print(none.is_error, none.content[0].text)
        bad = await client.call_tool("find_repairs", {"phone": "0100"})
        print(bad.is_error, "pattern" in bad.content[0].text)

asyncio.run(main())
```

```text
['phone']
{'repair_id': 2, 'device': 'iPhone 15', 'status': 'waiting'}
True Error executing tool find_repairs: No repairs. Ask the customer to check the number.
True True
```

The first line proves something useful: `ctx` is not in the schema, so the model can't see or fill it. In a project, put `seed` in a pytest fixture and turn the prints into asserts.

These tests show that the server is correct. They don't show that a model **picks the right tool**. For that you need a small eval with real questions, covered in the Designing Good Tools topic.

### Step 4: Ask before a write

Cancelling is a side effect, so the user should confirm it. The server asks through the host. In SDK version 2, you declare a parameter that is filled by a **resolver**, a function that returns a question.

```python
from mcp.server.mcpserver import Elicit, Resolve

class Confirm(BaseModel):
    ok: bool = Field(description="Yes, cancel this repair")

async def ask_cancel(repair_id: int, ctx: Context) -> Elicit[Confirm]:
    async with service(ctx).sessions() as session:
        repair = await session.get(Repair, repair_id)
    if repair is None:
        raise ToolError(f"No repair {repair_id}. Use find_repairs to get the id.")
    return Elicit(f"Cancel repair {repair_id} ({repair.device})?", Confirm)

@mcp.tool(annotations=ToolAnnotations(destructive_hint=True, idempotent_hint=True))
async def cancel_repair(repair_id: int, ctx: Context,
                        answer: Annotated[Confirm, Resolve(ask_cancel)]) -> str:
    """Cancel a repair that has not started yet. The user is asked to confirm."""
    if not answer.ok:
        return "The user said no. Nothing was changed."
    repair = await service(ctx).cancel(repair_id)
    if repair.status != "cancelled":
        raise ToolError(f"Too late: the repair is already {repair.status}.")
    return f"Repair {repair_id} is cancelled."
```

The question names the device from the **database**, not from the model. So if the model picked the wrong id, the user sees it.

In the test, a callback plays the user:

```python
from mcp.types import ElicitResult

async def says_yes(context, params) -> ElicitResult:
    print("asked:", params.message)
    return ElicitResult(action="accept", content={"ok": True})

async def main():
    await seed()
    async with Client(mcp, elicitation_callback=says_yes) as client:
        tools = {t.name: t for t in (await client.list_tools()).tools}
        print(list(tools["cancel_repair"].input_schema["properties"]))
        for repair_id in (2, 1, 77):
            reply = await client.call_tool("cancel_repair", {"repair_id": repair_id})
            print(reply.content[0].text)

asyncio.run(main())
```

```text
['repair_id']
asked: Cancel repair 2 (iPhone 15)?
Repair 2 is cancelled.
asked: Cancel repair 1 (Pixel 9)?
Error executing tool cancel_repair: Too late: the repair is already ready.
Error executing tool cancel_repair: No repair 77. Use find_repairs to get the id.
```

The `answer` parameter is not in the schema, so the model can't confirm for the user. If the host doesn't support questions, the call fails. That is the safe direction.

One thing is still missing: this server lets every caller cancel every repair. That is acceptable for staff on the shop's own machines. For customers, the service must also check who owns the repair, and for that it needs an identity.

### Step 5: Run it

The same object serves both transports. Which one you choose is a start option:

```python
import sys

if __name__ == "__main__":
    if "--http" in sys.argv:
        mcp.run("streamable-http", port=8000, stateless_http=True)
    else:
        mcp.run()        # stdio
```

Since the 2026-07-28 version the protocol has no sessions. Clients that still speak an older version do open one, unless you set `stateless_http=True`. Set it when more than one worker or machine serves the traffic.

For stdio, a host needs only the command. Many desktop hosts read a file like this (the name and place of the file differ, so check your host):

```json
{
  "mcpServers": {
    "repair-shop": {
      "command": "/srv/repair-shop/.venv/bin/python",
      "args": ["/srv/repair-shop/server.py"],
      "env": {"DATABASE_URL": "postgresql+asyncpg://shop_app@localhost/shop"}
    }
  }
}
```

To try tools by hand, run `mcp dev server.py` (it needs Node). It opens the Inspector, a small web page where you list and call tools without a model.

### Step 6: Know who is calling

A remote server for customers must identify the user. The SDK checks the `Bearer` header for you. You supply a **token verifier**, a class that turns a token into user data or `None`.

```python
from mcp.server import MCPServer
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.provider import AccessToken
from mcp.server.auth.settings import AuthSettings

URL = "https://mcp.example.com/mcp"

def token(name: str, user: str, audience: str = URL) -> AccessToken:
    return AccessToken(token=name, client_id="desktop-app", subject=user,
                       scopes=["repairs:read"], resource=audience)

class FakeVerifier:                      # production: check a signed JWT here
    known = {"t-sana": token("t-sana", "sana"),
             "t-other": token("t-other", "sana", "https://other.example.com/mcp")}
    async def verify_token(self, value: str) -> AccessToken | None:
        return self.known.get(value)

remote = MCPServer("repair-shop", log_level=None, token_verifier=FakeVerifier(),
                   auth=AuthSettings(issuer_url="https://auth.example.com",
                                     resource_server_url=URL,
                                     required_scopes=["repairs:read"],
                                     validate_token_resource=True))

@remote.tool()
def my_repairs() -> str:
    """List the repairs of the signed-in customer."""
    return f"repairs of {get_access_token().subject}"
```

`my_repairs` has **no user parameter**. The user comes from the token, so a model can't ask for somebody else's data, not even after a prompt injection.

Test the closed doors as well as the open one:

```python
import asyncio, httpx2
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.server.transport_security import TransportSecuritySettings

app = remote.streamable_http_app(
    stateless_http=True,
    transport_security=TransportSecuritySettings(allowed_hosts=["mcp.example.com"]))

def web(value: str) -> httpx2.AsyncClient:
    return httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app),
                              headers={"Authorization": f"Bearer {value}"})

async def main():
    async with app.router.lifespan_context(app):
        for value in ("nonsense", "t-other"):
            async with web(value) as http:
                print(value, (await http.post(URL, json={})).status_code)
        async with (web("t-sana") as http,
                    Client(streamable_http_client(URL, http_client=http)) as client):
            print((await client.call_tool("my_repairs")).content[0].text)

asyncio.run(main())
```

```text
nonsense 401
t-other 401
repairs of sana
```

`t-other` belongs to the right person, but it was issued for another server, so it is refused. That check is `validate_token_resource=True`. A real verifier also checks the signature, the issuer and the expiry time with a JWT library.

### Step 7: Behind Nginx

Three settings differ from a normal API:

```nginx
location /mcp {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;          # must be in allowed_hosts
    proxy_buffering off;                  # event streams arrive at once
    proxy_read_timeout 120s;              # slow tools need more than 60 s
    limit_req zone=mcp burst=20 nodelay;  # zone defined in the http block
}
location /.well-known/oauth-protected-resource {
    proxy_pass http://127.0.0.1:8000;     # clients read this before sign-in
    proxy_set_header Host $host;
}
```

The SDK checks the `Host` and `Origin` headers against an allow list. This stops a web page in the user's browser from talking to a local server (an attack called DNS rebinding). By default only localhost names are allowed, so pass your domain in `transport_security`, as in step 6. `mcp.run(...)` takes the same argument.

For several workers, there is one more setting. The state of a half-finished question is encrypted with a key that each process creates for itself. Give all workers the same key:

```python
from mcp.server.request_state import RequestStateSecurity

keys = RequestStateSecurity(keys=[os.environ["MCP_STATE_KEY"]])
mcp = MCPServer("repair-shop", lifespan=lifespan, request_state_security=keys)
```

## Pitfalls and interview traps

> [!TRAP]
> **`print()` in a stdio server.** Standard output **is** the protocol channel. A debug print puts garbage between the messages. Log to standard error, which is where Python's `logging` writes by default.

> [!TRAP]
> **`raise ValueError("No such repair")`.** The model sees only "Error executing tool", so it can't correct itself and often repeats the same call. Raise `ToolError` for everything you expect.

> [!TRAP]
> **Asking with `await ctx.elicit(...)`.** This is how older tutorials do it. On a connection with the current version it raises `NoBackChannelError`, because the server can't send requests to the client any more. Use `Elicit` with `Resolve`.

> [!TRAP]
> **A `user_id` parameter on a tool.** The model fills it, so anyone who can influence the model can change it. Take the user from the token.

> [!TRAP]
> **Side effects inside the resolver.** A resolver may run again in the second round of the same call. It should only read and ask. Do the write in the tool body.

## Interview questions

### Q1. Walk me through building a small MCP server.

I start with the tasks, not the code: what will people ask, and which two or three tools answer that? Then I write or reuse a service layer with the rules and permission checks.

On top I create an `MCPServer` and register functions with the `@mcp.tool()` decorator. Type hints give the input schema, the docstring is the description, and a Pydantic model describes the result. I keep results short and raise `ToolError` with a helpful message for expected failures. The database engine lives in the lifespan function.

I test it in memory with the SDK's `Client`, then by hand in the Inspector, then in a real host. For a desktop app I use stdio. For many users I run Streamable HTTP with OAuth behind a proxy. Last, I check with a small set of real questions that a model picks the right tool.

### Q2. How do you test an MCP server?

In three layers. The service has normal unit and database tests. The tool layer gets in-memory tests: `Client(mcp)` connects to the server object, so I can check the schema, a good call, an expected error and a crash. No model is needed, and it runs in milliseconds.

I also test what must **not** happen: no token, a token for another server, a missing scope, a user who says no. For stdio I add one smoke test that starts the real process, because import errors and stray prints appear only there.

The third layer is different: does a model use the tools well? That is an eval. I take 20 to 30 real questions, and check which tool was called and with which arguments. I run it when I change a name or a description, since those changes can break behaviour without breaking a single test.

### Q3. What makes a good error message for a tool?

It tells the model what to do next. "Not found" is a dead end. "No repair 77. Use find_repairs to get the id" gives a next step, and usually the model takes it without bothering the user.

I separate what the model can fix, such as a wrong format or a missing id, from what it can't. For the second kind I say so: "The system is closed for maintenance until 14:00. Tell the customer." Otherwise the model tries the same call five times.

I never put internals in there: no SQL, host names or stack traces. The SDK helps, because unexpected exceptions reach the model only as a general sentence. The details are in my log, together with a request id.

### Q4. What is wrong with this tool?

```python
@mcp.tool()
async def query(sql: str, user_id: int) -> list[dict]:
    """Run a query."""
    print("running", sql)
    return await db.fetch_all(sql)
```

Almost everything. It lets the model run any SQL, so one prompt injection can read or delete all data. `user_id` comes from the model, so it isn't a permission check, and it isn't even used. `print` breaks the stdio transport. There is no row limit, so a big table fills the context and the bill. And "Run a query" doesn't tell the model when to use it or what tables exist.

I'd replace it with tools for real tasks, such as `find_repairs(phone)`, with parameterised queries in a service, at most a few rows, and the user from the token. If analysts really need free SQL, I'd give them a separate server: a read-only database role, a view without private columns, a statement timeout and a row limit.

### Q5. How do you handle a dangerous action, such as a refund?

With several independent checks, because each can fail. The service enforces the rules: the refund can't exceed the payment, and the role must allow it. The tool asks the user to confirm, and the question shows the amount and order from the database, not from the model's text. The model can't answer for the user, because that parameter isn't in its schema.

The action is idempotent. I store a refund with a unique key, so a repeated call returns the first result. And I write an audit row: who, what, when, from which client.

Above a limit, I don't do it in the call at all. The tool creates a request and a manager approves it in the normal back office. Then the worst case of a confused model is a wrong request in a list.

> [!SENIOR]
> Name the order of trust: the service decides, the user confirms, the model only proposes. If you can remove the model and the rules still hold, the design is right.

### Q6. When do you choose stdio and when HTTP?

It depends on where the data is and who the user is. stdio fits a tool for one person on their own machine: local files, a developer database, a command-line program. There is no network and no login, and the process has the user's rights. The cost is installation: every user needs the runtime and must update.

HTTP fits shared data and many users. I update it in one place, and it has central logs, rate limits and OAuth. The cost is that I now run a public web service with everything that means.

For a client's business data with several users I nearly always choose HTTP, because I don't want database credentials on ten laptops. For one machine, stdio is the natural choice.

### Q7. How do you authenticate users of a remote MCP server?

With OAuth 2.1. My server doesn't issue tokens. It is a resource server that checks them. I'd use an existing identity service, and give the SDK a token verifier plus the address of that service. The SDK then answers with a 401 and the metadata that lets a client start the sign-in.

The verifier checks the signature against the published keys, the issuer, the expiry and the scopes. I also turn on the audience check, so a token for another service is refused. Inside tools I read the user from the access token.

For a small internal server, someone will suggest one shared API key. Then I can't tell users apart or remove one person. If we do it, it's temporary and with read-only tools.

### Q8. Your server works locally, but behind Nginx every call fails. How do you find out why?

I go step by step from the inside. First I call the app directly on the server with curl. If that works, the problem is between Nginx and the app.

The first suspect is the host check. By default the SDK accepts only localhost names, so a request with `Host: mcp.example.com` is refused until I add it to `allowed_hosts`. The log has a warning about it. Next come the path (`/mcp`, with or without a slash), the metadata address under `/.well-known`, which is outside `/mcp`, and the `Authorization` header.

If short calls work and long ones break, it's the timeout or buffering. If only confirmations fail, and only sometimes, two workers probably use different state keys. That one is easy to miss, because it never appears with one worker.

### Q9. How do you change a tool without breaking the people who use it?

The clients are models, so there are two kinds of breakage. The first is the schema. Adding an optional parameter is safe. Renaming one breaks hosts that cached the list, saved prompts and evals. For that I add a new tool, keep the old one for some weeks with "Deprecated, use X" in its description, and watch the call log until it's quiet.

The second kind is quieter: a new description changes when the model picks the tool. No test fails, but behaviour moves. So I treat descriptions like code: reviewed, versioned, and checked with the tool-choice eval before release.

### Q10. A tool takes three minutes. What do you do?

I don't keep the call open for that long. Proxies, clients and users all give up earlier. I split it in two tools: `start_report` creates a job and returns a `report_id`, and `get_report` returns the status or the result. A worker does the job. The id is random and belongs to the user, so I check the owner on each call.

The answer of `start_report` should tell the model what to do: "Takes about 3 minutes. Tell the user and check later." Without that, some models ask for the status in a tight loop. I add a rate limit for that case.

For 10 to 30 seconds, I keep one call and send progress with `ctx.report_progress`. There is also an official tasks extension for long work, but I'd check first that my target hosts support it.

### Q11. A client wants an MCP server for their shop. How do you plan and price it?

I ask who will use it and in which AI app. If the answer is "our own website chat", they don't need MCP, and I say so.

Then I fix a small first version: two read-only tools, sign-in with their existing accounts, logs and a rate limit. Acceptance is a list of 20 real questions with the expected tool and result, which we write together. Write actions come in a second step, after we have seen real logs.

In the price I name the parts people forget: hosting, updates of the SDK and protocol, and somebody who watches errors. My server doesn't pay for model calls, because the host does.

> [!SENIOR]
> Offer the read-only version first and give the reason: it proves value in two weeks, and its log shows which write actions people really ask for. That is a better plan than guessing ten tools at the start.

### Q12. What do you check in a review before an MCP server goes live?

I use a short list. Tools: few, named by task, with descriptions that say when to use them, and small results. Errors: `ToolError` for expected cases, no internals.

Security: user from the token, audience check on, permission check in the service, least rights for the database role, and confirmation plus idempotency on every write. No token is passed on to other systems.

Operations: allowed hosts, timeouts, rate limits, shared state key, health check, pinned dependencies, and logs with user, tool, duration and status but without personal data.

Tests: in-memory tests for good and bad calls, one process test, and an eval for tool choice. Finally I ask the team one question: "What is the worst thing a confused model can do with these tools?" If nobody can answer, we aren't ready.

## Problem solving

### Problem 1: The refund that ran twice

The log shows two calls to `refund_order` with the same arguments, two seconds apart. The customer confirmed once and got the money twice. How can this happen, and how do you prevent it?

#### Solution

There are at least three causes: the client repeated the request after a timeout, the model called the tool again because the first answer was unclear, or the second round of a confirmed call was sent twice. The encrypted state of a confirmation stays valid for some minutes, so confirmation does **not** protect against repeats.

Prevent it where the truth lives, in the database:

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.execute("create table refunds (order_id text primary key, amount int)")

def refund_order(order_id: str, amount: int) -> str:
    row = db.execute("insert into refunds values (?, ?) on conflict do nothing "
                     "returning order_id", (order_id, amount)).fetchone()
    db.commit()
    if row is None:
        return f"{order_id} was already refunded. Do not call this again."
    return f"Order {order_id} refunded: ${amount}."      # then pay out in a worker

print(refund_order("A7", 30))    # -> Order A7 refunded: $30.
print(refund_order("A7", 30))    # -> A7 was already refunded. Do not call this again.
```

The unique key decides, so two parallel calls are safe too. If partial refunds are allowed, use a key per refund request instead of per order. The payment provider gets the same key as its idempotency key. The clear second message also stops the model from trying a third time.

## Recap

- Build the service first. The MCP tool is a thin layer that translates for a model.
- Names, docstrings, types and `Field` descriptions are the interface. Say when to use the tool.
- `ToolError` messages reach the model and should name the next step. Other exceptions stay in your log.
- Test in memory with `Client(server)`, including refused tokens and a user who says no.
- Ask for confirmation with `Elicit` and `Resolve`. The model can't see or fill that parameter.
- Confirmation doesn't stop repeats. Every write needs an idempotent design.
- stdio for one person's machine, Streamable HTTP with OAuth for shared data. Never print to standard output.
- For remote servers: audience check, user from the token, allowed hosts, timeouts, shared state key.
- Limit every result, and say what was left out.
