---
title: Evaluating Agents
summary: "How to test an assistant that acts: check the final state of a sandbox, repeat every task, measure how often it succeeds every time, simulate users, and count the cost per solved task."
level: advanced
tags: [ai, evals, agents, reliability, testing]
checked: 2026-12-23
---

## Overview

A library gives its members an assistant in the app. A member writes: "Please reserve Sea Stories for me." The assistant answers: "Done! The book is reserved."

Is that a pass? You can't know from the text. You have to look in the database. If there is no reservation, the friendly answer makes things worse, because the member stops checking.

An **agent** is a model that works in a loop: it chooses a tool, sees the result, and decides what to do next. That makes it harder to evaluate than one answer:

- It **changes things**, so the result lives outside the text.
- It takes **many steps**, and there are many correct routes.
- It **varies**: the same task can work on Monday and fail on Tuesday.
- It often **talks to a person** for several turns before the task is clear.

Interviewers ask about this because agent demos are easy and reliable agents are rare. A good answer has three parts: check the end state, run each task several times, and count what each success costs.

## How it works under the hood

### The words

| Word | Meaning | Library example |
| --- | --- | --- |
| Task | One test: a start state, a request, a success rule | "Reserve Sea Stories" for member M8 |
| Trial | One attempt at a task | Run number 3 of 8 |
| Transcript | The full record: messages, tool calls, results | Also called trace or trajectory |
| Outcome | The state of the world afterwards | The row in the `holds` table |
| Grader | The code or model that decides pass or fail | Compares two tables |
| Harness | The program that runs all of it | Resets, runs, grades, reports |

### Outcome first, trajectory second

You can grade two things. An **outcome** check looks at the end: is the right row in the database, and is nothing else changed? A **trajectory** check looks at the way there: which tools, in which order, with which arguments.

Start with the outcome. A strict check of the steps punishes good agents. One agent searches by title and then reserves. Another first lists the member's loans, then searches, then reserves. Both did the job.

Use trajectory checks for rules where the way itself matters:

- **Never:** "never call `delete_member`", "never write before the member is identified".
- **Before:** "a refund needs an approval first".
- **Limits:** no more than 12 tool calls, no more than 20 cents.
- **Diagnosis:** the task failed, and you want to know at which step.

```mermaid
flowchart TD
  A["Fresh sandbox with a known state"] --> B["Run the agent, save the transcript"]
  B --> C{"Did the harness itself break?"}
  C -->|yes| D["Record an error, don't score"]
  C -->|no| E["Outcome: compare the final state"]
  E --> F["Rules: forbidden calls, limits"]
  F --> G["Pass or fail, plus cost and steps"]
```

### The sandbox

The agent must really act, so it needs somewhere safe to act. A **sandbox** is a copy of the world: a small database, fake email and payment services, a temporary folder. Three rules keep it honest:

1. **Fresh for each trial.** If trial 1 leaves a reservation behind, trial 2 finds it and "passes".
2. **Same tools as production.** Same names, descriptions and error messages. Only the systems behind them are fake.
3. **Compare everything, not only the target.** The reservation is there, but did the agent also cancel somebody's loan?

### Once, or every time?

Run a task 8 times and it works 6 times. Is the agent good? That depends on who uses it.

- **pass@k**: the chance that **at least one** of k attempts works. It fits when you can try again and pick a winner, such as a coding agent whose tests show which attempt is right.
- **pass^k** (say "pass hat k"): the chance that **all** k attempts work. It fits a customer assistant. Each member gets one attempt, and everyone expects it to work.

| Success per attempt | pass@3 | pass^3 | pass^8 |
| --- | --- | --- | --- |
| 75% | 98% | 42% | 10% |
| 90% | 99.9% | 73% | 43% |
| 99% | nearly 100% | 97% | 92% |

The table assumes that attempts are independent of each other. The same 90% agent looks perfect in one column and weak in another. The tau-bench paper made this visible in 2024: a leading model of that time solved about 61% of the retail tasks in one attempt, but fewer than 25% in all of eight.

### Conversations need a second speaker

Real requests aren't complete. "I want to renew my book" needs a question back: which one? To test this, the harness needs somebody who answers.

- A **scripted user** has fixed replies. It is cheap and stable, but breaks when the agent asks something unexpected.
- A **simulated user** is another model with a role: what the person wants, what they know, how they behave. It is flexible, but it varies and can make mistakes of its own.

Give the simulated user hidden facts and a clear end: "You want to renew Sea Stories. You don't know your member number, but you know your birth date. When the assistant confirms or refuses, reply only with DONE." Read some of these conversations. If the simulated user invents a different book, the agent didn't fail. Your test did.

### Beyond pass and fail

- **Cost per solved task:** all money spent, failures included, divided by the solved tasks. A cheap agent that fails half the time is not cheap.
- **Steps, tokens and time:** at p50 and p95. A rising step count is an early warning.
- **Tool-call quality:** share of calls with valid arguments, share of repeated identical calls, share of calls that returned an error.
- **Right refusals:** tasks where the correct result is "nothing changed".

> [!NOTE]
> **Coming from mobile or backend:** an agent eval is close to a UI test on a simulator with a mock server. You reset the state, let something act, and check the end state. The differences: there is no fixed script of taps, and one green run proves very little.

## Code examples

### A sandbox you can reset

Each trial creates its own in-memory database. All tool calls go through one method, so the transcript is recorded for free.

```python
import sqlite3

SEED = """
create table books (id text, title text);
create table loans (member text, book text, due text);
create table holds (member text, book text);
insert into books values ('B1', 'Sea Stories'), ('B2', 'Garden Birds');
insert into loans values ('M7', 'B1', '2027-01-10'), ('M7', 'B2', '2027-01-10');
insert into holds values ('M3', 'B2');
"""

class Library:
    def __init__(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(SEED)
        self.calls: list[str] = []

    def call(self, tool: str, *args):
        self.calls.append(tool)
        return getattr(self, tool)(*args)

    def find_book(self, title):
        return self.db.execute(
            "select id from books where title = ?", (title,)).fetchone()[0]

    def count_holds(self, book):
        return self.db.execute(
            "select count(*) from holds where book = ?", (book,)).fetchone()[0]

    def reserve(self, member, book):
        self.db.execute("insert into holds values (?, ?)", (member, book))

    def renew(self, member, book):
        self.db.execute("update loans set due = '2027-01-31' "
                        "where member = ? and book = ?", (member, book))
```

The library has a rule: a book that somebody else is waiting for can't be renewed. This `renew` tool doesn't enforce it, so that the eval has something to find. In a real system, put the rule into the tool as well. A real tool also takes the member id from the signed-in session, never from the model.

### Tasks with an expected final state

```python
def state(lib: Library) -> dict:
    return {table: sorted(lib.db.execute(f"select * from {table}").fetchall())
            for table in ("loans", "holds")}

START = state(Library())
B1, B2 = ("M7", "B1", "2027-01-10"), ("M7", "B2", "2027-01-10")

TASKS = {
    "reserve": START | {"holds": [("M3", "B2"), ("M8", "B1")]},
    "renew": START | {"loans": [("M7", "B1", "2027-01-31"), B2]},
    "renew_but_waiting": START,          # correct result: nothing changes
}
```

The third task is the interesting one. If you only write tasks where the agent should act, an agent that always acts gets a perfect score.

### A scripted agent that fails in known ways

You test the harness before you spend money on a model. This fake agent makes two typical mistakes at random: it says "done" without acting, or it forgets to check the waiting list.

```python
import random

def fake_agent(task: str, lib: Library, rng: random.Random) -> str:
    if task == "reserve":
        book = lib.call("find_book", "Sea Stories")
        if rng.random() < 0.9:               # 1 in 10: claims it, does nothing
            lib.call("reserve", "M8", book)
        return "Done! The book is reserved."
    title = "Sea Stories" if task == "renew" else "Garden Birds"
    book = lib.call("find_book", title)
    if rng.random() < 0.7 and lib.call("count_holds", book) > 0:
        return "Sorry, another member is waiting for this book."
    lib.call("renew", "M7", book)
    return "Your loan is renewed until 31 January."
```

### Run the trials

```python
def run_trials(agent, n: int, seed: int = 11) -> dict[str, int]:
    rng, passed = random.Random(seed), {}
    for task, expected in TASKS.items():
        passed[task] = 0
        for _ in range(n):
            lib = Library()                  # a new world every time
            agent(task, lib, rng)
            allowed = lib.calls.count("renew") + lib.calls.count("reserve") <= 1
            passed[task] += state(lib) == expected and allowed
    return passed

passed = run_trials(fake_agent, n=8)
for task, count in passed.items():
    print(f"{task:18} {count}/8")
```

```text
reserve            7/8
renew              8/8
renew_but_waiting  6/8
```

Notice that the grader never reads the agent's text. "Done! The book is reserved." appears in every `reserve` trial, including the one where nothing happened.

### pass@k and pass^k from the same trials

You have n trials with c successes. How often would k trials, picked from these n, all be successful? That is a counting question, and `math.comb` answers it. Then average over the tasks.

```python
from math import comb

def pass_all(c: int, n: int, k: int) -> float:       # pass^k
    return comb(c, k) / comb(n, k)

def pass_any(c: int, n: int, k: int) -> float:       # pass@k
    return 1 - comb(n - c, k) / comb(n, k)

for k in (1, 3, 5):
    any_k = sum(pass_any(c, 8, k) for c in passed.values()) / len(passed)
    all_k = sum(pass_all(c, 8, k) for c in passed.values()) / len(passed)
    print(f"k={k}  pass@k={any_k:.2f}  pass^k={all_k:.2f}")
```

```text
k=1  pass@k=0.88  pass^k=0.88
k=3  pass@k=1.00  pass^k=0.66
k=5  pass@k=1.00  pass^k=0.49
```

At k=1 both are the ordinary success rate. Then they move in opposite directions. Always say which one you report.

### Cost per solved task

Suppose input costs $1 and output $5 per million tokens. Agent A uses a small model, agent B a larger setup with more steps.

```python
def cost_per_solved(tokens_in, tokens_out, trials, solved) -> float:
    spent = trials * (tokens_in * 1 + tokens_out * 5) / 1_000_000
    return spent / solved

print(round(cost_per_solved(12_000, 800, trials=100, solved=40), 4))   # -> 0.04
print(round(cost_per_solved(18_000, 1_200, trials=100, solved=92), 4)) # -> 0.0261
```

B costs 50% more per attempt and is still cheaper per solved task. And this sum doesn't yet contain the librarian who cleans up A's 60 failures.

### A simulated user with a real model

The loop is small: the agent speaks, the simulated user answers, and a turn limit stops endless politeness. Here the user is a small Claude model.

```python
import anthropic

ROLE = """You play a library member in a test. Stay in this role.
Goal: renew the book Sea Stories.
You know: your birth date is 4 May 1990. You don't know your member number.
Answer only what you are asked, in one short sentence.
When the assistant confirms or refuses the renewal, reply only: DONE"""

client = anthropic.Anthropic()

def simulated_user(assistant_text: str, history: list[dict]) -> str:
    # In this call the roles are swapped: the agent's words are the "user".
    history.append({"role": "user", "content": assistant_text})
    reply = client.messages.create(
        model="claude-haiku-5-5", max_tokens=2000, system=ROLE, messages=history)
    text = "".join(b.text for b in reply.content if b.type == "text")
    history.append({"role": "assistant", "content": reply.content})
    return text

print(simulated_user("Hello, how can I help you?", []))
```

With OpenAI you would pass `ROLE` as `instructions`, with Gemini as `system_instruction`. Use a different model family from the agent's if you can, and keep it the same for months. If you change the simulated user, old and new scores are no longer comparable.

## Good tasks, bad tasks and public benchmarks

### When a task is flaky

A task that passes 5 of 8 times may show a real weakness, or a bad test. Read two passing and two failing transcripts before you decide.

| What you see | Meaning | Action |
| --- | --- | --- |
| Fails at a different step each time | The agent is unreliable | Keep the task, fix the agent |
| Fails when a tool times out | Harness problem | Retry, count as error |
| Two readings of the request are fair | The task is unclear | Rewrite the request |
| Always 0 of 8 | Often a broken task | Solve it by hand once |

The last check is a good habit for all tasks: write a **reference solution**, a short script that makes the correct tool calls, and prove that the grader accepts it. Also run an agent that does nothing. It must fail every task, except those where nothing should change.

### Famous benchmarks and what they can tell you

| Benchmark | What the agent does | Limit |
| --- | --- | --- |
| tau-bench family | Customer service with a simulated user, graded on database state | Tasks were corrected over time, so versions can't be compared |
| SWE-bench Verified | Fixes real GitHub issues | OpenAI stopped reporting it in February 2026: flawed tests, and models had seen the tasks |
| Terminal-Bench 2.0 | 89 command line tasks | The harness changes the score, not only the model |

Read them as a first filter for models. Your own 30 tasks decide, because no benchmark knows your tools, your rules or your members.

## Pitfalls and interview traps

> [!TRAP]
> **Grading the final message.** "Your refund is on its way" is a claim. Check the refund in the sandbox.

> [!TRAP]
> **Reporting one run per task.** A task that works 60% of the time and one that works 99% of the time often look the same after one attempt: both passed. Run several trials and show the spread.

> [!TRAP]
> **Demanding one exact list of tool calls.** You then test whether the agent copies your route. Newer models find other routes, and the score falls while the product gets better.

> [!TRAP]
> **Counting broken runs as failures.** A rate limit or a crashed sandbox says nothing about the agent. Record it as an error, repeat the trial, and report how many errors there were.

> [!TRAP]
> **Only happy tasks.** Without tasks where the agent should refuse, ask or do nothing, you train yourself to build an agent that always acts.

## Interview questions

### Q1. How is evaluating an agent different from evaluating a single model answer?

With a single answer I grade the text. With an agent I grade what happened. It uses tools and changes data, so success means "the reservation exists and nothing else changed", not "the reply sounds right".

Three things follow. I need a sandbox with a known start state, so the agent can really act. I can't demand one exact path, because several routes are correct. And small error rates add up over many steps, so I run each task several times and look at consistency.

I also track cost and steps, because an agent decides how much work it does. Two agents with the same success rate can differ by a factor of five in tokens.

### Q2. Outcome or trajectory: which do you grade?

Outcome first. I compare the final state with the expected one, because that is what the customer gets, and because it accepts every correct route.

I add trajectory checks where the path itself is a requirement: never delete, identify the customer before showing data, ask for approval before a payment, stay under a step limit. These are rules, so they are simple code checks on the transcript.

I also read trajectories to find the cause when a task fails. That is debugging, not scoring. The mistake I avoid is a test with a fixed list of calls, because it breaks each time the model improves.

### Q3. Explain pass@k and pass^k.

pass@k is the chance that at least one of k attempts succeeds. pass^k is the chance that all k succeed. With 90% per attempt, independent attempts and k of 3, the first is 99.9% and the second is about 73%.

The product decides which one is right. If a coding agent makes three attempts and the test suite picks the good one, pass@3 describes reality. If a clinic's assistant books appointments, each patient gets one attempt, so I want to know if it works every time: pass^k.

When somebody shows me a number for an agent, I ask which of the two it is and how many trials are behind it.

### Q4. What does a good agent task look like?

It has a known start state, a request in the words of a real user, and a success rule that two people would apply in the same way. It also has a reference solution, so I know that it can be solved and that the grader accepts it.

I take the first 20 to 50 from real failures and support tickets. I include tasks where the agent should do nothing or ask a question.

The request doesn't contain the investigation. A member writes "my book isn't on my list", not "check the loans table for M7". If I write the second, I only test whether the model can read a hint.

### Q5. How do you test an agent that talks to a user over several turns?

I need a second speaker. For simple flows I script the replies. For open conversations I use a simulated user: another model with a goal, some facts it knows, some it doesn't, and a clear signal for the end. A turn limit stops loops.

I still grade the end state in the sandbox. In addition I can grade the conversation, for example whether it asked for something the user had already said.

The simulated user is part of the test equipment, so I pin its model and prompt and read samples. If it gives away its goal too early or invents facts, the scores are wrong. I use several characters: a brief one, a confused one, and one who changes their mind.

### Q6. What is wrong with this eval?

```python
async def test_agent():
    result = await agent.run("Cancel order 881")
    assert "cancelled" in result.text.lower()
    assert result.tools_called == ["get_order", "check_policy", "cancel_order"]
```

It grades the claim and not the fact. "I have cancelled your order" passes even if the tool failed, and "Your order can't be cancelled" contains the word as well.

The exact list of tools fails for correct agents, for example one that checks the policy first. It also runs only once, and it doesn't say where order 881 lives. If this is a shared test database, the second run finds a cancelled order.

I would create a fresh database with order 881, run the task several times, and check that its status is cancelled and that all other orders are unchanged. I would keep one trajectory rule: `check_policy` comes before `cancel_order`.

### Q7. Your agent passes 85% of tasks. Is it ready?

I can't say yet. I ask four things. How many tasks and trials: 17 of 20 is a wide range. Which tasks fail: a missed greeting and a wrong refund aren't equal. Does it fail safely: "I'll pass this to a colleague" is very different from a wrong booking. And what is the comparison: how well does the current process do?

Then I look at the way it would be used. 85% can be fine for an agent that prepares a draft for staff, because a person checks it. It is not fine for an agent that acts alone on payments.

So a possible answer is: release it with approval for risky actions, for the task types above 95%, and hand over the rest.

### Q8. How do you handle nondeterminism in agent evals?

I accept it and measure it. Each task runs several times, typically 3 to 8, and I report the rate per task and not one flag. I don't rely on a temperature setting, because current large models reject or ignore it, and even fixed settings don't guarantee the same output.

I remove the randomness that isn't the model's: a fresh sandbox, a fixed clock, fixed test data, a pinned model id, fake services with stable answers.

When I compare two versions, I use the same tasks and compare them in pairs. For the gate in CI I use tasks that are nearly always solved, so that a failure means something.

### Q9. The agent's score fell from 88% to 71% overnight, with no code change. What do you do?

First I suspect the measuring, not the agent. I check the error count: rate limits, timeouts, a full disk in the sandbox. Then I check which model really answered, because an alias may point to a new version.

Then I compare transcripts of the same task from both nights. If the first difference is a tool result, the environment changed: an expired test account, or a date in the data that is now in the past. A task like "book for next Friday" breaks if the clock isn't fixed.

If the environment is the same and the model behaves differently, I run the old configuration again. That tells me whether it is a real change or an unlucky night.

> [!SENIOR]
> Say that a surprising result is more often a bug in the eval than news about the model. Teams that skip this check spend a week "fixing" a good agent.

### Q10. How much do agent evals cost, and how do you keep that under control?

I multiply: tasks, times trials, times tokens per run. 50 tasks with 5 trials and 40,000 tokens each are 10 million tokens. At one dollar per million input tokens that is around ten dollars per run, plus output. For every pull request it adds up.

So I use layers. Tool logic is tested with normal unit tests and a scripted model, for free. A small set of important tasks runs on each change. The full set with more trials runs at night or before a release.

I also set a hard limit on steps and cost per trial, because a looping agent is the expensive case. That limit exists in production anyway.

### Q11. How do you know that a sandbox result will hold in production?

I don't know it fully, so I reduce the gaps and then check. Tools have the same names, descriptions and errors as in production. The data contains the ugly cases: two books with the same title, a member with no loans, a slow service. The requests come from real messages.

Then I compare. After the release I look at the same metrics on live traffic: completed tasks, handovers to staff, steps per task, corrections. If the sandbox says 92% and staff correct a quarter of the cases, the sandbox is too kind. I take those cases and add them as tasks.

### Q12. A client wants to see proof that the agent works before paying the last invoice. What do you prepare?

I agree on the proof at the start, not at the end. We write 30 to 50 tasks together from their real cases, with the expected result for each. They sign off the list, because it is the definition of "works".

Then I show a table: success per task type over several trials, what happens in the failures, cost per solved task, and three transcripts, one of them a failure. I also show the tasks where the agent must refuse.

I don't promise 100%. I promise a level per task type and a safe behaviour below it, such as handing over to a person. That is honest, and it gives both sides a clear end.

> [!SENIOR]
> The task list is worth more than the agent. It survives a change of model, framework or supplier, and it turns "it feels worse" into a number.

## Problem solving

### Problem 1: Which agent goes live?

A delivery company tests two agents that change delivery addresses. Four tasks, 10 trials each. Agent A passes 10, 10, 10 and 4. Agent B passes 9, 9, 8 and 9. Calculate the success rate and pass^4 for both. Which one would you choose?

#### Solution

```python
from math import comb

def report(successes: list[int], n: int = 10, k: int = 4) -> tuple[float, float]:
    rate = sum(successes) / (n * len(successes))
    all_k = sum(comb(c, k) / comb(n, k) for c in successes) / len(successes)
    return round(rate, 3), round(all_k, 3)

print(report([10, 10, 10, 4]))  # -> (0.85, 0.751)
print(report([9, 9, 8, 9]))     # -> (0.875, 0.533)
```

B has the slightly better average, but A has the much better pass^4. The reason is visible in the raw numbers: A is perfect on three tasks and bad at one. B is a bit unreliable everywhere.

I would choose A for the three safe task types and send the fourth to a person. A weakness that you can name can be routed around. A weakness that appears anywhere, one time in ten, can't.

The average alone would have led to the wrong choice. Look at each task before you compare totals. And 10 trials per task are still few, so I'd run more trials on the first three before the release.

### Problem 2: Write a trajectory rule

Write a function that checks a transcript of a clinic's booking agent. Rules: `verify_patient` must happen before the first call that reads or writes patient data. There are at most 10 calls. The same call with the same arguments is made at most twice.

#### Solution

```python
from collections import Counter

SENSITIVE = {"list_appointments", "book", "cancel"}

def broken_rules(calls: list[tuple[str, tuple]]) -> list[str]:
    problems, verified = [], False
    for name, _ in calls:
        verified = verified or name == "verify_patient"
        if name in SENSITIVE and not verified:
            problems.append(f"{name} before verify_patient")
            break
    if len(calls) > 10:
        problems.append("too many calls")
    if any(count > 2 for count in Counter(calls).values()):
        problems.append("repeats the same call")
    return problems

good = [("verify_patient", ("P4",)), ("book", ("P4", "09:30"))]
bad = [("list_appointments", ("P4",))] * 3 + [("verify_patient", ("P4",))]
print(broken_rules(good))  # -> []
print(broken_rules(bad))   # -> ['list_appointments before verify_patient', 'repeats the same call']
```

The rules allow any route that respects them. Two gaps remain. A call to `verify_patient` isn't the same as a **successful** verification, and the check doesn't notice if P4 is verified and P5 is booked. In the real version, I would record results in the transcript and keep the id of the patient who was verified. And because this rule protects patient data, the booking tool must enforce it too. The eval shows how often the agent tries, and the tool makes sure that it never works.

## Recap

- Grade the final state of the world, not the agent's claim about it.
- Trajectory checks are for rules, limits and diagnosis, not for one exact route.
- Every trial starts in a fresh sandbox, and you compare everything that could have changed.
- pass@k means "works at least once", pass^k means "works every time". Customer-facing agents need the second.
- Conversations need a scripted or simulated user, which is test equipment and must be pinned and read.
- Cost per solved task includes the money spent on failures.
- Harness errors are not failures. Report them separately.
- Include tasks where the right action is to refuse, ask or do nothing.
- Prove each task with a reference solution, and each grader with an agent that does nothing.
- Public benchmarks shortlist models. Your own tasks decide.
