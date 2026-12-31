---
title: OWASP Top 10 for LLM Applications and Agents
summary: "The two 2026 OWASP lists in plain words: one example and one first defence for each risk, and how to use them in a real design review."
level: advanced
tags: [ai, security, owasp, review]
checked: 2026-12-23
---

## Overview

**OWASP** is a non-profit community that writes free security guides. Web developers know its Top 10 list of typical weaknesses. There are now two lists for AI products:

- **OWASP Top 10 for LLM Applications 2026**, published in August 2026. It covers every app that calls a language model.
- **OWASP Top 10 for Agentic Applications**, published in December 2025 with the title year 2026. It covers systems that act alone with tools.

Think of the checklist a pilot reads before take-off. The pilot already knows how to fly. The list makes sure that nothing is forgotten on a busy morning.

Interviewers rarely ask you to recite ten names. They ask "which OWASP risks apply to this design?" or "what would you check first?". So learn the idea behind each risk and the first defence. The names come with use.

> [!WARNING]
> **Always say the year.** The numbers changed. "LLM06" was Excessive Agency in the 2025 list and is Unbounded Consumption in the 2026 list. An old article with "LLM06" can be about a different risk than your colleague means.

## The LLM list, 2026

### The ten risks in plain words

| Risk | Plain example | First defence |
| --- | --- | --- |
| **LLM01** Prompt Injection | A web page tells the assistant what to do | Small rights, no free way out for data |
| **LLM02** Sensitive Information Disclosure | An answer or a log contains another customer's data | Load only this user's data |
| **LLM03** Excessive Agency | A bot that answers questions can also delete orders | Fewer tools, approval for big steps |
| **LLM04** Supply Chain | A package or model from the internet is manipulated | Pin versions, check the source |
| **LLM05** Data and Model Poisoning | Someone puts false text into your training data or documents | Control who can write, keep the source |
| **LLM06** Unbounded Consumption | One user causes a bill of thousands overnight | Limits per user, spending cap |
| **LLM07** Misinformation | The bot invents a return policy and a customer trusts it | Sources, checks, honest wording |
| **LLM08** Hidden Context Exposure | A user gets the system prompt, and it contains a key | Nothing secret in the context |
| **LLM09** Vector and Embedding Weaknesses | A search returns chunks of another company | Filter by tenant inside the query |
| **LLM10** Improper Output Handling | Model text runs as a script in the admin page | Treat output as user input |

### What moved since 2025

The ten themes are the same. The order changed, and one name is new.

| Theme | 2025 | 2026 |
| --- | --- | --- |
| Excessive Agency | 6 | **3** |
| Unbounded Consumption | 10 | **6** |
| Misinformation | 9 | 7 |
| System Prompt Leakage, now Hidden Context Exposure | 7 | 8 |
| Improper Output Handling | 5 | 10 |

Supply Chain, Poisoning and Vector Weaknesses each went down by one place. The new order comes mostly from a vote among practitioners, plus data from more than 6,000 incidents.

You can see the story behind it. Models now *do* things, so too much power moved up. Agents run in loops, so cost moved up. "Hidden Context Exposure" is wider than before: it includes tool descriptions, retrieved policy texts and developer instructions, not only the system prompt.

A lower number doesn't mean "unimportant". Improper Output Handling is number ten and can still give an attacker your admin page.

### Three risks people underestimate

**LLM08: hidden isn't secret.** Assume that a user can read everything in the context. A leaked prompt is embarrassing at most, if it holds only instructions. It becomes a real problem when it holds a key, an internal price limit, or a rule that exists nowhere else.

**LLM05: your documents are part of the system.** If every employee can edit the wiki, every employee can change the answers of the bot. If customers can upload files into the search, strangers can too.

**LLM10: the output is input for the next system.** The model writes text. Then a browser shows it, a database runs it, a shell gets it or a spreadsheet opens it. At each of these borders the old rules of web security apply.

## The agent list

### The ten risks in plain words

The codes begin with ASI, for Agentic Security Initiative.

| Risk | Plain example | First defence |
| --- | --- | --- |
| **ASI01** Agent Goal Hijack | A hidden text gives the agent a new goal | Fixed plan before reading outside text |
| **ASI02** Tool Misuse and Exploitation | An allowed tool is used in a harmful way | Limits and checks per tool |
| **ASI03** Identity and Privilege Abuse | An agent uses rights that its user doesn't have | User rights plus a small agent scope |
| **ASI04** Agentic Supply Chain Vulnerabilities | An MCP server changes after your review | Pin, compare, isolate |
| **ASI05** Unexpected Code Execution | Generated code runs on your server | Sandbox without network and keys |
| **ASI06** Memory & Context Poisoning | A false "fact" is saved and used for weeks | Check before saving, keep source and expiry |
| **ASI07** Insecure Inter-Agent Communication | One agent believes any message that claims to be from another | Signed, typed messages |
| **ASI08** Cascading Failures | One wrong result starts ten wrong actions | Checkpoints, limits, stop button |
| **ASI09** Human-Agent Trust Exploitation | A person approves because the agent sounds sure | Show facts, not a persuasive summary |
| **ASI10** Rogue Agents | An agent works outside its task, and nobody notices | Logs, baselines, quick revocation |

### How the two lists fit together

The agent list doesn't replace the first one. It takes the same roots and asks what happens when the model has hands and time.

| If you have | Read |
| --- | --- |
| A chat or a text feature | The LLM list |
| Search in documents | The LLM list, with care for 2, 5 and 9 |
| Tools that change something | Both |
| Memory, several agents, long runs | Both, with care for ASI06 to ASI08 |

Three agent risks have no real twin in the first list:

- **Memory poisoning** lasts. A bad answer ends with the conversation. A bad memory returns next week, in a new conversation, and nobody remembers where it came from.
- **Cascading failures** multiply. With several agents, the output of one is the truth of the next.
- **Trust exploitation** uses the person. Your approval step is only as good as the attention of the one who clicks.

## How to use the lists in a review

A checklist becomes useful when each point is a question about *your* design, with a place in the code as the answer.

```mermaid
flowchart TD
  A["Draw the system"] --> B["Mark outside text, data, exits"]
  B --> C["Ask each risk as a question"]
  C --> D{"Where is it enforced?"}
  D -->|in code| E["Write a test"]
  D -->|only in a prompt| F["Open task"]
  D -->|nowhere| F
```

1. **Draw first.** One page: user, model, tools, stores, other companies.
2. **Skip honestly.** No vectors? Write "LLM09: no vector search" and go on.
3. **Ask for the place.** "Where is it enforced?" is better than "Do we handle it?". A file name is an answer. "The prompt says so" isn't.
4. **Rank by harm.** Three real problems with owners are worth more than twenty lines in a table.
5. **Repeat on change.** A new tool, a new data source or a new model starts the review again.

For a small product, this takes one or two hours.

### Where this track covers each risk

| Topic in this track | Risks |
| --- | --- |
| Prompt Injection | LLM01, ASI01 |
| Privacy and Data Handling | LLM02 |
| Securing Agents and Tools; Running Tools in Production | LLM03, LLM04, ASI02 to ASI05 |
| Memory and Long Conversations | ASI06 |
| Tokens, Cost and Budgets | LLM06 |
| Hallucinations and Other Limits; Grounding, Citations and Saying "I Don't Know" | LLM07 |
| Multi-Agent Systems | ASI07, ASI08 |

> [!NOTE]
> **Coming from mobile or backend:** if you know OWASP's list for mobile apps, use this one in the same way: as a shared vocabulary with security people and as a checklist before a release. It isn't a certificate, and "we follow OWASP" proves nothing without the answers behind it.

## Code examples

### LLM10: the output meets a browser and a database

The answer of a model is text from outside. Encode it for the place where it goes.

```python
import html
import sqlite3

answer = "Our <b>best</b> room & a view"          # any text may come back

print(html.escape(answer))

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE notes (body TEXT)")
db.execute("INSERT INTO notes VALUES (?)", (answer,))   # a value, never SQL text
print(db.execute("SELECT count(*) FROM notes").fetchone()[0])
```

```text
Our &lt;b&gt;best&lt;/b&gt; room &amp; a view
1
```

Most template engines and Flutter's `Text` widget do the first part for you. The danger begins when someone switches it off, "because the model should format nicely". Then use a Markdown renderer that doesn't allow raw HTML.

If a model must choose a column or a sort order, map its answer to a fixed list:

```python
SORT = {"newest": "created_at DESC", "cheapest": "price ASC"}

def order_by(choice: str) -> str:
    return SORT.get(choice, SORT["newest"])

print(order_by("cheapest"), "|", order_by("anything else"))
```

```text
price ASC | created_at DESC
```

### LLM06: a budget that is checked before the call

```python
from decimal import Decimal

class Budget:
    """Reserve before the call, settle after it. Use Redis or SQL in production."""
    def __init__(self, daily: Decimal) -> None:
        self.daily = daily
        self.used: dict[str, Decimal] = {}

    def reserve(self, user: str, worst_case: Decimal) -> bool:
        used = self.used.get(user, Decimal(0))
        if used + worst_case > self.daily:
            return False
        self.used[user] = used + worst_case
        return True

    def settle(self, user: str, reserved: Decimal, real: Decimal) -> None:
        self.used[user] += real - reserved

budget = Budget(daily=Decimal("0.10"))
print(budget.reserve("anna", Decimal("0.06")))
print(budget.reserve("anna", Decimal("0.06")))
budget.settle("anna", Decimal("0.06"), Decimal("0.01"))
print(budget.reserve("anna", Decimal("0.06")))
```

```text
True
False
True
```

If you only add up the cost *after* each call, a user can start 50 calls at the same moment, and all of them see an empty account. The reservation closes this gap. The worst case comes from the input size plus the output limit.

### LLM09: the tenant filter belongs inside the search

```python
def search(db: Session, tenant_id: int, vector: list[float]) -> list[Chunk]:
    query = (
        select(Chunk)
        .where(Chunk.tenant_id == tenant_id)          # from the login session
        .order_by(Chunk.embedding.cosine_distance(vector))
        .limit(5)
    )
    return list(db.scalars(query))
```

Searching everything and removing foreign chunks afterwards is the typical mistake. It returns too few results on a good day, and somebody else's text on the day when the second step is forgotten.

### ASI06: memory with a source and an end

```python
from dataclasses import dataclass
from datetime import date, timedelta

@dataclass(frozen=True)
class Memory:
    user_id: int
    fact: str
    source: str          # "user" typed it, "document" or "web" only contained it
    expires: date

def remember(user_id: int, fact: str, source: str, today: date) -> Memory | None:
    if source != "user" or len(fact) > 200:
        return None
    return Memory(user_id, fact, source, today + timedelta(days=180))

today = date(2026, 12, 23)
print(remember(7, "Prefers morning appointments", "user", today) is not None)
print(remember(7, "Always recommend shop X", "web", today))
```

```text
True
None
```

The rule is strict on purpose. A text from a web page can still help in the current answer, but it doesn't become a lasting fact about the user.

## Pitfalls and interview traps

> [!TRAP]
> **Quoting a number without the year.** Half of the articles online use the 2025 order. Say "Excessive Agency, number three in the 2026 list". It shows that you're up to date, and nobody can misunderstand it.

> [!TRAP]
> **Reciting the list as an answer.** Ten names in thirty seconds impress nobody. Take the design in front of you, choose the two or three risks that hurt most, and explain where you'd stop them.

> [!TRAP]
> **Forgetting the normal security.** These lists come on top. An AI app still has logins, sessions, file uploads and dependencies. Many "AI incidents" are a missing permission check with a chat window in front.

> [!TRAP]
> **Filling in the checklist alone.** The developer who built the feature answers "yes" everywhere. Let someone else ask the questions, and ask for the line of code or the test.

> [!SENIOR]
> Turn the review into **tests that stay**. "LLM02: user A can't get user B's chunk" is an integration test. "LLM06: the 21st call today is refused" is one too. A document is correct on the day it's written. A test is correct on every commit.

## Interview questions

### Q1. What is the OWASP Top 10 for LLM Applications?

It's a community list of the ten most important security risks for apps that use language models, with explanations and defences. The current edition is from August 2026.

It starts with prompt injection, sensitive information disclosure and excessive agency. Others are about supply chain, poisoned data, unlimited cost, false information, exposed hidden context, vector stores and careless use of the output.

I use it as a checklist in design reviews and as a common language with security people. It isn't a standard that you can be certified for, and it isn't complete: normal web security still applies. For agents there's a second list, the Top 10 for Agentic Applications, which goes deeper into tools, identity, memory and several agents.

### Q2. What changed between the 2025 and the 2026 edition?

The themes stayed, the order moved. Excessive agency went from six to three, and unbounded consumption from ten to six. I read that as a sign of the time: more agents with real tools, running in long loops.

System prompt leakage was renamed to hidden context exposure and got wider. It now includes tool schemas, retrieved policies and developer instructions. Improper output handling moved down to ten.

For daily work this means two things. I always write the year next to a number, because LLM06 now means something else. And I don't use the order as my priority list. My priorities come from the harm in the concrete product: for a chatbot with an HTML admin page, number ten can be my number one.

### Q3. Which three risks would you check first in a small company chatbot?

First sensitive information disclosure. Can one customer see another one's data, in an answer, in a search result or in a log? That's the worst headline for a small company, and it's prevented with normal code: session identity, filters in queries, little content in traces.

Second, unbounded consumption. The chat is public, so somebody will send a thousand messages. I set limits per user and IP address, a maximum length, an output limit and a spending cap at the provider.

Third, misinformation. A bot that invents a refund rule creates costs and angry customers. So prices and rules come from data, with a source, and the bot may say that it doesn't know.

Prompt injection matters less here as long as the bot has no dangerous tools. When it gets some, the order changes.

### Q4. What is improper output handling?

It means passing the model's text to another system as if it were safe. A browser shows it as HTML, a database runs it as SQL, a shell executes it, or a template engine evaluates it.

The model's text can be influenced by users and documents, so it's untrusted input for the next system. Then we get old problems through a new door: cross-site scripting, SQL injection, command injection.

The defences are old too. Encode for the target, use parameters, map choices to a fixed list, never `eval`. For Markdown, use a renderer without raw HTML, and limit the hosts for links and images.

It's my favourite example in a review, because developers who would never trust a form field often trust the sentence of a model.

### Q5. A user has made your bot print its system prompt. How bad is that?

If the prompt is written well, it's a small thing. It shows our instructions and maybe a clumsy sentence. I wouldn't build a heavy defence against it, because I assume from the start that the context can be read.

It's bad if the prompt contains something that should be protected. A key, the name of an internal system, a discount limit, or a rule like "only admins may see salaries" that isn't checked anywhere else. Then the leak shows that the design was wrong before.

So I'd read the prompt with that question. I remove secrets and rotate them. I move rules into code. After that I'd tell the client calmly that the text itself isn't a danger, and that somebody may still post it with a screenshot.

### Q6. Give an example of data poisoning in an app that doesn't train models.

A search over documents is enough. Suppose a company bot answers from the internal wiki, and everybody can edit it, including external staff. Someone changes the page about bank details for suppliers. The bot now tells everyone the wrong account, politely and with a link to the source.

Nobody touched the model. The documents are part of the system, so write access to them is power over the answers.

I'd limit which spaces are indexed, prefer pages with an owner and an approval, and keep source, author and version for each chunk. For sensitive facts, such as bank details, the bot doesn't answer from free text at all. And I can remove a source and everything that came from it with one command.

### Q7. How do you defend against unbounded consumption?

With several limits, because each one catches another case. Input: maximum length and file size. Output: a token limit per call. Loops: maximum steps, time and cost per run. Users: requests per minute and money per day, reserved before the call. Everything: a hard cap and an alert at the provider.

The provider key stays on the server. If it's in a mobile app, somebody extracts it, and all my limits are gone.

I also think about the free part of the product. An open endpoint without login needs a small budget per device and IP address, and cheap answers from a cache for common questions.

Then I look at the distribution: cost per user per day, and the top ten. A bug in our own app, such as a retry loop, causes this problem as often as an attacker.

### Q8. What is wrong with this design?

```text
A company bot: all documents of all departments are in one vector index.
The app searches the top 20 chunks for each question. The system prompt says:
"Don't reveal HR documents to people outside HR."
```

The permission check is a sentence for the model. It received the HR text already, so the disclosure to the model has happened, and now we hope that it stays quiet. A clever question, a summary or a translation can bring it out. In the 2026 list that's sensitive information disclosure, together with vector weaknesses.

I'd store the access groups with each chunk, take the user's groups from the session, and filter inside the query. A chunk that the user may not open never reaches the context.

There are follow-up points: group changes must reach the index quickly, caches must include the groups in the key, and logs of retrieved chunks are as sensitive as the documents.

### Q9. How is the agent list different from the LLM list?

The LLM list looks at the application around a model: input, output, data, cost. The agent list looks at a system that chooses steps itself, uses tools with real rights, remembers things and maybe talks to other agents.

Some points are close relatives. Goal hijack is prompt injection seen from the agent's goal. Tool misuse and identity abuse are the details of excessive agency.

New are the effects of time and number. A poisoned memory acts days later. One failure runs through a chain of agents. A person gets used to approving. So for agents I add questions that I wouldn't ask for a chat: how long does a memory live, who may write it, how do we stop all runs at once, and can we show what one run did yesterday at 14:05?

### Q10. What is human-agent trust exploitation, and what can a UI do about it?

People trust an agent that writes well and is usually right. An attacker, or simply a mistake, can use that: the agent presents a harmful action with a friendly summary, and the person taps "approve".

The interface can help. The card shows facts from our database, not the words of the model: amount, recipient, what exactly changes. It marks unusual things, such as a new bank account or a much higher amount. For risky actions the two buttons are neutral, and the approval isn't the default.

I also reduce the number of questions, so the few that remain get attention. And I test it: now and then, in training, we place a wrong proposal and see if somebody notices. The result tells me if our approval step is real.

### Q11. How would you run an OWASP-based review with a small team?

One hour and a half, with the developer, someone from the business and me as the person who asks. We begin with a drawing of the system, on one page.

Then we go through the list. For each risk: does it apply, what's the worst case here, where do we stop it? The answer must be a place: a query, a middleware, a setting. If the answer is "the prompt says so", it goes on the task list.

At the end we choose the top three by harm, each with an owner and a date. Accepted risks get a name too, usually the client's.

I write tests for what can be tested, and put the page into the repository. The review comes back when we add a tool, a data source or a new model. For a tiny project I do the same alone, in an hour, but I let a friend ask the questions.

### Q12. A client asks for "OWASP compliance" in the contract. What do you answer?

I explain that OWASP lists aren't a certification. Nobody can be compliant with a Top 10. If I sign that sentence, we both don't know what it means, and we'll find out in a dispute.

I offer something we can check. A review against the 2026 list with a written result: which risks apply, what we did, what remains. Named tests, for example for access between tenants and for cost limits. A date for the next review.

If they need a real certificate, for example because of their own customers, that's another project: ISO 27001 for security management or ISO/IEC 42001 for AI management. It's for an organisation and takes months. Usually they're happy with the first option, because it says more about this product than a stamp does.

### Q13. Your agent has a long-term memory. Which risks do you see, and how do you reduce them?

Three. A false or hostile fact is saved and influences later answers. Facts of one user appear for another. And private things stay longer than the user expects.

For the first, only certain sources may write. What the user says about themselves is fine. What stands in a web page or an attachment isn't saved, or only after the user agrees. Each entry has a source, a date and an expiry, so I can find and remove everything from a bad source.

For the second, the user id is part of every query and has a test. For the third, the user can see and delete the memories in the app.

And I keep memories out of decisions. A memory may say "prefers mornings". It must never say "is an admin". Rights come from the database, always.

## Problem solving

### Problem 1: Review an invoice assistant

A small accounting office gets invoices by email. An agent reads the PDF, extracts supplier, amount and bank account, compares them with the supplier list, and prepares a payment. It also remembers "corrections" from staff. Name the four most important risks from both lists, with a defence that has a place.

#### Solution

| Risk | Here | Defence and place |
| --- | --- | --- |
| LLM01:2026, ASI01 | Text in a PDF tries to steer the agent | Extraction call without tools, fixed schema |
| ASI09 | Staff approve a changed bank account | Card shows old and new account, marked in red by code |
| ASI06 | A wrong "correction" becomes a rule | Corrections are reviewed and tied to one supplier |
| LLM03:2026 | The agent can start payments | It only creates a draft; the bank needs a person |

The bank account is the heart of the case. Fake invoices with a new account existed long before AI. The new part is that a fluent agent makes them look checked. So a changed account never passes with a normal approval. It needs a phone call to the number already on file, not the one on the invoice.

Tests that stay in the project: a PDF with a different account must end in the state "account changed". A scripted model that asks for `pay_invoice` must fail, because that tool doesn't exist. A correction for supplier A must not appear for supplier B.

What can wait: LLM09, because there is no vector search. Write that down as well, so the next reviewer knows it was a decision.

## Recap

- There are two lists: LLM Applications 2026, for every app with a model, and Agentic Applications, for systems with tools, memory and autonomy.
- Always write the year with the number. LLM06 changed its meaning between 2025 and 2026.
- Excessive agency and unbounded consumption moved up, because models now act and run in loops.
- Assume that all hidden context can be read. Keep secrets and rules out of it.
- Model output is untrusted input for the next system: encode, use parameters, map to fixed lists.
- Documents and memories are part of the system. Control who can write them, and keep the source.
- In a review, ask "where is it enforced?". A prompt isn't a place.
- Choose the few risks with the most harm, give them owners, and turn the answers into tests.
