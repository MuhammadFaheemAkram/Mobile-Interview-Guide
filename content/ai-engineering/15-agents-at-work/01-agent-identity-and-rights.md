---
title: "An Agent's Own Identity and Rights"
summary: "Who opened the salary record, the person or the agent? Two names in one token, rights that shrink at every hop, an owner for each agent, and an off switch that works in minutes."
level: senior
tags: [ai, agents, identity, oauth, security, audit]
checked: 2026-12-31
---

## Overview

The data protection officer asks a simple question: who opened the salary record of employee 1187 on 3 December?

```text
2026-12-03 16:20:11  hr-api  GET /employees/1187/salary  200  caller=svc-ai
```

Four agents share the account `svc-ai`, and 900 people use them. Nobody can answer. So the team changes the design, and the agent now sends the token of the person who is chatting. The next log says `caller=tom`. Tom says: "I never opened that. I asked the assistant to prepare a meeting."

Both logs were correct, and both hid one half. The useful line has **two names and a run**: the assistant, for Tom, in run 7f3c.

An **agent identity** is an entry of its own in the company's login system: a name that can get rights, appear in a log, have an owner and be switched off. The Securing Agents and Tools topic explains why an agent needs small rights. This page goes on from there:

- How do both names get into one request?
- How do rights shrink when one agent calls another?
- What happens when the person goes home or leaves, and how long does "off" take?

Interviewers use this topic to see whether you can take an agent out of the demo and into a company with an identity team, auditors and 200 other agents.

## How it works under the hood

### Four ways to be somebody

| The agent acts as | The log shows | What goes wrong |
| --- | --- | --- |
| A shared service account | One name for everything | It has the sum of all rights, nobody is responsible |
| The user, with their token | The user | The agent is invisible and can do all that the user can |
| Itself | The agent | It may show Bob what only Alice may see |
| Itself **for** the user | Both | The login system and every service must support it |

The first one belongs in no product. The second is fine at most for one small app with one backend. If a person is asking, use **agent for user**. If nobody is asking, as in a nightly clean-up, the agent acts as itself, with only the rights of that job.

Acting as itself has a quiet risk: the reader. An agent that may read all contracts and posts a summary into a channel has just shown contracts to the whole channel. Its rights should be no larger than those of the least trusted person who sees its output.

### Two names in one token

A few words first. A **token** is a note, usually signed, that a program sends with each request. Its fields are called **claims**. The important ones are the **subject** (`sub`, for whom), the **audience** (`aud`, which service may accept it), the **scope** (what may be done) and the expiry time (`exp`).

The standard way to get both names in is **OAuth token exchange**, RFC 8693 from 2020. The agent gives the login server two proofs, one for the person and one for itself, and asks for a new token for one service:

```http
POST /oauth2/token HTTP/1.1
Host: login.example.com
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<token about Tom>
&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&actor_token=<proof of the agent>
&actor_token_type=urn:ietf:params:oauth:token-type:jwt
&audience=https://hr.example.com&scope=leave.read
```

The line breaks are only for reading, and a real client also encodes the values. With delegation, the answer holds a token with an **actor** claim, `act`:

```json
{
  "iss": "https://login.example.com",
  "aud": "https://hr.example.com",
  "sub": "tom",
  "scope": "leave.read",
  "exp": 1798707900,
  "act": {"sub": "agent:assistant"}
}
```

Read it aloud: "the assistant, for Tom, may read leave days at the HR service". This form is called **delegation**. The same RFC also allows **impersonation**: the new token names only Tom, and the service can't see that a program is behind it. Sending the agent's proof isn't enough: the login server decides which form it returns. So look into a real token.

```mermaid
sequenceDiagram
  participant A as Agent
  participant L as Login
  participant H as HR
  A->>L: Tom's token, own proof
  L->>L: for Tom?
  L-->>A: 5 min token
  A->>H: read leave
  H->>H: check rights
  H-->>A: Tom's days
```

> [!NOTE]
> There is no finished OAuth standard for agents in December 2026. RFC 8693 is the base. A common shape for "agent for user", the Actor Profile, became a working group draft on 18 December 2026. Products use their own claims: Microsoft Entra marks agents with `xms_act_fct`, not with `act`.

### How an agent proves who it is

The agent needs its own proof for that request. The old way is a client secret in an environment variable, which gets copied and works for years. The better way is **workload identity**. A workload is simply a running program. The platform that started it, such as Kubernetes or a cloud, vouches for it with a signed document that lasts minutes or hours. No stored secret, so nothing to find in a repository. **SPIFFE** is an open standard for such names and documents. A name looks like `spiffe://example.com/agents/assistant`.

Workload identity answers "which program is this?" and never "for which person?".

Many login servers can also tie a token to a key that only the asking program has (the names are mutual TLS and DPoP). At a service that checks this, a copy from a log is useless.

### Rights that shrink along a chain

The assistant doesn't read the HR system itself. It calls an HR agent, and that one calls the service. At each hop, the caller exchanges the token for a new one, meant for the next service only.

The new actor goes on the outside of `act`, and the older one moves inside. The code below prints such a token.

**Only the subject and the outermost actor count for access.** The inner names are history, for the log. "The chain contains a trusted agent, so yes" is a misreading.

**Nothing shrinks by itself.** The RFC describes the form of the request. Whether the login server refuses a wider scope or a later end at hop two is its own policy. You must configure it, and you must test it: ask for more than you hold and expect a refusal.

Three questions decide what a hop may get: what does the incoming token allow, what may this agent do at most, and what does this task need? The answer is what all three have in common.

### The person has gone home

A run waits two days for an approval. Tom's token lived for an hour. Now what?

The tempting fix is a token that lives for a week. Then a copy from a log is good for a week too. Save the **permission**, not the token: "run 7f3c, for Tom, leave.write, agreed on 3 December". After the pause, the worker asks the login server for a fresh short token.

In OAuth the thing that makes this possible is a **refresh token**, a long-lived proof that only the login server accepts. Keep it in a separate vault service, out of reach of the agent and of any code the model writes. It can end too, and then the run has to ask Tom to sign in again.

This detour has a benefit: the login server checks again. If Tom's account was closed yesterday, the run gets a refusal, and that is the right result.

### An owner, a register and a last day

Agents are easy to create and easy to forget. So keep a **register**: one row per agent, and no identity without a row.

| Moment | What must happen |
| --- | --- |
| Created | Purpose, owner, backup owner, rights, end date |
| Changed | New tool or new scope: the owner and security agree again |
| Owner leaves | The agent goes to a new owner, or it is switched off |
| Unused for weeks | Ask once, then switch off, later delete |
| Deleted | Its rights at every service go too |

The last line is easy to miss. On Google Cloud, for example, the rights that you gave to an agent stay behind when the agent is deleted (December 2026). Large login systems also have a field for the owner now. It *can* be set, so check that it *is*.

Compare the register with the staff directory each night. The unused pilot without an owner is the harmless find. The dangerous one is the invoice checker whose owner left in October: it works every day, so nobody complains, and nobody would answer if it did something strange.

A register shows only agents that somebody entered. For the others, compare it with the identities and app permissions in the login system.

### Off means: wait for the longest token

You press "disable". The login server gives out no new tokens. But a service that only checks the signature and the expiry of a token doesn't ask anybody. The old token works until it ends.

> time until off = the longest life of any token that is still out there

So an access token of 24 hours means that your stop button needs up to a day. Your options:

- **Short tokens**, 5 to 15 minutes. The login server is then asked more often.
- **Ask on each call.** The service asks the login server "still valid?" (this is called introspection). Safer, slower, and one more thing that can fail.
- **A gateway** in front of the tools, with a block list. It works within seconds, for everything that passes through it.

Usually you combine the first and the third. And the tokens aren't everything: also stop the running jobs and empty the queue of this agent.

## Code examples

We build the login server's decision in small. It uses PyJWT and one shared key. A real login server signs with a private key, and services know only the public one.

### An exchange that can only shrink

```python
import time
import jwt

KEY, ISSUER = "demo-only-key-with-32-characters!", "https://login.example.com"
PEOPLE = {"tom": {"leave.read", "leave.write", "salary.read"}}
AGENTS = {"assistant": {"leave.read", "leave.write"}, "hr": {"leave.read"}}

def sign(sub: str, aud: str, scopes: set[str], life: float, act=None) -> str:
    claims = {"iss": ISSUER, "sub": sub, "aud": aud, "exp": time.time() + life,
              "scope": " ".join(sorted(scopes))}
    return jwt.encode(claims | ({"act": act} if act else {}), KEY, "HS256")

def read(token: str, me: str) -> dict:
    return jwt.decode(token, KEY, algorithms=["HS256"], audience=me, issuer=ISSUER)

def exchange(token: str, agent: str, aud: str, want: set[str], life=300) -> str:
    """`agent` has already proved its name, for example with a workload identity."""
    old = read(token, me=agent)             # was this token given to this agent?
    person = PEOPLE.get(old["sub"], set())  # nobody here any more: no rights
    allowed = set(old["scope"].split()) & AGENTS[agent] & person
    if not want <= allowed:
        raise PermissionError(f"{agent} asked for {sorted(want - allowed)}")
    life = min(life, old["exp"] - time.time())      # never longer than the old one
    act = {"sub": agent} | ({"act": old["act"]} if "act" in old else {})
    return sign(old["sub"], aud, want, life, act)
```

The first line of `exchange` matters: the token must be addressed to the agent that presents it. Without this check, any agent that finds a token in a log could trade it for a new one.

`allowed` uses the **current** rights of the person, so a right that Tom lost this morning is gone at the next exchange.

The line with `min` is easy to forget. Without it, an agent could trade its token for a new one **to itself** every four minutes, and a permission for ten minutes would never end.

### Two hops and three refusals

```python
from_app = sign("tom", "assistant", PEOPLE["tom"], life=600)      # Tom signed in
hop1 = exchange(from_app, "assistant", "hr", {"leave.read"})
hop2 = exchange(hop1, "hr", "hr-api", {"leave.read"})

claims = read(hop2, me="hr-api")
print(claims["sub"], claims["scope"], claims["act"])

for token, agent, want in ((from_app, "assistant", {"salary.read"}),
                           (hop1, "hr", {"leave.write"}),
                           (from_app, "hr", {"leave.read"})):
    try:
        exchange(token, agent, "hr-api", want)
    except (PermissionError, jwt.InvalidTokenError) as error:
        print(type(error).__name__, "-", error)
```

```text
tom leave.read {'sub': 'hr', 'act': {'sub': 'assistant'}}
PermissionError - assistant asked for ['salary.read']
PermissionError - hr asked for ['leave.write']
InvalidAudienceError - Audience doesn't match
```

Tom may read salaries, the assistant may not, so the assistant for Tom may not. (Tom's first token is too wide on purpose here.) The last refusal is the found token: it was made for the assistant, and the HR agent can't use it.

### The service: check, then write a useful line

```python
OWNER_OF = {"leave/22": "tom", "leave/57": "amira"}

def hr_api(token: str, path: str, run: str) -> int:
    c = read(token, me="hr-api")
    chain, act = [], c.get("act")
    while act:                                      # outermost first
        chain, act = chain + [act["sub"]], act.get("act")
    ok = "leave.read" in c["scope"].split() and OWNER_OF.get(path) == c["sub"]
    status = 200 if ok else 403
    print(f"{status} {path} user={c['sub']} agent={chain} run={run}")
    return status

hr_api(hop2, "leave/22", "7f3c")
hr_api(hop2, "leave/57", "7f3c")
```

```text
200 leave/22 user=tom agent=['hr', 'assistant'] run=7f3c
403 leave/57 user=tom agent=['hr', 'assistant'] run=7f3c
```

The scope says that this agent may read leave days. It doesn't say whose. The service still has to compare the record with the person. The log gets the whole chain. A rule about agents would look only at `chain[0]`.

There is no standard claim for a run id, so it travels beside the token, in a header or the trace. It comes from your own code, never from the model. Treat it as a label for searching, not as proof.

## Pitfalls and interview traps

> [!TRAP]
> **"We pass the user's token through, so the user's rights apply."** They do, all of them. The agent can now do everything Tom can, the services can't see that a program is acting, and each service receives a token that often works elsewhere too. Exchange it for a small one per service.

> [!TRAP]
> **"Every agent in the `act` chain must be allowed."** Only the subject and the outermost actor count for access. If you need a rule about the whole chain, put it into the login server, at the moment of the exchange.

> [!TRAP]
> **"We remove the person in the directory and the agent stops."** An agent with its own identity keeps running. An agent that acts for the person gets no new tokens, but the ones it has still work until they expire.

> [!SENIOR]
> Give the time to off as a number, and prove it. "Our longest access token lives 10 minutes, the gateway blocks within 5 seconds, and on 12 November we switched off a live agent and saw the last call after 3 seconds." A team that has never tried only knows where the button is.

## Interview questions

### Q1. What does it mean that an agent has its own identity?

It has its own entry in the login system, like an employee or a service. That entry has a name, a purpose, an owner, rights and a way to prove itself. No other agent shares it.

I want it for four reasons. I can give this agent fewer rights than its neighbour. The log shows which agent did something. I can switch off one without stopping the others. And somebody is responsible for it.

It doesn't answer for whom the agent is working. If a person is behind the request, their name must travel too, best in the same token. So identity is the first half. "This agent, for this person, in this run" is the complete sentence.

### Q2. An assistant answers HR questions for 4,000 employees. Under whose identity does it read the HR system?

Under both. The assistant has its own identity with a small upper limit, such as "read leave days and policies". For each question it exchanges the employee's token for a short one that names the employee as subject and the assistant as actor. The HR service then returns only what that employee may see.

A shared account that can read all 4,000 files would be simpler. But then only the agent's code and prompt stand between one employee and all the others' files.

The nightly job that updates the policy index is different. No person is asking, so it runs as itself, and it can read only the policy folder.

If the HR system can't handle two names, a small service in front does it.

### Q3. Explain OAuth token exchange, and the difference between delegation and impersonation.

Token exchange, RFC 8693, is a request to the login server: here is a token about the user, here is my own proof, please give me a new token for this one service with this scope.

With delegation, the new token has two names. The subject is the user, and the `act` claim holds the program that acts now. With impersonation, it holds only the user. For the service, it looks like a direct call by the user.

For agents I want delegation, because the log and the rules need the agent. A service can then say: this person may send refunds, but an agent for this person only up to 50 euros.

The RFC fixes the format and leaves the policy open. Who may act for whom, and whether a scope or a lifetime may grow, is set up in the login server. I'd test that with a request that must fail.

### Q4. What is wrong with this access token?

```json
{
  "iss": "https://login.example.com",
  "sub": "tom",
  "aud": ["hr", "crm", "billing", "mail"],
  "scope": "read write",
  "iat": 1798704000,
  "exp": 1801296000
}
```

Four things. It has no actor, so if an agent sends it, every log says that Tom did it.

The audience has four services. If the weakest one leaks it or is taken over, the token opens the other three. I want one audience per token.

The scope is far too wide. "Write" to what? It should name the job, such as `leave.read`.

And it lives for 30 days, the difference between the last two numbers. If I switch off the agent today, a service that only checks the signature accepts this token for up to a month.

I'd replace it with an exchange per service: one audience, one narrow scope, an actor, and five to fifteen minutes. The agent can always ask for the next one.

### Q5. Agent A calls agent B, and B calls a database service. How do you make sure that rights don't grow on the way?

Each hop gets a new token, and each new token may only hold less or the same. When B asks the login server for a token to the database service, the server takes what A's token allowed, what B may do at most, and what B asks for. If the request goes beyond that, it's refused.

The token for B isn't valid at the database service, because the audience is different. So A can't jump over B, and a leaked token opens one door.

The service checks the person and the agent that is calling now. The earlier agents are in the log.

I also limit the depth, for example to four hops, because two agents could call each other for a long time.

Then I write tests that try to grow: more scope, another audience, somebody else's token. They run on every change of the policy, because a wrong setting is invisible in normal use.

### Q6. You switched an agent off ten minutes ago, and it is still changing records. Why?

Most likely it still holds a valid access token. Disabling stops new tokens. Services that only check the signature and expiry never hear about it.

First I stop the damage: block this agent at the gateway or at the service it's writing to. Then I stop its workers, pause its queue and revoke its refresh tokens.

Then I check for a second way in, such as a shared account or a static API key.

Afterwards I look at which records it changed since the switch-off, using the agent name in the audit log.

The lasting fix is shorter tokens for anything that writes, a block list at the gateway, and a drill each quarter. We switch off a real agent and measure the time to the last call.

### Q7. An agent works at night on a task that somebody started in the afternoon. The user's token has expired. What do you do?

I don't give it a longer token. I save what was agreed: the person, the run, the scope and the time. When the worker continues, it gets a new short token for this person. The refresh token behind that stays in a vault service that the agent can't read.

That also gives me a fresh check. If the person changed department or left, the exchange fails, and the run stops and asks someone. I think that's correct behaviour, not a bug.

What I avoid is switching silently from "for this person" to "as the agent" when the token ends. Then a run could suddenly see more than the person may, and nobody would notice.

### Q8. What has to be in the audit log of a company with many agents?

One line per action, written by the service that did it. It has the time, the person, the agent that is acting and those before it, the run id, the action, the record, whether it was allowed, and the rule or approval behind it. I add the agent's version, because "the assistant" of October may be a different program than the one of December.

The person and the agent come from the checked token. The run id comes from our code. Nothing in that line comes from the model.

Refused calls belong in it too: they're often the first sign of trouble. The log is outside the agent's reach, and it holds ids, not contents, or it becomes a large collection of personal data.

My test is a real question: "who opened this record on 3 December, and why?" If the answer takes more than five minutes, the log isn't finished.

### Q9. How do you find agents that belong to nobody, and what do you do with them?

I compare lists. The register says which agents should exist. The login system says which identities and app permissions do exist. The gateway log and the bill for model calls show what is really running. Whatever is in one of these and not in the register is a finding.

Inside the register I look for owners who have left, agents that weren't used for 60 days, and agents without an end date.

Then I don't delete at once. For an unknown agent, I look at what it touches and ask the teams around it. If nobody answers in a week, I switch it off and keep it for a month, so it can come back in a minute. If it writes to money or personal data, I switch it off first and ask then.

To stop new ones, I make the official way easy: a form that takes ten minutes. No register row, no identity.

### Q10. An employee leaves the company. What happens to the agents they built or used?

There are three cases, and they need different answers.

An agent that acts **for** this person must stop. The account is disabled, so it gets no new tokens, and we wait out or block the old ones. Open runs go to a list, and the manager decides which ones someone else starts again.

An agent that this person **owns** keeps running, because others depend on it. It needs a new owner before the last day. The backup owner takes over automatically, and if there is none, the team lead gets it.

The third case is the hidden one: an agent that runs with this person's **own login or API key**, because it was quick. It breaks on Friday evening, or somebody keeps the account alive for it. The leaving process should search for such keys, and the fix is a proper identity.

### Q11. The scope `refunds.write` lets an agent refund any amount. Security isn't happy. What are your options?

Splitting into scopes such as `refunds.write.small` is quick, but it doesn't scale. You soon have twenty scopes, and nobody knows what "small" means.

My first choice is a rule in the refund service. It sees the agent's name in the token and looks up its limits: 50 euros per case, 1,000 a day, only orders of the last 30 days. The service owns the money, so the limit is in the right place, and it can be changed without a new token.

If several services need to see the same permission, I'd put the detail into the token: type "refund", this order, up to 50 euros. That's what Rich Authorization Requests are for, if the login server supports them.

Above the limit, a person approves the exact amount, and the approval is tied to that one case.

### Q12. You have 3 agents today and expect 200 next year. What do you build first?

I'd do the things that get expensive later. First, one identity per agent, no sharing, from agent number four on. Splitting a shared account afterwards means finding out what each of 40 agents really needs.

Second, the register with owner, purpose and end date, connected to the creation: no row, no identity. A table and a form are enough.

Third, both names and the run id in every audit line. You can't add the past later.

Fourth, one stop switch at a gateway, tested.

I'd wait with risk scores and a portal. For the login side I'd use what the company already has, behind one small library, because each product has its own claims for agents.

The number I report each month is the share of agents with an active owner and a tested stop.

## Problem solving

### Problem 1: Take four agents off one account

`svc-ai` is used by four agents: a chat assistant for all staff, an invoice checker that runs at night, a meeting summariser, and "something from the marketing pilot". The account can read and write in HR, invoices, calendars and mail. Nobody wants an outage. Plan the change.

#### Solution

You can't take rights away before you know who uses them. So make the callers visible first.

1. **Name them.** Create four identities. Each agent still calls with the same rights, but under its own name. For the marketing pilot, find an owner now. If there is none, this is the first one to switch off.
2. **Watch for two to four weeks**, including the end of a month, because the invoice agent may do something special then.
3. **Cut to what was used**, one agent at a time, starting with the harmless ones. Log each refused call and have a quick way back.
4. **Add the person** for the assistant and the summariser. The invoice checker acts as itself: read invoices, write a status, no payment.
5. **Close the old door.** Disable `svc-ai`, wait, then delete it with all its rights. Until this step, everything that knows the old secret still works.

The log shows what was *used*, and that isn't the same as what is *right*: the assistant may have read salaries every day. And an unknown script may still use the old account. That is why it's disabled for a while before it's deleted.

## Recap

- The complete sentence is "this agent, for this person, in this run". A log with only one name hides half.
- If a person asks, act for them, with both names in the token. If nobody asks, the agent acts as itself, with the rights of that job.
- Token exchange can give delegation (two names) or impersonation (one). Ask which one you get.
- Only the subject and the outermost actor count for access. Older actors are history.
- Rights shrink along a chain only if the login server enforces it. Test it with a request that must fail.
- Workload identity proves which program is calling, without a stored secret. It never says for whom.
- For long runs, save the permission and ask for a fresh short token. The person is then checked again.
- No identity without a register row: owner, backup, purpose, end date. Each night, look for agents whose owner has left.
- "Off" takes as long as the longest token that is still out. Measure it in a drill.
