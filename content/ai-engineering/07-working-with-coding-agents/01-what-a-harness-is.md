---
title: What a Harness Is
summary: "Why the same coding agent shines in one repository and fails in the next, and how rules, tools, checks and limits around the model make the difference."
level: core
tags: [ai, coding-agents, harness, reliability, developer-tools]
checked: 2026-12-27
---

## Overview

Two teams, one company. Same coding agent, same model, same kind of ticket: "show the delivery fee before checkout". In the customer app, the agent opens a clean pull request after twenty minutes. In the old driver app it also says "done" after twenty minutes. The project doesn't build, the fee is a `Double`, and a generated file was edited by hand.

The team lead writes in the chat: "The model is bad at our code."

An interviewer would now ask you one question: **"What is different, if the model is the same?"**

The answer is everything around the model. The first repository tells the agent the rules, gives it one command that builds and tests, and sends errors back to it. The second one gives it a folder and hope. That surrounding part is called the **harness**.

```text
agent = model + harness
```

The word separates two groups: people who wait for a better model, and people who improve the part that they own.

## How it works under the hood

### Six parts, six questions

A model only turns text into text. Everything else is harness. Each part answers one question:

| Part | The question it answers | In a mobile repository |
| --- | --- | --- |
| Reading | What does the agent know? | Rules file, ticket, API schema |
| Tools | What can it do? | Edit, search, build, use a simulator |
| Checks | How does it learn that it's wrong? | Compiler, tests, linter |
| Limits | What must it never do? | No signing keys, no push to main |
| Memory | What survives this session? | Plan file, notes, commits |
| Loop | What happens after an error? | Error goes back, three tries, then a person |

You get part of this ready made. The company behind your coding agent built the loop, the file tools and the basic safety. You build the **outer** part: rules, commands, checks and limits for your repository. In an interview, say which part you mean, because you can only improve the second one.

### Guides before, sensors after

Birgitta Böckeler of Thoughtworks described a split that is easy to remember:

- **Guides** work **before** the agent acts. They raise the chance of a good first try: rules, an example screen, a schema, a description of the task.
- **Sensors** work **after** it acted. They tell it what is wrong: compiler, tests, linter, a reviewing model.

```mermaid
flowchart TD
  A["Guides: rules, examples, schema"] --> B["Model proposes a change"]
  B --> C["Tools run it, inside limits"]
  C --> D{"Sensors: build, tests, linter"}
  D -->|error goes back| B
  D -->|pass| E["A person reviews"]
  E -->|same mistake twice| A
```

You need both. With guides only, nobody notices when a rule was ignored. With sensors only, the agent makes the same mistake every day and pays for the repair every day.

Now look at the lowest arrow. It goes from the person back to the guides. This is the arrow that most teams don't have.

### The habit: second time, change the harness

The agent formats a date by hand. You write "please use our date formatter". It does. On Thursday, in a new session, it formats a date by hand again.

The correction in the chat helped once. The next session doesn't know about it, and neither does your colleague's. So use a simple rule:

1. **First time:** correct it and go on. Once is an accident.
2. **Second time:** ask what was missing. A fact? A command? A check? A limit?
3. **Fix that**, in the repository, so that every later session has it.
4. Prefer the strongest form that fits: a check that fails is stronger than a sentence that asks.

You know this from normal work. After the second identical bug you don't write a longer reminder in the team chat. You write a test or a lint rule.

### Where the word came from

"Harness" is older than this trend: a test harness runs tests, and in the section on evals the harness is the program that runs an evaluation. For coding agents the word spread quickly in early 2026, and the sources don't mean the same thing:

| Source | What they mean |
| --- | --- |
| Mitchell Hashimoto, 5 February | A habit: each time an agent makes a mistake, build something so that it doesn't come back |
| OpenAI, 11 February | "Harness engineering" is only in the title; the text is about repository, docs, custom linters and feedback loops |
| LangChain, 10 March | All code, configuration and logic that isn't the model |
| Böckeler, 2 April | For people who **use** a coding agent: the outer guides and sensors |
| Anthropic, 8 April | Narrow: the loop that calls the model and passes on its tool calls |

None of them is wrong. LangChain writes for people who build agents. Anthropic describes loop, sandbox and session log as separate parts, so the word must be small. Böckeler writes for teams that didn't build the agent.

A working definition that you can say aloud:

> A harness is everything around the model that decides what it sees, what it may do, and how it finds out that it was wrong.

Then add one sentence: "In my team that means the repository side: rules, commands, checks and permissions."

### Model or harness: what matters more?

Many articles say that the harness matters more. Be careful: two studies from 2026 point in different directions.

- **University of Alberta, November:** in public results on Terminal-Bench 2.0, a set of command line tasks, the model explained most of the differences between runs. But teams choose model and program together, so this isn't proof of cause.
- **Zhang and others, May:** three models in three harnesses, 100 coding tasks. Changing the harness moved the score by 8.5 to 13 points, changing the model by 5 or less. But the three models were of similar strength.

Both used prepared tasks with ready tests, not **your** repository with your rules. So the fair sentence is: "The model sets what is possible. The harness decides how much of it I get in my code base, and it's the part I can change this week."

### What stays and what better models remove

Anthropic's engineers put it well in March 2026: each part of a harness contains an assumption about what the model can't do alone. Such assumptions get old. When a stronger model arrived, they removed the step that cut a long job into small pieces, and kept the planner and a check at the end.

| Usually stays | Often becomes unnecessary |
| --- | --- |
| Facts that aren't in the code | Descriptions of what the code shows |
| Permissions and limits | "Think step by step", "don't be lazy" |
| Checks against reality | Recipes for each small step |
| The definition of "done" | Reminders written for an older model |

The left side is about **your world**. No model can guess that a legal text needs approval. The right side is about **a model's weakness**, so it has an expiry date.

> [!NOTE]
> **Coming from mobile or backend:** the model is a new senior developer who is fast, well read and starts with no memory every morning. The harness is your onboarding page, build script, CI and access rights. You wouldn't fix a bad first week with a longer pep talk.

## Code examples

### The same model, three setups

This small program shows the whole idea. The "model" is a fake with fixed behaviour. It only knows what is in its context, like a real one. The task: add up prices that arrive as text.

```python
FLOAT_VERSION = """
def total(prices):
    return sum(float(p) for p in prices)
"""
DECIMAL_VERSION = """
from decimal import Decimal
def total(prices):
    return sum((Decimal(p) for p in prices), Decimal("0"))
"""

def fake_model(context: list[str]) -> str:
    knows_the_rule = "Decimal" in "\n".join(context)
    return DECIMAL_VERSION if knows_the_rule else FLOAT_VERSION
```

The first version is what many developers would write too. It isn't stupid. It lacks a fact about your project.

Next, a sensor. It runs the code and returns nothing, or a message written **for the agent**: what happened, what was expected, what to do.

```python
def money_check(code: str) -> str | None:
    scope: dict = {}
    exec(code, scope)          # a real harness does this in a sandbox
    got = str(scope["total"](["0.10", "0.20"]))
    if got == "0.30":
        return None
    return (f"total(['0.10', '0.20']) returned {got}, expected 0.30. "
            "Money is Decimal here. Fix total(), don't change the check.")
```

The loop connects both. Without a sensor, it must believe the model.

```python
def run(task: str, guides=(), sensor=None, max_tries: int = 3) -> str:
    context = [*guides, task]
    for attempt in range(1, max_tries + 1):
        code = fake_model(context)
        problem = sensor(code) if sensor else None
        if problem is None:
            return code
        print(f"  try {attempt}:", problem.split(") ")[1].split(",")[0])
        context += [code, problem]
    raise RuntimeError("Give it to a person, with all the errors")

TASK = "Write total(prices). Prices are strings such as '4.50'."
RULE = "Money is always Decimal, never float."
SETUPS = {"nothing": {}, "sensor": {"sensor": money_check},
          "guide and sensor": {"guides": [RULE], "sensor": money_check}}

for name, setup in SETUPS.items():
    print(name)
    code = run(TASK, **setup)
    print("  accepted:", "correct" if money_check(code) is None else "WRONG")

# -> nothing
# ->   accepted: WRONG
# -> sensor
# ->   try 1: returned 0.30000000000000004
# ->   accepted: correct
# -> guide and sensor
# ->   accepted: correct
```

Three results, one model:

- **Nothing:** the wrong code is accepted, and it looks fine. You find out when a customer compares two totals.
- **Sensor:** the first try fails, the message goes back, the second try passes. No person was needed.
- **Guide and sensor:** right at once. The sensor still runs, because next time the guide may be ignored.

Read the error message again. It contains the reason and the repair. "Assertion failed" would cost more tries. The next pages of this section go deeper into what the agent reads and into checks that correct it.

## Pitfalls and interview traps

> [!TRAP]
> **Using the word without defining it.** The interviewer may think of an evaluation harness, an agent framework or a rules file. Give your one sentence first.

> [!TRAP]
> **"Our harness is our AGENTS.md."** That is one guide. Without a check behind it, you have a list of wishes. Ask yourself: if the agent ignores this file, what notices?

> [!TRAP]
> **Only adding.** After six months there are 40 rules, eight scripts and three reviewing models, and nobody knows which ones help. Each part costs tokens, time or attention. Remove parts as an experiment, especially after a model change.

> [!WARNING]
> A harness doesn't take over responsibility. The Thoughtworks article is honest about this: checks are good at style and structure, and weak at the question "does it do what the user needs?". If nobody wrote that down, no sensor can find it.

> [!SENIOR]
> Talk about the harness as a product with an owner. "Two people maintain it, changes go through review, and we look at the repeated mistakes every second Friday" sounds like someone who leads. A list of clever tricks doesn't.

## Interview questions

### Q1. What is a harness, and how is it different from the agent?

A harness is everything around the model that decides what it sees, what it may do, and how it finds out that it was wrong. The agent is both together: model plus harness.

In a coding agent, one part comes from the vendor: the loop, the file tools, the basic permissions. The other part comes from my team: the rules in the repository, one command for build and tests, linters with useful messages, and limits such as "no access to signing keys".

I'd add that the word isn't standardised. Some people mean only the loop, others mean everything except the model. For daily work I use the repository side, because that's the part I can improve.

### Q2. A coding agent works well in one repository and badly in another, with the same model. Why?

Because the model sees two different worlds. In the good one, it finds a clear structure, a short rules file, one command that tests a change in a minute, and errors that explain themselves. In the bad one, the rules live in people's heads, the build takes 25 minutes, half the tests fail anyway, and three old patterns exist for the same thing. The agent copies the wrong one, because it's the most common.

So I'd compare the repositories, not the prompts. Can it build alone? How long until it gets an answer? Is there a "main way" to do things? What does it have to guess?

These are the same things that make a new developer slow. That's a good argument for fixing them: people profit too.

### Q3. What is the difference between a guide and a sensor? Which one do you build first?

A guide works before the agent acts: a rule, an example, a schema. A sensor works after it: compiler, test, linter, a review. A guide makes a good first try more likely. A sensor finds out if the try was really good.

I'd build one good sensor first, usually a single command that builds and runs the fast tests. Without it, I can't even see if a guide helps. It's also useful for people from day one.

Then I add guides for mistakes that the sensor finds again and again. If an agent fails the same lint rule in each session and repairs it each time, one sentence up front saves that loop. If a rule matters, it has both.

### Q4. A coding agent makes the same mistake for the second time. What do you do?

I stop correcting it in the chat, because that fix disappears with the session. I ask what was missing in the setup.

If it was a fact, like "we use our own date formatter", I add one line to the instruction file. If a machine can recognise the mistake, I write a lint rule or a test, and its message says how to repair it. If the agent did something it should never be able to do, I take the permission away. And if the code itself is confusing, for example two networking layers, the honest fix is to clean up the code.

I choose the strongest form that is still cheap. A sentence can be ignored. A failing check can't. And I'd test the change with the same task before I call it solved.

### Q5. What matters more, the model or the harness?

The model sets the ceiling, and the harness decides how close I get to it in my own code. I wouldn't say that one of them wins in general.

Studies from 2026 disagree. One, on public results, gives most of the difference to the model. In another the harness mattered more, but its models were about equally strong. And benchmark tasks arrive with ready tests. My old app doesn't.

So I look at it as a decision about effort. Changing the model is a setting: I can try it this afternoon on ten of our own tasks. Improving tests, rules and build time takes weeks, but it stays useful with each later model, and for people. If a small, cheap model with good checks passes my tasks, I don't need the expensive one.

### Q6. Everybody defines "harness engineering" differently. Which definition do you use?

I use a practical one: designing what surrounds the model so that a mistake is prevented, noticed or limited, without me watching.

I know the range. Some use it for everything except the model. Some mean only the loop that calls the model and runs its tools. And for some it's mainly a habit: when the agent makes a mistake, you build something that prevents it next time. The term became popular in early 2026, so it's still moving.

In a discussion I say which one I mean, and then talk about concrete parts: instructions, tools, checks, permissions, memory. If the other person has a different definition, we lose nothing, because the parts are the same.

### Q7. What is wrong with this setup?

```text
Our coding agent setup
- RULES.md, 700 lines, "be careful" and "write clean code" on page one
- The agent has the same access as our lead developer, including releases
- The build needs a password, so the agent can't run it
- When something goes wrong, we add a sentence to RULES.md
- Nobody has removed a sentence since spring
```

There are plenty of guides and no sensor. The agent can't build, so it can't learn that its code is wrong. A person finds each mistake in review.

The limits are upside down. It can publish a release, but it can't compile. I'd turn that around: a build that works without secrets, and no release rights at all.

The rules file grows, and important lines disappear between empty ones. "Write clean code" changes nothing.

My order: first a build and test command without a password. Second, remove the release access. Third, cut the file to the lines that prevent a mistake we really saw. Then each new problem gets the question "sentence, check or permission?".

### Q8. How is a harness different from prompt engineering and context engineering?

They are circles inside each other. **Prompt engineering** is how I word one request. **Context engineering** is what the model has in its window at each step: rules, files, results, history. **The harness** contains both, and adds what isn't text: tools that really run, tests that really fail, permissions, a sandbox, limits on time and money.

An example. "Please use Decimal for money" is a prompt. Loading the rules of the payment module only when the agent works there is context engineering. A test that fails for `0.1 + 0.2` and sends the reason back is harness.

The practical difference is who checks. In the first two, the model must follow what I wrote. In the third, something outside the model says no.

### Q9. A stronger model arrives. What do you change in your harness?

First I change nothing and measure. I run our set of real tasks with the old and the new model, in the same harness.

Then I remove things, one at a time. The best candidates exist because the old model was weak: step-by-step recipes, reminders to test, splitting work into tiny parts. OpenAI said in September 2026 that detailed instructions for older models can hold back a newer one, for example by causing unnecessary tests. If the results stay the same without a part, it's gone.

I don't remove facts about our project, permissions or the final checks. A better model still can't know that a text needs legal approval. It also makes mistakes that are harder to see, so the checks at the end stay.

### Q10. Tell me about a harness you built. What does a strong answer contain?

Four things, in two minutes: the repeated problem, the change, the evidence, and something you removed or got wrong.

For example: "The agent kept editing generated API files. A line in the rules file helped in most sessions, but not in all. So we added a check that fails when those files change without a schema change, and the message names the command to run. After that, no such change reached review in six weeks. Later we deleted the line, because the check was enough."

What makes it believable is the detail: which file, which message, how you counted. Offer to show it. A small public repository with a rules file, one check and a short log of "mistake, fix, result" says more than a list of tools. If you've only tried it alone, say so.

### Q11. You join a team with an old app: few tests, a 20 minute build. Where do you start with coding agents?

Not with a rules file. I'd start with feedback, because an agent that waits 20 minutes for an answer, or gets none, only guesses.

First, one command that builds and tests a small part: one module or one package, in a minute or two. Second, I choose tasks where a mistake is easy to see: writing tests for existing behaviour, small bugs with clear steps, removing dead code. Third, I note each repeated mistake for two weeks, and only then write the rules file. It will be short, and each line will have a reason.

I'd also tell the manager the truth: the code that needs help most is the hardest place for an agent. The first month mostly improves the ground, and people profit from the same work.

### Q12. When is a harness not worth its cost?

When the mistake is cheap, rare, or already caught by something else. For a prototype that lives for a week, the compiler and my own eyes are enough.

There are numbers for one case. In October 2026, Naresh Jain, who runs a company for contract testing, let two models build the same service ten times, with and without extra guides and checks. The cheap model went from 3 good runs to 10. The strong model had 10 of 10 both times, and with the harness its run cost more than six times as much.

It's one service and a small sample, but I take the question from it: does this part change the result with the model I use now? If I can't show that, I move the check to the end, or remove it.

## Problem solving

### Problem 1: Six mistakes on a board

After two weeks, your team has a list of mistakes that the coding agent repeated. Decide for each one: sentence in the rules file, automatic check, permission, better tool, code clean-up, or nothing.

1. New screens copy the old UIKit pattern, although SwiftUI is the rule.
2. It reads 4,000 lines of build log and then loses the task.
3. It changed the version number in the release branch.
4. Texts are written in the code instead of the translation file.
5. Once, it used a strange variable name.
6. It says "tested" but never ran anything.

#### Solution

| Mistake | Fix | Why |
| --- | --- | --- |
| 1. Old pattern | Sentence with an example screen, later clean-up | It copies what is common in the code |
| 2. Long log | Better tool | A script that prints only errors |
| 3. Release branch | Permission | It should not be possible at all |
| 4. Texts in code | Automatic check | A linter can find it |
| 5. Strange name | Nothing | Once is an accident |
| 6. "Tested" | Check that always runs | Don't ask, run the tests yourself |

Two things to say aloud. Only one of six needs a sentence, although that's the first reflex of most teams. And number 1 has a deeper cause: as long as 80 old screens exist and 5 new ones, the code itself is a strong instruction in the wrong direction. Point to one good example by its path.

### Problem 2: The price of a good run

In the experiment from Q12, one run with the cheap model cost about $0.086 without the harness, and 3 of 10 were good. With the harness it cost about $0.273, and 10 of 10 were good. The strong model without it cost about $0.406, with 10 of 10. A colleague says: "The cheap model without a harness wins. We just run it again until it works." Is he right?

#### Solution

Calculate the price of a **good** run: cost of one run divided by the share of good runs.

```python
options = {
    "cheap model alone": (0.086, 3 / 10),
    "cheap model + harness": (0.273, 10 / 10),
    "strong model alone": (0.406, 10 / 10),
}
for name, (cost, good) in options.items():
    print(f"{name:22} ${cost / good:.3f} per good run")

# -> cheap model alone      $0.287 per good run
# -> cheap model + harness  $0.273 per good run
# -> strong model alone     $0.406 per good run
```

The first two are nearly equal, so the money doesn't decide. The colleague missed something else: **how does he know which run is the good one?** In the experiment, a separate set of 178 acceptance tests decided that. "Run it until it works" already needs a sensor. Without one, he accepts the first run, and it's wrong seven times out of ten.

Then name the limits. Ten runs are few, it was one new service with a very detailed description, and the work of building the harness isn't in the price. A team that uses it for one task will never earn that back. A team that uses it each day will.

## Recap

- Agent = model + harness. The harness decides what the model sees, what it may do, and how it learns that it was wrong.
- Same model, different repositories, different results: compare rules, build time, tests and old patterns before you blame the model.
- Guides work before the action, sensors after it. A rule that matters has both.
- Same mistake twice: change the repository, not the message in the chat.
- Choose the strongest cheap form: permission, then check, then sentence.
- The word has several meanings. Say your definition first.
- Studies disagree about model against harness. The harness is the part you can improve this week.
- Facts, limits and final checks stay. Recipes and reminders for a weak model expire.
- In an interview, show one repeated mistake, the change, the evidence, and one thing you removed.
