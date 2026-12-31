---
title: "Voice Agents on the Phone"
summary: "The phone side of a voice agent: what happens before hello, who holds the sound, call events that arrive late, transfers that really reach a person, lines, outgoing calls, and a phone that still rings when your service is down."
level: senior
tags: [ai, voice, telephony, sip, webhooks, reliability]
checked: 2026-12-31
---

## Overview

The dashboard of a piano workshop shows three successful transfers in 80 seconds:

```text
16:02:10  call 1  from +441632960041  "I'll put you through to the workshop."
16:02:14  call 1  transferred
16:02:41  call 2  from +441632960041  "Hello, this is the assistant of ..."
16:02:50  call 2  transferred
16:03:17  call 3  from +441632960041  "Hello, this is the assistant of ..."
16:03:30  call 3  transferred
```

It was one woman with one question. Nobody picked up. The workshop's line forwards unanswered calls to the assistant, so she was greeted a second and a third time. Then she gave up. "Transferred" only meant that the phone company had accepted the request.

Excellent speech doesn't help here. The problem is in the **phone network**. A phone call is a connection that belongs to several companies, and your program is one guest on it. They tell you later what happened, sometimes twice, sometimes in the wrong order.

The Voice and Realtime Assistants topic covers the sound, the one-second budget and interruptions. This page covers the call itself. Interviewers ask three things: how a call reaches your code, how it reaches a person, and what the caller hears when your code is down.

## How it works under the hood

### What happens between dialling and hello

You rent a phone number from a **phone provider**, a company that connects the telephone network with the internet. Twilio is one. Between providers and servers, calls are managed with **SIP**, a text protocol that looks a lot like HTTP. The sound travels separately, in small packets.

```mermaid
sequenceDiagram
  participant C as Caller
  participant P as Provider
  participant Y as You
  C->>P: dials, SIP INVITE
  P->>Y: webhook, new call
  P-->>C: ringing
  Y-->>P: connect to the agent
  P-->>C: answered
  C->>Y: sound in both directions
```

Three details matter in practice:

- **You decide when to answer.** Until then the caller hears ringing, and usually nobody pays for talking time. One or two rings are a free moment to load the customer's open orders.
- **You have a deadline.** The provider waits for your webhook only for a limited time. At Twilio the hard limit is 15 seconds (December 2026). Then it tries a fallback, if you have set one.
- **You can say no.** "Busy" is better than answering and saying nothing.

A call has several **legs**: caller to provider, provider to your agent, provider to the front desk. A transfer adds one leg and removes another.

### Who holds the sound?

This first design decision also decides what breaks, and how.

| | Media stream | SIP to the model provider |
| --- | --- | --- |
| Path of the sound | Through your server | Past your server |
| You write | Buffers, timing, interruptions | Accept, tools, transfer, end |
| Recording, own checks on sound | Easy | Through the providers |
| Your server dies | The sound stops | The model may talk on, without tools |

With a **media stream**, the phone provider opens a WebSocket to your server, and each packet passes through your code. With **SIP**, the phone provider connects the call directly to the model provider. A **SIP trunk** is the permanent connection between two phone systems that carries many such calls. Your server gets a webhook, accepts the call, and controls it through a second connection.

The last row surprises people. With SIP, the sound doesn't need your control server. So its crash can leave a friendly voice on the line that can't book anything. OpenAI's SIP guide doesn't say what happens then (December 2026), so stop the server in a test call and listen. A new process must be able to join the running call again, or end it.

And if the model provider is down, your webhook may never come. That fallback belongs to the phone provider's trunk.

A ready-made voice platform hides both, for a price per minute. Whatever you choose, the number should be in the client's name, not in yours or the platform's.

### A call is a row, and the events come late

The provider reports each step to your status address: initiated, ringing, answered, completed. Each report is a separate HTTP request. So they can arrive in the wrong order, and a retry can bring one twice. A handler that saves "the last status that arrived" will show ended calls as running, and after a week your page says that 40 calls are open.

Treat the events as facts with a number:

- Save each one once, under call id and sequence number.
- Calculate the state from the highest number, not from the arrival time.
- Answer the webhook at once. Put the slow work, such as the summary, into a queue.
- Ask the provider's API about any call that seems to run too long. Some events never arrive.

Check the signature first. The GraphQL, gRPC and Webhooks topic shows how.

### Getting to a person

| Transfer | What happens | Good for |
| --- | --- | --- |
| Cold | You hand over and leave | A line that is always answered |
| Warm | You ring the desk first, the caller waits with you | Everything else |
| Call back | A task with a time, no transfer | Nobody is there |

A **cold transfer** with SIP is a request called `REFER`: "please call this other number instead of me". The first positive answer means only "I'll try". The result comes later in separate messages, or it never reaches you.

A **warm transfer** keeps the caller with you until a person has really said yes. The important trick is one key: the desk's phone rings, a voice says "A customer has a question about order 4815, press 1 to take the call", and only the key connects them. A colleague's voicemail also "answers" a call, but it never presses 1.

The person sees a small card before the phone rings: number, wish, what was done, what was promised, and "identity: not checked". Without that last line, the colleague believes that the machine has checked it.

After the connection, take the agent and the transcription off the line. The caller now expects a private talk.

### The phone must still ring somewhere

Your service will be down one day. Plan for it in layers, and each layer must work without the one before it:

| What fails | Who notices | What the caller gets |
| --- | --- | --- |
| Model or speech service | Your code | Recorded sentence, then the desk |
| Your server | Phone provider | Fallback rule that lives **at the provider** |
| Phone provider | The client's own phone company | The desk's own line |

The second row is a small fixed instruction stored at the provider: play this sentence, ring this number, then voicemail.

For the last row, the setup matters more than any code. **Leave the public number where it is**, in the client's phone system. Let the desk ring first, and forward only unanswered calls to you. Then a failure on your side costs only calls that would have been missed anyway. And the client can switch you off alone.

```mermaid
flowchart TD
  A["Public number"] --> B{"Desk answers in 20 s?"}
  B -->|yes| C["Person"]
  B -->|no| D["Agent"]
  D -->|wants a person| E["Direct line, no forwarding"]
  E -->|no answer| F["Call back task"]
```

The box "no forwarding" is the fix for the piano workshop. As a second lock, offer a call back in place of a transfer if the same number was transferred a few minutes ago.

### Keys, music and dropped calls

**Keys.** The tones of the keypad are called **DTMF**. Your code gets them as events, one digit at a time. So you need an end: a fixed length, the `#` key, or three seconds without a key. Stop the agent's speech at the first digit. And remember where digits land: a PIN or a card number can end up in your event log, so don't ask for those at all.

**Music.** Callers put *you* on hold too. Then the model answers a pop song, and you pay. After two questions without a useful answer, say goodbye and hang up.

**Dropped calls.** A tunnel and a normal goodbye often look the same: the call is "completed". So don't try to guess the reason. Save each confirmed step at once. If the same number calls again within ten minutes, ask "Were we cut off?" and offer to go on. Don't read out details, because the same number isn't yet the same person.

### Caller ID proves nothing

The number on the display is a field that the calling side fills in. In some countries, such as the USA and France, phone companies sign it, with a system called STIR/SHAKEN. The best level, A, says: the first phone company knows this customer, and the customer may use this number. It doesn't say who is holding the phone. Calls from abroad or over old lines often carry a weak level or none.

So use the number as a **hint**: load data early, offer "Is it about the piano?". For anything private, check the person, as in the Getting Things Done by Voice topic.

### Outgoing calls

**Consent.** In the USA, an AI voice counts as an "artificial voice" since a decision of the telephone authority (FCC) in February 2024. Such calls to mobile phones need the person's agreement first. For advertising, the FCC's rule wants it in writing. In February 2026 a federal appeals court (Fifth Circuit: Texas, Louisiana, Mississippi) rejected that rule and accepted spoken consent. Courts elsewhere may still apply it, so written consent is the safe plan. The EU and the UK ask for prior consent for automated advertising calls. A lawyer checks each campaign.

**Who picked up?** Providers can guess: person, machine, fax, unknown. The guess takes a few seconds of listening, and it's sometimes wrong. Treat "unknown" as a person and start to speak. After three seconds of silence, many people hang up.

**What to say to a machine?** Almost nothing: who called, please call back. A voicemail may be heard by the whole family, so no reason, no diagnosis, no amount.

**When and how often?** Local time of the person, a maximum of attempts, and one "never again" list that every campaign reads right before the call.

### Recording

Some places need the agreement of everyone on the line, such as California for confidential calls and calls with mobile phones. In Germany, recording a private conversation without permission can be a crime. So the sentence comes **before** the recorder starts, and "no" leads to a call without recording. After a transfer, the client's employee is recorded too.

## Code examples

### Events in the wrong order

The provider sends four events. The third and the fourth arrive swapped, and one comes twice:

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE call_event (call_id TEXT, seq INT, status TEXT,
                         PRIMARY KEY (call_id, seq));
CREATE TABLE last_seen (call_id TEXT PRIMARY KEY, status TEXT);
""")

def receive(call_id: str, seq: int, status: str) -> None:
    db.execute("INSERT INTO last_seen VALUES (?, ?) ON CONFLICT (call_id) "
               "DO UPDATE SET status = excluded.status", (call_id, status))
    db.execute("INSERT OR IGNORE INTO call_event VALUES (?, ?, ?)",
               (call_id, seq, status))

for seq, status in ((0, "initiated"), (1, "ringing"), (3, "completed"),
                    (2, "in-progress"), (2, "in-progress")):
    receive("CA1", seq, status)

print("last arrival:", db.execute("SELECT status FROM last_seen").fetchone()[0])
print("highest seq: ", db.execute(
    "SELECT status FROM call_event WHERE call_id = 'CA1' "
    "ORDER BY seq DESC LIMIT 1").fetchone()[0])
```

```text
last arrival: in-progress
highest seq:  completed
```

The first table shows a call that will run for ever. If your provider sends no sequence number, use its time stamp, and let an end state always win.

### A transfer that only counts when a person says yes

The desk's phone is a fake here. It returns the key that was pressed. One second is shortened to 10 ms:

```python
import asyncio

async def transfer(desk, caller_left: asyncio.Event, ring_s: float = 20) -> str:
    """The caller stays with us until somebody at the desk presses 1."""
    ringing = asyncio.create_task(desk())
    leaving = asyncio.create_task(caller_left.wait())
    await asyncio.wait({ringing, leaving}, timeout=ring_s / 100,
                       return_when=asyncio.FIRST_COMPLETED)
    for task in (ringing, leaving):
        task.cancel()                       # also stops the ringing at the desk
    key, left = await asyncio.gather(ringing, leaving, return_exceptions=True)
    if left is True:
        return "caller gone: write a call back task"
    return "connected" if key == "1" else "nobody: offer a call back"

def desk(after_s: float, key: str | None):
    async def ring() -> str | None:
        await asyncio.sleep(after_s / 100)
        return key
    return ring

async def main() -> None:
    stays = asyncio.Event()
    print("person   ", await transfer(desk(6, "1"), stays))
    print("voicemail", await transfer(desk(15, None), stays))
    print("no answer", await transfer(desk(60, "1"), stays))
    hangs_up = asyncio.Event()
    asyncio.get_running_loop().call_later(0.08, hangs_up.set)
    print("impatient", await transfer(desk(15, "1"), hangs_up))

asyncio.run(main())
```

```text
person    connected
voicemail nobody: offer a call back
no answer nobody: offer a call back
impatient caller gone: write a call back task
```

Four endings, one success. Teams often forget the last case: the caller hangs up, and the desk's phone goes on ringing with nobody behind it.

### How many lines for twenty calls at once?

Little's law gives you the **average** number of parallel calls. Callers don't arrive evenly, so planning for the average means that many hear "busy". The phone industry has had a formula for this since 1917, called Erlang B: the chance that all lines are taken.

```python
def all_busy(load: float, lines: int) -> float:
    """load: average number of calls at the same time, in the busiest hour."""
    chance = 1.0
    for n in range(1, lines + 1):
        chance = load * chance / (n + load * chance)
    return chance

for lines in (8, 10, 12, 14, 16):
    print(f"{lines} lines: {all_busy(8, lines):.1%} hear busy")
```

```text
8 lines: 23.6% hear busy
10 lines: 12.2% hear busy
12 lines: 5.1% hear busy
14 lines: 1.7% hear busy
16 lines: 0.5% hear busy
```

With an average of 8, eight lines turn away almost a quarter of the callers. Double the average brings it under one percent here. Bigger lines need a smaller extra share. The formula assumes that calls come independently. After a mass text message or a power cut they don't, so also decide what caller number 17 gets: the desk, or an honest sentence and a call back.

## Pitfalls and interview traps

> [!TRAP]
> **Counting "transferred" as solved.** The status says that a request was accepted. Count a transfer when a person has taken it, and look for the same number calling again within ten minutes.

> [!TRAP]
> **A loop between two forwards.** The desk forwards unanswered calls to the agent, the agent transfers to the desk. Transfer only to a line without forwarding, and test it with nobody at the desk.

> [!TRAP]
> **Letting the caller choose the number to dial.** "Please call me back on this number" can be an expensive foreign number that shares its income with a fraudster. The agent never dials or texts a number from the conversation without rules: allowed countries, a limit per day, no premium numbers. Set the country limits at the provider too.

> [!TRAP]
> **A fallback that needs you.** A backup address on the same server fails at the same moment. Switch your service off in a test hour and call the number. Repeat it after each change at **any** of the companies: none of your deploys shows that somebody changed a forwarding rule.

> [!SENIOR]
> Ask the client one question before the design: "If we are gone for a day, what should a caller hear?" The answer decides who owns the public number, who can switch the agent off, and how much reliability work is worth paying for.

## Interview questions

### Q1. What happens between dialling a number and the first word of a voice agent?

The telephone network finds out which provider holds the number and sends it a call request, with a protocol called SIP. The provider looks up what to do with this number and sends a webhook to my server. The caller hears ringing in the meantime.

My server checks the signature and decides: connect to the agent, to a person, or reject. Only when the call is answered does the sound start, in both directions, and usually also the cost.

While the phone rings once, I load the customer record by number and connect to the speech service. So the greeting comes without delay.

If my webhook is down, the provider goes to a fallback rule, which must not depend on my server.

### Q2. Would you stream call audio through your own server, or connect the phone line directly to the model provider?

I decide by what I must control. If the sound runs through my server, I can mix my own services, check each sentence before it's spoken, record, and change a supplier. In exchange I own buffers, timing and interruptions, and my server is in the way of every packet.

With a direct SIP connection, the two providers handle the sound. I accept the call, run the tools and transfer. That's much less code.

The failure is different too. In the first design, a crash of my server ends the sound, and the provider can go on with a step that I stored there. In the second, the model may go on talking without tools. I'd test that, and I need a new process that finds running calls and joins or ends them.

### Q3. Explain cold and warm transfer. Which one do you use for an AI agent?

In a cold transfer, the agent sends the call to another number and leaves. If nobody answers there, the caller has lost both.

In a warm transfer, the caller waits with me while I ring the colleague. I tell the colleague in one sentence what it's about, and they press a key to accept. Then I connect both and leave. If nobody accepts within, say, 20 seconds, I go back to the caller and offer a call back at a definite time.

For an agent I use the warm one, because the machine can't know if somebody is at the desk. The key is important: a voicemail also answers, but it doesn't press 1.

The colleague sees a small card: the wish, what was done and promised, and whether the identity was checked.

### Q4. What is wrong with this handler for call status events?

```python
@app.post("/telephony/status")
async def call_status(request: Request):
    form = await request.form()
    call = await calls.get(form["CallSid"])
    call.status = form["CallStatus"]
    if call.status == "completed":
        await send_summary(call)                    # about 20 seconds
        await add_minutes(call.customer, form["CallDuration"])
    await calls.save(call)
```

First, there's no signature check, so anybody can end calls and create costs.

Second, it trusts the order of arrival. Events are separate requests, so "answered" can come after "completed" and overwrite it. Third, an event can come twice. Then the customer gets two summaries and pays twice. I'd store events under call id and sequence number, and derive the state.

Fourth, 20 seconds of work inside the webhook. The provider gives up earlier and may try again. I'd save, answer, and let a queue do the rest.

And if the status arrives before my code has created the call, `call` is `None`. The first event should create the row.

### Q5. A caller's number matches a customer in your database. What may the voice agent do with that?

Use it as a hint, not as proof. The calling side sets this number, and it can be faked. In the USA and France it's often signed, but even the best level says that the customer of that phone company may use the number. It doesn't say who is speaking. In a family or an office, several people share a phone.

So the agent may load the record early and offer a harmless guess: "Is it about your repair?"

It doesn't read out an address, an amount or a diagnosis, and it doesn't change anything that hurts the customer. For that I need a real check, for example a confirmation in the app or a code to the number we already have.

I store "number matches" and "identity checked" as two different fields.

### Q6. Your voice service crashes on a Monday morning. What do callers hear, and why?

It depends on what I've prepared outside my own system. If nothing is prepared, they hear ringing, then an error message or a dead line.

If only the model fails, my server plays a recorded sentence and rings the desk. If my server is gone, the phone provider doesn't get an answer to its webhook. It runs a fixed instruction that is stored there: short announcement, ring the desk, then voicemail.

If the phone provider itself is down, my number is dead. So for a small business I leave the public number with its own phone company, and only unanswered calls are forwarded to me. Then the desk rings as before.

I test this each quarter: switch the service off for ten minutes and call.

### Q7. On average you have 20 calls at the same time in the busiest hour. How much capacity do you plan?

More than 20, because an average hides the peaks. With random arrivals and 20 lines, about one caller in six would find everything busy. There's a classic formula for this, Erlang B. For under one percent I need about 30 lines.

Then I look for the smallest limit in the chain: calls at the phone provider, streams at the speech service, sessions at the model, and what my own processes can carry. The lowest number is my capacity.

I plan the case above the limit too. Caller 31 goes to the desk or gets a clear message and a call back. I reject before the agent answers.

After a newsletter or a storm, calls come together, and the formula is too optimistic.

### Q8. A client wants the AI agent to call 5,000 old customers about a new offer. What do you say? (Senior)

First: show me the consent. In the USA, an AI voice counts as an artificial voice, and the FCC's rule asks for written agreement to advertising calls with it. One appeals court accepted spoken consent in 2026, but only for its own states, so I'd plan with written. In the EU and the UK, automated advertising calls need prior consent as well. A lawyer has to confirm it for each country.

If the consent is there, I start with 50 calls. The agent says in its first sentence who is calling and that it's an AI. "Please don't call again" works at any moment, and it stops every campaign, not only this one.

Often I'd suggest an email with "Call me about this". Then customers start the call.

### Q9. The call breaks off in the middle of a booking. What should your system do? (Senior)

It should be in a clear state without the caller. So I ask what had been confirmed. If the person had said yes to the full details, my code finishes the booking and sends a text message. If not, nothing is booked, and the reserved slot becomes free after a short time.

A step that was running when the line dropped is finished or checked, never left open. The speech part is cancelled, but the tool call isn't killed halfway.

If the same number calls back within ten minutes, the agent asks: "Were we cut off?" It offers to go on, but doesn't read out private details.

I also count calls that end without a goodbye and without a result. If this number jumps after one of our releases, it's our problem and not bad reception.

### Q10. The phone bill of your voice agent is ten times higher this week, but the number of incoming calls is normal. What do you check? (Senior)

I sort the bill by direction and country. My first suspicion is outgoing traffic: calls or text messages to expensive foreign numbers. That's an old fraud. Somebody makes a system dial numbers that pay them a share. A voice agent with a "call me back" or "text me the link" tool is an easy target.

I stop it at the provider first: outgoing calls only to our countries, with a daily limit. Then I look for the conversations behind them.

If it's not that, I check long calls: an agent that talks to hold music, or two forwards that call each other.

The lasting fix is in code, not in the prompt. A number from a conversation passes an allowed list of countries, a limit per caller and a limit per day. An alert watches the cost per hour.

### Q11. During a call, the caller says that somebody has collapsed. The client asks if the agent can connect to the emergency services. What do you answer?

No, and I'd explain why. When a call goes out through our phone provider, the emergency centre may see the address of the office or nothing useful. The caller's own phone usually gives a much better location. The transfer also costs time and can fail.

So the agent stops everything else and says one fixed sentence: hang up now and call the emergency number from your own phone. The text comes from code, was approved by the client and exists in each language. The model doesn't write it and asks no medical questions.

If our system replaces the company's phones, employees must still be able to call the emergency number directly. That needs a registered address and a test that the provider allows, such as the number 933 in the USA.

## Problem solving

### Problem 1: Review a reminder campaign

A colleague's plan for appointment reminders. What do you change?

```yaml
numbers: all patients with an appointment tomorrow
start: "06:00 UTC"
parallel_calls: 200
on_no_answer: retry every 10 minutes
on_voicemail: "Hello {name}, your {treatment} is tomorrow at {time}."
on_answer: "Hello {name}, your {treatment} is tomorrow at {time}. Press 1 to cancel."
```

#### Solution

- **Time.** 06:00 UTC is too early in much of Europe. Use the person's local time, for example 10 to 18.
- **Voicemail.** Name and treatment for everybody who listens. Say only who called and where to call back.
- **The answer has the same problem.** A child may pick up. First ask: "Am I speaking with Maria?" Even then, leave the treatment out.
- **It doesn't say that it's an AI,** and there's no way to a person or to "no more calls".
- **Retry every ten minutes, for ever.** Two attempts, some hours apart, then a text message.
- **200 at once.** Many patients call back, and the front desk gets it all ten minutes later.
- **"Press 1 to cancel"** cancels by accident. Ask for a second yes.

And would a text message do? Then call only the people who haven't answered it. For health data and consent, the clinic asks its lawyer.

## Recap

- A call belongs to several companies. Draw its legs, and ask who holds the sound.
- Status events come late and twice. Store them by call and sequence number, and derive the state.
- "Transferred" means that somebody accepted a request. A transfer counts when a person presses the key.
- Transfer only to a line that never forwards back to the agent.
- The phone must ring without you: fallback stored at the provider, public number with the client, a drill each quarter.
- Plan lines for the peak, not for the average, and decide what the caller above the limit hears.
- Caller ID is a hint. Even a signed number doesn't say who is holding the phone.
- Outgoing calls need consent, local time, neutral voicemails and one common "never again" list.
- A number spoken in a call is untrusted input. Limit countries, amount and cost before you dial it.
