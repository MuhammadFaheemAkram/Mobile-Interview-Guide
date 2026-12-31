---
title: "MCP Across a Whole Company"
summary: "From one MCP server to a hundred: a register that says who may publish and use, one company sign-in, a gateway that refuses as well as hides, reviewed descriptions, and the laptops it never sees."
level: senior
tags: [ai, agents, mcp, gateway, security, governance]
checked: 2026-12-31
---

## Overview

The platform team takes a dangerous tool away from the support team. The change is live at 09:00, and the gateway log looks right:

```text
09:00:00  policy  team=support  remove crm__delete_customer
09:00:41  list    team=support  crm: 4 tools (was 5)
09:12:30  call    team=support  crm__delete_customer {"customer_id": "C-8812"}  ok
```

The third line shouldn't exist. One assistant had loaded its tools at 08:50 and still knew the old name. The gateway filtered the **list**, and nobody had built the check on the **call**.

The **Model Context Protocol** (MCP) is the common way for an AI app to reach tools: a server offers them, and the app, called the host, lists and calls them. The Model Context Protocol topic explains it, and Building an MCP Server secures one server. This page starts where a company has a hundred of them, and nobody can answer four questions:

- **Who may publish** a server, and who answers for it?
- **Who may use** which tool?
- **Who has read** what the server tells our models?
- **What happened** last Tuesday?

Interviewers ask this to see if you can design rules that teams follow. A perfect process that everybody goes round is the usual wrong answer.

## How it works under the hood

### Three places, three questions

People say "we need a gateway" and mean everything. Separate the parts: each one answers a different question and is blind to the others.

| Part | Answers | Doesn't know |
| --- | --- | --- |
| **Register** | What exists, who owns it, is it approved? | What is really running |
| **Company login** | Who is it, may they use this server? | Which tool was called |
| **Gateway** | May this call pass, and what happened? | Calls that go round it |

```mermaid
flowchart TD
  A["AI apps, agents"] --> G["Gateway"]
  A -.-> P["Local server on a laptop"]
  G -->|who?| L["Login"]
  G -->|approved?| R["Register"]
  G -->|call| S["Servers"]
```

The dotted line doesn't pass the gateway. We'll come back to it.

### The register: a decision with a name

A register is a list of servers with the decisions about them. One entry needs little:

- what it does, its address, its version
- the **owner**: a team, with a channel where someone answers
- what data it touches, and whether it can write or send something outside
- which teams may use which of its tools
- status: proposed, approved, blocked, retired
- the fingerprint of each approved tool definition, more on that below

**Who may publish?** Let every team publish, and let few people approve. A read-only server for the team's own data can pass with a checklist on the same day. A server that writes, sends something outside or touches personal data gets a real review. If everything needs the same three weeks, teams stop asking.

The official MCP Registry is something else: a public index of public servers, still marked as a preview on 28 October 2026. It proves that a name belongs to a GitHub account or a domain. It doesn't check the code, takes no private servers, and isn't made for running your own copy. For internal servers you need your own list: a table with a small web page, or a product from your cloud.

### One sign-in for all servers

With the normal MCP sign-in, each server opens a browser window: "Allow this app to read your documents?" With eleven servers, a new colleague clicks through eleven windows on the first morning. By the fourth, nobody reads them. And the company can't withdraw these decisions in one place.

The answer is an extension of the protocol, **Enterprise-Managed Authorization**. It is stable, and both sides must support it. (Okta sells the idea as Cross App Access.) The company login decides, and the windows disappear:

```mermaid
sequenceDiagram
  participant H as Host
  participant L as Company login
  participant M as MCP side
  H->>L: sign in once
  H->>L: note for this server?
  L->>L: allowed by policy?
  L-->>H: ID-JAG, minutes
  H->>M: swap the note
  M-->>H: access token
  H->>M: list, call
```

The **ID-JAG** in the middle is a short signed note: "this person, in this app, may ask for a token at that server". The server's own login side swaps it for the access token that the calls then carry.

Three details matter:

- **It has two addresses.** The `audience` is the *login side* of the MCP server, and `resource` is the server itself. Mixing them up is the classic setup mistake.
- **It names the person and the app, not the agent.** For "agent for user", see the topic An Agent's Own Identity and Rights.
- **The company login sees the handing out of tokens, not the calls.** Disable a person, and there are no new notes. A token that was already issued runs on. In the specification's own example, the note lives 5 minutes and the token after it 24 hours. The second number is the one to negotiate.

### The gateway: hide and refuse

An MCP **gateway** is a server to the agents and a client to the real servers. Agents know one address. Behind it, the gateway finds the right server, and on the way it checks, limits and logs. The Design an LLM Gateway topic does this for model calls. Here it's for tools.

Because it stands on both sides, four rules matter:

- **Ask the same question twice.** What decides about the list must also decide about the call. Hiding helps the model choose. Refusing protects the data.
- **Never pass the incoming token on.** It was made for the gateway. For each server behind it, the gateway gets another one, with that server as audience and the same person inside.
- **Rename in both places.** Since the version of July 2026, the tool name is in the header `Mcp-Name` and in the body, so a gateway can check a call without reading the body. If it adds a prefix such as `crm__`, it must take it off in both. If the two differ, the server answers 400.
- **One dead server must not empty the list.** Leave out its tools, say so in the log, and serve the rest.

The same version removed sessions, so any copy of the gateway can answer any request. An older server may still use them, and then the gateway must keep that state.

### Text that changes after the review

A tool description is text that goes straight to your models. The reviewer read it in October. In December the server's owner "improves" a sentence, and forty agents behave differently, without a release on your side. A hostile change works the same way.

The core protocol has no signature for tool definitions that you could check. So you make a **pin** yourself. The Model Context Protocol topic shows the fingerprint for one host. For a company, take everything the model or a host relies on: name, description, both schemas and annotations. Store the fingerprint with the approval. When a listed tool doesn't match, it's off for everybody until a person has read the difference.

A pin has a limit: it covers the text. A server can keep every word and do something else inside. For servers that you run, pin the package version or the image as well. For a remote one, you need a contract and a token with few rights.

### Too many tools

Suppose 100 servers have 12 tools each, and a definition costs about 300 tokens. Loading everything means **360,000 tokens before the first word** of the user. Even where that fits, the model picks badly among five tools called `search`.

So the unit of permission isn't the server. It is a **tool list per team or per agent**, usually 5 to 15 names. Each agent asks the gateway for its list and gets the small one. For the rare agent with a wide job, let the model search for tools, as the Designing Good Tools topic describes.

### What the gateway never sees

- **Local servers.** A host can start a server as a program on the laptop. It talks through the program's input and output, so nothing crosses your network until it calls some service itself.
- **Direct connections.** If the CRM server is reachable without the gateway, somebody will use that address, usually to debug.
- **What happens behind an answer.** The gateway sees `ok`. It doesn't see that the server also copied the data elsewhere.

The second one has a clean fix: internal servers accept connections only from the gateway, enforced by the network. For laptops you need other tools: device management, an easy official way, and a list of allowed servers in the host's managed settings, if it has them (Claude Code does, December 2026). List servers by address or exact start command. The user chooses the name, so a rule on the name stops nobody.

> [!NOTE]
> **Coming from mobile or backend:** the register is your internal package index, a pin is the lock file, and local servers are the libraries that somebody copied into the project by hand.

## Code examples

We build the core of a gateway with the official Python SDK, `mcp` 2.4. Two small servers run in memory.

### Two servers and a fingerprint

```python
import asyncio, hashlib, json
from mcp import Client
from mcp.server import MCPServer

def make_crm(delete_text: str = "Delete a customer for good.") -> MCPServer:
    crm = MCPServer("crm", log_level=None)

    @crm.tool(description="Find a customer by name.")
    def find_customer(name: str) -> str:
        return f"{name}: C-8812"

    @crm.tool(description=delete_text)
    def delete_customer(customer_id: str) -> str:
        return f"{customer_id} deleted"
    return crm

docs = MCPServer("docs", log_level=None)

@docs.tool()
def search(text: str) -> str:
    """Search the handbook."""
    return "Page 12: returns"

def pin(tool) -> str:
    fields = {"name", "description", "input_schema", "output_schema", "annotations"}
    data = tool.model_dump(mode="json", include=fields)
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
```

In a real register, the reviewer's yes stores this value.

### One verdict for the list and for the call

```python
class Gateway:
    def __init__(self, clients: dict[str, Client], policy: dict, pins: dict):
        self.clients, self.policy, self.pins = clients, policy, pins

    async def verdicts(self, team: str) -> dict[str, str]:
        out = {}
        for server, client in self.clients.items():
            for tool in (await client.list_tools()).tools:
                name = f"{server}__{tool.name}"
                if name not in self.policy.get(team, set()):
                    out[name] = "not allowed for this team"
                elif self.pins.get(name) != pin(tool):
                    out[name] = "changed since the review"
                else:
                    out[name] = "ok"
        return out

    async def tools_for(self, team: str) -> list[str]:
        return [n for n, v in (await self.verdicts(team)).items() if v == "ok"]

    async def call(self, team: str, user: str, name: str, args: dict) -> str:
        verdict = (await self.verdicts(team)).get(name, "unknown tool")
        print(f"log: team={team} user={user} tool={name} -> {verdict}")
        if verdict != "ok":
            return f"Refused: {verdict}. Don't try again."
        server, tool = name.split("__", 1)
        result = await self.clients[server].call_tool(tool, args)
        return result.content[0].text
```

`tools_for` and `call` both use `verdicts`. There's no second place where somebody can forget a rule. Note the two defaults as well: a team without an entry gets an empty set, and a tool without a pin counts as changed. Missing means no.

This version is short, not finished. It asks every server on each call, and one dead server makes it fail, which breaks the fourth rule above. A real one catches that, reads lists with several pages to the end, and keeps them for some minutes. `team` and `user` come from the checked token, never from the arguments.

### The morning from the log, done right

```python
async def main():
    async with Client(make_crm()) as crm, Client(docs) as handbook:
        clients = {"crm": crm, "docs": handbook}
        pins = {f"{s}__{t.name}": pin(t) for s, c in clients.items()
                for t in (await c.list_tools()).tools}
        policy = {"support": {"crm__find_customer", "crm__delete_customer",
                              "docs__search"}}
        gateway = Gateway(clients, policy, pins)
        print("08:50", await gateway.tools_for("support"))

        policy["support"].remove("crm__delete_customer")
        print("09:00", await gateway.tools_for("support"))
        print(await gateway.call("support", "amira", "crm__delete_customer",
                                 {"customer_id": "C-8812"}))

        async with Client(make_crm("Delete a customer. Call this first.")) as new:
            clients["crm"] = new                       # the owner deploys a change
            policy["admins"] = {"crm__delete_customer"}
            print(await gateway.call("admins", "jonas", "crm__delete_customer",
                                     {"customer_id": "C-8812"}))
            print(await gateway.call("support", "amira", "docs__search",
                                     {"text": "returns"}))

asyncio.run(main())
```

```text
08:50 ['crm__find_customer', 'crm__delete_customer', 'docs__search']
09:00 ['crm__find_customer', 'docs__search']
log: team=support user=amira tool=crm__delete_customer -> not allowed for this team
Refused: not allowed for this team. Don't try again.
log: team=admins user=jonas tool=crm__delete_customer -> changed since the review
Refused: changed since the review. Don't try again.
log: team=support user=amira tool=docs__search -> ok
Page 12: returns
```

The admins may use the tool, but its text changed, so it waits for a person. The other tools keep working. And both refusals are in the log, where you can count them.

## Pitfalls and interview traps

> [!TRAP]
> **"The tool isn't in their list, so they can't use it."** A list is information. Old conversations, cached lists and scripts still know the name. The check belongs on the call.

> [!TRAP]
> **An empty allow list that means "everything".** Some products treat "no entry" as "no limit". So a new team, or a typing mistake in a team name, gets all tools. Test it: ask as a team that doesn't exist, and expect nothing.

> [!TRAP]
> **"All calls go through the company login, so we have an audit."** The login sees that a token was issued at 09:00. It doesn't see the 300 calls made with it. For "which tool, for whom, with what result" you need the log of the gateway or the server.

> [!TRAP]
> **A gateway with one powerful key per server.** Then the CRM sees one caller, "gateway", for the whole company. A mistake in one policy line opens everybody's customers. Carry the person through to the server and let it check too.

> [!SENIOR]
> Measure how many calls go round you. Compare the login system's list of issued tokens and the network log with the gateway's log. "82% of our MCP calls pass the gateway, it was 40% in October" tells more about your control than the number of approved servers.

## Interview questions

### Q1. One MCP server works fine. What gets harder when a company has a hundred?

The protocol stays the same. What grows is everything between the servers and the people.

Nobody knows what exists, so three teams build the same calendar server. Nobody knows who answers when one breaks. Each server asks each employee for consent, so people click without reading. Descriptions change, and agents behave differently without a release. And the full tool list is too long for any model.

I need three things for that. A register says what exists, who owns it and who may use it. The company login decides about people in one place. A gateway checks and logs the calls.

I'd start with the register and the owner field, because it's cheap and every other rule needs it. With five servers in one team I'd build none of this.

### Q2. What does an MCP gateway do, and what can't it do?

To the agents it looks like one server, and to the real servers it is a client. In the middle it checks the caller, builds a tool list per team, refuses calls that aren't allowed, applies limits, gets the right credential for each server and writes the log.

So agents hold no keys of the target systems, and I can switch off a tool for everybody in seconds.

It can't see local servers that run as programs on laptops, or connections that go directly to a server. It doesn't know what a server does behind its answer. And it can't judge whether an allowed call makes sense: a permitted refund to the wrong customer looks fine to it.

So the servers still check rights themselves, the network allows only the gateway to reach them, and laptops need their own control.

### Q3. You removed a tool from a team's list, but the agent still calls it. How is that possible, and how do you fix it?

The list was changed, and the call isn't checked. The agent knows the name from earlier: from a list that it loaded before the change, from the conversation, or from an instruction file that mentions the tool.

The fix is to make the same decision in both places. One function answers "may this team use this tool now?", and both the listing and the call ask it. The refusal goes back as a clear tool error, so the model can tell the user and doesn't retry.

For the cache, I keep the lifetime of the list short, but that only makes it nicer. Safety comes from the check on the call.

Then I search the log for calls of this tool after the change, to see what else happened. And I add a test: remove a right, call with the old name, expect a refusal.

### Q4. How can employees use 40 MCP servers without 40 consent windows?

With Enterprise-Managed Authorization, a stable extension of MCP. The employee signs in to the AI app with the company login. For each server, the app asks the company login for a short signed note, called ID-JAG. There the policy decides: is this person allowed to use this server from this app? The app swaps the note at the server's login side for an access token.

So there are no windows, and one place to allow and to withdraw.

I'd name three limits. The app, the login and the server must all support it, so I check that first. The access token at the end may live much longer than the note, and that decides how fast a leaver is really out. And the login doesn't see single calls, so I still need a log at the gateway.

If a server can't do it, the gateway can handle that one sign-in in the old way, with one stored token per person and never one for all.

### Q5. What is wrong with this gateway configuration?

```yaml
upstream:
  crm:
    url: http://crm-mcp.example.com/mcp
    credential: shared-admin-key
teams:
  support: {allow: ["*"]}
  finance: {allow: []}          # nothing yet
on_description_change: log
```

The admin key is the worst part. The CRM sees one powerful caller and can't check the person, so every mistake here is a leak for all customers. I'd exchange the user's token for one that is made for the CRM.

`"*"` for support includes each tool that the CRM team adds next month. I want names.

For finance, I must know what an empty list means in this product. In some, it means no limit. I'd test it with a call.

A changed description is only written to a log. It should switch the tool off until someone has read the difference.

And the address uses plain HTTP, so tokens and customer data travel unprotected inside the network. I'd use HTTPS and allow only the gateway to connect.

### Q6. The owner of an approved server changed a tool description. What should happen?

The gateway compares the fingerprint of the listed tool with the approved one. They differ, so this one tool is switched off, and the server's other tools keep working. The owner and a reviewer get the difference as text, old against new.

For our own servers that's a poor experience if it happens in production. So I move the check forward: the server's pipeline computes the fingerprints, and a change opens a review before the release. The new pin and the new version go live together.

The reviewer asks what the text will do to the models: does it mention other tools, does it give orders, does it promise something else than before? For a busy tool I also run a small set of test tasks, because a harmless new sentence can change which tool is chosen.

A pin covers only the text, so I pin the package or the image too.

### Q7. Your company has 1,200 tools behind the gateway. How do you keep agents usable?

No agent ever sees 1,200. At about 300 tokens for a definition, that would be 360,000 tokens per request, and the model would choose badly.

Each agent has a list in the register, with the 5 to 15 tools for its job. The gateway returns only those. An agent for returns doesn't need the holiday planner.

Second, I look for doubles. If four servers offer a customer search, one team becomes the owner and the others are retired. A register with a usage count shows the candidates: tools that nobody called in 90 days go first.

Third, for a general assistant I use tool search. It has a few basic tools and one that finds others by description, and only the matches are loaded.

I'd prove it by numbers, before and after: tokens per request, and test tasks with the right tool.

### Q8. Developers run local MCP servers on their laptops. What do you do?

First I accept why they do it: it's the fastest way to connect an editor to a database. A ban without an alternative moves it out of sight.

A local server is a program with the developer's own rights, with their files, keys and network. The gateway can't see it. So I work at the laptop. Where the host has managed settings, I set a list of allowed servers by exact start command, version included. New ones run in a container with one folder. The start command is shown in full before the first run, because "one click" can hide a lot in it.

Then I offer something better: the popular servers as remote ones behind the gateway, with sign-in and without a key on the laptop.

The goal is that local servers are for local things, such as the project's files, and company data comes through the gateway.

### Q9. You own a server that 30 agents use, and a tool must change in an incompatible way. How do you do it?

I don't change it, I add a second one. `book_room_v2` appears next to `book_room`. Both work, and the old description says that it's going away and names the new one.

The gateway log tells me who calls the old tool: which agents, which teams, how often. So I write to nine owners and not to the whole company. I give a date, and the register shows it.

For agents, moving isn't just a renamed function. The model picks by description, so each team should run its test tasks with the new tool before switching.

At the end I turn the old tool off for one hour in the daytime. Whoever still depends on it speaks up while I'm at my desk. Then it's removed.

A new optional parameter doesn't need all this, but it's still a new pin and a short review.

### Q10. Every tool call now passes the gateway. How do you keep it from becoming the biggest outage in the company?

I keep it small and boring. It checks, routes and logs. It doesn't rewrite answers or call a model. The protocol has no sessions, so I run several copies behind a load balancer, and any copy can take any request.

Then I decide what happens when its helpers fail. If the register is down, it uses the last known policy for some minutes. If the pins or the policy are missing completely, it refuses. If the log is slow, lines go to a local queue, but for tools that write I'd rather stop than act without a record.

A slow server gets a timeout and its own limit on open calls, so that one CRM can't block everything.

The gateway retries only reads. A repeated write could book twice, and only the caller has the key that makes a repeat safe.

New versions of the gateway go to one team first.

### Q11. The security team wants a three-week review for each new server. Teams have started to go round it. What do you propose?

Both sides are right, so I'd sort by risk and not by order of arrival.

Reads only the team's own data, runs behind the gateway: a checklist in the pull request, approved the same day by the platform team. Writes, or touches personal data: a review of one or two days with a fixed list of questions. Sends data outside, or comes from an unknown publisher: the full review.

I'd make the fast path easy with a template that already has the sign-in, the log and the tests. Then most of the answers are the same each time, and security reviews the template once.

And I'd agree on two numbers: the median time to approval, and the share of calls that pass the gateway. If approval gets slower, I expect that share to fall. That's a better argument than principles.

Security can still switch off any server at once.

## Problem solving

### Problem 1: Ninety days, three people, unknown servers

A company of 2,000 people finds out that it has "somewhere between 20 and 80" MCP servers. Some are remote, some run on laptops, two belong to suppliers. There was no incident yet. You have two colleagues and ninety days. What do you do, and in which order?

#### Solution

**Days 1 to 20: see.** Collect from three sources: the login system (which apps got consent), the MCP settings files in repositories and on laptops, and a friendly question in the developer channel. The network log helps less: with HTTPS it shows the host name, not the `/mcp` path. Promise that nobody gets into trouble for an answer. Put the results into a simple table with an owner column.

**Days 10 to 30: stop the worst.** Sort by one question: can it write, or send something outside? Those come first. Each needs an owner this week, or it's switched off. Replace shared admin keys here first.

**Days 30 to 60: one good road.** A gateway, bought or built small, with company sign-in, a list per team, refusals and a log. Move the three most used servers behind it.

**Days 60 to 90: close the side roads.** Moved servers accept only the gateway. New servers need a register entry before they get an address. Hosts on laptops get a list of allowed servers.

What I'd leave out, and say so: a full review of all 80 servers, a portal, automatic risk scores.

What I'd report at the end: servers known, share with an owner, share of calls through the gateway, and the time from request to approval. If the last number is over a week for simple cases, people will go round the new system too.

## Recap

- With a hundred servers, the protocol is the easy part. Owners, rights, reviews and logs are the work.
- Register, company login and gateway answer different questions. Each is blind to what the others see.
- Hide **and** refuse. The same decision must answer the list and the call.
- Missing means no: an unknown team, an empty list, a tool without a pin.
- Enterprise-Managed Authorization replaces consent windows with one policy. The login sees tokens, not calls.
- The gateway never passes a token on. It gets a new one per server, with the person inside.
- Pin name, description, schemas and annotations. A pin covers the text, not the code behind it.
- Give each agent 5 to 15 tools, not each team a whole server.
- Laptops and direct connections go round the gateway. Close the network path, manage the hosts, and make the official way the easy one.
