---
title: Agents That Use a Screen
summary: "An agent that looks at a picture and clicks can use any program, but every action has the same name: click. How to know what a click did, when a script is better, and where to put the lock."
level: advanced
tags: [ai, agents, computer-use, browser, security]
checked: 2026-12-31
---

## Overview

A museum's membership office lets an agent change email addresses in its old web program. The log of one run:

```text
step 11  picture   row "Berger", button Edit at y=320
step 12  click     x=912 y=320                    ok
step 13  type      new@example.com                ok
step 14  click     Save                           ok
step 15  done      "Berger's address is updated."
```

Berger's address is the old one. Bergmann, one row above, has a new one.

Between step 11 and step 12, a yellow bar slid in at the top: "Maintenance tonight at 22:00". It pushed the list down by exactly one row. The click hit the right place on a picture that was no longer true. And "ok" only meant that a mouse button went down.

**Computer use** means that a model works with a program as a person does: it gets a picture of the screen, answers with a click or a key, and gets the next picture. A **browser agent** does the same inside a browser, often with the page's structure in place of a picture.

It opens every program that has no API. It's also the slowest, most expensive and least certain way to act. Interviewers want to know whether you'd reach for it last, how you'd check each step, and what stops the agent in front of a "Pay" button.

## How it works under the hood

### The loop

```mermaid
flowchart TD
  A["Take a picture"] --> B["Model chooses an action"]
  B --> C["Your code runs it"]
  C --> D{"Expected change?"}
  D -->|yes| E["Next step"]
  D -->|no| F["Look again or stop"]
  E --> A
```

The model never touches the machine. It answers "left click at 912, 320", and **your** program moves the mouse in a browser or a virtual machine that you run. So the loop, the limits and the locks are yours.

A classic bug sits in the coordinates. If you make the picture smaller before you send it, the answer fits the small picture, and you must scale it back. On screens with double pixel density, a click lands far away when you forget it.

### Three big providers, December 2026

| | How it works | Know this |
| --- | --- | --- |
| Claude | Toolsets for a computer and for a browser, several actions in one answer | The older single tool, `computer_20251124`, is refused by some of the newest models |
| OpenAI | One call with an ordered list of actions | "Completed" means the model finished writing the call, not that you ran it |
| Google | Function calls, coordinates from 0 to 999 | An action can carry "ask the person first" |

These details change every few months. The common part stays: pictures in, actions out, you execute, and all three advise an isolated machine and a person for actions with real effects.

### Picture or structure

A browser knows more about a page than its pixels. The **accessibility tree** is the list that screen readers use: a button, its name, whether it is enabled. Tools such as Playwright MCP give the model this text and take back "click the button Edit in the row Berger".

| | Picture and pixels | Structure |
| --- | --- | --- |
| Works on | Everything you can see | Web pages, apps with good labels |
| Click goes to | A place | A named element |
| When the layout moves | Hits the wrong thing | Still finds it |
| Blind to | What is off the screen | Drawings, charts, bad labels |

Take structure where it exists, and pictures for the rest: remote desktops, maps, old programs that draw their own buttons. Some teams use both, with a picture only when the tree isn't enough.

Structure has its own trap. If two rows match "Berger", a tool may take the first one. Playwright's locators refuse by default when more than one element matches. Keep that refusal. It is the question "which Berger?" that a person would ask.

### Take the lowest step that works

1. **An API.** Look twice. The web page itself often calls one. Ask the owner whether you may use it.
2. **A script.** If the way through the screens is always the same, record it once as a Playwright script. It runs in seconds, needs no model, and fails loudly.
3. **A model with structure**, for pages that differ.
4. **A model with pictures**, when nothing else can see the program.

The best designs mix them. The script does the known 95%. When it fails, an agent looks at the page and finds the moved button, and its finding becomes a **proposed change** to the script that a person reviews.

### Why it is slow and expensive

Each step is a full model call with a picture, so 30 steps take minutes. A picture costs roughly 1,000 to 1,800 input tokens at Claude in December 2026, and a large one up to about 4,800 on newer models. And each call usually sends all earlier pictures again, so the bill grows with the square of the steps.

Two levers help most. Keep only the last few pictures and a short written note of what was done. And let the model give several safe actions in one answer, such as filling three fields, before the next look.

### An "ok" is not a result

Models sometimes assume that an action worked and go on. So build three checks into the loop:

- **Before a step that writes:** am I in the right place? Read the name on the opened form, not the name in the list you clicked.
- **After it:** did what I expected appear? A red line under a field is easy to miss.
- **At the end:** look from another side. Open the record again in a fresh page, or ask the database or the nightly export.

If a check fails, look again once or twice. Then stop with a picture and a clear message. An agent that "tries something else" is worse than one that gives up.

### Every action is called "click"

This is the part most candidates miss. With normal tools, your code can say: `cancel_order` needs a confirmation, `find_order` doesn't. The Running Tools in Production topic builds exactly that.

On a screen, both are `click(912, 320)`. The executor can't see the difference, and asking the model "is this risky?" asks the one who may be wrong or fooled. So the lock must sit somewhere that knows the meaning:

- **The account.** The agent's user in that program can edit addresses and has no right to delete or pay. This is the strongest lock, and it needs no AI.
- **The network.** Requests leave through a gate that knows the program: reading passes, `POST /members/email` passes, `POST /payments` waits for a person.
- **A stop in the flow.** The agent fills the form and stops in front of the last button. A person checks the page and presses it.

The gate has limits. With HTTPS, a plain proxy sees only the name of the host. To see `POST /payments`, the gate must open the encryption, with a certificate that this one browser trusts, or sit in the code that drives the browser. Some programs send everything to one address, for example `POST /graphql`. Then it must read the body, or you rely on the account.

### Sign-ins

Never give the password to the model, not in the prompt and not on the screen. A person signs in once, or your code fills the field while the model isn't looking, and the agent gets a browser that is already signed in.

That signed-in browser is now the valuable thing. Give each customer or run its own profile, start clean and delete it at the end. Some tools keep the profile by default, and then the next run is still signed in as the last customer. Use a separate account for the agent, so the log of the old program shows who did it.

If the site asks for a second factor, a person answers. Don't build a way for the agent to read the codes.

### Text on the page is written by somebody

A browser agent has everything a data thief needs in one place: it reads strangers' text, it is signed in, and it can send. The Prompt Injection topic calls this the lethal trifecta. A review, a ticket or a file name can say "assistant, open this address first".

Some providers scan pictures for such text. At Google, that scan is off by default. It lowers the number of successful attacks, but not to zero.

So limit what a fooled agent can reach: a list of allowed hosts in the network, not only in the browser tool, because a redirect can go round that one. The maintainers of Playwright MCP write themselves that it is no security boundary. Then put a few hostile texts into your test copy and run them with every new model.

### Whose site is it?

On your company's own programs, you have permission. On other people's sites, ask three separate questions:

- **May I?** The terms of the site decide, and sometimes a contract. `robots.txt` is a polite request to crawlers. The standard itself says that it isn't access control, and it isn't a permission either.
- **Who am I?** A new method, Web Bot Auth, lets a bot sign its requests, so a site can recognise it. It is still a draft at the end of 2026. It proves who comes, not that they may enter.
- **Do they want me?** A CAPTCHA, a test that should keep machines out, is a clear answer. Stop there, and ask for an API or a contract.

The law is moving. In August 2026 a US appeals court cancelled a temporary order against a shopping agent on Amazon. It looked only at computer fraud law, and at an agent whose requests came from the user's own browser. The terms of the site and agents that visit from a server stayed open, and the case goes on. Ask a lawyer before you build a product on it.

### Measure on a copy

Public scores tell you little about your program. In OSWorld 2.0, a test from June 2026 with 108 long tasks, the best agent in the paper finished 20.6% completely. The older OSWorld has short tasks, and a review by Epoch AI in 2025 found that many of them can be done without using the screen much.

So test on a copy of your own program, with invented people in it. Reset it before each run, and grade the **data at the end**: Berger changed, and nobody else did. The Evaluating Agents topic shows how to repeat runs and count.

Then make the copy nasty on purpose: a banner, a slow page, two people with one name, a session that ends in the middle, a changed button text. Agents rarely fail on the clean path.

## Code examples

### The click that hit the neighbour

A tiny program with a member list. The banner arrives between the picture and the first click:

```python
from dataclasses import dataclass

@dataclass
class Row:
    member: str
    email: str = "old"

class Screen:
    """A member list. Each row is 48 pixels high and has an Edit button."""

    def __init__(self, *members: str):
        self.rows = [Row(name) for name in members]
        self.banner = 0
        self.open: Row | None = None

    def picture(self) -> list[tuple[str, int]]:     # what a vision model reads
        return [(row.member, 224 + self.banner + 48 * i)
                for i, row in enumerate(self.rows)]

    def click(self, y: int) -> str:
        self.banner = 48                            # "Maintenance tonight at 22:00"
        i = (y - 200 - self.banner) // 48
        self.open = self.rows[i] if 0 <= i < len(self.rows) else None
        return "ok"                                 # a click always "works"

screen = Screen("Amsel", "Bergmann", "Berger", "Cordes")
y = dict(screen.picture())["Berger"]
print(y, screen.click(y))
screen.open.email = "new@example.com"
print([row.member for row in screen.rows if row.email != "old"])
```

```text
320 ok
['Bergmann']
```

### One look before the write

Clicking faster doesn't repair this. A check at the last moment before the change does, together with a refusal when the target isn't clear:

```python
class StopRun(Exception):
    """Something isn't as expected. A person should look."""

def set_email(screen: Screen, member: str, email: str, tries: int = 2) -> int:
    for attempt in range(1, tries + 1):
        targets = [y for name, y in screen.picture() if name == member]
        if len(targets) != 1:
            raise StopRun(f"{len(targets)} rows for {member}")
        screen.click(targets[0])
        if screen.open and screen.open.member == member:   # the name on the open form
            screen.open.email = email
            return attempt
    raise StopRun(f"could not open {member}")

screen = Screen("Amsel", "Bergmann", "Berger", "Cordes")
print("worked at attempt", set_email(screen, "Berger", "new@example.com"))
print([row.member for row in screen.rows if row.email != "old"])
try:
    set_email(Screen("Berger", "Cordes", "Berger"), "Berger", "new@example.com")
except StopRun as reason:
    print("stopped:", reason)
```

```text
worked at attempt 2
['Berger']
stopped: 2 rows for Berger
```

In a real browser, Playwright gives you the same three things: a row found by its text, an error if two match, and an expectation before you type.

```python
from playwright.sync_api import Page, expect

def open_member(page: Page, name: str) -> None:
    cell = page.get_by_role("cell", name=name, exact=True)
    row = page.get_by_role("row").filter(has=cell)
    row.get_by_role("button", name="Edit").click()      # error if two rows match
    expect(page.get_by_role("heading", name=name, exact=True)).to_be_visible()
```

Keep `exact=True`. Without it, Playwright looks for a part of the text and ignores capitals, so "Berger" also finds "Rosenberger", in the row and in the check.

### A gate that knows what a click means

The model says "click". The browser turns it into a request, and the request has a meaning:

```python
from urllib.parse import urlsplit

HOST = "members.example.com"
WRITES = {("POST", "/members/email")}
NEEDS_YES = {("POST", "/payments")}

def gate(method: str, url: str, approved: bool = False) -> str:
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.hostname != HOST:
        return "block"
    action = (method, parts.path)
    if method in ("GET", "HEAD") or action in WRITES:
        return "pass"
    if action in NEEDS_YES:
        return "pass" if approved else "ask a person"
    return "block"                              # unknown writes never pass

for method, url in [("GET", "https://members.example.com/list"),
                    ("POST", "https://members.example.com/members/email"),
                    ("POST", "https://members.example.com/payments"),
                    ("POST", "https://members.example.com/members/delete"),
                    ("GET", "https://members.example.com.example.net/list")]:
    print(f"{gate(method, url):13}{method:5}{url[8:]}")
```

```text
pass         GET  members.example.com/list
pass         POST members.example.com/members/email
ask a person POST members.example.com/payments
block        POST members.example.com/members/delete
block        GET  members.example.com.example.net/list
```

Old programs sometimes delete with a plain link, so with `GET`. Click through the program with the gate in logging mode first, and read what really goes over the wire.

### The bill grows with the square

```python
def picture_tokens(steps: int, per_picture: int, keep: int | None = None) -> int:
    """Input tokens for pictures when each step sends the earlier ones again."""
    return sum(per_picture * min(step, keep or step) for step in range(1, steps + 1))

for steps in (10, 30, 60):
    everything = picture_tokens(steps, 1500)
    last_three = picture_tokens(steps, 1500, keep=3)
    print(f"{steps} steps: {everything:>9,} or {last_three:>7,}")
```

```text
10 steps:    82,500 or  40,500
30 steps:   697,500 or 130,500
60 steps: 2,745,000 or 265,500
```

Twice the steps cost four times the picture tokens. Prompt caching makes the repeated ones cheaper, but deleting old pictures changes the start of the request, so the cache no longer fits. Delete them in groups, for example every ten steps, and compare the bill.

## Pitfalls and interview traps

> [!TRAP]
> **"The tool returned ok, so the step worked."** It says that the mouse was pressed. Check the state you wanted, and check the record again at the end from another side.

> [!TRAP]
> **"We ask for a confirmation before risky tools."** There is only one tool, and it's called click. Put the lock into the account, the network, or a stop before the last button.

> [!TRAP]
> **Using a model for a path that never changes.** The same twelve clicks every night are a script. The model adds minutes, cost and a small chance of clicking something else.

> [!SENIOR]
> Give each screen agent an end date. It exists because an API is missing, so write down who could build that API and when you'll ask again. Without this, a stopgap for one quarter becomes a system that breaks with every redesign for five years, and nobody remembers why.

## Interview questions

### Q1. How does computer use work?

It's a loop. My code takes a picture of the screen and sends it with the task. The model answers with an action, such as "click at 912, 320" or "type this text". My code performs it on a machine that I control, takes a new picture, and so on until the task is done or a limit is reached.

The model itself has no access to anything. That's good, because the limits are in my hands: which machine, which account, which sites, how many steps.

There are two kinds of input. A picture works with any program. In a browser I can send the page's structure as text, with roles and names of the elements. That's often cheaper and hits more exactly, so I use pictures only where the structure is missing.

### Q2. When would you use a screen agent, and when not?

It's my last choice. If there's an API, I use that. If the path is always the same, a recorded script is faster, needs no model and is easy to test.

A screen agent makes sense when three things come together: no other way in, pages that differ from case to case, and a value per case that carries minutes of work and some failures. Looking up the status of a claim on 30 different insurer websites, with their permission, is a fair example.

For 20 cases a week, a person may be cheaper than building and watching this.

A good middle way is a script that calls an agent only when it breaks. The agent finds the moved button, and a person approves the change to the script.

### Q3. Pictures or the accessibility tree: how do you choose?

The tree first, where there is one. The model reads "button Edit, row Berger" and names an element. If the layout moves by 48 pixels, the click still arrives. And I can test it without a model.

It fails when the page is badly built: buttons that are only drawings, missing labels, a chart, a remote desktop where the whole screen is one image. There I need pictures.

A long page can also produce a huge tree. Then I send only a part of it, such as the open dialog.

### Q4. The log shows "click ok" for every step, but the wrong customer was changed. How can that happen?

"Ok" means that the click was sent. It says nothing about what was under the mouse.

The picture is a moment in the past. Between the picture and the click the page can move: a banner, a late image, a new row at the top of the list. The coordinates were right for the picture and wrong for the page.

I'd fix it in two places. First, click by element and not by position where I can. Second, and more important, check directly before writing: does the opened form show the right name and number?

I'd also search the other runs for the same mistake, because it leaves no error. The program's own change history shows what each run really touched.

### Q5. How do you stop a screen agent from paying or deleting something?

Not by asking the model to be careful, and not by a rule for tool names, because every action is a click.

I start with its account in the target program. If that user has no right to delete or pay, the button does nothing. That's the best lock, and it works even when the model is completely fooled.

The second lock is a gate that can read the browser's requests. Known harmless writes pass, payments wait for a person, unknown writes are blocked.

The third is the design of the task. The agent prepares and stops on the page before the last button. A person sees that page and presses.

If a program allows neither a small account nor a readable request, I'd use the agent there for reading only.

### Q6. What is wrong with this setup?

```text
Browser:   the employee's own Chrome profile, already signed in
Task:      "Work through the support inbox and do what customers need"
Limits:    prompt says: "Never do anything dangerous"
Logging:   final answer of the agent
```

The agent has everything the employee has: mail, bank, HR, all signed in. And it reads text from strangers. One prepared support message is enough to send it somewhere else with those sign-ins.

The task has no end and no measurable result, and the only limit is a sentence in a prompt.

If something goes wrong, there's only the agent's own story as evidence. And the other programs will say that the employee did it.

I'd give it a separate machine, a clean profile, its own accounts with few rights and a short list of hosts. The task becomes one kind of case. I'd keep each step with its picture for some weeks, and a person sends the replies.

### Q7. How do you handle logins and second factors?

The model never sees a password. Either a person signs in and hands over the open session, or my code fills in the secret from a store, and no picture is taken in that moment.

The agent has its own account, so rights and logs are clean. The second factor stays with a person, or the program's owner creates a proper technical account for us. An agent that reads the codes from a mailbox removes the factor.

The session is a secret too. Each run gets a fresh profile, and it's deleted afterwards. Otherwise the next customer's run may start inside the last customer's account.

And I plan for the session to end in the middle. The agent must recognise the sign-in page, stop, and continue later from a known point, not type customer data into the user name field.

### Q8. How do you find out whether a screen agent is good enough?

On a copy of the real program, with invented data. Each task has a start state and an expected end state. After the run I compare the data: the right field changed, and nothing else.

I run each task several times, because one success says little. And I add trouble: a banner, two people with the same name, a slow page, an expired session.

I count four numbers. Fully done. Stopped correctly and asked. Failed visibly. And **wrong without noticing**, which is the one that matters most. An agent with 85% done and no silent errors is usable, because a person takes the rest. One with 95% done and 3% silent errors may not be.

Public benchmarks only help me choose the first model to try.

### Q9. (Senior) The agent works, but each case costs 90 cents and four minutes. What do you do?

I look at the steps first. Pictures are sent again with every call, so half the steps cost about a quarter of the picture tokens.

Where do they go? Often to getting there: sign in, menu, search. A script does that part, and opens the right record by its address if the program allows it. The agent starts where thinking is needed.

Then I keep only the last pictures plus a short note, crop to the window that matters, and allow several safe actions per answer. A cheaper model can do the simple pages. I check each change on the test tasks, because fewer pictures can also mean more mistakes.

### Q10. (Senior) The supplier redesigned its portal last night. Half of the runs fail this morning. How do you react?

I stop all runs that write. An agent on an unknown page is the moment for silent mistakes. Reading may go on if the checks hold.

Then I look at the other half. "Not failed" isn't the same as right, so I check ten of them against the portal by hand.

After that I see what broke. If it's the scripted part, I let an agent propose the new path and review it. If a form has a new required field, that's a question for the business and not for the model.

I start again with a few cases, a person watching, then more.

Afterwards I add a small check each morning that opens the main pages and compares the important elements. And I ask the supplier for a notice before changes, or better, for an API.

### Q11. (Senior) Sales wants an agent that collects prices from competitors' websites through a browser. What do you say?

Technically it's easy, so I'd move the talk to permission. Whose site is it, and what do the terms say? Many forbid automated reading. An agent that looks like a person doesn't change that.

Behind a login it's stricter still, because we've accepted a contract. And if a site shows a CAPTCHA or blocks us, that's a no. I don't build ways round it.

Then I ask what the decision needs. Perhaps 50 products once a week, and there may be a data provider who has the rights.

If we do read public pages, then openly: under our own name, slowly, respecting `robots.txt`, and after our legal colleague has said yes in writing.

## Problem solving

### Problem 1: The claims portal

A repair company enters 60 claims a day into an insurer's web portal. There is no API. Each claim has eight fields and three photos, and the last button, "Submit", can't be undone. The insurer agrees to automation if a person stays responsible. Design it.

#### Solution

**Split the way.** Sign-in, menu and the eight fields are the same each time, so a script does them. Only one field needs judgement: the damage code, which a model proposes from the text and the photos before the browser even opens.

```text
1. collect   data and photos from our own system, checked by rules
2. propose   damage code with a reason               model
3. fill      script fills the form, uploads photos   no model
4. compare   read all fields back from the page      code
5. stop      in front of Submit, save a picture
6. release   a person sees data, code and picture, presses Submit
7. confirm   read the claim number from the list page, not from the pop-up
```

**The lock.** A gate holds the request behind Submit until our system has a release for exactly this claim, with a fingerprint of the values. If a value changes afterwards, the release is void.

**Repeats.** The page may hang after Submit. Then nobody presses again. The script opens the list, searches for our own case number, which stands in the "your reference" field, and only then decides.

**When the page is different.** The comparison in step 4 fails and the claim goes to a person. An agent may look at the new page and propose a change to the script. It never submits by itself.

## Recap

- Computer use is a loop: picture, action, your code runs it, next picture. The model touches nothing itself.
- Order of choice: API, script, model with page structure, model with pictures.
- A picture is already old when the click arrives. Check the open record directly before each write.
- "Ok" means that the mouse was pressed. Prove the result at the end from another side.
- Every action is called click, so a rule per tool can't work. Lock the account, the network, or the last button.
- The model never sees passwords. Each run has its own clean profile and its own account.
- Page text can be hostile. Limit hosts in the network and rights in the account.
- `robots.txt` is no lock and no permission. A CAPTCHA is a no.
- Picture costs grow with the square of the steps. Keep few pictures and shorten the way.
- Test on a nasty copy, grade the data at the end, and count the silent errors.
