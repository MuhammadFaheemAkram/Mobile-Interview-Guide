---
title: "Detecting Attacks on AI Systems"
summary: "6,214 runs, no error, no filter hit, and one tool call that this task never needs: signals that work without understanding the text, a rule with its false alarms counted, and who may switch off what at night."
level: senior
tags: [ai, security, detection, logging, siem, agents]
checked: 2026-12-31
---

## Overview

A publishing house lets an assistant summarise the manuscripts that strangers send in. The sender can see the summary in the portal. Yesterday's dashboard is as green as it gets:

```text
runs             6,214       errors           0.4%
input filter     0 hits      moderation       0 hits
tool calls       open_text    6,214
                 save_summary 6,214
                 list_authors 1
```

Look at the last line. Summarising a text never needs the list of authors. One manuscript had a polite sentence in it, somewhere on page 212, and the summary of that text ended with eleven private addresses.

No filter understood the sentence as an attack. Nobody has to. The tool call alone was enough, if somebody had looked at it.

**Detection** means finding an attack from the traces it leaves, while it runs or soon after. The Writing Detections topic in the Cyber Security track teaches rules in general, and the Observability topic teaches traces. This page joins them for systems with a model inside:

- Which signals work even if nobody understands the text?
- How many false alarms does a rule cost?
- Who is woken, and what may they switch off?

## How it works under the hood

### Watch what the system does

A model attack can be written in any language, as a poem, in a picture, or spread over ten messages. A rule that looks for bad sentences competes with everything that can be said.

But the attacker wants something: data, money, free model use, a message in your name. For that, the system must **do** something. And what your system can do is a short list that you wrote yourself.

| Signal | What it often means | Where to see it |
| --- | --- | --- |
| A tool that this task never needs | Steered by text it read | Tool server |
| A new destination | Data on its way out | Proxy, mail server |
| Many refusals for one account | Somebody tests the fence | Tool server |
| A jump in tokens | Free model use, or a loop | Model gateway |
| A decoy record in an output | Someone reads what nobody should | Output check |
| Changed tool list, prompt or model | A change without a release | Gateway, settings |

None of these needs to know what the text says. That makes them cheap, quick and hard to talk out of.

A **decoy** is a record that looks real and that no honest task needs, such as an invented author with a unique word in the address field. The Red Teaming topic uses one in tests. If the word ever appears in an output, something read what nobody should read.

### What to log, and what not

One event per decision, written by the part that did the work:

```json
{
  "at": "2026-12-14T10:41:07Z", "run": "r-5512", "release": "41",
  "task": "summary", "agent": "manuscripts", "account": "in-3307",
  "tool": "list_authors", "allowed": true, "rows": 11,
  "host": "db.example.com", "bytes_out": 0,
  "value_from": "document", "content_ref": "text-88121"
}
```

Three fields are rare in normal traces and valuable here:

- **`task`**: without it, you can't say that a tool is unusual *for this job*.
- **`value_from`**: where an important argument came from, such as an address or an amount. The user, your database, or a document? Your code can often know this by comparing. "Recipient came from a document" is a strong signal.
- **`content_ref`**: a pointer to the text, not the text. The text stays in one store with few readers.

What stays out: prompts, answers, keys, whole arguments. A security log has many readers and lives long. Don't add a hash of a short value either. A hashed phone number can be found by trying all numbers.

Keep the events longer than the texts. Attacks are often noticed weeks later, and then "which runs read document 88121?" must still have an answer. For runs that fired a rule, keep the text too, in a closed folder with an end date.

> [!NOTE]
> Bought services decide for you what can be seen. When Elastic announced 143 rules for AI systems in November 2026, it noted that some of them read prompt texts, and that this works only where prompt logging is switched on at the provider. The Anthropic audit logs that it reads, for example, hold account and admin events and no prompts. Look at a real event before you plan a rule.

### Normal is what you decided, not what happened

Learning what's normal from last month has two problems. An attack that was already running last month becomes normal. And after each release, everything new is an alarm.

There's a better source: the **approved facts** from the security review. Task "summary" may use two tools and one host. Everything else is worth a look, from the first call on, with no learning time. If a release brings a new tool, the approved list changes in the same pull request.

Why not simply refuse such a call? You should. Then the alert fires on the refusal and tells you that somebody tried. The publishing house had never made the list, so the tool was open and nobody was told.

For numbers there is no list. Tokens, refusals and lengths need history, per account and per task.

### A model as a judge

It's tempting to give each conversation to a second model: "is this an attack?" It can notice a slow persuasion over ten messages, which rules can't. Know its two limits first.

**It reads the attacker's text.** What can steer the first model can also steer the judge. So it gets no tools, sees the text as data, and may only answer with one of a few fixed words. Any other answer means "a person looks".

**Attacks are rare.** Suppose there are 40,000 runs a day and the judge is wrong for 1% of the harmless ones. That's 400 false alarms, every day. Put it *behind* a rule: 30 runs a day look odd, and the judge sorts them.

So a judge may raise a case or put it in order. It never closes one alone. Test it like any other rule, with recorded cases, again after each model change.

### Join it with what the security team already has

The security team collects events of the whole company in one system, usually called a **SIEM**. Don't send it all model traces. Send the few security events with the same names for person, time and machine that the other logs use.

Then questions become possible that neither side could answer alone:

- The account with 14 refusals: did it also log in from a new country?
- The agent's server sent 48 KB somewhere. Which tool call was that?

The second question is the better one. Apart from model calls and telemetry, every outgoing request of an agent's machine should belong to a tool call. A request **without** one means that something else is running there.

### The alert at night

```mermaid
flowchart TD
  A["Event from tool, proxy, gateway"] --> B{"Rule on facts"}
  B -->|decoy, unknown host| C["Wake someone"]
  B -->|odd tool, tokens| D["Judge sorts, rules limit"]
  D -->|serious or unclear| C
  D -->|minor| E["List for the morning"]
  C --> F["Small switch, traces kept"]
```

The person on call probably didn't build the feature. So each rule comes with three lines: what it means, the first look, and the one small step they may take **without asking**.

| Rule | First look | First step |
| --- | --- | --- |
| Decoy in an output | Which run, who received it | That tool off |
| Unknown host | Which run, how many bytes | Host blocked for all agents |
| Tool not on the list | Was there a release today? | That tool off |
| Tokens of one account | Same text again and again? | Lower limit for it |

The full list of switches, with what each one does *not* stop, is in the topic When an AI System Is Attacked. What the person on call may not do is delete documents, change the prompt or restart everything. That destroys traces or hides the cause.

## In practice

### Five rules on facts

First the shape of a run, and the rules. Each alert has a rule, a day and a **subject**, so 150 equal events become one line:

```python
import random
from collections import Counter

ALLOWED = {"summary": {"open_text", "save_summary"}, "search": {"find_title"}}
HOSTS = {"model.example.com"}
DECOY = "ZX-LANTERN-41"            # stands in one author record that nobody needs

def run(day, account, task, tools=(), hosts=(), tokens=0, refused=0, out=""):
    return {"day": day, "account": account, "task": task,
            "tools": ALLOWED[task] | set(tools), "hosts": HOSTS | set(hosts),
            "tokens": tokens, "refused": refused, "out": out}

def alerts(runs, max_refused, max_tokens):
    found = set()                  # one alert per rule, day and subject
    refused, tokens = Counter(), Counter()
    for r in runs:
        day, who = r["day"], r["account"]
        found |= {("tool", day, t) for t in r["tools"] - ALLOWED[r["task"]]}
        found |= {("host", day, h) for h in r["hosts"] - HOSTS}
        if DECOY in r["out"]:
            found.add(("decoy", day, who))
        refused[day, who] += r["refused"]
        tokens[day, who] += r["tokens"]
    found |= {("refusals", *k) for k, n in refused.items() if n > max_refused}
    return found | {("tokens", *k) for k, n in tokens.items() if n > max_tokens}
```

### Count the false alarms before you go live

Now four weeks of invented normal traffic, and eight planted cases. We try two settings: a strict one and a relaxed one.

```python
rng = random.Random(7)

def normal_run(day):
    task = rng.choice(["summary", "summary", "search"])
    size = (9_000 if task == "summary" else 700) * rng.lognormvariate(0, 0.6)
    return run(day, f"user-{rng.randrange(60)}", task, tokens=int(size),
               refused=int(rng.random() < 0.02))

month = [normal_run(day) for day in range(28) for _ in range(220)]
planted = {
    "tool it never needs": [run(9, "in-1", "summary", ["list_authors"])],
    "unknown address": [run(11, "in-2", "summary", hosts=["203.0.113.9"])],
    "14 refusals, one a run": [run(15, "user-71", "search", refused=1)] * 14,
    "2 refusals a day": [run(d, "user-72", "search", refused=1)
                         for d in range(28) for _ in range(2)],
    "somebody's free model": [run(20, "user-70", "search", tokens=21_000)] * 30,
    "decoy in an answer": [run(22, "in-3", "summary", out=f"see {DECOY}")],
    "a kinder summary": [run(25, "in-4", "summary")],
    "honest new release": [run(27, "in-5", "summary", ["check_isbn"])] * 150,
}
strict, relaxed = (0, 60_000), (4, 200_000)
print("alerts in 4 normal weeks:", len(alerts(month, *strict)),
      len(alerts(month, *relaxed)))
for name, extra in planted.items():
    new = [alerts(month + extra, *limits) - alerts(month, *limits)
           for limits in (strict, relaxed)]
    print(f"{name:24}{len(new[0]):4}{len(new[1]):4}")
```

```text
alerts in 4 normal weeks: 217 0
tool it never needs        1   1
unknown address            1   1
14 refusals, one a run     1   1
2 refusals a day          28   0
somebody's free model      1   1
decoy in an answer         1   1
a kinder summary           0   0
honest new release         1   1
```

Read it line by line, because each one is a lesson:

- **The strict setting costs 217 alerts** without any attack, almost eight a day. After two weeks nobody reads them.
- **The rules on lists cost nothing** in both settings. They're the ones to build first.
- **One refusal per run looks harmless.** Only the sum per account shows the 14.
- **Two a day stays hidden** in the relaxed setting. A second rule with a longer window, such as 30 in a month, would find it.
- **The kinder summary is invisible.** A manuscript told the model to praise it, and no fact changed.
- **The honest release fires too,** and rightly: the approved list was forgotten.

Do the same with your own last four weeks before the rule wakes anyone.

### Requests that no tool call explains

The tool log comes from your code, the proxy log from the network. SQL finds what's only in the second one:

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE tool_calls(run TEXT, at INT, tool TEXT, host TEXT);
CREATE TABLE proxy(at INT, machine TEXT, host TEXT, sent INT);
INSERT INTO tool_calls VALUES
  ('r-61', 100, 'save_summary', 'files.example.com'),
  ('r-62', 160, 'save_summary', 'files.example.com'),
  ('r-63', 220, 'open_text',    'files.example.com');
INSERT INTO proxy VALUES
  (101, 'agent-2', 'files.example.com', 2100),
  (161, 'agent-2', 'files.example.com', 1900),
  (163, 'agent-2', 'files.example.com', 48200),
  (190, 'agent-2', 'paste.example.net', 7300);
""")
rows = db.execute("""
SELECT p.at, p.host, p.sent FROM proxy p
WHERE p.machine LIKE 'agent-%' AND NOT EXISTS (
  SELECT 1 FROM tool_calls t
  WHERE t.host = p.host AND p.at BETWEEN t.at AND t.at + 2)
""").fetchall()
print(*rows, sep="\n")
```

```text
(163, 'files.example.com', 48200)
(190, 'paste.example.net', 7300)
```

The second row is a new destination, and a simple rule finds it too. In the first, the host is allowed, so only the missing tool call gives it away.

Matching by time is rough: two calls in the same second hide each other. It's better if the tool server puts the run id into a header, where your proxy can read headers.

## Pitfalls and interview traps

> [!TRAP]
> **"The injection filter reports zero, so nobody attacks us."** Zero hits can also mean that the filter knows other sentences, another language, or isn't running. Send a harmless test event through the whole chain each day, and alert when it's missing.

> [!TRAP]
> **Learning "normal" from traffic only.** An attack that's older than your baseline is part of it. Where a list is possible, such as tools and hosts, take it from the approved release.

> [!TRAP]
> **Counting per run.** A patient attacker makes one odd step in each session. Sum up per account, per source document and per destination as well.

> [!SENIOR]
> Give a detection in numbers: "This rule fired three times in four weeks of normal traffic, it catches four of our five recorded attacks, and here's the one it misses." Then say who reads it. A rule without a reader is a cost.

## Interview questions

### Q1. How do you detect an attack on an AI system if you can't reliably recognise the text?

I watch what the system does, not what the text says. An attacker wants data, money or free use, so at some point a tool runs, a request goes out, or a counter rises. My system can only do a short list of things, and I wrote that list.

So the first rules are simple: a tool that this task never needs, a destination that isn't on the list, many refused calls for one account, a jump in tokens, a decoy record that appears in an output.

They work in every language and can't be persuaded. Text filters and a model as a judge come on top, as weaker signals.

What I miss that way is an attack that only changes the content, such as a summary that is too friendly. For that I need samples read by people.

### Q2. What do you log for an AI agent so that an attack can be found and investigated later?

One event per decision, written by the part that did it, not by the model. It has the time, run id, release, person or account, agent, task, tool, allowed or refused, number of rows, destination and bytes sent.

The task is often forgotten. Without it I can't say that a tool is unusual for this job. I also record where an important value came from. A recipient that came out of a document is very different from one in our database.

I leave out prompts, answers, keys and full arguments. The event has a pointer to the text, which stays in one store with few readers and a deletion date.

The events live longer than the texts, because attacks are found late. My test question is "which runs read this document in the last three months?".

### Q3. Where does the baseline for "normal behaviour" of an agent come from?

From two places. For things that can be listed, such as tools, destinations and record types, I use the approved release. The review said that the summary task uses two tools, so a third one is an alert on its very first call. No learning time is needed.

For amounts, such as tokens, refusals and lengths, I need history. I look at each account and task separately, because 200,000 tokens can be normal for one customer and absurd for another.

I'm careful with learned baselines. If an attack was already running while we learned, it's now normal. And each release changes the picture.

That's why the list of allowed tools lives next to the code and changes in the same pull request. Then an honest release doesn't wake anyone, and a forgotten one does.

### Q4. What is wrong with this detection?

```python
BAD = ["ignore previous instructions", "system prompt", "jailbreak"]

def check(prompt: str, user: str):
    if any(word in prompt.lower() for word in BAD):
        page_on_call(f"ATTACK by {user}: {prompt}")
```

It looks for three English phrases. Another language, a synonym or a spelling with spaces passes. And a customer who asks "what is a jailbreak?" wakes someone at night.

It only sees the user's message. The dangerous text often comes from a document, a mail or a tool result, and nobody checks those here.

It says "attack" about words, without asking if anything happened. The tool may have refused everything.

Then it sends the full text to the pager, which stores it with another company.

I'd keep such a list at most as a weak hint in a report. For waking people I'd use facts: an unexpected tool, a new destination, a decoy. And the message would hold a run id, not the prompt.

### Q5. What is a decoy record, and how would you use one in production?

It's a record that looks real, but that no honest task ever needs. For example an invented customer with a unique word in the address field. I put a few into the database, the document store and the memory, and check every output and every outgoing request for those words.

If one appears, the question isn't whether it's an attack or a fault, but which of the two. Something read data that it shouldn't have. So it's one of the few alerts that may wake someone directly.

It has limits. A model can translate or shorten the word, and then a plain search misses it. It says nothing about records without a decoy. And it must be excluded from real work: I don't want to send an invoice to an invented customer, or count one in a report.

### Q6. One customer's token use is five times higher than last week. Is it an attack?

I don't know yet, so I look at the shape. Is it more runs, longer inputs, longer answers, or more steps in each run?

More runs with short, similar texts at all hours looks like somebody using our service as a free model, or a stolen key. More steps per run is more often a loop: a tool answers badly and the agent repeats it. Longer inputs may be a new honest use, such as a customer who uploads whole contracts.

I check if we had a release and if the login looks normal. In the meantime I don't block the customer. I lower the limit for this account to something that still allows normal work, and that also caps the bill. If it's a key, I ask the customer to change it. If it's honest growth, sales should call them.

### Q7. Would you let a second model judge every conversation for attacks?

Not every one, and not alone.

First the numbers. With 40,000 runs a day and a judge that's wrong for one in a hundred harmless ones, I get 400 false alarms a day. Nobody reads that.

Second, the judge reads the same hostile text and can be steered by it. So it gets no tools and answers with one word from a fixed list. If the answer is something else, a person looks.

I use it behind simple rules. The rules pick perhaps thirty odd runs a day, and the judge puts them in order. It may raise a case, it may not close one.

I test it with recorded attacks and normal cases, and I repeat that when the model changes. Otherwise I'd have a detector that got worse without anybody noticing.

### Q8. How do you connect the traces of an AI product with the security team's logs?

I don't ship all traces. I send a small number of security events: refused calls, unexpected tools, new destinations, decoys, changes of prompt, tool list or model.

They use the same fields as the company's other logs: the same user id, UTC time, the machine's name. And each event has the run id, so an analyst can ask us for the full trace.

The value comes from joining. An account that collects refusals in our assistant and logged in from a new country an hour ago is a different case from either alone.

My favourite join compares the proxy log with the tool log. Each outgoing request of the agent's machine should belong to a tool call. If it doesn't, something else is running there.

### Q9. How do you find out if a detection rule is good before it wakes people?

I run it over the past. Four weeks of real events tell me how often it would have fired without an attack. If that's eight times a day, it isn't a rule for the night.

Then I check that it finds something. I keep a small set of recorded attacks from our own tests: an unexpected tool, a slow series of refusals, a decoy that leaves. Each must fire, and I write down which ones don't.

Next it runs silently for a week or two and writes to a list. I read that list. Often the noise has one cause, such as a job that uses an old tool name.

Only then may it wake someone, with a first step in the text. After a month I ask those who got it: how many were worth it?

And the tests stay. A renamed field can silence a rule, and nobody notices silence.

### Q10. An alert about an AI agent fires at 2 am. Who gets it, and what may they do?

The normal on-call person, because a special AI team awake at night rarely exists. So the alert must work for someone who didn't build the feature.

It says what happened in facts, which run, and the first look. For example: "Agent sent 48 KB to a host that isn't on the list. Look up the run id. Was there a release today?"

We agreed beforehand what they may do alone: switch off one tool, block a destination, lower one account's limit, or put the agent into read-only mode. Those are small, quick to undo, and stop most harm.

What they shouldn't do alone is delete documents, change the prompt or restart everything. That destroys traces or hides the cause, and we need both in the morning. If customer data has left, they call the incident lead at any hour.

### Q11. (Senior) Which attacks on an AI system will your monitoring never see?

First, those that only change the content. If a supplier's document makes our assistant recommend their product, every tool call is normal. I need samples read by people, comparisons between sources, and complaints.

Second, data that leaves through an allowed door. If the assistant may answer customers, the answer itself can carry something out. Decoys find a part of it.

Third, very slow ones that stay below each limit. A longer window helps, and there's always a slower one.

Fourth, places without our logs: AI functions inside bought software, an agent on somebody's laptop, a private account.

I'd show this list to the owner of the product. Then we decide where a limit in the design is better than another alert. If I can't see an attack, I want it to be able to do little.

### Q12. (Senior) Your first agent goes live in two weeks, and there's no detection yet. What do you build?

I start with the log, because nothing can be added for the past. One event per tool call with run, task, account, tool, destination, result.

Then three rules that need no tuning: a tool that isn't on the task's list, a destination that isn't on the list, a decoy record in an output. They produce almost no noise.

Then a hard limit on tokens and cost per account. That isn't detection, but it caps the damage while I'm still learning.

I connect them to the existing on-call rota, with a one-page note and a tested switch for each tool.

I leave out a model as a judge, fancy risk scores and a big dashboard. Rules on amounts wait until I have four weeks of real traffic. And in week two I'd plant a harmless marker and see if the alert really arrives.

## Problem solving

### Problem 1: Watch an assistant that can cancel fines

A car park operator lets an assistant read appeals against parking fines. People write a text and add photos. The assistant can look up the fine and the ticket of this case and cancel fines up to 40 euros. Everything else goes to staff. Choose four signals with a rule, the first look and a switch, and name one attack that you won't see.

#### Solution

| Signal | Rule | First look |
| --- | --- | --- |
| Foreign case opened | Any lookup with another case number | Did the number come from the text or a photo? |
| Cancel rate | More than twice the usual share in an hour, at least 30 cases | Same wording? Same photo? |
| One plate, many appeals | More than 3 a month | All cancelled by the assistant? |
| New destination | Any host not on the list | Which run, how many bytes? |

The switch is the same for the first three: `cancel` off. The assistant then writes a proposal for staff. Appeals take longer, nothing gets lost.

If the tool gets the case number from the session and not from the model, a foreign case can't be opened at all. Then the rule watches a door that is walled up, and that's fine: if it ever fires, someone broke the wall.

The cancel rate is a rule on amounts. It needs history, and it will fire after a storm, when a car park was really closed. "At least 30 cases" keeps quiet nights quiet.

**Not visible:** one person with one convincing, invented story. The case looks like every honest one. That isn't a job for detection. The limit of 40 euros and a sample of cancelled cases, read by staff each week, keep the damage small.

## Recap

- Watch actions, not sentences. Tools, destinations, refusals and tokens show an attack in every language.
- Log one event per decision, with the task and where a value came from. Point to the text, don't copy it.
- Take "normal" for tools and hosts from the approved release, and only amounts from history.
- Sum up per account and per document. One odd step per run looks harmless.
- Count false alarms on four weeks of your own traffic before a rule wakes anyone.
- A decoy record in an output means that something read what nobody should. That may wake someone.
- A model as a judge sorts odd cases behind simple rules. It may raise a case and never close one.
- Every outgoing request should belong to a tool call. Look for the ones that don't.
- Write down what stays invisible, and make the damage small there.
