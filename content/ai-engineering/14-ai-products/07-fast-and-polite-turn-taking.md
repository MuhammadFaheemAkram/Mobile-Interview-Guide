---
title: Fast and Polite Turn-Taking
summary: "Where the wait in a voice call really goes, why quick answers and cut-off callers are two ends of one curve, and how to start early but speak late, with honest fillers and careful interruptions."
level: advanced
tags: [ai, voice, realtime, latency, turn-taking, audio]
checked: 2026-12-31
---

## Overview

The voice agent of a taxi company looks fast. Its dashboard shows "response time 750 ms". But callers keep saying "Hello? Are you there?" So somebody opens one recording and writes down the times, counted from the caller's last word:

```text
   0 ms   the caller stops speaking
 700 ms   the software decides: "the caller has finished"    <- stopwatch starts
 790 ms   the text of the sentence is final
1210 ms   the model's first sentence is ready
1450 ms   the first sound leaves our server                  <- stopwatch stops
1790 ms   the caller hears it
```

The dashboard is right about its 750 ms. It measures the software. The caller waited 1.8 seconds.

The largest part is no computing time at all. It's 700 ms of deliberate silence, in case the caller goes on. Cut it to 300 ms, and the agent starts to talk into people's thinking pauses. Now the complaint is "it always interrupts me".

**Turn-taking** is the work of deciding who speaks now. The Voice and Realtime Assistants topic explains the basics: silence detection, semantic detection, stopping the sound. This page is about making it *good*: measuring both errors on real calls, and finding changes that improve one without paying with the other.

Interviewers ask "users say it's slow, what do you do?" Weak answers start with a faster model.

## How it works under the hood

### Put the stopwatch where the ear is

The wait that counts goes from the caller's last word to the first sound the caller hears. Your server sees neither end directly.

- **The start** lies in the past. When the software reports "speech ended", it has already waited through the silence. So subtract that silence, or better, find the last speech in the recording.
- **The end** lies outside. Audio waits in a buffer at the phone provider and then travels. Some providers help: at Twilio you can send a `mark` after your audio, and it comes back when the audio before it has been played.

The best source is a recording with **two channels**, one per speaker. A script finds each gap between the caller's last sound and the agent's first one. That is close to what people feel, and it doesn't depend on your own log lines.

It still misses the last stretch to the caller's phone. Measure that once with a test call and a second phone that records the room. (Recording real callers needs notice or consent.)

Then split the result by kind of turn. "Yes" to a question, an open request and an answer that needs a tool are three different waits. One average for all of them describes none.

The parts also show what is *not* worth doing. In the log above, a model that is twice as fast would save 210 ms of 1,790.

But don't add up the p95 values of the parts. The slow model answer and the slow network rarely hit the same turn, so the sum is usually larger than the real p95. Measure the whole wait, and use the parts to explain it.

### Two errors on one curve

A pause inside a turn can be two things: the caller is **thinking**, or the caller is **done**. At the moment when the silence begins, both sound the same. So there are two errors:

- **Cut in**: the agent speaks into a thinking pause.
- **Late**: the caller is done, and the agent still waits.

Every waiting time gives you one pair of numbers. Draw all pairs, and you get a curve. Moving the waiting time only slides you along it. A team that "improves" one number with that setting has made the other one worse, and often doesn't know.

People do better, because they don't wait for silence. They hear the end coming. A study of yes-or-no questions in ten languages (Stivers and others, 2009) found an average gap of about 0.2 seconds before the answer, too short to hear the silence first and then plan one. The averages went from almost 0 in Japanese to nearly 0.5 seconds in Danish. So the same wait can feel different in another language: tune per language.

### Three ways to a better curve

Real progress moves the whole curve. In order of effort:

| Use | Example | What it takes |
| --- | --- | --- |
| What you asked | After "Your phone number?" wait longer | A few lines of your code |
| The words so far | "To the station and ..." is open | Rules or a small model |
| The melody | The voice often falls at the end | A model on the audio |

The first one is often the strongest, because your application knows the question. A detector that only hears the audio doesn't. The case Design a Voice Booking Agent shows such a rule. Take its numbers from your own calls, as the code below does.

Ready-made detectors combine the other two. Even then there is a longest wait, for the case that the detector stays unsure. In OpenAI's Realtime API (December 2026) the semantic mode waits up to 2, 4 or 8 seconds, depending on how eager you set it. Look for this number in any product. It is your worst answer.

### Start early, speak late

This is the most useful idea on the page. Deciding and working don't have to come one after the other.

After a short silence, say 200 ms, the server starts the answer **as a draft**. It doesn't play it. If the caller goes on, the draft is thrown away. If the full wait passes, the turn is over, and the draft is nearly ready.

```mermaid
sequenceDiagram
  participant C as Caller
  participant V as Server
  participant M as Model
  C->>V: "To the station"
  V->>M: draft 1
  C->>V: "at six, please"
  V->>V: drop draft 1
  V->>M: draft 2
  M-->>V: answer ready
  V->>V: wait is over
  V-->>C: speech starts
```

The arithmetic changes. Without a draft the caller waits for **wait + work**. With a draft it's **the larger of the two**, where the work starts 200 ms late. So patience is free as long as the model is still busy anyway. You can wait longer *and* answer sooner.

The rules that keep it safe:

- **Only reading.** A draft may look up free cars. It may not order one. A step that changes something waits until the turn is over.
- **A draft leaves no trace.** It doesn't go into the conversation history, and nobody hears it.
- **The text must match.** If the final transcript differs from what the draft was based on, drop it.
- **Limit it.** Two or three drafts per turn, and none for a caller who tells a long story.

The price is extra model calls and load on your rate limit. Some frameworks do it by default (LiveKit Agents in December 2026, with up to three drafts per turn), so check before you build it.

### An honest filler

Some answers need a tool, and the tool needs three seconds. A **filler** is a short sentence that covers this gap. It makes nothing faster. Rules for a good one:

- **Only when it's true.** "I'm looking for a car near you" while the lookup runs. Never "let me check" when nothing is being checked.
- **Only when needed.** If the tool usually answers within a few hundred milliseconds, say nothing. If you know that it's slow, start the filler together with the tool. A clock that starts with the tool forgets the silence that the caller has already heard.
- **No promise.** "I'll get you a car in five minutes" isn't a filler. Nobody knows that yet.
- **A second step.** After about five more seconds, offer something: "This is taking longer than usual. Shall I send you a text when I have it?"

Keep the common ones as audio files. They start at once, and they work when the speech service doesn't.

The caller may talk during this pause. If it's a new wish ("and with a child seat"), let the lookup finish or cancel it, but don't answer twice: one combined answer. If the running step changes something, it keeps running, and the agent has to report its result.

### "Mhm" is not "stop"

While people listen, they make small sounds: "mhm", "okay", "right". The word for these is **backchannel**. They mean "go on". The simple rule, two full words before you react, is safe but slow: the agent talks over a real "no, stop" for up to a second. A better way has two steps:

1. **After a few hundred milliseconds of speech, turn the sound down or pause it.** Keep the audio and the position.
2. **Within the next half second, decide.** Words such as "no", "wait", or a new sentence: stop for good. "Mhm" or no words at all: go on, best from the start of the current phrase.

The same word can mean both. "Yes" in the middle of an explanation is a backchannel. "Yes" just after "Is that right?" is the answer, even if the agent is still in its last syllable. So look at **what the agent was saying**.

If you stop for good, the buffered sound must be deleted too. A trap in the small print: after Twilio's `clear`, the marks of the *deleted* audio come back as well. So a mark that arrives after a `clear` doesn't prove that the caller heard that part. Note the time of the `clear` and count only earlier marks.

### Noise, a second voice, and the agent itself

| You see | Probably | Try |
| --- | --- | --- |
| "Interruptions" without any words | Street, wind, a cough | Noise filter, require words to stop for good |
| Words that don't fit the talk | Television, another passenger | Filter for the main speaker, ask again |
| The agent's own words as caller's text | Echo from a loudspeaker | Echo cancellation, compare the texts |
| The turn never ends | Constant noise counts as speech | A longest turn, then ask |

A tempting cure for all four is to raise the volume from which a sound counts as speech. It works in the car, and it makes the agent deaf for people with a soft voice.

> [!NOTE]
> **Coming from mobile or backend:** starting a draft and dropping it is what a search field does. Each key press starts a request and cancels the older one, and only the newest result reaches the screen. A voice turn needs the same discipline, plus one rule more: cancel must also reach the loudspeaker.

### What to change first

Listen to 20 bad turns before you touch a setting, and name the cause of each.

| What you find | First change |
| --- | --- |
| Long silence, then a quick answer | Drafts, a wait per question |
| A slow tool | Load early, an honest filler |
| A slow model | Shorter prompt, smaller model |
| Cut off in a thinking pause | A longer wait for that question |
| Cut off with no pause | Noise, echo, second voice |

Change one thing at a time, and always show both numbers: the wait at p50 and p95, and the share of turns with a cut-in.

## Code examples

### One waiting time against one per question

Somebody has listened to 120 turns (invented here) and noted each pause after which the caller **went on**. A pause as long as the wait means that the agent would have cut in.

```python
TURNS = {"yes_no": 60, "phone_number": 20, "open": 40}
THINKING = {   # pauses in ms after which the caller went on
    "yes_no": [180, 220, 260, 310, 420],
    "phone_number": [350, 480, 560, 640, 720, 810, 900, 980, 1150, 1600],
    "open": [240, 300, 380, 450, 520, 610, 700, 850, 1100, 1900],
}

def result(wait: dict[str, int]) -> str:
    cut = sum(p >= wait[q] for q in TURNS for p in THINKING[q])
    mean = sum(wait[q] * n for q, n in TURNS.items()) / sum(TURNS.values())
    return f"{cut:2} cut-ins, average silence {mean:.0f} ms"

for ms in (300, 500, 700, 900):
    print(ms, result(dict.fromkeys(TURNS, ms)))
print("per question:",
      result({"yes_no": 450, "phone_number": 1200, "open": 900}))
```

```text
300 21 cut-ins, average silence 300 ms
500 14 cut-ins, average silence 500 ms
700 10 cut-ins, average silence 700 ms
900  6 cut-ins, average silence 900 ms
per question:  3 cut-ins, average silence 725 ms
```

The first four lines are the curve. The last line lies next to it, not on it: half the cut-ins of the 900 ms setting, and a shorter silence on average. The quick "yes" pays for the patient phone number.

Take each value from the pauses of that question, and check it on calls that you didn't use for choosing.

### Work while you wait

`said` holds the pause before each piece of speech. The model needs 0.6 seconds.

```python
import asyncio
from time import perf_counter

async def think(text: str) -> str:
    await asyncio.sleep(0.6)
    return f"answer to: {text}"

async def turn(said: list[tuple[float, str]], wait: float, early: bool):
    text, dropped = "", 0
    for (_, words), (pause, _) in zip(said, said[1:] + [(99, "")]):
        text, draft = f"{text} {words}".strip(), None
        last_word = perf_counter()
        await asyncio.sleep(min(pause, 0.2))        # a first short look
        if early and pause > 0.2:
            draft = asyncio.create_task(think(text))
        await asyncio.sleep(min(pause, wait) - min(pause, 0.2))
        if pause >= wait:
            break                                   # now the turn is over
        if draft:
            draft.cancel()                          # the caller goes on
            dropped += 1
    answer = await (draft or think(text))
    return answer, f"{perf_counter() - last_word:.1f} s", f"dropped {dropped}"

async def main() -> None:
    call = [(0, "to the station"), (0.5, "at six please")]
    print(*await turn(call, wait=0.4, early=False), sep=" | ")
    print(*await turn(call, wait=0.8, early=False), sep=" | ")
    print(*await turn(call, wait=0.8, early=True), sep=" | ")

asyncio.run(main())
```

```text
answer to: to the station | 1.0 s | dropped 0
answer to: to the station at six please | 1.4 s | dropped 0
answer to: to the station at six please | 0.8 s | dropped 1
```

The first setting is quick and answers half a sentence. The second is polite and slow. The third is just as polite, and the answer comes 0.6 seconds earlier. It costs one draft that nobody hears.

## Pitfalls and interview traps

> [!TRAP]
> **Starting the stopwatch at the "speech ended" event.** The software sends it after the silence. The biggest part of the wait is then missing from your numbers.

> [!TRAP]
> **Making it faster by cutting the silence.** The latency chart improves on the same day. The cut-ins appear in no chart, so you hear about them from customers.

> [!TRAP]
> **Letting a draft do real work.** "Send a taxi to the station ... no, to the airport." If the draft has already ordered, two cars arrive. Only a finished turn may change something.

> [!SENIOR]
> Bring one sentence of arithmetic: "Without a draft the caller waits for silence plus work, with a draft for the larger of the two." Then say what it costs in dropped model requests.

## Interview questions

### Q1. How do you measure how fast a voice agent feels?

I measure from the caller's last word to the first sound that the caller hears. Both ends are outside my server, so I take them from a two-channel recording, where a script finds the gap between the speakers.

Inside that gap I log marks: end of speech noticed, text final, first sentence ready, first sound sent, sound played. They tell me which part to work on.

I report p50 and p95, split by kind of turn, because "yes" and "find me a car" have different waits. A single average hides the slow ones.

And next to it I always show the share of turns in which the agent cut the caller off.

### Q2. The dashboard shows a response time of 750 ms, but callers say that the agent is slow. How is that possible?

The first thing I check is when the clock starts. Usually it starts when the software reports the end of speech. But the software waited, for example, 700 ms of silence before it was sure. The caller felt that silence too.

Then I check when it stops. "First sound sent" isn't "first sound heard". Provider buffers and the network can add a few hundred milliseconds.

Third, the number may be a median. If one turn in ten needs a tool and takes five seconds, the median looks fine and the caller remembers the five seconds.

I'd take ten recordings, measure by hand, and compare with the dashboard for the same turns. Then I fix the clock before I fix the system.

### Q3. How long should the agent wait before it decides that the caller has finished?

There is no good single number, because a pause means different things after different questions. After a yes-or-no question, a few hundred milliseconds are enough. When somebody reads out a phone number, they pause between the groups, and I wait over a second.

I get the values from real calls. I mark the pauses after which people went on speaking, per question, and choose a wait that is longer than most of them. How many is a product decision: a cut-in during a phone number is worse than half a second of delay.

A detector that looks at words and melody helps with open questions. I also check its longest wait, because that is what an unsure case costs.

And it's a setting per language, since people leave gaps of different lengths.

### Q4. What does it mean to start the answer before the turn is over, and what can go wrong?

After a very short silence, the server sends the text so far to the model and prepares the answer, but doesn't play it. If the caller goes on, that draft is thrown away. If the full wait passes, the answer is ready or nearly ready.

The caller then waits for the longer of the two, silence or work, not for the sum. So I can be more patient and still answer sooner.

Three things can go wrong. A draft that calls a tool with an effect may order something the caller was about to change. So drafts only read. A draft may be based on a text that the recogniser corrects later, so I compare before I use it. And it costs: dropped model requests are paid too, and they count against the rate limit. I log the share of dropped drafts and limit them per turn.

### Q5. How do you tell a real interruption from "mhm"?

I use time, words and position. When the caller makes a sound, I quickly lower or pause the agent's voice, so a real interruption feels respected. Then I take about half a second to decide.

Words such as "no", "wait" or a new sentence mean stop: delete the buffered sound, cancel the model, cut the history to what was heard. "Mhm", "okay" or no words mean go on, from the start of the phrase.

Position decides the unclear ones. "Yes" in the middle of an explanation means "I'm listening". "Yes" right after my question is the answer.

Some models hear the difference in the sound itself, which is faster than waiting for text. I'd still measure both errors: stopped without a reason, and talked over the caller.

### Q6. What is wrong with these settings?

```yaml
silence_ms: 300
stop_after_speech_ms: 80
speech_threshold: 0.2
filler: before_every_answer
early_start: { tools: all }
alert: avg(model_first_token_ms) > 800
```

300 ms for every question cuts into thinking pauses, most of all when somebody reads out a number. The wait should depend on the question.

Stopping after 80 ms of sound, with a very low threshold for what counts as speech, means that each cough and passing car stops the agent.

A filler before every answer makes all turns longer and is often untrue. It belongs only to a slow tool.

"Tools: all" in the early start is the dangerous line. A draft could book or cancel something before the caller has finished. Only reading tools may be allowed.

And the alert looks at the average of one part. I want the full wait at p95 and the share of cut-ins.

### Q7. The agent stops in the middle of its own sentences although nobody is talking. What do you look for?

First, echo. The caller uses a loudspeaker, the microphone picks up the agent's voice, and the system takes it for the caller. The proof is easy: the "caller's" text holds the agent's own words, shortly after it said them.

Second, noise. Then there are interruptions without any words, often in calls from cars or kitchens.

Third, another voice, such as a television. The words are real, but they don't fit the conversation.

I'd sort 30 such stops. For echo, I check that echo cancellation is on in the app, and on a phone line I compare the incoming text with the agent's own words. For noise, I pause first and stop only when words arrive. I avoid raising the volume threshold, because people with soft voices would then not be heard.

### Q8. The caller starts to speak while a tool is still running. What should happen?

It depends on two things: what the tool does and what the caller says.

If it only reads, the caller wins. A new wish such as "with a child seat, please" either changes the lookup, and I start it again, or it's added to the answer. The agent should then speak once, with one combined answer.

If the tool changes something, I don't pretend that I can take it back. The step finishes, its result goes into the conversation, and the agent says what is true: "The car is ordered. I'll add the child seat now."

"Hello? Are you there?" is no new wish. It gets a short sign of life and doesn't restart anything.

In code, each tool call has an id and a state. A late result is matched to it, never just spoken as soon as it comes in.

### Q9. (Senior) Management wants "under 500 milliseconds, like a human". What do you answer?

I explain what the number would mean. People often answer within a few tenths of a second because they predict the end of a sentence. If we only react to silence, 500 ms for everything leaves about 100 to 200 ms for deciding that the caller is done. That means many cut-offs.

So I'd turn it into two targets: the wait at p50 and p95 per kind of turn, and a limit for cut-ins, for example under 2% of turns. The second one protects callers from the first.

Then I show the order of work: drafts during the silence, a wait per question, data loaded when the phone rings. After that, a smaller model for simple turns.

Yes-or-no turns can come close to their wish. A turn that needs a lookup can't, and there a true sentence helps more than 200 ms. I'd let them listen to three versions.

### Q10. (Senior) Some callers complain that the agent is slow, others that it interrupts. Which do you fix first?

I check first whether both come from one setting. A fixed silence of 600 ms is too long after "yes" and too short inside a phone number, so it creates both complaints. A wait per question then fixes both at once, and that is usually my first change.

To see it, I split the turns by question and put two numbers next to each question: the wait at p95 and the share of cut-ins.

If I have to choose, I take the cut-ins at places where they cost most: numbers, addresses, the final confirmation. A caller who is cut off there must start again, so the interruption also makes the call longer.

Then I start drafts during the silence, which gives back the time that I spent on patience. I change one thing per release, or nobody knows which change helped.

### Q11. (Senior) Drafts made the agent feel faster, and the model bill rose by 60%. Is that worth it?

I look at how the bill is made. Dropped drafts divided by all drafts tells me the waste. If it's high, the first look is too early, or we draft for people who tell long stories.

There are cheap fixes before giving it up. Start the draft after 250 ms and not after 100. Allow two per turn. Skip questions with many pauses, such as phone numbers, where the answer is one short sentence anyway. Keep the start of the prompt the same, so that prompt caching makes a second draft cheaper.

Then I compare hang-ups and solved calls between a group with drafts and one without. The model is often a small part of the cost per call, next to the phone line and the people who take over failed calls.

If the wait falls by half a second and nobody's behaviour changes, I'd switch it off again.

## Problem solving

### Problem 1: Why did the agent stop?

You have a log of moments where the agent was stopped: what it was saying and what the recogniser wrote as the caller's text. Sort each stop into echo, no words, backchannel or real. Where will your rule be wrong?

#### Solution

```python
import re

SMALL = {"mhm", "uh-huh", "okay", "right", "yes", "yeah"}

def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9'-]+", text.lower())

def why(agent: str, caller: str) -> str:
    said, heard = words(agent), words(caller)
    known = sum(w in said for w in heard)
    if not heard:
        return "no words"
    if len(heard) >= 3 and known / len(heard) >= 0.8:
        return "echo?"
    if set(heard) <= SMALL and not agent.rstrip().endswith("?"):
        return "backchannel"
    return "real"

for agent, caller in [
    ("Your driver is Ana and the car is a grey", "is Ana and the car"),
    ("The price depends on the traffic, and", "Mhm, okay"),
    ("So that's the station at six, right?", "yes"),
    ("The car will wait at the main entrance", ""),
    ("The car will wait at the main entrance", "at the main entrance"),
    ("We have a car in ten minutes or", "no, that's too late"),
]:
    print(f"{why(agent, caller):12} {caller!r}")
```

```text
echo?        'is Ana and the car'
backchannel  'Mhm, okay'
real         'yes'
no words     ''
echo?        'at the main entrance'
real         "no, that's too late"
```

Line three shows the position rule: the same "yes" counts, because the agent has just asked something.

Line five is where the rule fails. A caller who repeats "At the main entrance?" to check it looks exactly like an echo. The text can't decide that. The sound can: an echo has the agent's voice and arrives after a nearly constant delay. So use this script to **sort the log**, and not to ignore live callers.

After sorting, count. If most stops are echo, no change of the waiting time will help.

## Recap

- Measure from the caller's last word to the first sound in the ear, best from a two-channel recording.
- The largest part is often silence that the software waits for on purpose.
- Cutting in and answering late are two ends of one curve. Show both numbers, always.
- The question you asked is the best hint how long to wait. Take the values from your own calls, per language.
- Start a draft during the silence and speak when the turn is over: the wait becomes the larger of silence and work, not the sum.
- Drafts only read. They leave no trace in the history, and they have a limit.
- A filler is true, starts only when a tool is slow, and promises nothing.
- Pause quickly, then decide: "mhm" goes on, "no" stops. The agent's own last words help to decide.
- Sort bad stops into echo, noise, second voice and real before you touch a setting.
