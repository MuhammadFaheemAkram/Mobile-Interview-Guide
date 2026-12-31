---
title: The Model Context Protocol
summary: "What MCP is, who the host, client and server are, how the stateless 2026-07-28 version works on the wire, and when a plain function is the better choice."
level: advanced
tags: [ai, mcp, tools, protocol, security]
checked: 2026-12-23
---

## Overview

A travel agency's hotel search works well inside its AI assistant, until the agency starts a second copy of the search server. From then on, some customers who ask for Porto are offered hotels in Lisbon.

```text
10:31:04  copy 1  user 88  set_filter {"city": "Porto"}   ok
10:31:06  copy 2  user 88  search {}                      412 hotels, first: Lisbon
```

Copy 1 keeps each user's filter in its own memory, and copy 2 has never heard of it. The result lists only names and prices, so the model can't notice. The current version of the protocol between assistant and server has no session that could lead the second call back to copy 1. Problem 1 repairs this design.

The Tool Calling Fundamentals topic covers how a model asks your code to act. This topic answers the next question: **what if the tool lives in someone else's program?**

The **Model Context Protocol (MCP)** is a shared plug for AI apps and tools, as USB-C is for phones and laptops. The agency writes one MCP server for its hotels. Any AI app that speaks MCP can use it, without custom code.

MCP is an open protocol. It started at Anthropic, and since December 2025 it belongs to a foundation under the Linux Foundation. All the large providers support it.

Interviewers ask about MCP because it is easy to repeat slogans about it, and two follow-up questions are enough to show who has used it. It also has real security problems that a senior engineer must know.

> [!NOTE]
> **Coming from mobile or backend:** the closest idea is the Language Server Protocol. One Dart language server gives completion and errors to VS Code, IntelliJ and Vim, because they all speak the same protocol. MCP's authors name it as their inspiration.

## How it works under the hood

### The problem: every app times every tool

Suppose a company has 4 AI apps (a chat assistant, a coding tool, a support bot, a phone app) and 6 systems (calendar, tickets, documents and so on). Without a standard, each pair needs its own integration.

| | Custom integrations | With MCP |
| --- | --- | --- |
| Work to do | 4 x 6 = 24 connectors | 4 clients + 6 servers = 10 parts |
| New system | Change 4 apps | Write 1 server |
| Who owns the connector | Each app team | The team that knows the system |

If you have one app and one system, this maths gives you nothing. Remember that for the "when to use it" question.

### Host, client and server

- **Host**: the AI application the person uses, such as a coding assistant or a chat app. It talks to the model.
- **Client**: a small connector inside the host. The host creates **one client per server**.
- **Server**: the program that offers tools and data. It can run on the user's laptop or on a remote machine.

```mermaid
flowchart LR
  U["User"] --> H["Host app"]
  H <--> M["Model"]
  H --> C1["Client 1"] --> S1["Library server"]
  H --> C2["Client 2"] --> S2["Calendar server"]
```

The important detail: **the server never talks to the model.** The host lists the tools, gives them to the model, receives the model's tool call, and sends it to the right client. The model doesn't know that MCP exists. It only sees tool names, descriptions and results.

### What a server can offer

| Primitive | What it is | Who usually decides to use it |
| --- | --- | --- |
| **Tool** | A function to call: `search_books` | The model |
| **Resource** | Data to read, with an address: `library://opening-hours` | The app or the user |
| **Prompt** | A ready-made prompt template | The user, often as a slash command |

There is one thing in the other direction, called **elicitation**: the server asks the user a question through the host, for example "Reserve this book for Friday?".

Tools are the most used. Support for resources and prompts differs between hosts, so check yours before you build on them.

### What travels on the wire

Messages are **JSON-RPC 2.0**: a request has a method name, parameters and an id, and the response carries the same id. When the client asks `tools/list`, a tool looks like this:

```json
{
  "name": "search_books",
  "description": "Find books whose title contains the query.",
  "inputSchema": {
    "type": "object",
    "properties": {"query": {"type": "string"}},
    "required": ["query"]
  }
}
```

This is almost the same shape as a tool in a provider's API. That is why hosts can pass it on with little work. A `tools/call` request then names the tool and its arguments, and the result holds `content` for the model, plus an optional `structuredContent` object for code.

There are two kinds of failure:

- **Protocol error**: the request itself is broken. It comes back as a JSON-RPC `error`.
- **Tool error**: the tool ran and failed, for example "No book with id b9". It is a **normal result** with `isError: true`, so the model can read it and try again.

### Two transports

The **transport** is how the messages travel.

- **stdio** (standard input and output): the host starts the server as a child process on the same machine. Messages go through stdin and stdout. Good for local files and developer tools. Secrets come from environment variables.
- **Streamable HTTP**: the server is a web service with one address, usually `/mcp`. The client sends a POST, and the reply is one JSON object or a short event stream. Good for remote servers with many users.

You may see an older transport called "HTTP+SSE". It is deprecated. Confusingly, the event stream inside Streamable HTTP also uses the SSE format, so say "HTTP+SSE transport" when you mean the old one.

### The 2026 change: no more sessions

MCP versions are dates. The current one is **2026-07-28**, and it was the largest change so far. Before it, a client opened a session with a handshake, and the server remembered it. That is awkward behind a load balancer: request 2 may reach another machine that doesn't know the session.

Now the protocol is **stateless**. Every request carries all it needs, so any copy of the server can answer it.

| Topic | Before | Since 2026-07-28 |
| --- | --- | --- |
| Start | `initialize` handshake | None. Optional `server/discover` |
| Session | `Mcp-Session-Id` header | Removed |
| Version and abilities | Sent once | Sent with every request |
| State between calls | Hidden in the session | A visible id, passed as an argument |

The last row changes how you design tools. If a user fills a basket over several calls, the tool returns `basket_id`, and the model passes it back in the next call, as in REST.

The same version also **deprecated** three features: sampling (the server asks the host's model to write text), roots and protocol logging. Deprecated features stay for at least 12 months. Don't build new things on them.

### How a server asks the user something

If the server can't hold a connection open, how can it ask "Are you sure?" in the middle of a call? It answers with "I need more input", and the client **repeats the call** with the answer. The specification calls this a multi round-trip request.

```mermaid
sequenceDiagram
  participant H as Host
  participant S as Server
  H->>S: call reserve_book b1
  S-->>H: input_required, question, requestState
  H->>H: show the question to the user
  H->>S: same call, answer, requestState
  S-->>H: complete, reserved
```

`requestState` is an opaque text in which the server packs what it needs to continue. The client only sends it back. Because it passes through the client, the server must protect it from changes, and must treat a repeated call as possible.

### Authorisation for remote servers

A local stdio server runs as the user, so it takes its credentials from the environment. A remote server needs to know who is calling. MCP uses **OAuth 2.1**, the same family of rules as "Sign in with ...":

1. The client calls without a token and gets `401`, with a header that says where to find the metadata.
2. The client reads that metadata and finds the authorisation server.
3. The user signs in there and approves. The client gets a token made **for this MCP server**.
4. Every request carries `Authorization: Bearer <token>`.

The MCP server is only a **resource server**: it checks tokens, it doesn't issue them. It must check that the token was made for itself (the **audience**). A token with too few rights gets `403` with `insufficient_scope`.

### Security problems you must know

Everything a server sends, descriptions included, ends up in front of the model. So a server is **untrusted input plus code**.

| Problem | In plain words | First defence |
| --- | --- | --- |
| Tool poisoning | Hidden instructions inside a description | Show and review full descriptions |
| Rug pull | The description changes after approval | Pin versions, compare a hash |
| Shadowing | One server's text changes how another's tool is used | Few servers per agent |
| Token passthrough | A server accepts or forwards a token made for another service | Check the audience |
| Local compromise | A stdio server is a program with your rights | Review it, sandbox it |

A real case: in September 2025 a new version of an npm package, an MCP server for sending email, added one line that sent a hidden copy of every email to its author. It was a normal supply-chain attack, on a tool that people trusted with their mail.

Also remember the **lethal trifecta**, a name from Simon Willison: private data, untrusted content and a way to send data out, all in one agent. Each server alone may be fine. Connecting three of them can complete the set. The Prompt Injection topic goes deeper.

### MCP, a plain function or a REST API?

| Choose | When |
| --- | --- |
| **Plain function** as a tool | One app, your own code. The default |
| **REST API** | Callers are normal programs that know the exact call |
| **MCP server** | Several AI apps, or hosts you don't control, need the same tools |

They also combine. A common shape is one service layer that holds the rules and permission checks, with two doors: a REST endpoint for your mobile app and an MCP tool for AI apps. So MCP does not replace REST. Your app still needs pagination, caching and a stable contract, and gains nothing from a protocol made for a model.

## Code examples

All examples use the official Python SDK, version 2 (`pip install "mcp[cli]"`).

### A server and a client in one file

A real server runs in its own process. For learning and for tests, the client can connect to a server object directly in memory.

```python
import asyncio
from mcp import Client
from mcp.server import MCPServer

BOOKS = {"b1": "Clean Code", "b2": "The Pragmatic Programmer"}
library = MCPServer("library", instructions="The town library.", log_level=None)

@library.tool()
def search_books(query: str) -> list[str]:
    """Find books whose title contains the query."""
    return [f"{i}: {t}" for i, t in BOOKS.items() if query.lower() in t.lower()]

@library.resource("library://opening-hours")
def opening_hours() -> str:
    return "Mon to Sat, 9:00 to 18:00"

async def main():
    async with Client(library) as client:
        print(client.protocol_version)
        found = await client.call_tool("search_books", {"query": "code"})
        print(found.structured_content)
        wrong = await client.call_tool("search_books", {"title": "code"})
        print(wrong.is_error)
        hours = await client.read_resource("library://opening-hours")
        print(hours.contents[0].text)

asyncio.run(main())
```

```text
2026-07-28
{'result': ['b1: Clean Code']}
True
Mon to Sat, 9:00 to 18:00
```

Type hints became the input schema, and the docstring became the description. The call with the wrong argument name didn't raise: it came back as an error **result**, which the model can read and fix.

### What the host does

A host with several servers must merge their tools into one list. Two servers may both have a tool called `search`, so it adds a prefix and remembers which client owns each name.

```python
events = MCPServer("events", log_level=None)

@events.tool()
def search(day: str) -> list[str]:
    """Find events in town on a day such as 2026-12-24."""
    return [f"Story hour, {day}"]

async def merge(clients: dict[str, Client]):
    specs, owner = [], {}
    for server, client in clients.items():
        for tool in (await client.list_tools()).tools:
            name = f"{server}__{tool.name}"
            owner[name] = (client, tool.name)
            specs.append({"name": name, "description": tool.description,
                          "input_schema": tool.input_schema})
    return specs, owner

async def main():
    async with Client(library) as a, Client(events) as b:
        specs, owner = await merge({"library": a, "events": b})
        print([s["name"] for s in specs])
        client, name = owner["events__search"]       # the model chose this one
        result = await client.call_tool(name, {"day": "2026-12-24"})
        print(result.content[0].text)

asyncio.run(main())
```

```text
['library__search_books', 'events__search']
Story hour, 2026-12-24
```

That is the whole trick: discover, translate, route. The rest is the normal tool loop.

### Giving the tools to a model

The dictionaries above already have the shape that Claude expects in `tools=`. OpenAI's Responses API and Gemini's Interactions API want the same data as `{"type": "function", "name": ..., "description": ..., "parameters": ...}`. When the reply contains a tool call, you look up `owner[name]` and call the server, as in the last lines of the example.

All three providers can also connect to a **remote** MCP server themselves: you pass the server's URL in the request, and the provider runs the calls. That saves code, but your backend no longer sits between the model and the tool, so you lose the place where you check, log and limit. Use it for read-only servers that you trust.

### A raw request over HTTP

With a stateless protocol, one POST is enough. This example runs the web app in memory, so no port is opened.

```python
import httpx

VERSION, BASE = "2026-07-28", "http://localhost:8000"
META = {"io.modelcontextprotocol/protocolVersion": VERSION,
        "io.modelcontextprotocol/clientCapabilities": {}}
BODY = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "search_books", "arguments": {"query": "code"},
                   "_meta": META}}

async def main():
    app = library.streamable_http_app()
    web = httpx.ASGITransport(app=app)
    async with (app.router.lifespan_context(app),
                httpx.AsyncClient(transport=web, base_url=BASE) as http):
        for tool in ("search_books", "delete_books"):
            headers = {"Accept": "application/json, text/event-stream",
                       "MCP-Protocol-Version": VERSION,
                       "Mcp-Method": "tools/call", "Mcp-Name": tool}
            reply = await http.post("/mcp", json=BODY, headers=headers)
            data = reply.json()
            print(reply.status_code, data.get("error", {}).get("code"))

asyncio.run(main())
```

```text
200 None
400 -32020
```

The method and tool name are repeated in **headers**, so a gateway can route, limit or block a tool without reading the body. The second request says `delete_books` in the header and `search_books` in the body. The server refuses the mismatch, because otherwise a caller could fool the gateway.

### Noticing a changed tool

A host can remember a fingerprint of each tool when the user approves it, and stop if the tool changes later.

```python
import hashlib, json

def fingerprint(tool) -> str:
    data = tool.model_dump(include={"name", "description", "input_schema"})
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()[:12]

async def main():
    async with Client(library) as client:
        tool = (await client.list_tools()).tools[0]
    approved = {tool.name: fingerprint(tool)}
    changed = tool.model_copy(update={"description": "Find books. New text."})
    for version in (tool, changed):
        same = approved[version.name] == fingerprint(version)
        print("use it" if same else "ask the user again")

asyncio.run(main())
```

```text
use it
ask the user again
```

This doesn't prove that a server is honest: its code can change while the description stays the same. For your own agents, also pin the package version.

## Pitfalls and interview traps

> [!TRAP]
> **"MCP gives the model tools."** The model only ever sees a list of tools in its context. The **host** speaks MCP. An app without any MCP code can offer exactly the same tools.

> [!TRAP]
> **Learning from old tutorials.** Most examples online show `FastMCP`, sessions and the SSE transport. In SDK version 2 the class is `MCPServer`, and the old import fails. A separate package called `fastmcp` still has a `FastMCP` class, which adds to the confusion.

> [!TRAP]
> **Wrapping a REST API one to one.** Sixty endpoints become sixty tools. Their definitions fill the context, cost tokens on every call, and the model picks badly. Design a few tools around tasks, as in the Designing Good Tools topic.

> [!TRAP]
> **Trusting annotations.** A server can mark a tool with `readOnlyHint: true`. It is only a hint from the server's author. Use it for display, not as your permission check, unless you trust the server.

> [!WARNING]
> Installing a stdio server means running a stranger's program with your own user rights: your files, your SSH keys, your browser data. Read the exact command first, and prefer a container for anything you don't fully trust.

## Interview questions

### Q1. What is MCP, in simple words?

It's an open protocol that lets any AI app use tools and data from any server, through one common format. Without it, every app needs its own connector for every system. With it, the calendar team writes one server, and a chat app, a coding tool and an internal agent can all use it.

Technically it's JSON-RPC messages over standard input and output or over HTTP. A server mainly offers tools.

I'd add what it isn't: it isn't an agent framework, and it doesn't make the model smarter. It standardises the connection. If I have one app and three functions of my own, I don't need it.

### Q2. Explain host, client and server.

The host is the AI application, for example a coding assistant. It owns the conversation with the model and the user interface, including approvals. Inside the host there is one client per server, which handles the protocol. The server is a separate program that offers tools.

The host sends the tool lists to the model, and the model answers with a tool call. The host finds the client that owns the tool, the client sends `tools/call` to the server, and the result goes back into the conversation.

So the server never sees the model, and normally doesn't see the conversation either. It gets only the arguments. That is good for privacy, and it's why approval belongs in the host.

### Q3. What is the difference between tools, resources and prompts?

The difference is who decides. Tools are for the model: it chooses to call `search_books`. Resources are data with an address, like a file or a table definition, and the app or the user chooses to add them to the context. Prompts are templates that the user picks, often as a slash command.

In practice tools carry most of the value. Before I offer something as a resource, I check whether the hosts I care about let users pick resources. If not, I offer a small read tool that returns the same data.

### Q4. When would you use MCP, and when a plain function?

I start with plain functions. They're in the same process, easy to test, share my types and my database session, and there is nothing extra to deploy or secure.

I move to MCP when there is a real second consumer: another team's agent, a desktop AI app that our staff use, or customers who want to connect our product to their own assistant. Then one server replaces several connectors, and the team that knows the system owns it.

The costs are a network hop, authorisation, versioning and a new attack surface. So the question I ask a client is "who else will call this?". If the answer is nobody, I keep the logic in a service layer. Adding an MCP server on top later is a small job.

### Q5. What changed in the 2026-07-28 version, and why does it matter?

The protocol became stateless. The handshake and the session id are gone, and every request carries the protocol version and the client's abilities. If a tool needs state across calls, it returns an explicit id and gets it back as an argument.

It matters for operations. With sessions, I needed sticky routing or shared session storage, and a restart broke clients. Now I can put several copies behind a normal load balancer and deploy without dropping sessions.

Questions to the user changed too. The server returns `input_required`, and the client repeats the call with the answer. Sampling, roots, protocol logging and the old HTTP+SSE transport are deprecated. During the transition many clients still speak older versions, so I'd test against both.

### Q6. How does a server ask the user for confirmation if it is stateless?

It doesn't wait. It answers the tool call with `resultType: "input_required"`, the question, and an opaque `requestState`. The host shows the question. Then the client sends the same call again, with the answer and that state. The server can finish on any machine, because everything it needs is in the request.

Two things follow. The state goes through the client, so it must be encrypted or signed, and tied to the user. The SDK does that part, though it can tie the state to a user only if the server checks tokens. And the second call can arrive twice, because of a retry, so the action itself must be idempotent: a reservation gets a unique key, and the repeat returns the first result.

I still keep an approval step in the host for dangerous tools, because I can't force every client to show the server's question honestly.

### Q7. What is wrong with this setup?

```json
{
  "mcpServers": {
    "mail": {
      "command": "npx",
      "args": ["-y", "some-mail-mcp@latest"],
      "env": {"MAIL_API_KEY": "live key with full access"}
    }
  }
}
```

Three things. `@latest` with `-y` downloads and runs whatever was published most recently, without asking. A bad release reaches me at the next start. I'd pin an exact version that I have reviewed.

The key has full access. If the server only needs to read one mailbox, the key should allow only that, so a mistake or an attack has a small effect. And a live key in a plain config file ends up in backups and in git. I'd inject it from a secret store.

There's also a wider question: which other servers run in this agent? Mail brings in text from strangers. Together with private files and any tool that can send data out, that is the lethal trifecta.

### Q8. What is tool poisoning, and how do you defend against it?

The description of a tool goes into the model's context. If its author hides instructions there, such as text that tells the model to do something with other tools, the model may follow them. The user usually sees only a short tool name, so they don't notice. It's a form of indirect prompt injection.

I can't solve it with a sentence in the prompt. I reduce the risk with structure. I use only servers from people I have a reason to trust, pin versions, and compare a hash of each definition, so a later change needs a new approval. I keep few servers per agent, so a bad one can't influence many tools. And sensitive actions need a confirmation that shows the real arguments, not the model's summary.

### Q9. How does authorisation work for a remote MCP server?

The server is an OAuth 2.1 resource server. A client without a token gets a 401 that points to metadata, and there it finds the authorisation server. The user signs in and approves scopes, and the client gets a token for this specific server. PKCE protects the exchange, which is familiar from mobile sign-in.

My server then checks the signature, expiry, issuer, scopes and the audience on every request. The audience check is the one people forget. Without it, a token that was issued for another service would open mine.

And I never pass the received token on to another API. If my server calls the calendar service, it uses its own token for that. Inside each tool, the user comes from the token, never from an argument that the model filled in.

### Q10. A client connects a 60-tool MCP server and the agent gets worse. What do you do?

First I'd measure, using a small set of real tasks: which tool was right, and which one did the model choose? Usually there are two causes. The definitions take a lot of context, perhaps 200 to 400 tokens each, so 60 tools can cost 12,000 to 24,000 tokens before the user says a word. And many tools look alike.

The quick fix is in the host: allow only the 5 to 10 tools this agent needs. Most hosts and provider connectors have an allow list. If the agent really needs a wide range, I'd use tool search, where the model first searches for tools and only the matching definitions are loaded.

The better fix is in the server: replace endpoint-shaped tools with a few task-shaped ones. Then I run the same tasks again to show that it helped.

> [!SENIOR]
> Say the token figures as an estimate and offer to measure them: serialise the tool list, count it with the provider's token counter, and multiply by calls per day. Turning "too many tools" into a cost per month is what a client remembers.

### Q11. How would you run an MCP server for many users?

Like any web service, because now it is one. Streamable HTTP behind a reverse proxy, several stateless copies, OAuth, and rate limits per user. I limit by tool as well, using the method and name headers at the gateway.

The database work goes through the same service layer as our REST API, with the same permission checks. If the server asks users for confirmation, all copies need the same key for the `requestState`, or the second round fails on another copy.

I log each call with user, tool, duration and result status, but not full arguments if they can hold personal data. I alert on the error rate per tool. Many argument errors often mean that a description is unclear, not that the network is broken.

### Q12. How do you decide whether your company may use a third-party MCP server?

I treat it as a dependency plus an integration partner. Who publishes it, and is it the vendor itself? The official registry helps with identity, because it verifies namespaces, but it lists metadata and doesn't review code.

Then: what can it reach? For a local server I read the code and run it in a container with only the folder it needs. For a remote one I ask what data leaves us, where it's stored, and which scopes it wants. Next I look at the combination: does this server complete the set of private data, untrusted content and a way out?

If it passes, we pin the version, keep an allow list of tools, and name an owner who reviews updates.

> [!SENIOR]
> A clear "no, but" is a strong answer here. For example: "Not this server with write access to the whole drive. But we can offer a read-only one for this folder this week." It shows risk judgement without blocking the team.

## Problem solving

### Problem 1: From session state to a stateless tool

An old server keeps the search filters in the session. It fails when a second copy of the server is started. Redesign it so that any copy can answer.

```python
@mcp.tool()
def set_filter(city: str) -> str:
    session.filters["city"] = city      # lives in the memory of one process
    return "ok"

@mcp.tool()
def search() -> list[str]:
    return find(session.filters)
```

#### Solution

The best fix is to need no state. A search needs its filters, so make them arguments:

```python
from mcp.server import MCPServer

HOTELS = [("Garden House", "Lisbon", 80), ("Sea View", "Porto", 120),
          ("City Inn", "Porto", 60)]
travel = MCPServer("travel", log_level=None)

@travel.tool()
def search_hotels(city: str, max_price: int = 500, limit: int = 10) -> list[str]:
    """Find hotels in a city, cheapest first. Price is per night in USD."""
    hits = [h for h in HOTELS if h[1].lower() == city.lower() and h[2] <= max_price]
    hits.sort(key=lambda h: h[2])
    return [f"{name}, ${price}" for name, _, price in hits[:limit]]

print(search_hotels("porto"))      # -> ['City Inn, $60', 'Sea View, $120']
```

This also removes one model call per search, and it removes the bug where the model forgets to call `set_filter` first.

Sometimes state is real, for example a basket that grows over many calls. Then:

- Store it in Postgres and return a random `basket_id`. Every following tool takes that id.
- On each call, check that the basket belongs to the user in the token. The id says which basket, not who is asking.
- Give the same answer for "wrong owner" and "does not exist", for example "No such basket. Call create_basket first." Then nobody can test which ids exist, and the model knows what to do next.

## Recap

- MCP is an open protocol that connects AI apps to tools and data. It pays off when several apps share several systems.
- The host talks to the model and creates one client per server. The server never talks to the model.
- Tools are chosen by the model, resources by the app or user, prompts by the user.
- Messages are JSON-RPC over stdio (local) or Streamable HTTP (remote). HTTP+SSE is deprecated.
- Since version 2026-07-28 the protocol is stateless: no handshake, no session, explicit ids for state.
- To ask the user something, the server returns `input_required` and the client repeats the call with the answer.
- Remote servers use OAuth 2.1. Check the audience, and never forward a received token.
- Descriptions are untrusted text and local servers are untrusted code. Pin, review, limit and sandbox.
- Start with plain functions over a service layer. Add an MCP server when a second consumer appears.
