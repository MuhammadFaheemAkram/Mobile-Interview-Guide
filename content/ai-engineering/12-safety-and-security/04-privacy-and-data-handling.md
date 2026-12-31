---
title: Privacy and Data Handling
summary: "What leaves your system with each model call, what providers keep, how to send less, how to delete everywhere, and what the app stores expect."
level: senior
tags: [ai, privacy, gdpr, app-store]
checked: 2026-12-23
---

## Overview

A patient writes in a clinic's chat: "Hi, this is Maria Sander, my knee still hurts after the operation in May." It looks like one message in one database. In reality the sentence may soon be in eight places: your database, the model provider, its safety logs, your tracing tool, a cache, an embedding, a backup and a test set.

**Privacy work in AI products is mostly this: knowing where the text goes, sending less of it, and being able to delete it again.** It's engineering, not only paperwork.

Interviewers ask because a model call sends free text to another company, and people write anything into a chat box. In freelance work it's often the first question a serious client asks: "What happens to our customers' data?" You need a clear answer without looking it up.

This topic explains the rules at an engineer's level. It isn't legal advice. For contracts and difficult cases, the client needs a lawyer or a data protection officer.

## How it works under the hood

### Follow the text

```mermaid
flowchart TD
  A["App"] --> B["Your backend"]
  B --> C["Model provider"]
  B --> D["Database and backups"]
  B --> E["Logs and traces"]
  B --> F["Embeddings and caches"]
  C --> G["Provider's safety logs"]
  E --> H["Test and eval sets"]
```

Draw this for your own feature, and write next to each box: what is in it, who can read it, how long it stays, how it's deleted. This one page answers most questions of a client, and it shows the forgotten places. Usually those are traces and test sets.

### Some words you need

- **Personal data:** anything about a person who can be identified. A name, but also a phone number, an IP address or "the teacher with the red bike in Mill Lane".
- **Special categories:** health, religion, politics, biometric data and a few more. The rules are much stricter.
- **Pseudonymous:** the name is replaced by a code, and somebody still has the key. It's still personal data.
- **Anonymous:** nobody can find the person any more. This is hard to reach with free text.
- **Controller and processor:** the controller decides why data is used, normally your client. A processor works for them, like you as a host, or the model provider.

Under the **GDPR**, the European privacy law, sending personal data in a prompt is already "processing". So the client needs a legal reason, must tell people about it, and needs a **data processing agreement** (DPA) with the provider. If data leaves Europe, a legal transfer mechanism is needed too.

### What the providers keep

These are the normal API terms in December 2026. Consumer apps have other terms, and terms change, so open the current page before you promise something.

| Provider | Trains on API data? | Keeps it by default |
| --- | --- | --- |
| OpenAI API | No, unless you opt in | Safety logs up to 30 days; stored responses 30 days |
| Claude API | No, unless you allow it | Up to 30 days; content flagged as misuse up to 2 years |
| Gemini API, paid | No | Safety logs 55 days; stored interactions 55 days |
| Gemini API, free | **Yes**, and people may read it | Don't send personal data at all |

Two details that surprise people:

- **Free isn't the same product.** In the EEA, the UK and Switzerland, Google's paid data rules also apply to free use, but an app for users there must use the paid service.
- **"Zero data retention"** exists for some customers, by agreement. It never covers everything. Files, batches and some new models need storage.

### Send less

The best protection is data that you never send. In this order:

1. **Don't send it.** To answer "when is my appointment?", the model needs a time and not a birth date.
2. **Replace it.** Swap names and numbers for placeholders and put them back in the answer.
3. **Do it elsewhere.** On the device, or with an open model on your own server.
4. **Send it, with an agreement,** a notice and a short storage time.

Replacing isn't perfect. Rules find email addresses and phone numbers well. They miss names, nicknames and descriptions. So a masked text is safer, but still personal data.

### Deletion is a design task

A person may ask for their data to be deleted. "We deleted your account" isn't true if the chat still lies in a trace.

| Place | How to delete |
| --- | --- |
| Database | By user id, with foreign keys that cascade |
| Embeddings | Same user id column, deleted with the source |
| Cache | User id in the key, plus a short lifetime |
| Logs and traces | No content by default, or a short retention |
| Backups | They expire; delete again after a restore |
| Provider | Don't store, or call the delete endpoint |
| A tuned model | Can't be removed cleanly. Don't train on personal data |

Embeddings are not anonymous. Researchers have rebuilt parts of the original text from them, so treat a vector like the text itself.

### Regions

"The data stays in Europe" can mean two things: it's **stored** there, or it's also **processed** there. Ask for both. The large providers and clouds offer regional options, often with fewer models, sometimes at a higher price, and sometimes only by contract. Tracing, error reports and email services need the same check.

### App Store and Google Play

As a mobile engineer you'll be asked about this. The state in December 2026:

- **Apple, guideline 5.1.2(i):** you must clearly say when personal data is shared with a third party, *including third-party AI*, and get permission first. A line in the privacy policy is risky. Show a screen before the first AI call.
- **Apple, guideline 1.2:** apps for creating content with AI need a filter, a way to report, a way to block users, and contact details.
- **Google Play, AI-Generated Content policy:** if generating content is a main feature, the app must prevent forbidden content and offer reporting *inside the app*. Apps that only summarise are outside this policy.
- **Google Play, User Data policy:** since a clarification in July 2026, it explicitly covers AI services from other companies.
- **Gemini API terms:** no apps directed at people under 18.

> [!NOTE]
> **Coming from mobile or backend:** you know permission dialogs for the camera. Treat "send this text to an AI company" the same way: ask at the moment it's needed, explain it in one sentence, and let the rest of the app work after a "no".

## Code examples

### A small view for the model

Don't pass a database object into a prompt. Make a type that contains only what the task needs.

```python
from datetime import datetime
from pydantic import BaseModel

class Appointment(BaseModel):              # what the database has
    patient_name: str
    birth_date: str
    diagnosis: str
    starts_at: datetime
    room: str

class AppointmentForModel(BaseModel):      # what the model may see
    starts_at: datetime
    room: str

row = Appointment(patient_name="Maria Sander", birth_date="1980-02-01",
                  diagnosis="knee", starts_at="2027-01-12T09:30", room="4")
view = AppointmentForModel.model_validate(row.model_dump())
print(view.model_dump_json())
```

```text
{"starts_at":"2027-01-12T09:30:00","room":"4"}
```

Now a new column in the database can't slip into a prompt. Someone must add it to the view, and a reviewer sees it.

### Replace and restore

```python
import re

PATTERNS = {
    "EMAIL": re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]*\w"),
    "PHONE": re.compile(r"\+?\d[\d ()/-]{7,}\d"),
}

class Masker:
    def __init__(self, names: list[str]) -> None:
        self.names, self.found = names, {}

    def _token(self, kind: str, value: str) -> str:
        for token, known in self.found.items():
            if known == value:
                return token
        token = f"[{kind}_{len(self.found) + 1}]"
        self.found[token] = value
        return token

    def mask(self, text: str) -> str:
        for name in self.names:                 # known from your own database
            text = text.replace(name, self._token("NAME", name))
        for kind, pattern in PATTERNS.items():
            text = pattern.sub(lambda m, k=kind: self._token(k, m[0]), text)
        return text

    def restore(self, text: str) -> str:
        for token, value in self.found.items():
            text = text.replace(token, value)
        return text

masker = Masker(["Maria Sander"])
print(masker.mask("Maria Sander, maria@example.com, call +49 170 0000000. Maria"))
print(masker.restore("Dear [NAME_1], we will call [PHONE_3]."))
```

```text
[NAME_1], [EMAIL_2], call [PHONE_3]. Maria
Dear Maria Sander, we will call +49 170 0000000.
```

Look at the last word of the first line: "Maria" alone was missed. That's typical. The known names from your own records find more than any pattern, and a model for name detection finds more again. None finds everything.

The mapping stays on your server, for this request only. Consistent tokens matter too: the model must see that the same person appears twice.

### Tell the provider not to store

```python
from google import genai
from openai import OpenAI

question = "Summarise: the visitor asks about parking."

first = OpenAI().responses.create(
    model="gpt-6-luna", input=question, store=False)

gemini = genai.Client()
second = gemini.interactions.create(
    model="gemini-helium", input=question, store=False)
```

Both APIs keep the conversation state by default, because it makes the next call easier. With `store=False` you send the history yourself. The Claude Messages API works like that anyway. The provider's safety logs aren't affected by this switch.

### Delete a user everywhere

The example has three places: messages, their embeddings, and a cache.

```python
import os
import redis
from sqlalchemy import create_engine, text

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
cache = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)

with engine.begin() as db:
    db.execute(text("""
        DROP TABLE IF EXISTS messages, message_vectors, deletions;
        CREATE TABLE messages (id serial PRIMARY KEY, user_id int, body text);
        CREATE TABLE message_vectors (
            message_id int REFERENCES messages ON DELETE CASCADE, v vector(3));
        CREATE TABLE deletions (user_ref text, done_at timestamptz DEFAULT now());
        INSERT INTO messages (user_id, body) VALUES (7, 'my knee'), (8, 'hello');
        INSERT INTO message_vectors VALUES (1, '[1,0,0]'), (2, '[0,1,0]');
    """))
cache.set("answer:7:abc", "Rest the knee.", ex=3600)
```

```python
import hashlib, hmac

def user_ref(user_id: int, key: bytes = b"from-secret-store") -> str:
    return hmac.new(key, str(user_id).encode(), hashlib.sha256).hexdigest()[:16]

def delete_user(user_id: int) -> dict[str, int]:
    with engine.begin() as db:
        gone = db.execute(text("DELETE FROM messages WHERE user_id = :u"),
                          {"u": user_id}).rowcount
        db.execute(text("INSERT INTO deletions (user_ref) VALUES (:r)"),
                   {"r": user_ref(user_id)})
    keys = list(cache.scan_iter(f"answer:{user_id}:*"))
    return {"messages": gone, "cache": cache.delete(*keys) if keys else 0}

print(delete_user(7), delete_user(7))
with engine.connect() as db:
    print("vectors left:", db.scalar(text("SELECT count(*) FROM message_vectors")))
```

```text
{'messages': 1, 'cache': 1} {'messages': 0, 'cache': 0}
vectors left: 1
```

Running it twice is harmless, so a job can retry. The `deletions` table remembers a keyed code instead of the name. After you restore a backup, run the list again: compute the code for each user in the backup and delete those that match.

### What a consent screen says

```text
Ask the assistant

To answer you, we send your message and your next appointment time to
[AI provider], an AI company. We don't send your name or medical file.
They keep it for up to 30 days and don't train their models with it.

[ Agree and continue ]     [ Not now ]
More about your data
```

It names the company, the data and the time. "Not now" leads to the normal contact form. Save which version of the text the person accepted and when, check it on the **server** before each call, and ask again if the provider or the data changes.

## Pitfalls and interview traps

> [!TRAP]
> **"We only store the chat in our database."** Then somebody opens the tracing tool, and there it is, in full, for 90 days. Some libraries record prompts by default. Pydantic AI does, unless you set `include_content=False`. The OpenTelemetry conventions leave it off. Check yours.

> [!TRAP]
> **"It's anonymous, we removed the name."** With a date, a place and a diagnosis, one person in a small town is easy to find. Say pseudonymised, and keep protecting it.

> [!TRAP]
> **Using a free tier with real data.** Free access is often paid with data. It's fine for invented examples. For one real customer message it can already break the contract with your client.

> [!TRAP]
> **Copying production chats into the eval set.** It's the best test data, and it lives forever on five laptops. Remove personal details, write down where each example came from, and give the set an owner and an end date.

> [!SENIOR]
> Offer privacy as a **choice with a price**, not as a yes or no. "Masking: one more day of work, and answers get slightly worse. Processing only in the EU: fewer models. Own server: a monthly fixed cost and a weaker model." A client can decide between these. Nobody can decide about "GDPR-compliant AI".

## Interview questions

### Q1. What happens to user data when your app calls a model?

The app sends the text to my backend, never directly to the provider. The backend removes what isn't needed and calls the provider with our key. The provider processes it, and keeps it for a limited time in safety logs.

On our side the text is in the conversation table, and maybe in traces, a cache, an embedding and backups. For each of these I know who can read it, how long it stays and how it's deleted.

I normally bring this as a small diagram with a table. It helps the client's data protection officer, and it helps us, because we often find a place that nobody thought about, for example a crash report with the full message.

### Q2. Do providers train on our data?

For the paid business APIs of the large providers, no, unless you allow it. OpenAI, Anthropic and Google all write that in their terms. But I check three things before I say so to a client.

Which product is it? Consumer apps and free tiers have other rules. The free Gemini tier may use the content to improve products, and people may read it.

What is kept? "No training" doesn't mean "no storage". Thirty days of safety logs are normal.

And where is it written? I link the terms with a date in our documentation, because they change. Someone in the team looks at them twice a year, and also when we switch models, since some new models have different storage rules.

### Q3. How do you reduce the personal data in prompts?

First with a type. The function that builds the prompt gets a small view model with the needed fields, not the database row. This removes most of it, for free.

Second, for free text, I replace what I can find: names from our own records, email addresses, phone and card numbers. The model sees consistent placeholders, and code puts the real values back.

I measure it. On a few hundred labelled messages I count how many personal details slip through, and how much worse the answers get. Masking can hurt: "[NAME_1] called [NAME_2]" is harder to understand.

And I'm honest about it: this lowers the risk, but the text stays personal data, so contract and notice are still needed.

### Q4. A user asks you to delete all their data. What does your system do?

One function starts it, by user id. In a transaction it deletes the conversations, and vectors and attachments disappear through foreign keys. Cache keys contain the user id, so they can be found, and they expire soon anyway.

Files at the provider are deleted through its API. We didn't store responses there, so only the safety logs remain, and they end after a known time. Traces have no content, or a short lifetime.

Backups can't be edited, so they expire. We keep a list of deleted users as keyed codes, and run it again after a restore.

The whole job can run twice without harm, reports what it deleted, and has a test: create a user, fill all places, delete, and search for a marker word everywhere.

### Q5. Are embeddings personal data?

If they come from personal text, I treat them so. A vector looks like meaningless numbers, but it's made to keep the meaning, and researchers have rebuilt parts of the original text from vectors. And normally we store the text next to it anyway.

So the same rules apply: same access rights, same region, same deletion. The vector table has the owner's id and a foreign key to the source. Each search filters by tenant inside the query, not afterwards.

There's a practical point as well. If I use a separate vector database, I have a second place to delete from, and the two can get out of step. With pgvector in Postgres, one transaction does both. For small products that's a good reason to stay there.

### Q6. Explain controller and processor with an AI example.

The clinic is the controller. It decides that patients can chat and why. I host the service for them, so I'm a processor. The model provider works for me or for the clinic, so it's a further processor, often called a sub-processor.

This has consequences. There must be an agreement at each step. The clinic must know the list of sub-processors, and must hear about changes. If I switch from one model provider to another over a weekend, that's a contract question and not only a config change.

If I used the chats to improve my own product, I'd decide the purpose myself. Then I'd be a controller for that, with all duties. So I don't do it silently.

### Q7. What is wrong with this code?

```python
@router.post("/chat")
async def chat(body: ChatIn, user: CurrentUser):
    logger.info("chat from %s: %s", user.email, body.message)
    prompt = f"Patient record: {user.model_dump_json()}\nQuestion: {body.message}"
    reply = await client.responses.create(model="gpt-6-luna", input=prompt)
    return {"answer": reply.output_text}
```

It sends the complete patient record for every question, also for "where can I park?". I'd choose the fields by task, or let the model ask for them through a tool that loads only this user's data.

The log line stores the email address with a health question in plain text, readable for everyone with log access. I'd log a request id, the length and the status.

`store` isn't set, so the provider keeps the conversation state for 30 days by default. There's no check that this user agreed to the AI feature. And one last point: instructions and user text are mixed in one string, which makes injection easier and prompts harder to test.

### Q8. What do Apple and Google expect from an app with an AI chat?

Apple wants a clear notice and permission before personal data goes to a third-party AI. So I show a screen before the first message, with the company, the data and the purpose. The app must work, with fewer functions, after a no. The privacy labels in the store must match.

Google has the User Data policy for the same point, and an extra policy when generating content is a main feature: prevent forbidden content and let users report an answer without leaving the app. I add a "report" action to each AI message, for both platforms, because it also gives us good test cases.

I plan this before the design is finished. A missing consent screen is a typical reason for a rejected release, and a rejection in launch week is expensive.

### Q9. When would you choose an on-device or self-hosted model for privacy?

On the device when the task is small and private: summarise a note, sort photos, suggest a short reply. The text never leaves the phone, it works offline and costs nothing per call. The price is a weaker model, only on newer phones, and different behaviour per platform.

Self-hosted when the contract forbids outside processing, for example at a hospital, or when volume is large enough to pay for the hardware. Then we carry the updates, the capacity and the security ourselves. A badly maintained own server can be less safe than a good provider.

Before either one I ask what the client really fears. Often a signed agreement, EU processing and masking solve it, for a fraction of the cost and with better answers.

### Q10. What do you log in an AI product?

By default the facts around the call: request id, a pseudonymous user id, model, prompt version, token counts, duration, cost, stop reason, tool names, and which checks fired. That answers most questions about cost and errors.

The text itself I store in one place only, the conversation table, with access control and a retention time. For debugging, a trace has the id of the conversation, and a few people may open it. Each opening is recorded.

Sometimes we need content in traces, for quality work. Then I take a sample, mask it, keep it for 14 days and mention it in the notice. In development, with invented data, I log everything. The switch is part of the configuration, and a test makes sure that production starts with content off.

### Q11. A client says: "Data must stay in Europe." What do you ask and check?

I ask what they mean: storage, processing, or also that no company from outside can get access? These are three different levels, and their lawyer usually knows which one is needed.

Then I go through the diagram. The model endpoint: is there an EU option for this model, and does it cover processing or only storage? Which features are excluded, such as files or web search? Then the others: hosting, backups, tracing, error reports, email. A perfect model setup doesn't help if the error tool copies prompts to another continent.

I write the result as a table with the source and the date. If one point isn't possible, I offer choices: another model, masking before the call, or leaving that feature out. And I add a test that fails if someone configures a different endpoint.

### Q12. The support team wants to use real chats to improve prompts. Allowed?

It's often possible, but not automatically. The chats were collected to help the user. Using them to improve the service is a second purpose, so the privacy notice must cover it and there must be a legal reason. That's a question for the client's privacy person, with a proposal from me.

My proposal is small. A random sample plus reported answers, masked, reviewed by two named people, stored in one system and not in spreadsheets, deleted after 90 days. Health chats stay out.

For the permanent test set we rewrite the cases: same problem, invented person. That works surprisingly well, because the failure usually depends on the structure and not on the name. So the team gets good tests, and nobody has real customers in a git repository.

### Q13. You find full chat texts of three months in a tracing tool that only had approval for metadata. What do you do?

I stop it first: content capture off, in a small release today. Then I find out the size: whose data, which kind, who had access, was anything exported?

I tell the responsible person at the client right away, with facts and without decoration. If it counts as a personal data breach under the GDPR, the authority must normally be told within 72 hours after the client became aware of it. Only they can judge that, and they can't if I wait until I've finished my analysis.

Then we delete the content, also in exports and in the vendor's copies, and get a confirmation. To prevent it: content off as the default, a test on the exported spans, a short retention, and a yearly look at the data diagram. I also ask how it got through the review, because usually a library default had changed.

## Problem solving

### Problem 1: A data page for a client

A travel agency wants an assistant in its app. It reads bookings, answers questions and can create a request for staff. It uses one model provider, Postgres, Redis and a tracing tool. Write the data table you would send to the client, and name two decisions they must take.

#### Solution

| Place | Content | Kept for |
| --- | --- | --- |
| Postgres | Chats, requests | 12 months, or until the user deletes |
| Model provider | Question, trip dates, city; names masked | Safety logs, up to 30 days |
| Redis | Public answers only, no personal ones | 1 hour |
| Tracing tool | Ids, tokens, times, no text | 30 days |
| Backups | Copy of Postgres | 14 days |

Notes under the table: passport numbers and payment data are never sent to the model. The tool that reads bookings leaves these fields out. The assistant works only after the consent screen. A deletion runs through all places, and backups follow within 14 days.

Decisions for the client:

1. **How long should chats stay?** Twelve months help with complaints. Three months are easier to defend. Staff should say what they really use.
2. **Do we mask names?** It protects better, but the assistant can't say "Your daughter Lea has seat 12A" without extra code. For the first version I'd mask, and measure whether anyone misses it.

Special cases to ask about: trips can show health or religion, such as a wheelchair or a meal choice. These need stricter care, so the model gets "special request exists, ask staff" and not the content.

## Recap

- Draw where the text goes: provider, logs, traces, caches, vectors, backups, test sets. Write down content, access, time and deletion for each.
- Paid APIs of the large providers don't train on your data by default, but they do keep it for a while. Free tiers can be different.
- Send less: a small view model first, then masking, then local processing.
- Masked text is still personal data. Vectors are too.
- Build deletion on day one: user id everywhere, cascades, keys with the user id, and a list to run after a restore.
- Turn off content in traces, and check what your libraries record by default.
- Apple and Google expect a clear notice and permission before personal data goes to an AI company, and reporting for generated content.
- Give clients choices with prices, name your sources with a date, and leave legal judgement to their lawyer.
