---
title: Testing and Running Voice Agents
summary: "Which faults each kind of voice test can find, a score per call that counts everybody, what a release to 5% can and can't prove, listening with a method, the fault at midday, and the price of a solved call with the people's time in it."
level: senior
tags: [ai, voice, testing, evals, operations, cost]
checked: 2026-12-31
---

## Overview

A city runs a voice agent for bulky waste: old sofas, broken fridges. The caller gives an address and gets a pick-up date. The tile on the dashboard says **92% of calls solved**. The people in the city's office say that their phone rings more than before.

The tile comes from one short query, and somebody finally counts the rows:

```sql
SELECT avg(solved) FROM calls;                          -- 0.92
SELECT count(*), count(solved) FROM calls;              -- 1000, 600
```

The agent writes `solved` at the end of the conversation, 1 or 0. In 400 calls there was no end: the caller had hung up. For them the column is empty, and `avg` skips empty values. The real share is 552 of 1,000, so 55%. Many of the others phoned the office.

No test was red and no error was logged. That is typical for voice: the software is healthy, and the *call* has failed. The case Design a Voice Booking Agent names three levels of tests. This page is about working with them, before launch and on every day after it:

- Which fault does which test find?
- What is a good call, and how many calls prove a change?
- What do you do when it breaks at noon?

Interviewers want to know who notices the bad call number 4,000.

## How it works under the hood

### Each layer is blind in its own way

| Layer | Finds | Can't see |
| --- | --- | --- |
| Text tests | Wrong logic, tools, rules | Everything about sound |
| Recorded audio | Misheard words, wrong turn ends | What happens next in the talk |
| Simulated callers with sound | Long dialogues, interruptions, delay | Real impatience, real dialects |
| Test calls by phone | Line, transfer, keypad | Rare cases |
| Real calls | What people really want | Faults before they hurt |

**Recorded audio** is a fixed set of real sentences: noisy, quiet, fast, with pauses, in several accents. It tests the recogniser and the turn detection. But a recording can't react. If the agent asks a different question than in the original call, the recorded answer makes no sense. So use it for single turns.

**Simulated callers** are a second model with a goal and a synthetic voice. They can react. But a synthetic voice speaks too clearly, and a model is too patient. Give them bad habits on purpose: they change their mind, answer the wrong question, stay silent, talk to somebody else in the room.

How far can text and sound be apart? In the benchmark tau-voice (ICML 2026, 278 tasks), a strong text agent solved 85% of the tasks. The voice agents solved 31 to 51% in clean conditions, and 26 to 38% with noise and accents. These were different systems, so it doesn't measure sound alone. But it shows that a text score is no forecast for the phone.

### Let the change choose the test

A new prompt and a new voice break different things:

| You changed | Must run |
| --- | --- |
| Prompt, model, tools | Text tests, then 50 simulated calls |
| Speech recogniser | Recorded audio, names and numbers apart |
| Voice, speaking speed | Simulated calls with sound, two people listening |
| Turn or interruption settings | Recorded pauses and noises |
| Phone provider, number, transfer | Real test calls, also from abroad |

The third row surprises teams. A new voice changes no word. But if it speaks more slowly, each read-back gets longer and more people talk into it. No text test can see that.

To collect recordings, ask 30 volunteers, with written consent. Give them a **situation** and not a sentence: "Your fridge is broken, you live at 14 Mill Lane, you are only at home on Fridays." People who read a sentence aloud don't say "um".

### Score a call, not a word

The word error rate judges the recogniser. The product needs one **outcome** for every call:

| Outcome | Meaning |
| --- | --- |
| Solved | The right change is in the system, or the question was answered |
| Handed over well | A person took over quickly and knew the story |
| Handed over badly | Long queue, or the caller had to start again |
| Gave up | The caller hung up before a result |
| Wrong | Something is in the system, and it's not what the caller wanted |

Three rules make this honest:

1. **Every call gets an outcome.** The job that writes it runs after the call, on the server, also for a call that dropped after four seconds. "Unknown" is a value and is shown.
2. **"Wrong" stands alone.** A caller who gave up knows it. A caller with a wrong date stands next to a fridge on the street.
3. **Look again a week later.** Did the same number call again about the same thing? Did staff correct the entry? Many calls that looked solved lose the title here.

The agent never judges itself, or the tile only shows its confidence. For plain questions, people check a sample of the answers.

### How many calls prove a change?

Offline, both versions get the same cases, and you compare case by case. The Metrics and Statistics for Evals topic shows how. On live calls that's impossible: each caller speaks with one version only. So you need more calls than most people expect.

A rule of thumb for the smaller group, for an 80% chance to see a real difference, with the usual 5% risk of a false alarm:

> calls = 8 x rate x (1 - rate) / difference squared, times (1 + small group / large group)

With 55% solved and a hoped-for change of 5 points, that is over 800 calls in the small group. A line with 400 calls a day that sends 5% to the new version collects 20 a day. That takes six weeks. The code below prints the table.

So be clear what a **5% release** is for. It is a smoke detector. It finds a disaster within days: calls that end after ten seconds, twice as many handovers. For "is it a little better?" go to 50%, and get the answer in about a week, plus the days in which people may call again.

### A careful release

The Releasing and Changing Models topic has the general steps. On the phone, three things are special:

- **One version for the whole call**, and for the same caller next time. Choose by a hash of the phone number, or by the call id if the number is hidden.
- **Start when people are at the desk** and can take over, on a normal weekday morning.
- **Going back means new calls only.** Running calls finish on their version, unless it does harm.

### A dashboard that starts with the caller

Four rows, in this order:

1. **Do people get through?** Calls offered, answered, seconds until hello, failed transfers. "Offered" must come from the phone provider. Your own server doesn't know about calls that never reached it.
2. **Is the talk working?** Wait at p50 and p95, share of turns with a cut-in, "sorry, could you repeat that?" per call, hang-ups in the first 20 seconds.
3. **Does it help?** The five outcomes as shares of *all* calls, repeat calls within a week, waiting time after a handover.
4. **What does it cost?** Per call, and per solved call.

The second row is your early warning, because callers react within minutes. **Count "could you repeat that?"** It rises when the recogniser, the line or the noise filter gets worse, whichever of the three it is.

Compare each number with the same hour of the same weekday.

In quiet hours there may be no caller to notice a fault. So let a robot call the real number every ten minutes, ask one known question and check the answer. Mark its calls, or they count as solved.

### Listen with a method

Thirty calls a week are enough, if you choose them well:

- **15 at random.** Only from these may you calculate shares, and only over several weeks: 15 calls prove little.
- **15 by a signal**: gave up, three times "could you repeat", a long silence, a correction by staff. They show faults faster, but not how common these are.

For each call, write one line: the **first** moment where it went wrong, what should have happened, and one label. Everything after the first moment is often only a consequence. Two people take the same five calls and compare labels.

**Listen, don't only read.** The transcript says "the thirtieth", and the log looks perfect. The recording says "the thirteenth". A transcript can't show its own mistakes, or a pause of four seconds.

Listening needs a legal ground, clear notice to the caller, few people with access and a date for deletion. If you may not record, use volunteers and test calls, and count signals.

### It breaks at noon

The agent answers, but calls go badly. The first question is what to do with the *next* caller, and only then why.

```mermaid
flowchart TD
  A["Alarm: many early hang-ups"] --> B{"Can people take calls?"}
  B -->|yes| C["Send new calls to them"]
  B -->|no| D["Only take a message"]
  C --> E{"Which number moved first?"}
  D --> E
  E --> F["Switch that part"]
  F --> G["Five test calls, then 5% back"]
```

| What moved | Look at |
| --- | --- |
| Offered calls fall, no errors | Number, phone provider |
| Wait rises, words are fine | Model, tool, region |
| "Repeat that?" rises, wait normal | Recogniser, audio format, line |
| Silence after hello | Speech output, one-way audio |
| Handover fails | Desk number, queue, opening hours |

Then ask: **all calls or only some?** If only callers from one phone network are misheard, their audio probably arrives damaged, and a second recogniser probably won't help.

Each part needs a **switch that was tried before**: a second supplier, the previous version, the message-only mode. Speech and model suppliers also change things without a release on your side, so "we didn't deploy" doesn't end the search.

### Who is served worse?

An average can rise while some callers lose. In a study from 2020 (Koenecke and others), the speech recognisers of five large companies got 19% of the words wrong for white speakers in the USA and 35% for Black speakers. The systems have changed since. The lesson hasn't: ask who is behind the average.

It isn't only accents. Think of older people, people who stutter, second-language speakers and cheap phones. Sometimes a setting helps, and it has a price. Researchers at Apple reported in 2023 that a recogniser tuned to wait longer cut off people who stutter 79% less often. The typical wait grew by more than a second, so give it to the callers who need it and not to everybody.

You usually don't know which group a caller belongs to, and you shouldn't guess it from the voice. In the EU, data that reveals ethnic origin has special protection, so ask a lawyer before anyone labels accents. What you can do:

- Compare by facts you have: chosen language, mobile or landline, hour, new or returning caller.
- Compare by **trouble**: the 10% of calls with the most repeats. Who solved those?
- Test with paid volunteers from the groups you worry about, with their consent.
- Make the way out easy for everybody: a person, the keypad, a text message.

> [!NOTE]
> **Coming from mobile or backend:** you know crash-free users, staged rollouts and real-device tests. A failed call is a crash without a stack trace. The simulator is the text test, and the drawer full of old phones is the recorded audio.

## Code examples

### An outcome for everybody

The same 1,000 calls, first with the query of the tile, then with every call and the corrections by staff:

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE calls (solved INT, handed_to TEXT, corrected INT)")
rows = [(1, None, 0)] * 512 + [(1, None, 1)] * 40        # staff fixed 40 of them
rows += [(0, "desk", 0)] * 48 + [(None, None, 0)] * 400  # hung up before the end
db.executemany("INSERT INTO calls VALUES (?, ?, ?)", rows)

print(db.execute("SELECT avg(solved) FROM calls").fetchone())
for row in db.execute("""
    SELECT CASE WHEN corrected = 1 THEN 'wrong'
                WHEN solved = 1 THEN 'solved'
                WHEN handed_to IS NOT NULL THEN 'handed over'
                ELSE 'gave up' END AS outcome,
           round(100.0 * count(*) / sum(count(*)) OVER (), 1) AS percent
    FROM calls GROUP BY outcome ORDER BY percent DESC"""):
    print(*row)
```

```text
(0.92,)
solved 51.2
gave up 40.0
handed over 4.8
wrong 4.0
```

92% became 51%, and the agent hasn't changed. The order of the `CASE` matters: "wrong" comes first, because the agent believes that those 40 calls were solved.

### How long must the release run?

```python
from math import ceil

def days(rate: float, change: float, share: float, calls_a_day: int) -> int:
    small = 8 * rate * (1 - rate) / change**2 * (1 + share / (1 - share))
    return ceil(small / (calls_a_day * share))

for change in (0.20, 0.10, 0.05, 0.03):
    print(f"{change:.0%} points:",
          f"{days(0.55, change, 0.05, 400):4} days at 5%",
          f"{days(0.55, change, 0.50, 400):4} days at 50%")
```

```text
20% points:    3 days at 5%    1 days at 50%
10% points:   11 days at 5%    2 days at 50%
5% points:   42 days at 5%    8 days at 50%
3% points:  116 days at 5%   22 days at 50%
```

A drop of 20 points shows within three days, even at 5%. A gain of 3 points would need almost four months there.

### What does a solved call cost?

Suppose a person costs $30 an hour. A handover takes 4 minutes, a wrong entry 20 minutes to repair, and 60% of those who give up call the desk for 6 minutes.

```python
def cost(solved: int, handed: int, wrong: int, gave_up: int, agent=0.18):
    calls = solved + handed + wrong + gave_up
    minutes = handed * 4 + wrong * 20 + gave_up * 0.6 * 6
    machine, people = calls * agent, minutes * 30 / 60
    return (f"machine ${machine:.0f}, people ${people:.0f}, "
            f"per solved call ${(machine + people) / solved:.2f}")

print("A:", cost(solved=600, handed=300, wrong=20, gave_up=80))
print("B:", cost(solved=700, handed=150, wrong=90, gave_up=60))
```

```text
A: machine $180, people $944, per solved call $1.87
B: machine $180, people $1308, per solved call $2.13
```

B solves more calls, hands over half as many and is more expensive. The 90 wrong entries eat the gain. Notice how small the machine's part is: a better model for twice the price would pay for itself if it avoided 20 wrong entries.

## Pitfalls and interview traps

> [!TRAP]
> **A success rate without its denominator.** Calls that dropped, calls that never arrived and calls without a result are missing. Ask for each percentage: "of how many, and who isn't in it?"

> [!TRAP]
> **Reading transcripts to find hearing mistakes.** The transcript is the output of the part you are checking. Compare with the sound.

> [!TRAP]
> **Alerting only on errors and servers.** The agent can be fast, free of errors and useless. The first signals are people who hang up and people who are asked to repeat.

> [!SENIOR]
> Offer the switch before the dashboard: "Any person at the desk can send all calls back to people with one action, and we try it every month." A client forgives a bad hour, but not one in which nobody could turn the agent off.

## Interview questions

### Q1. How do you test a voice agent before the first real caller?

In layers, because each one is blind to something. Hundreds of text tests check the logic, the tools and the rules that must never break. They run on each change of prompt, model or tools.

Then a set of recorded sentences from volunteers, with noise, pauses and accents, checks the recogniser and the turn detection. I count names, dates and numbers separately from other words.

Then simulated callers with a voice hold whole conversations. They change their mind, stay silent or interrupt, and I check the result in the database.

At the end, colleagues call the real number from the street and from a car. That finds problems with the line, the transfer and the keypad.

I launch small, at a time when people can take over.

### Q2. All text tests pass, but real calls go badly. Where do you look?

At what the text tests can't contain. They start with a perfect sentence, and the phone doesn't deliver one.

I take 20 bad calls, listen, and note the first moment that went wrong. Usually it's a misheard number or name, a caller who was cut off, a wait that made people say "hello?", or an answer that is too long for the ear.

For each I compare the sound with the transcript. If the transcript is wrong, the model had no chance, and changing the prompt won't help.

Then I turn the found cases into tests in the right layer: recordings for hearing, pauses for turn ends. The text tests stay, but I stop calling their score "the quality of the agent".

### Q3. When does a call count as solved?

When the right thing is in the system, or the question got a right answer, and the caller doesn't need to call again for it.

I don't let the agent decide that. The outcome comes from facts: the row in the database, a later correction by staff, a second call from the same number within a week.

Every call gets exactly one outcome: solved, handed over well, handed over badly, gave up, or wrong. "Wrong" stays separate, because it costs the most and the caller doesn't know about it yet.

And the denominator is all calls that were offered, including those that ended after five seconds. A share that leaves them out can say 90% while the phone at the desk doesn't stop ringing.

A clean handover is no failure. If it counts as one, somebody will make it harder to reach a person.

### Q4. What is wrong with this release plan for a phone agent?

```text
Fri 17:00  new prompt and new voice, 5% of calls, chosen at random per call
Mon 09:00  compare avg(solved) of both groups
           higher -> 100%
Rollback:  restart the voice servers with the old version
```

Friday evening is a bad start: nobody is there to take over or to notice.

Prompt and voice change together, so nobody will know which one had an effect.

Random per call means that a caller can get the old agent today and the new one tomorrow. I'd choose by a hash of the number.

One weekend at 5% is a handful of calls. "Higher" will mostly be luck. And weekend callers aren't weekday callers.

`avg(solved)` ignores calls without a result, so a version that makes people hang up can look better.

And the rollback cuts off everyone who is talking. New calls should go to the old version while running ones finish.

### Q5. How many calls do you need to show that a new version is better?

It depends on the size of the difference. For live calls I use a rule of thumb: about 8 times rate times one minus rate, divided by the difference squared, in the smaller group, and double that if both groups are equal in size.

With 55% solved calls and a change of 5 points, that is about 1,600 calls in each half. A line with 400 calls a day needs around eight days at fifty-fifty.

At 5% of traffic it takes about six weeks, so I don't use a small release for this question. I use it to find big harm quickly.

Before I go live, I compare the versions on the same recorded cases. This paired comparison needs far fewer.

And I decide the number of calls before I start. If I look each day and stop when it looks good, I'll find an improvement that isn't there.

### Q6. How do you listen to calls so that it leads to improvements?

With a sample, a form and a rhythm. Each week 15 random calls and 15 chosen by a signal, such as a caller who gave up. I calculate shares only from the random ones.

For each call I write one line: the first moment that went wrong, what should have happened, one label. The later problems in the same call usually follow from the first. A colleague does five of the same calls, and if we disagree, we make the labels clearer.

At the end there is a list sorted by count and by damage. The top item gets an owner and a test case.

I listen to the sound and don't only read, since a transcript hides its own mistakes and the pauses. Recording needs notice or consent, limited access and a deletion date. Without that, I use volunteers.

### Q7. What can simulated callers do, and where do they mislead you?

They hold whole conversations, at night, by the hundred. They reach places that recordings can't, because they react to what the agent says. I use them for changes of mind, interruptions, slow tools and long calls.

They mislead in three ways. Their voice is too clean, so the recogniser looks better than it is. I mix in noise and phone quality, and I keep real recordings for hearing.

They're too cooperative. A model answers the question it was asked. A person says "the usual one, my husband called last week". So I write habits into the role, taken from real calls.

And they make their own mistakes. If the caller forgets its goal, the agent isn't guilty. I read a sample of the failures before I count them.

Their score is good for comparing two versions. It isn't the success rate on the phone.

### Q8. It's noon, and calls to your voice agent start to go wrong. What do you do in the first 15 minutes?

First I protect the next caller. If people are at the desk, new calls go to them. If not, the agent switches to a simple mode that only takes a message, or a recorded text says when to call again.

Then I look at which number moved first. If the wait rose, it's the model, a tool or the network. If the wait is normal but the agent keeps asking people to repeat, it's the recogniser, the audio format or the line. If fewer calls arrive, it's outside, at the phone provider.

I switch only that part, to the second supplier or the old version, and make a few test calls myself. Then 5% of the calls come back, then all.

Afterwards I look up the calls of the bad period. People with a wrong entry get a message, because they don't know it yet.

### Q9. (Senior) The client asks if the agent is cheaper than people. How do you calculate it?

Per solved call, and with everybody's time in it. The machine's part is easy: phone line, speech, model, often some cents per minute.

Then I add the people: minutes for handovers, for callers who gave up and phoned again, and for repairing wrong entries. The last one is often the biggest. A wrong date can cost twenty minutes and a truck that drives for nothing.

I add the running work too: listening, tests, suppliers. For a small line, that can cost more than everything else.

Then I compare with today's real situation, including the calls that nobody answers now.

Often the honest result is: it's cheaper for the simple half of the calls, and the difficult half should reach a person quickly. The share of wrong entries decides most of it, and we can influence that.

### Q10. (Senior) How do you find out whether your voice agent serves some groups of callers worse?

I expect that it does until I've looked. Speech systems have shown large gaps between groups in published studies, and an average hides a small group completely.

In live data I compare what I know without guessing: the language people chose, mobile or landline, time of day, first call or repeat. And I look at the calls with the most trouble, those with many repeats and restarts.

I don't let a model guess origin or age from the voice. It would be unreliable, and it creates sensitive data.

For the groups I worry about, I work with paid volunteers: older people, strong accents, people who stutter. I report their share of solved calls next to the average, with the interval, and it has a minimum in the release rules.

Fixes are often simple: wait longer after a caller was cut off, offer the keypad, offer a person after the second misunderstanding.

### Q11. (Senior) You take over a voice agent with 2,000 calls a day and no tests. What do you do in the first month?

First week: a way out and a truth. I check that calls can be sent to people with one switch, and I try it. Then I define the outcome per call and count it for all calls, from the database and the phone provider.

Second week: I listen to 50 random calls with someone from the client's team. We write down the first failure of each.

Third week: these cases become tests. Rules in text, hearing problems as recordings. I add a robot that calls every ten minutes, and alerts on early hang-ups and repeats.

Fourth week: the first change, for the biggest cause, released to 5% for two days and then to half of the callers.

I don't rewrite the prompt in the first week, because without a number I couldn't show that it helped.

## Problem solving

### Problem 1: The average went up

Version B solved more calls than A, and the team wants to release it. You split the calls by the language that callers chose at the start:

| | Version A | Version B |
| --- | --- | --- |
| English | 420 of 700 | 455 of 700 |
| Spanish | 33 of 60 | 22 of 60 |

What do you say?

#### Solution

```python
from math import sqrt

def wilson(good: int, n: int, z: float = 1.96) -> str:
    p, d = good / n, 1 + z * z / n
    mid = (p + z * z / (2 * n)) / d
    half = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return f"{p:.0%} ({mid - half:.0%} to {mid + half:.0%})"

calls = {"English": [(420, 700), (455, 700)], "Spanish": [(33, 60), (22, 60)]}
calls["all"] = [tuple(map(sum, zip(*pair))) for pair in zip(*calls.values())]
for group, versions in calls.items():
    print(f"{group:8}", " -> ".join(wilson(*v) for v in versions))
```

```text
English  60% (56% to 64%) -> 65% (61% to 68%)
Spanish  55% (42% to 67%) -> 37% (26% to 49%)
all      60% (56% to 63%) -> 63% (59% to 66%)
```

In total B looks a little better, although even that isn't proven yet. For Spanish callers it looks much worse: 55% became 37%.

The Spanish intervals overlap, but that isn't an all-clear: two intervals can overlap although the difference is real. A direct test of the difference gives a p value of about 0.04. With 60 calls each that's no proof, but a strong hint of large harm, and more calls would settle it by letting more people fail.

So: B goes on for English at most, if the version can be chosen after the language question. Listen to the 38 failed Spanish calls of B now. Look for one cause, for example a prompt example that exists only in English. Then add a rule to the release plan: no group may lose more than a few points, whatever the average does.

## Recap

- Each kind of test finds different faults. Let the change decide what must run.
- A recording can't react, and a simulated caller is too clean and too patient. Use both for what they can do.
- One outcome for every call, counted over all offered calls. Keep "wrong" apart from "gave up".
- 5% of calls is a smoke detector. To prove a small gain you need half of the traffic, or weeks.
- The first signals are callers' reactions: early hang-ups and "could you repeat that?"
- Listen to 15 random calls and 15 with a signal each week. Note the first moment that went wrong.
- At noon: protect the next caller, find the number that moved first, switch that part.
- Count people's minutes. A wrong entry usually costs more than the whole call.
- Averages hide groups. Give each important group its own minimum.
