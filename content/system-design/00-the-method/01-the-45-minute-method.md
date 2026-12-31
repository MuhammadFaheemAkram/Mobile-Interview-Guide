---
title: The 45-Minute Method
summary: "Six steps with a clock, one drawing that holds the app and its server, and what a mid-level, senior and staff answer sounds like."
level: senior
tags: [system-design, interview, framework, trade-offs]
checked: 2026-12-23
---

## Overview

> "Design an app that lets people track their parcels, and tell them when something changes."

Two candidates get this question. One draws screens and a local database, the other services and a queue. Both hear: "The push about parcel 7 never arrived. How does the phone find out?" Neither can say. In both drawings, the line between the phone and the server only says "API".

That line is the idea of this whole section: **one system, where the phone and the server each keep a promise to the other**. Your platform's pages go deep into the app, the Python pages into the server. Here you join them.

The six steps always come in the same order.

| Step | Clock | You finish with |
| --- | --- | --- |
| 1. Requirements | 0 to 6 | What is in, what is out, three targets |
| 2. Estimates | 6 to 9 | Three numbers, and what each one decides |
| 3. The contract | 9 to 17 | Calls, ids, order, errors |
| 4. The drawing | 17 to 26 | App and server on one picture, one action traced |
| 5. Deep dives | 26 to 39 | Two hard parts solved |
| 6. Wrap-up | 39 to 45 | What breaks, how you ship it, what you gave up |

The [timed round](/system-design/round) on this site uses the same six steps and the same clock.

> [!TIP]
> Say the plan before you start: "I'll take a few minutes for scope and numbers, then agree the contract between the app and the server, draw both sides, and spend most of the time on the two hardest parts. Does that work for you?" It takes ten seconds, and you are now leading the round.

## The six steps

### Requirements: ask what changes the design

Ask a question only if its answer would change your drawing. For the parcel app:

| You ask | They answer | What it changes |
| --- | --- | --- |
| Who changes the status? | Couriers' own systems | Status comes in from outside, late and out of order |
| How fast must people know? | Within a minute | Push is enough, no live connection |
| Does it work offline? | Show the last known status | A small local copy, no offline editing |
| How many parcels? | 3 million on the way at once | Decides the estimates |

Then write three short lists: what it does, how well it does it, and what you leave out. "How well" needs numbers: "the list opens in under a second, also offline", "a change reaches the phone within a minute", "a status never goes backwards".

Say the out of scope list aloud: "I'm leaving out payments, returns and the courier's app." It shows that you saw them.

> [!NOTE]
> If the answer is "you decide", decide and write it down. Waiting for perfect requirements looks junior. A stated assumption can be corrected in one sentence.

### Estimates: three numbers, three decisions

A number is only useful if it decides something. So say it in one breath: number, then decision.

- 3 million parcels, about 5 changes each over 3 days: 5 million changes a day, about **60 a second**. *One Postgres can take that.*
- Everybody opens the app 3 times a day, 2 million people: 6 million opens, about **70 a second**, perhaps 300 at the evening peak. *One small service. A cache is a comfort here, not a need.*
- One change is about 300 bytes. *The phone can keep every parcel it ever had. No clean-up logic.*

Three quick rules do most of the work: a day is about 100,000 seconds, a million a day is about 12 a second, and the peak is 2 to 5 times the average. The Estimates page has the rest.

### The contract: where the two sides meet

This is the step that most candidates skip, and it is the one that shows you have shipped an app **and** lived with its server. The contract is more than a list of calls. It answers five questions:

1. **What are the calls?** Three to five, with their important fields.
2. **Who makes the id?** If the user creates something, the phone makes it, so a retry can be recognised.
3. **What is the order?** A version or a sequence number from the server. Never a phone's clock.
4. **How do I catch up?** One call that says "everything after this point".
5. **What do errors mean?** Which ones to retry, which ones to show, which ones to stop on.

```http
GET /v1/parcels?after=1842
200 OK
{"changes": [{"id": "p_7", "status": "out_for_delivery", "version": 5}],
 "next": 1843, "more": false}
```

For parcels, `after` answers questions 3 and 4 at once. The phone keeps the last number it saw and asks for what is newer. If a push is lost, the next open of the app still gets everything.

> [!SENIOR]
> Old app versions stay on phones for months, and you can't roll them back. So say this sentence while you write the contract: "I'll only add fields, never change their meaning, and the app must ignore a status it doesn't know." It costs five seconds, and it is the clearest sign that you have run an app in production.

### The drawing: both sides on one picture

Draw two boxes, **App** and **Server**, and put everything inside one of them. Every arrow between the two boxes has to appear in your contract. If it doesn't, one of the two is wrong.

```mermaid
flowchart TB
  subgraph APP["App"]
    UI["Parcel list"] --> DB["Local copy"]
    DB <--> SYNC["Sync"]
  end
  subgraph SRV["Server"]
    API["Parcel API"] --> PG["Postgres"]
    W["Notify worker"] --> PG
    PG --- IN["Courier intake"]
  end
  SYNC -->|1| API
  SYNC <-->|2| W
```

Number the arrows that cross, and say what each one carries:

1. "Give me every change after 1842."
2. A push. The person reads "Parcel 7 is out for delivery". For the app it only means "look again".

Then **trace one action** with your finger, from tap to storage and back. "A courier's system tells us that parcel 7 is out for delivery. Intake checks that this isn't older than what we have, saves it, and the row gets version 5 and the next change number, 1843. The worker sends the push, and the person sees it. When the app opens, it asks for changes after 1842, writes them to the local copy, and the list redraws from there."

If a box plays no part in any story, delete it.

### Deep dives: choose the hard parts yourself

Offer two, and let the interviewer choose: "The two hardest parts are statuses that arrive in the wrong order, and telling two million phones without waking them for nothing. Which would you like first?"

A deep dive is a **mechanism**, not a product name. "We use Kafka" is a name. "Each change carries the courier's own event time, and we save it only if it is newer than the row, in one `UPDATE` with that condition" is a mechanism.

Good places to dig when app and server meet:

- **The lost answer.** The server did the work, but the phone never heard. What happens on the retry?
- **The gap.** The phone was away for two hours. How does it learn that it missed something?
- **Two writers.** A phone and a laptop changed the same thing. Who wins, and who is told?
- **The crowd.** A million phones come back at the same minute. What protects the server?

### Wrap-up: what breaks, how you ship, what you gave up

Walk along the arrows between the two boxes and ask of each one: what if it is slow, lost, or arrives twice? Then say how you would release it: behind a flag, to one percent, with one number that tells you to stop.

Finish with the price of your main decision. "I chose push plus catch-up over a live connection. It is simpler and saves battery. It costs us up to a minute of delay, and I would change my mind if people watched the courier on a map."

## Who decides what

Half of the interesting mistakes come from putting a decision on the wrong side. This table is worth learning by heart.

| Decision | Phone or server? | Why |
| --- | --- | --- |
| The id of something new | Phone | A retry must carry the same id |
| Order of events | Server | Phone clocks are wrong |
| Price, balance, permission | Server | The phone is in the user's hands |
| What the screen shows right now | Phone | It must work without an answer |
| Whether a retry is a repeat | Server | Only it knows what it has done |
| When to use the network | Phone | It knows battery, network and whether anyone is looking |
| Which feature is on | Server, with a default in the app | The app must open without an answer |

## What each level sounds like

The same question is asked at every level. What changes is how much you see before you are asked.

| Level | In one sentence |
| --- | --- |
| Mid-level | A working design for the normal case, and correct answers when asked what goes wrong |
| Senior | Brings up what goes wrong unasked, chooses the hard parts, and names the price of each choice |
| Staff | Sees past this one design: other teams, old versions, cost, how it changes over two years |

The parcel app again. Mid-level: "The app calls the API and shows the list. If the network fails, we show an error and a retry button." Senior: "The list always comes from the local copy, so an offline open looks normal. A push is only a hint, because it can be lost." Staff: "Couriers will send us bad data. I'd want one intake format that each courier is mapped to, owned by one team, and a number per courier that shows how often their events come late."

Every case in this section ends with a list for each level. The timed round uses it to score you.

## Pitfalls and interview traps

> [!TRAP]
> **Answering for one side only.** "The backend will handle that" and "the app will just retry" are the same mistake. Say what crosses the line between them: which id, which number, which error.

> [!TRAP]
> **Drawing first.** Boxes in minute two answer a question nobody asked. Interviewers often have one fact ready that breaks the obvious design, such as "groups have 100,000 members". You only hear it if you ask.

> [!TRAP]
> **Numbers without a decision.** "That's 60 requests a second" followed by silence is wasted time. Add "so one database is enough".

> [!TRAP]
> **Push as the way data travels.** A push can be late, merged with another, or never shown. Use it to say "look again". The data comes from a call that the app can repeat.

> [!TRAP]
> **Staying on the easy half.** Mobile people explain their view model for ten minutes. The interviewer has seen it on your CV. Go to the line between the app and the server, because that is where you can surprise them.

## Interview questions

### Q1. How do you spend the 45 minutes of a system design round?

I use six steps with a clock. About 6 minutes for requirements, 3 for estimates, 8 for the contract between the app and the server, 9 for one drawing with both sides, 13 for two deep dives, and 6 for failures, release and trade-offs.

The deep dives get the most time because that is where the interviewer learns the most about me. The early steps exist to reach them quickly with the right problem. I say the plan at the start, and if we fall behind, I shorten the drawing, not the deep dives.

### Q2. How is designing an app and its server together different from designing each one alone?

Alone, each side can assume that the other one behaves. Together, I have to say what happens when the message between them is lost, late or repeated.

So the contract becomes the centre: who makes the id, who decides the order, how the phone catches up, and which errors it may retry. Those answers change both sides at once. For example, if the phone makes the id of a new message, the phone needs an outbox and the server needs a unique constraint. Neither is useful without the other.

### Q3. Which requirements questions change a joined design the most?

Four. **How fresh must it be?** Seconds means a live connection, a minute means push, an hour means a refresh when the app opens. **What must work offline?** Reading needs a local copy, writing needs an outbox and a rule for conflicts. **What can never be wrong?** That part gets strict checks on the server, and the rest can be a little stale. **How big can the biggest one be?** The largest group, file or account breaks designs that work for the average.

I leave out questions whose answer wouldn't move a box.

### Q4. What belongs in the contract between an app and its server?

More than a list of endpoints. I name three to five calls, then five rules: who creates ids, what gives the order, how a client catches up after being away, what each error means for the client, and how the contract can change while old app versions are still installed.

If I get those five right, the two teams can work alone for a month. If I leave one out, it turns into a bug that neither side can fix by itself.

### Q5. Why should the server decide the order, and not the phone's clock?

Because phone clocks are wrong, sometimes by minutes, and people change them by hand. Two events from two phones can't be compared by their local times.

The server sees every change to one thing, so it can hand out a number: 1, 2, 3. That gives one order for everybody. If every change is sent, it also shows gaps: a phone that has 41 and receives 43 knows it missed one. I still keep the phone's time, but only to show it or to sort things that haven't been sent yet.

### Q6. How do you choose a deep dive when the interviewer gives you no hint?

I look for the place where a mistake costs the user something they can't get back: money, a lost message, a double booking. Then for the place where app and server can disagree. I offer two and say why they are hard, and let the interviewer choose.

I avoid diving into what I happen to know best. If my favourite topic isn't a risk in this design, ten minutes on it is ten minutes without a signal.

### Q7. The interviewer says "what if you had ten times the users?" How do you answer?

I go back to my numbers and look for the first part that breaks, instead of adding boxes everywhere. "At 60 writes a second we become 600. Postgres still takes that. Opens go from 300 to 3,000 a second at the peak, so now I add a cache for the list, or a read replica."

Then I say what doesn't change. The contract stays the same, and so does the app. That is the best part of a good contract: the server can grow behind it.

### Q8. What do you do when you don't know a technology the interviewer mentions?

I say so, and ask for the property I need. "I haven't used that database. If it gives me an atomic write on one key and reads by range, my design works the same way. If it doesn't, I'd need this other step."

Interviewers test how I think with incomplete knowledge. Pretending is the only bad answer, because the next question goes one level deeper.

### Q9. You are 30 minutes in and still drawing. How do you recover?

I stop and say it. "I've spent long enough on the overview. The most important part is what happens when the payment answer is lost, so I'll go there now and leave the profile service as a box."

Then I do one deep dive properly, not two in a hurry, and keep three minutes for the wrap-up. Noticing the time and choosing what to drop is part of what a senior person is hired for.

### Q10. How do you show staff-level thinking in 45 minutes without losing the design?

With one or two sentences at the right moment, not a separate speech. While I write the contract, I say how it will change over two years. While I draw, I say which team owns which box. In the wrap-up, I name the cost that grows fastest and the number I'd watch.

The design itself must be solid first. Staff-level remarks on top of a design that loses messages don't help.

### Q11. When is a live connection the wrong choice?

When nobody is looking, or when a minute of delay is fine. A live connection costs battery on the phone and memory on the server, and it needs reconnect, catch-up and authentication logic. The operating systems also cut it when the app goes to the background.

For parcels, a visible push plus one catch-up call does the job. I'd add a live connection only for a screen that people watch, such as a courier moving on a map, and close it when they leave that screen.

### Q12. What is the most useful sentence in a trade-off?

"I'd change my mind if." I choose X over Y because of this requirement, it costs us Z, and I'd change my mind if W happened.

The last part shows that I chose for a reason and not from habit. It also gives the interviewer an easy next question, one I'm ready for.

## Recap

- Six steps: requirements 6, estimates 3, contract 8, drawing 9, deep dives 13, wrap-up 6.
- Ask only what changes the drawing. Decide when they say "you decide".
- Every number ends in a decision.
- The contract answers five questions: calls, ids, order, catching up, errors.
- The phone makes ids. The server makes order.
- One picture, two boxes, and every arrow between them is in the contract.
- Trace one action from tap to storage and back.
- Offer two deep dives, and explain a mechanism, not a product name.
- A push says "look again". Data comes from a call that can be repeated.
- End with the price of your main choice and what would change your mind.
