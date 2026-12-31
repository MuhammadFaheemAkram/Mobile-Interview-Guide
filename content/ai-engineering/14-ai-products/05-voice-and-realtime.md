---
title: Voice and Realtime Assistants
summary: "How a spoken assistant works: a pipeline of three models or one speech model, the one-second budget, knowing when a person has finished, interruptions, WebRTC, WebSocket and phone lines, tools by voice, testing, cost and the privacy of recordings."
level: advanced
tags: [ai, voice, realtime, webrtc, telephony, latency]
checked: 2026-12-23
---

## Overview

A bicycle repair shop gets 40 calls per day. The mechanic has oil on his hands, so half of the calls ring out. Most callers ask two things: "Is my bike ready?" and "Can I bring it on Tuesday?"

A voice assistant can answer both. But speech is much harder than chat. In a chat, two seconds of waiting are fine. On the phone, two seconds of silence mean "Hello? Are you still there?" In a chat, the user presses Send. On the phone, nobody tells you when a sentence is finished. And people interrupt, cough, stand next to a road, and say "the blue one, no, the black one".

Interviewers ask about voice because it tests real engineering: streaming, time budgets, audio on devices, and honest limits. If you come from mobile, you already know audio sessions, permissions and bad networks. That helps a lot here.

This page gives you the whole picture. Four topics after it go deeper: Voice Agents on the Phone, Fast and Polite Turn-Taking, Getting Things Done by Voice, and Testing and Running Voice Agents.

## How it works under the hood

### Three designs

**1. The pipeline.** Three models in a row: speech to text, a language model, text to speech. Also called "chained" or "cascaded".

**2. Speech to speech.** One model hears audio and answers with audio. There is no text step in the middle.

**3. Full duplex.** A newer kind of speech model that listens **while** it speaks, as people do. In December 2026, OpenAI offers this as GPT-Live, and Gemini has a beta version. GPT-Live leaves harder tasks and tools to a second model in the background.

```mermaid
flowchart LR
  A["Caller"] --> B["Speech to text"]
  B --> C["Model and tools"]
  C --> D["Text to speech"]
  D --> A
```

| | Pipeline | Speech model |
| --- | --- | --- |
| Speed | Good with careful work | Good from the start |
| Tone of voice, laughing | Lost in the text | Heard and used |
| Check the text before it is spoken | Easy | Hard |
| Change one part | Yes | No |
| Find an error | Read the transcripts | Difficult |

Choose the pipeline when the words must be controlled: clinics, banks, exact prices. It also lets you reuse a text bot that has been tested. Choose a speech model when natural conversation matters most, such as language practice.

A note about transcripts: a speech model can give you a text of the caller's words, but that text comes from a separate transcription. It may differ from what the model has understood.

### The one-second budget

In normal talk, the gap between two speakers is often only a few tenths of a second. For an assistant, around one second feels acceptable. This second must cover everything:

1. notice that the caller has finished,
2. finish the text,
3. get the first sentence from the model,
4. produce the first sound,
5. send it over the network.

The Latency topic has a table with such a budget. The rules that follow from it:

- **Everything streams.** Transcription runs while the caller speaks. Speech starts with the first sentence of the answer.
- **Small model, low effort, short answers.**
- **Load data early.** When the phone rings, look up the caller's number. The repair order is then ready before the first question.
- **Say something while you look.** "One moment, I'm checking" is honest and fills three seconds.

### Turn-taking: when has the caller finished?

The simplest method is **VAD**, voice activity detection: a small program that decides if somebody speaks. If it hears silence for, say, 500 milliseconds, the turn is over.

The number is a trade:

- **Too short**: the assistant jumps in while the caller thinks. "My order number is 48 ... " and it interrupts.
- **Too long**: each answer starts late.

**Semantic** turn detection adds a small model that looks at the words. "My number is" isn't finished, "Thanks, that's all" is. It waits longer in the first case. Many systems let you choose: OpenAI's Realtime API has `server_vad` with 500 ms of silence as default, and `semantic_vad` with a setting for how eager it is.

A trick that costs nothing: change the silence time by question. After "What's your order number?", wait longer.

### Interruptions

Callers interrupt, and they expect the assistant to stop. The word for it is **barge-in**. Three things must happen, quickly:

1. **Stop the sound.** Also the part that already waits in the phone's or provider's buffer. Models produce audio much faster than it is played, so several seconds may be waiting.
2. **Cancel** the model's answer.
3. **Correct the history.** The model has written four sentences, but the caller heard one and a half. If the history says that all four were spoken, the model later says "as I mentioned", and the caller is confused.

The enemy of barge-in is **echo**: the phone's microphone hears the assistant's own voice and thinks that the user is speaking. The cure is echo cancellation, which the operating system offers.

> [!NOTE]
> **Coming from mobile or backend:** on iOS, use `AVAudioSession` with the category `.playAndRecord` and the mode `.voiceChat`. On Android, use the audio source `VOICE_COMMUNICATION`. Both switch on the system's echo cancellation. Also handle the cases you know: a real call comes in, headphones are unplugged, the app goes to the background.

### Transport: how audio travels

| Transport | Use it between | Why |
| --- | --- | --- |
| WebRTC | App or browser and provider | Made for live audio on bad networks |
| WebSocket | Server and provider | Simple, but TCP waits for lost packets |
| SIP | Phone network and provider | The language of phone systems |

WebRTC usually sends audio over UDP. If a packet is lost, it's skipped, and you hear a tiny click. TCP waits for the lost packet, and everything after it is late. That's why a mobile app should prefer WebRTC.

Two safety rules for the app:

- **No real key in the app.** Your server creates a short-lived token, or it starts the session itself and passes the connection data on.
- **Tools run on your server.** For the Realtime API, your server can join the same session with its id. The app only carries sound.

### The phone line

You rent a number from a phone provider such as Twilio. When somebody calls, there are two ways:

- **Media stream**: the provider opens a WebSocket to your server and sends small audio packets as base64 in JSON. At Twilio, the format is mu-law with 8,000 samples per second, which is old phone quality. You send audio back the same way. A `clear` message empties the buffer after an interruption.
- **SIP**: the phone provider connects the call directly to the model provider. Your server gets a webhook, accepts or rejects the call, and controls it from outside. Less audio code for you.

Phone calls bring their own rules:

- 8 kHz audio loses detail. "Fifteen" and "fifty", "B" and "D" are hard to separate. Names are worse.
- Let people use the **keypad** for numbers. A digit is then exact.
- The **caller's number is no proof** of who is calling, because it can be faked. Good enough for "your bike is ready", not for changing an address.
- Always offer a person: "Say 'mechanic' at any time."

### Writing for the ear

Text that looks good sounds terrible. The prompt needs its own rules:

```text
You speak on the phone for Cedar Street Bikes. You are an AI assistant.
- One or two short sentences per turn. One question at a time.
- No lists, no links, no abbreviations.
- Say prices and dates in words: "forty-five euros", "Tuesday the ninth".
- Repeat every number, name and date that you will use, and ask if it's right.
- If you didn't understand, say so and ask for that part only.
- Before you use a tool, say in a few words what you're doing.
- If the caller wants a person, transfer at once.
```

For anything long, offer a text message: "I'll send you the address." Nobody can write down a link by ear.

## Code examples

The audio itself needs a phone or a microphone. The decisions around it are normal logic, and you can run and test them.

### When is the turn over?

Audio arrives in small frames. The VAD tells us for each 100 ms if somebody speaks:

```python
def turn_ends(frames: str, silence_ms: int, frame_ms: int = 100) -> list[int]:
    """frames: 'x' is speech, '.' is silence. Returns the end times in ms."""
    ends, quiet, speaking = [], 0, False
    for number, frame in enumerate(frames, start=1):
        if frame == "x":
            speaking, quiet = True, 0
        elif speaking:
            quiet += frame_ms
            if quiet >= silence_ms:
                ends.append(number * frame_ms)
                speaking = False
    return ends


#       "my number is"  (thinks)  "four eight one"
call = "xxxxxxxx" + "......" + "xxxxxxxxxx" + ".........."
for limit in (300, 500, 700):
    print(limit, turn_ends(call, limit))
```

```text
300 [1100, 2700]
500 [1300, 2900]
700 [3100]
```

The caller stops for 600 ms to look at a note. With 300 and 500 ms, the assistant interrupts. With 700 ms it waits, and in exchange every answer starts 0.2 seconds later than with 500. There is no number that is right for all questions.

### What did the caller really hear?

After an interruption, only the spoken part belongs in the history:

```python
from dataclasses import dataclass, field


@dataclass
class Spoken:
    """One answer: sentences with the length of their audio."""
    parts: list[tuple[str, int]] = field(default_factory=list)

    def heard(self, played_ms: int) -> str:
        text = []
        for sentence, length in self.parts:
            if played_ms <= 0:
                break
            words = sentence.split()
            share = min(1, played_ms / length)
            text += words[: round(len(words) * share)]
            played_ms -= length
        return " ".join(text)


answer = Spoken([("Your bike is ready.", 1200),
                 ("The new chain was forty-five euros.", 2400),
                 ("We are open until six.", 1500)])
print(answer.heard(2400))   # -> Your bike is ready. The new chain
print(answer.heard(99999) == " ".join(s for s, _ in answer.parts))  # -> True
```

The share of words is only an estimate, but it's far better than keeping the full text. With OpenAI's Realtime API over WebSocket, you report the played time with `conversation.item.truncate`, and the server cuts its own history. Over WebRTC and SIP, the provider controls the audio buffer and knows what was sent.

### Stop everything at once

This is the control flow of barge-in with `asyncio`. Speaking is a task, and an interruption cancels it:

```python
import asyncio


class Player:
    def __init__(self) -> None:
        self.played_ms = 0

    async def play(self, answer: Spoken) -> None:
        for _, length in answer.parts:
            for _ in range(length // 100):
                await asyncio.sleep(0.001)  # stands for 100 ms of sound
                self.played_ms += 100


async def speak(answer: Spoken, caller_speaks: asyncio.Event) -> str:
    player = Player()
    speaking = asyncio.create_task(player.play(answer))
    interruption = asyncio.create_task(caller_speaks.wait())
    await asyncio.wait(
        {speaking, interruption}, return_when=asyncio.FIRST_COMPLETED)
    for task in (speaking, interruption):
        task.cancel()  # real code also clears the device's audio buffer
    await asyncio.gather(speaking, interruption, return_exceptions=True)
    return answer.heard(player.played_ms)


async def main() -> None:
    quiet = asyncio.Event()
    print("not interrupted:", len((await speak(answer, quiet)).split()), "words")
    busy = asyncio.Event()
    asyncio.get_running_loop().call_later(0.02, busy.set)
    text = await speak(answer, busy)
    print("interrupted:", len(text) < 60 and text.startswith("Your bike"))


asyncio.run(main())
```

```text
not interrupted: 15 words
interrupted: True
```

One practical detail: a cough or "mhm" also counts as speech. Many systems wait until about 300 ms of speech, or two words, before they stop the assistant.

### A token for the app

These two samples use OpenAI's Realtime API with the SDK of December 2026. They were only compiled here, not run against the service.

```python
from fastapi import FastAPI
from openai import AsyncOpenAI

app = FastAPI()
client = AsyncOpenAI()


@app.post("/voice/token")
async def voice_token(user: CurrentUser) -> dict:
    await check_daily_minutes(user)  # your own limit, before any cost
    secret = await client.realtime.client_secrets.create(
        expires_after={"anchor": "created_at", "seconds": 60},
        session={
            "type": "realtime",
            "model": "gpt-realtime-2.1-mini",
            "instructions": PROMPT,
            "audio": {"input": {"turn_detection": {"type": "semantic_vad"}}},
        },
    )
    return {"token": secret.value, "expires_at": secret.expires_at}
```

Two facts that surprise people. The 60 seconds limit only the **start** of a session, not its length. And the app can change the settings after it has connected, including the instructions. So the prompt isn't a wall. Permissions and tools must live on the server.

### Tools on the server

The app reports the id of its call, and your server joins the same session:

```python
import json


async def serve_tools(call_id: str, user_id: int) -> None:
    async with client.realtime.connect(call_id=call_id) as session:
        await session.session.update(session={"type": "realtime", "tools": TOOLS})
        async for event in session:
            if event.type != "response.done" or event.response.status != "completed":
                continue  # an interrupted answer may hold half a tool call
            calls = [i for i in event.response.output or []
                     if i.type == "function_call"]
            for call in calls:
                result = await run_tool(user_id, call.name, json.loads(call.arguments))
                await session.conversation.item.create(item={
                    "type": "function_call_output",
                    "call_id": call.call_id,
                    "output": json.dumps(result),
                })
            if calls:
                await session.response.create()  # now speak about the result
```

Before you join, check that this call id belongs to this user. It comes from the app, so it's only a claim.

For the other providers, as of December 2026:

- **Gemini**: `client.aio.live.connect(model="gemini-live-1", ...)` over a WebSocket. It takes 16-bit PCM audio and returns 24 kHz. Interruptions are reported by the server, and pending tool calls are cancelled.
- **Claude**: has no audio input or output in its API. Use it as the text model in a pipeline.

## Cost

Voice is billed by minute or by audio tokens. Published prices in December 2026:

| Part | Price per minute |
| --- | --- |
| OpenAI `gpt-live-transcribe` (speech to text) | about $0.017 |
| OpenAI `gpt-live-1.2` (full duplex) | $0.05 while active, $0.02 on standby |
| Gemini `gemini-live-1` | about $0.005 heard, $0.018 spoken |

For GPT-Live, the background model is extra. For each design, the phone line comes on top, and it can cost as much as the AI.

Three cost traps are special to voice. Silence costs money when the session stays open, so end it after a clear goodbye and after a long silence. Sessions also have hard limits: 60 minutes for OpenAI's Realtime API. And one person who talks to the bot for an evening is expensive, so set a limit of minutes per number and day.

## Privacy of voice

A recording holds more than words: the voice itself, people in the background, a crying child, an address said by accident.

- **Say it at the start**: "You're speaking with an AI assistant." In the EU, this is a legal duty. If you record, say that as well, before the recording starts, and offer another way. The rules differ by country, and some need the agreement of everyone on the call.
- **Don't record by default.** Most features need the transcript for some days, not the audio for ever.
- **Card numbers** never go through the assistant. Transfer to a payment system, or send a link.
- **Calling people** is a different case from being called. In the USA, the rules for robocalls also cover AI voices, so you need the person's consent first. Ask a lawyer before you build outgoing calls.
- **Copying a real person's voice** needs that person's clear permission.

## Pitfalls and interview traps

> [!TRAP]
> **Taking your chat bot and adding a voice.** Bullet points read aloud, a 90-word answer, a link spelled letter by letter. Voice needs its own prompt, shorter answers and its own tests.

> [!TRAP]
> **Testing with a good microphone in a quiet room.** Real callers stand at a bus stop with 8 kHz phone audio. Use recorded noise, accents and old phones in your test set.

> [!TRAP]
> **Acting on something you only heard.** "Fifteenth" was "fiftieth". Repeat the value, wait for a yes, and only then book.

> [!TRAP]
> **Running tools in the app.** The user controls the app, and can call any tool with any value. The server must own the tools and the permissions.

> [!TRAP]
> **Measuring only the model's speed.** The caller feels the time from the last word to the first sound. That includes turn detection, which is often the largest part.

## Interview questions

### Q1. Explain the two main ways to build a voice assistant.

A pipeline has three steps: speech to text, a text model, text to speech. A speech-to-speech model does it in one: audio in, audio out.

The pipeline gives control. I see the text between the steps, I can check it, change one part, and reuse a tested text bot. It loses the tone of the voice, and I must work hard on the delay.

The speech model is fast and natural, and it hears hesitation or laughing. But it's harder to check what it will say, and harder to find out why something went wrong.

For a shop or a clinic with exact facts, I'd start with the pipeline. For language practice, with the speech model.

### Q2. Why is latency so important in voice, and what is a good target?

Because silence has a meaning. After one or two seconds, people think that the line is dead. They say "hello?", and now the assistant is interrupted by its own slowness.

I aim for about one second from the last word of the caller to the first sound, measured at p95 and not only on average.

Everything must stream. I start speaking after the first sentence, use a small model with low effort, and load known data when the call begins. If a tool needs longer, the assistant says that it's checking. That isn't a trick, it's what a person does as well.

### Q3. How does the system know that a person has finished speaking?

The basic way is voice activity detection: if there is silence for about half a second, the turn is over. It's simple, but it can't tell a thinking pause from the end.

Semantic turn detection also looks at what was said. "My address is" is clearly not finished, so it waits longer.

I choose the values by situation. After a yes-or-no question I can answer quickly. When somebody reads out a number, I wait longer. I measure two things together: the delay, and how often we interrupt people. Improving only one of them makes the other worse.

### Q4. The user interrupts the assistant. What has to happen?

Stop the sound within a few hundred milliseconds. That includes audio that is already in the buffer of the device or the phone provider, because models produce sound faster than it's played.

Then cancel the running answer, so it doesn't cost more. And cut the history to what the person really heard. Otherwise the model believes that it has said things that nobody listened to.

Two details: echo cancellation must be on, or the assistant interrupts itself. And a short "mhm" shouldn't stop it, so I wait for a bit of real speech.

A tool that has already changed something isn't undone by an interruption. The assistant has to know that and say it.

### Q5. WebRTC or WebSocket?

WebRTC between an app or a browser and the service. It was made for live audio: a lost packet is skipped, the quality adapts to the network, and echo cancellation works well with it.

WebSocket between servers, where the network is good. It's simple, and I have the audio in my hands. On a mobile network, TCP waits for lost packets, so the sound stops and then arrives late.

For phone calls, it's either SIP directly to the model provider, or a media stream over a WebSocket from the phone company to my server.

### Q6. What is wrong with this design?

```text
Mobile app -> connects to the voice API with our API key
- records everything, uploads the audio to our bucket for "later analysis"
- the model gets the tools find_order(phone) and change_address(phone, address)
- the app runs the tools against our REST API
- prompt: "Only help with the caller's own orders."
```

The API key is in the app, so anybody can take it. A short-lived token from our server fixes that.

The tools take the phone number as a parameter, and the app runs them. So a modified app can read and change every customer's data. The sentence in the prompt protects nothing. Tools belong on the server, and the user comes from the login.

Everything is recorded without telling anyone, without a purpose and without an end. That's a legal problem on the first day. I'd keep the transcript for a short time, with a clear notice.

### Q7. How do tools work in a voice conversation?

Technically as in text: the model asks for a call, my server runs it and returns the result. The differences are time and hearing.

A tool that takes three seconds needs a short sentence before it. Results must be short: one or two values that can be spoken, not a JSON with 40 fields.

For anything that changes data, the assistant repeats the values, "Tuesday the ninth at ten, right?", and waits for a clear yes. Then the server acts. After that, the caller gets a text message with the details, because spoken details are forgotten.

And if the caller interrupts during the tool, the tool's result must still be processed correctly.

### Q8. How do you test a voice assistant?

In layers. The logic, such as turn end, history after an interruption and tools, has normal unit tests without audio.

The content is tested in text form. I use a text test set on the same prompt and tools, because it's cheap and quick.

Then audio: recorded or synthetic calls with noise, accents, 8 kHz quality, long pauses and interruptions. I check the result in the database, not the exact words. For the speech recognition alone, I measure the word error rate, and separately how many names and numbers are right.

At the end, real calls with colleagues. And in production I look at the delay at p95, interruptions by mistake, transfers to a person, and calls where people hang up early.

### Q9. How do you deal with names, numbers and addresses?

I assume that they'll be misheard. On a phone line, some letters and numbers sound almost the same.

First I avoid asking. If the caller's number belongs to one open order, I offer: "Is it about the blue city bike?" Second, I use the keypad for order numbers. Third, I give the speech recognition a list of expected words: our brands, streets, staff names.

Then I compare with real data. If the order number 4815 doesn't exist, but 4850 does, the assistant can ask. It must not guess silently.

For a new name or address, the best way is to send a link by text message and let the person type it.

### Q10. (Senior) The shop owner wants to replace the whole phone service with AI next month. What do you advise?

I'd start with the calls that nobody answers today. The assistant picks up after 20 seconds or when the shop is closed. There the alternative is a lost call, so even a simple assistant is a gain, and the risk is small.

It does two things well: the status of a repair, and a request for an appointment, which the shop confirms. Everything else becomes a short message for the mechanic.

After four weeks we listen to a sample, with permission, and look at the numbers: solved calls, people who hang up, wrong information. Then we decide about more.

And there must always be a way to a person. Some people can't or don't want to talk to a machine, and they are customers, too.

### Q11. (Senior) Users complain that the assistant "always interrupts". Average latency is excellent. What happened?

Probably those are two sides of one setting. Somebody made the silence time shorter to get a good latency number, and now the system answers in every thinking pause.

I'd listen to 20 of these calls and mark the reason. There are three typical ones: a silence time that is too short, noise that ends or starts a turn, and an echo, where the assistant hears itself. They need different cures.

For the first, I'd use semantic detection and longer waiting after questions where people have to look something up. I'd also add "interrupted the caller by mistake" to the dashboard, right next to latency. The team improved the number that it could see. So the lasting fix is to show both.

### Q12. (Senior) Pipeline or speech model for a company with strict rules about what may be said?

The pipeline, because there is a moment where the answer exists as text and hasn't been spoken yet. There I can check it: amounts against the database, forbidden promises, required sentences. For critical parts, code can speak a fixed text, and the model only chooses which one.

The price is time. If I check sentence by sentence, I need perhaps 100 or 200 ms more, so the checks must be simple code and not another large model.

I'd store the transcript with the version of prompt and model, because an audit asks "what exactly did it say?".

If the company also wants a very natural voice, a speech model could do the friendly parts and hand over to the controlled flow. But this mix is more work, so I'd need a good reason for it.

> [!SENIOR]
> Say clearly where voice is the wrong choice: long lists, comparing prices, anything with a password, noisy places. A text message with a link often solves the caller's problem faster than the best assistant.

## Problem solving

### Problem 1: Measure the speech recognition

Word error rate (WER) is the number of wrong, missing and extra words, divided by the number of words that were really said. Write it. Then show why it isn't enough for the bike shop.

#### Solution

It's the edit distance on words, a classic table problem:

```python
def word_errors(said: str, heard: str) -> float:
    a, b = said.lower().split(), heard.lower().split()
    row = list(range(len(b) + 1))
    for i, word in enumerate(a, start=1):
        above_left, row[0] = row[0], i
        for j, other in enumerate(b, start=1):
            cost = min(row[j] + 1, row[j - 1] + 1, above_left + (word != other))
            above_left, row[j] = row[j], cost
    return row[-1] / len(a)


said = "hello um can I bring the bike on the fifteenth please"
short = "hello can I bring the bike on the fifteenth"
wrong_day = "hello um can I bring the bike on the fiftieth please"
print(round(word_errors(said, short), 2))
print(round(word_errors(said, wrong_day), 2))
```

```text
0.18
0.09
```

The first text has the higher error rate, but it's perfect for the task: only "um" and "please" are missing. The second has a lower error rate and books the wrong day.

So measure WER to compare speech models, and next to it the share of calls where day, number and name are right. The second number decides about the product.

### Problem 2: What does the assistant cost?

600 calls per month, 2.5 minutes each. The caller speaks 40% of the time, the assistant 45%, the rest is silence. Suppose a phone line costs $0.01 per minute. Compare a full duplex model at $0.05 per minute with a model that costs $0.005 per minute heard and $0.018 per minute spoken. Assume that the second one bills the whole call as "heard".

#### Solution

```python
minutes = 600 * 2.5
phone = minutes * 0.01
per_minute = minutes * 0.05
by_audio = minutes * 0.005 + minutes * 0.45 * 0.018
for name, model in (("price per minute", per_minute), ("price by audio", by_audio)):
    total = model + phone
    print(f"{name}: ${total:.2f} per month, ${total / 600:.3f} per call")
```

```text
price per minute: $90.00 per month, $0.150 per call
price by audio: $34.65 per month, $0.058 per call
```

Both are small next to the value of 600 answered calls. So the price shouldn't decide here. Compare how often each one solves the call, and add the cost of the failures: a call that ends at a person costs several minutes of work.

The assumption about "heard" matters. An open microphone sends silence as well, and it can be billed. Read this in the price list, and check it with ten real calls before you make an offer.

## Recap

- Pipeline for control, speech model for natural talk, full duplex for listening while speaking.
- About one second from the last word to the first sound. Everything streams.
- The end of a turn is a trade between waiting and interrupting. Measure both.
- After an interruption: stop the sound, cancel the model, keep only what was heard.
- WebRTC for apps, WebSocket between servers, SIP or media streams for phones.
- Tokens, tools, limits and permissions live on the server. The prompt isn't a wall.
- Write for the ear, repeat important values, use the keypad and text messages.
- Test with noise, accents and phone quality, and check the result, not the words.
- Say that it's an AI, ask before you record, and keep as little audio as possible.
