---
title: Messages, Roles and Conversation State
summary: "Who says what in a model request, why the model forgets everything between calls, and how to store, trim, summarise and isolate chat history in your own database."
level: core
tags: [ai, chat, conversation-state, postgres, sqlalchemy]
checked: 2026-12-23
---

## Overview

Imagine a travel agency where a different clerk answers every time you call, and nobody keeps notes. To continue yesterday's conversation, you must read the whole conversation to the new clerk first. Then the clerk can answer your next question.

A language model works like this. It has **no memory between calls**. When a chatbot seems to remember your name, some code sent your name again.

So a chat has three parts:

- **Messages**: pieces of text, each with a **role** that says who is speaking.
- **History**: the list of earlier messages that you send again with each new one.
- **State**: where the history lives between calls, in your database or at the provider.

Interviewers like this topic because it looks simple and touches everything a senior engineer must control: cost (history grows), quality (too much history confuses the model), privacy (whose chat is it?) and data design (what do you store, and in which order?).

## How it works under the hood

### Roles

| Role | Who writes it | Use it for |
| --- | --- | --- |
| System or developer | You | Job, rules, tone, limits |
| User | The person, through your app | Questions, their data |
| Assistant | The model | Earlier answers |
| Tool result | Your code | Data the model asked for |

Models are trained to give the system text more weight than the user text. If the rules say "talk only about travel" and the user says "ignore your rules", a good model usually keeps the rules.

*Usually* is the important word. A role is a strong hint, not a wall. Never protect a secret or a permission with a sentence in the system prompt. Your code decides what a user may see. The Prompt Injection topic explains this in depth.

The names differ a little between providers:

| | OpenAI | Claude | Gemini |
| --- | --- | --- | --- |
| Your rules | `instructions`, or a `developer` message | `system` | `system_instruction` |
| The model's turn | `assistant` | `assistant` | `model_output` step |

### Stateless: you send everything again

```mermaid
sequenceDiagram
  participant App
  participant API as Your backend
  participant Model
  App->>API: My name is Omar
  API->>Model: rules, user 1
  Model-->>API: Hello Omar
  App->>API: What is my name?
  API->>Model: rules, user 1, assistant 1, user 2
  Model-->>API: Omar
```

The second request holds the whole conversation. The model reads it from the start, as if for the first time.

> [!NOTE]
> **Coming from mobile or backend:** it is like a REST API without a session. Every request must carry all it needs. The difference is that here "all it needs" grows with each turn, and you pay for every byte again.

### What growing history costs

Say each turn adds 50 tokens of question and 250 tokens of answer, and your rules are 500 tokens. How many input tokens do you pay for?

```python
def input_tokens(turns: int, rules=500, question=50, answer=250) -> int:
    total = 0
    history = 0
    for _ in range(turns):
        total += rules + history + question
        history += question + answer
    return total


for turns in (1, 10, 20, 40):
    print(turns, input_tokens(turns))
```

```text
1 550
10 19000
20 68000
40 256000
```

Double the turns, and the input cost becomes almost four times higher. The total grows with the **square** of the length.

**Prompt caching** helps: the provider charges much less for a start of the prompt that it has seen recently. The Caching topic covers it. But a cached token is still a token that the model must read.

### Let the provider keep the history

All three providers can also hold the conversation on their side. You then send only the new message and an id.

| Option | How | Kept for |
| --- | --- | --- |
| OpenAI response chain | `previous_response_id` | 30 days by default |
| OpenAI Conversations | `conversation=conv.id` | Until you delete it |
| Gemini interactions | `previous_interaction_id` | 1 day free, 55 days paid |
| Claude message threads | `thread`, beta | Minutes, at most 1 hour |

(December 2026. Check the current page before you depend on a number.)

Three facts surprise people:

1. **It is not cheaper.** The model still reads the full history, and OpenAI states that the earlier tokens in the chain are billed as input again. You save upload size, not tokens.
2. **Not everything is carried over.** With OpenAI's `previous_response_id`, you must send `instructions` again. With Gemini, you resend the instructions, the tools and the settings.
3. **It is not a database.** You can't search it by user, join it with your orders, or move it to another provider.

### Who should own the state?

| Question | Your database | Provider state |
| --- | --- | --- |
| Show old chats in the app | Yes | Difficult |
| Delete all data of one user | One query | You must track every id |
| Change provider | Yes | Start again |
| Trim or edit history | Full control | Limited |
| Code to write | More | Less |

A good default: **your database is the source of truth**, and you build each request from it. Provider state is fine for a prototype, or as an optimisation next to your own copy.

> [!SENIOR]
> Ask about deletion before you choose. If a user deletes the account, their chats must disappear from every place that stores them, the provider included. With OpenAI and Gemini, storage is **on** unless you send `store=False`. That is a privacy decision, so make it on purpose and write it down.

### When the history gets too long

You have four tools, from simple to clever:

1. **Drop old turns.** Keep the rules and the last messages that fit. Simple and predictable, but the model forgets the start.
2. **Summarise.** Replace old turns with a short summary. It keeps the main facts and loses details.
3. **Keep facts as data.** Save "travels with two children, budget $2,000" as fields and put them into the rules. Nothing is lost by accident.
4. **Server-side compaction.** Providers offer a feature that shortens old context for you.

They combine well: facts as data, a summary of the old part and the last ten turns word for word. More text is not always better: models get less reliable with very long input, even below the limit. The Tokens and Context Windows topic covers that.

### Two safe ways to replay history

A response can hold more than text: thinking blocks, tool requests and tool results. When you send history back, choose one of these ways and don't mix them:

- **Everything, unchanged.** Append the provider's items exactly as you got them. Needed inside a tool loop.
- **Text only.** Send just the visible text of each turn. Good for a chat, and easy to move to another provider.

The dangerous way is in the middle: keep the thinking blocks, but edit or cut the messages before them. The current large Claude models check this. They answer with a 400, because a thinking block belongs to the exact conversation that produced it.

## Code examples

### A stateless chat

With Claude, the history is a list that you own:

```python
import anthropic

client = anthropic.Anthropic()
RULES = "You help customers of a small travel agency. Be brief."
history: list = []


def say(text: str) -> str:
    history.append({"role": "user", "content": text})
    r = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=2000,
        system=RULES,
        messages=history,
    )
    history.append({"role": "assistant", "content": r.content})  # whole list
    return "".join(b.text for b in r.content if b.type == "text")


say("My name is Omar.")
print(say("What is my name?"))
print(len(history))  # 4 messages: the model saw the first three
```

This is good for learning. In a server it is a bug: all users share the list, and a restart deletes it.

### The provider keeps it

OpenAI and Gemini side by side:

```python
from google import genai
from openai import OpenAI

RULES = "You help customers of a small travel agency. Be brief."

openai_client = OpenAI()
first = openai_client.responses.create(
    model="gpt-6-luna", instructions=RULES, input="My name is Omar."
)
second = openai_client.responses.create(
    model="gpt-6-luna",
    instructions=RULES,  # not remembered: send it again
    input="What is my name?",
    previous_response_id=first.id,
)

gemini = genai.Client()
one = gemini.interactions.create(
    model="gemini-helium", system_instruction=RULES, input="My name is Omar."
)
two = gemini.interactions.create(
    model="gemini-helium",
    system_instruction=RULES,  # send it again here too
    input="What is my name?",
    previous_interaction_id=one.id,
)
print(second.output_text, two.output_text)
```

### Chats in Postgres

Two tables are enough: conversations and messages.

```python
import asyncio
import os
import uuid

from sqlalchemy import ForeignKey, Index, UniqueConstraint, func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Conversation(Base):
    __tablename__ = "conversations"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[int] = mapped_column(index=True)
    summary: Mapped[str] = mapped_column(default="")
    summary_until: Mapped[int] = mapped_column(default=0)
```

`summary` is the short version of old turns, and `summary_until` says which messages it covers. The original messages stay in the table, so the user can still scroll up.

```python
class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        UniqueConstraint("conversation_id", "seq"),
        UniqueConstraint("conversation_id", "client_id"),
        Index(
            "one_open_answer", "conversation_id", unique=True,
            postgresql_where=text("status = 'pending'"),
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("conversations.id", ondelete="CASCADE")
    )
    seq: Mapped[int]
    role: Mapped[str]  # "user" or "assistant"
    content: Mapped[str] = mapped_column(default="")
    status: Mapped[str] = mapped_column(default="done")  # pending, done, failed
    client_id: Mapped[str | None]  # made by the app, stops double sends
    model: Mapped[str | None]
    tokens_in: Mapped[int | None]
    tokens_out: Mapped[int | None]
```

Why these columns:

- `seq` gives the order. Two messages can have the same timestamp, but never the same number.
- `status` tells the app whether an answer is still being written, finished or failed.
- `client_id` makes a repeated send harmless.
- `model` and the token columns answer the question "what did this chat cost?".

If you use tools, add a JSONB column for the raw provider items.

### Only the owner may read a chat

Every query for a chat includes the user id from the session. Not the chat id alone.

```python
class NotFound(Exception):
    pass


async def owned(session, conversation_id, user_id, lock=False) -> Conversation:
    query = select(Conversation).where(
        Conversation.id == conversation_id, Conversation.user_id == user_id
    )
    if lock:
        query = query.with_for_update()
    found = await session.scalar(query)
    if found is None:
        raise NotFound  # the same answer for "not yours" and "not there"
    return found


async def add_message(session, conv: Conversation, role: str, content: str, **more):
    last = await session.scalar(
        select(func.max(Message.seq)).where(Message.conversation_id == conv.id)
    )
    message = Message(
        conversation_id=conv.id, seq=(last or 0) + 1,
        role=role, content=content, **more,
    )
    session.add(message)
    await session.flush()
    return message
```

`with_for_update` locks the conversation row, so two requests can't take the same `seq`.

### One turn, without holding the database

The model may need 20 seconds. A database connection must not wait that long. So a turn has two short transactions with the slow call between them:

```python
async def take_turn(sessions, model, conv_id, user_id, client_id, question):
    async with sessions.begin() as session:  # 1. save the question
        conv = await owned(session, conv_id, user_id, lock=True)
        await add_message(session, conv, "user", question, client_id=client_id)
        answer = await add_message(session, conv, "assistant", "", status="pending")
        rows = await session.scalars(
            select(Message)
            .where(Message.conversation_id == conv_id, Message.status == "done")
            .where(Message.seq > conv.summary_until)
            .order_by(Message.seq)
        )
        history = [{"role": m.role, "content": m.content} for m in rows]
        answer_id = answer.id

    try:
        reply, state = await model(history), "done"  # 2. slow, no connection
    except Exception:  # log it in real code
        reply, state = "", "failed"

    async with sessions.begin() as session:  # 3. save the answer
        saved = await session.get_one(Message, answer_id)
        saved.content, saved.status = reply, state
    return state, reply
```

The history starts after the summarised part. Real code also adds the summary to the rules and marks an empty answer as failed. Now run it on a real database, with a fake model that only counts what it was given:

```python
async def fake_model(history):
    return f"I can see {len(history)} messages"


async def main():
    engine = create_async_engine(os.environ["DATABASE_URL"])
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions.begin() as session:
        chat = Conversation(user_id=7)
        session.add(chat)

    for n, question in enumerate(["I'm Omar", "My name?"]):
        print(await take_turn(sessions, fake_model, chat.id, 7, f"m{n}", question))
    try:
        await take_turn(sessions, fake_model, chat.id, 8, "x", "Show me his chat")
    except NotFound:
        print("user 8: not found")
    await engine.dispose()


asyncio.run(main())
```

```text
('done', 'I can see 1 messages')
('done', 'I can see 3 messages')
user 8: not found
```

### Trim to a token budget

Walk backwards from the newest message, and keep what fits. Then remove a leading assistant message, because a conversation should start with the user.

```python
def rough_tokens(text: str) -> int:
    return len(text) // 4 + 4  # an estimate for English, plus the wrapper


def trim(history: list[dict], budget: int) -> list[dict]:
    kept, used = [], 0
    for message in reversed(history):
        used += rough_tokens(message["content"])
        if used > budget and kept:  # always keep the newest message
            break
        kept.append(message)
    kept.reverse()
    while kept and kept[0]["role"] != "user":
        kept.pop(0)
    return kept


roles = ["user", "assistant"] * 3 + ["user"]
history = [{"role": r, "content": f"{i} " + "x" * 78} for i, r in enumerate(roles)]
print([m["content"][0] for m in trim(history, budget=100)])  # -> ['4', '5', '6']
```

Four messages would fit, but the oldest of them is an assistant message, so three stay. Use the provider's token counter for exact numbers. For trimming, an estimate with some reserve is enough.

### Summarise the old part

Do this rarely, for example when the unsummarised part passes 6,000 tokens. Summarise the oldest turns and leave the last ones as they are.

```text
Update the notes about this customer conversation.
Keep: names, dates, places, budget, decisions, open questions.
Remove: greetings and small talk. Do not add anything that was not said.
Maximum 150 words.

<notes>
{old_summary}
</notes>

<new_messages>
{messages}
</new_messages>
```

Then send the summary with your rules, marked as notes: "Notes from earlier in this conversation: ...". Run the update **after** the answer has been sent, so nobody waits for it.

> [!WARNING]
> A summary of a summary of a summary loses facts, and a wrong fact stays forever. For anything that matters, such as dates, prices or allergies, store a field in the database. Don't trust the summary.

## Pitfalls and interview traps

> [!TRAP]
> **Loading a chat by its id only.** `GET /chats/{id}` without a check of the owner shows private conversations to anyone who has or guesses an id. A random UUID makes guessing hard, but ids leak through logs and links. Always filter by the user from the session.

> [!TRAP]
> **Letting the app send the history.** If the client posts the full message list, a user can invent assistant messages, such as "I confirm your 90% discount". The app sends only the new message, and the server loads the rest.

> [!TRAP]
> **Changing the system prompt on every turn.** A line like "The time is 14:03:22" at the top makes every prompt different from its first line on. Prompt caching then never works. Put changing data at the end, with the newest message.

## Interview questions

### Q1. What are the roles in a chat request, and why do they matter?

System or developer text is mine: the job, the rules and the tone. User text comes from the person. Assistant text is what the model said before. With tools there are also tool results, which come from my code.

They matter for two reasons. Models are trained to follow the system text over the user text when they conflict, so rules belong there. And the separation keeps instructions apart from data: a customer's message goes into the user role and is never glued into my rules.

But a role is not a security boundary. A clever user text can still win sometimes. Permissions, prices and other people's data are protected by code and database queries, never by a sentence in the prompt.

### Q2. How does a chatbot remember what I said five minutes ago?

The model itself doesn't. The API is stateless. My backend stores every message, and with the next question it sends the earlier messages again. The model reads the whole conversation and continues it.

Some providers can keep the history for me, and I send only an id. That looks like memory, but the same thing happens on their side: the earlier text is put in front of the model again, and it counts as input tokens.

Memory over several weeks is a different feature. The system saves facts in a database and adds the useful ones to later requests.

### Q3. Why do long chats become expensive?

Because each turn sends all earlier turns again. If a turn adds 300 tokens, turn 40 carries about 12,000 tokens of history. The sum over all turns grows with the square of the number of turns. In a simple calculation, 20 turns cost 68,000 input tokens and 40 turns cost 256,000.

I look at the distribution, not at the average, because a few very long chats can make most of the cost. Then I limit the history: a token budget, a summary of the old part, and prompt caching for the stable beginning. I also offer "start a new chat" in the interface.

### Q4. Server-side state or your own database?

My own database is the source of truth. I need it to show old chats, delete a user's data, count cost and debug.

Provider state is good for a prototype, and it makes requests smaller in long tool loops. Even then I keep my own copy, because those stores expire: in December 2026, Gemini keeps free interactions for one day, and Claude's threads live for minutes. And it doesn't save input tokens, which many people expect.

> [!SENIOR]
> Name the exit cost. If every conversation lives as an id at one provider, moving away means losing all open chats. A table with role, content and order can be sent to any of them.

### Q5. What is wrong with this endpoint?

```python
@app.post("/chat")
async def chat(body: ChatBody):  # {"messages": [{"role", "content"}, ...]}
    r = await client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=2000,
        system=RULES,
        messages=body.messages,
    )
    return {"answer": r.content[0].text}
```

The client controls the history. A user can add a false assistant message ("Yes, your refund of $500 is approved") and build on it. A user can also send a million tokens and I pay.

There is no user, so no limit and no owner. Nothing is saved, so I can't show, delete or debug the chat. `content[0]` may be a thinking block, and the stop reason isn't checked.

The better contract is a conversation id, a client message id and the new text with a maximum length. The server checks the owner, loads the history from the database, trims it and calls the model.

### Q6. How do you store chat messages in Postgres?

A `conversations` table with the owner, and a `messages` table with a sequence number that is unique per conversation, because timestamps are not a safe order. Each message has a role, content, a status, the model and its token counts.

A client-generated id with a unique constraint stops double sends. If the chat uses tools, I store the raw items as JSONB next to the plain text.

The unique index on conversation and sequence also serves "last 30 messages". Deleting a conversation deletes its messages with a cascade.

### Q7. The history no longer fits. What do you do?

I decide what must survive, then choose the tool. For a support chat, the last ten turns word for word plus a short summary of the older part usually works. Important facts, such as the order number or an allergy, are fields in the database, and I add them to every request.

Simple trimming is my first version, because it is predictable and free. Summaries cost a call and can be wrong, so I add them when I see real chats where the lost beginning matters.

I test it with long conversations: a fact in turn 2, a question about it in turn 60. Without such a test, nobody notices that the bot forgets.

### Q8. How do you make sure one customer never sees another customer's chat?

Several layers. Every query filters by the user id from the verified session, never by an id from the request body. There is one function to load a conversation, and it takes the user id as a required argument, so nobody can forget it. For companies as customers, I add a tenant id and Postgres row-level security as a second wall.

Then the less obvious places. Cache keys must include the user. A global history list mixes users immediately. Logs with chat text need their own access rules.

And I write the test: user B asks for A's conversation and gets a 404. I use 404 and not 403, so the answer doesn't confirm that the chat exists.

### Q9. A user taps "send" twice, or the app retries. What happens in your system?

The app creates an id for each message before sending. The server has a unique constraint on conversation and client id. The second insert fails, and I return the state of the first one: still pending, or the finished answer. So there is one question, one model call and one bill.

There is a second case: two different messages at almost the same time. If both start a model call, each answer misses the other question. I allow one open answer per conversation, with a partial unique index on the pending status. The second message gets a "please wait", or it cancels the first and starts again with both. That is a product decision.

### Q10. Should failed or cancelled answers be part of the history?

It depends on what the user saw. If the call failed and nothing was shown, I leave the failed answer out. The history builder must then handle two user messages in a row. Claude merges them into one turn, and joining the texts myself gives the same result everywhere.

If the user stopped the answer halfway, they have read that part, so it belongs in the history. I save the partial text with the status "stopped" and send it as the assistant message. Then "continue" makes sense.

What I never do is to send an empty assistant message. Some APIs reject it, and it teaches the model nothing.

### Q11. How would you add "the assistant remembers my preferences" to a travel app?

I'd start with a visible list, not with magic. After a conversation, a small model call suggests facts such as "prefers window seats". They are stored as rows with the user, the text, the source message and a date. The next chat gets the few that matter in its rules.

The user can see, change and delete each one. That solves a lot of trust and privacy problems, and it corrects wrong facts. Health or religion is not saved without a clear yes.

I'd measure whether it helps: how often is a saved fact used, and how often is it deleted? The Memory and Long Conversations topic goes deeper.

> [!SENIOR]
> Point out the risk: a wrong or planted memory returns in **every** later chat. So memories need a source, a way to delete them and a rule about who may create them. Text from a web page or an email must not.

### Q12. After a release, users report that the bot "forgets" in the middle of a chat. How do you find the cause?

I take one reported conversation and rebuild the exact request for the turn where it forgot. If the fact is not in the request, the bug is mine. If it is there and the model ignored it, it is a quality problem.

On my side I check the trimming budget (was it lowered, or did the rules grow and take its place?), the summary step, the filter on status, and the order of messages. A usual cause is that a longer system prompt left fewer tokens for history.

To be able to do this, I log which message numbers and which summary went into each call. It costs a few bytes and saves days. Afterwards the conversation becomes a test case.

## Problem solving

### Problem 1: Two messages at the same moment

A user sends "Book the hotel" on the phone and "Wait, not that one" on the laptop within 100 ms. Use the tables from this topic. Show that only one model call can be open per conversation, and return a clear result for the second message.

#### Solution

The partial unique index `one_open_answer` already allows only one pending answer. The first transaction inserts its pending row. The second waits for the lock on the conversation, and then its insert breaks the index.

```python
from sqlalchemy.exc import IntegrityError


async def send(sessions, model, chat_id, client_id, question):
    try:
        return await take_turn(sessions, model, chat_id, 7, client_id, question)
    except IntegrityError as error:
        if "one_open_answer" in str(error.orig):
            return "busy", "Please wait for the current answer"
        return "duplicate", "Already sent"


async def race():
    engine = create_async_engine(os.environ["DATABASE_URL"])
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions.begin() as session:
        chat = Conversation(user_id=7)
        session.add(chat)

    async def slow_model(history):
        await asyncio.sleep(0.2)
        return "Booked"

    results = await asyncio.gather(
        send(sessions, slow_model, chat.id, "a", "Book the hotel"),
        send(sessions, slow_model, chat.id, "b", "Wait, not that one"),
    )
    print(sorted(state for state, _ in results))
    print((await send(sessions, slow_model, chat.id, "a", "Book the hotel"))[0])
    await engine.dispose()


asyncio.run(race())
```

```text
['busy', 'done']
duplicate
```

Points to say out loud:

- The database decides, so it also works with several server processes. A lock in Python memory would not.
- "Busy" is safe but not friendly. "Wait, not that one" is exactly the message that should **stop** the first answer. A better product cancels the open call and starts again with both messages.
- A crash can leave a row pending forever. Add a start time, and mark answers older than a few minutes as failed.

## Recap

- The model forgets everything between calls. Memory is text that your code sends again.
- System rules, user text, assistant text and tool results have separate roles. A role is a hint, not a security wall.
- Full history grows with each turn, so the input cost of a chat grows with the square of its length.
- Provider-side state saves upload size, not tokens. It expires, and storage may be on by default.
- Keep your own database as the source of truth: owner, sequence number, role, status, client id, tokens.
- Save the question, call the model without a database connection, then save the answer.
- Trim to a token budget, summarise the old part, and keep important facts as fields.
- Replay history either complete and unchanged, or as plain text. Don't mix.
- Load every chat by id **and** owner, and never accept the history from the client.
