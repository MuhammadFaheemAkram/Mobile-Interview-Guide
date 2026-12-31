---
title: Threat Modelling
summary: "Draw the system, question every arrow, and turn the answers into tests: threat modelling with four questions, STRIDE and a mobile checkout worked from start to end."
level: core
tags: [security, threat-modelling, stride, design-review, trust-boundaries]
checked: 2026-12-27
---

## Overview

A pharmacy app is about to get online payment. The team meets for 40 minutes about security, and most of the time goes to encryption: TLS versions, encrypted columns, the storage on the phone. Two weeks after the release, a tester types this on a laptop:

```bash
curl https://api.example.com/webhooks/payment \
  -H 'content-type: application/json' \
  -d '{"order":"A-1007","status":"paid"}'
```

```text
{"ok":true}
```

The order was never paid. The warehouse packed it anyway. On the team's own drawing there was an arrow from the payment provider to the API, and nobody had asked: **who else can send something along this arrow?**

Threat modelling is the habit of asking that kind of question before the code exists. You draw how data moves, look for what could go wrong at each step, decide what to do about it, and check later that you did it. It needs a whiteboard and the people who know the system. Special tools are optional.

It finds what scanners can't. A scanner sees that a library is old. It doesn't know that only the payment provider may say "paid".

Interviewers love this topic because it shows how you think. They draw four boxes, or ask you to, and say: "What worries you here?" Then they watch whether you go through the system in order or name attacks at random, and whether you can say which three problems matter most.

## How it works under the hood

### Four questions carry the whole method

Adam Shostack's four questions are the shortest useful method, and you can run an entire interview answer on them.

| Question | What you produce | Common failure |
| --- | --- | --- |
| What are we working on? | A drawing with data on the arrows | A drawing of servers only |
| What can go wrong? | A list of threats | Only attacks from the news |
| What are we going to do about it? | An answer and an owner for each | "We should look at this" |
| Did we do a good job? | Tests, and a second look | Nobody comes back |

A **threat** is something bad that could happen: "a stranger marks an order as paid". A **vulnerability** is the weakness that lets it happen: "the webhook accepts any sender". A **control** is what you do about it: "check the provider's signature". Keep the three words apart and your answers get clearer at once.

### Draw the data, then the trust boundaries

Use a **data-flow diagram**: people and outside systems, the programs that do work, the places where data rests, and arrows that say what moves. Label the arrows with data ("order and address"), because "HTTPS" on an arrow tells you nothing about what could be stolen.

Then mark the **trust boundaries**. A trust boundary is a line where data passes between places controlled by different people or with different rights. Most of your threats sit on arrows that cross one.

```mermaid
flowchart TD
  subgraph P["Customer's phone"]
    APP["App"]
  end
  subgraph O["Our servers"]
    API["Checkout API"] --> DB["Orders"]
    ADM["Support tool"] --> DB
  end
  PAY["Payment provider"]
  APP -->|1 order| API
  APP -->|2 card| PAY
  PAY -->|3 paid event| API
```

Three boundaries matter in this picture:

- **Phone to API.** The phone belongs to somebody else. Its owner can read the app, change it, or call the API with `curl`.
- **Provider to API.** The provider is honest, but the address is on the public internet. An honest partner doesn't make an honest arrow.
- **Support tool to orders.** Both sides are ours. The people on one side still shouldn't be able to do everything on the other.

> [!NOTE]
> **Coming from mobile or backend:** you already know one boundary well: you never trust what another app sends through a deep link. The API sees your own app in the same way. Your code signature stops at the edge of the phone.

### STRIDE stops you from skipping a kind of threat

STRIDE is a memory aid from Microsoft: six ways a system can be hurt. Walk along each arrow and each box, and ask the six questions.

| Letter | In plain words | What is lost | In the checkout |
| --- | --- | --- | --- |
| **S**poofing | Pretending to be someone | Authentication | Fake "paid" event |
| **T**ampering | Changing data | Integrity | Price changed to 1 cent |
| **R**epudiation | "I never did that" | Proof | Refund with no name on it |
| **I**nformation disclosure | Reading what isn't yours | Confidentiality | Another person's medicines |
| **D**enial of service | Making it stop | Availability | Stock reserved by bots |
| **E**levation of privilege | Doing more than allowed | Authorisation | Customer calls the refund route |

Not every letter fits every part. A program can suffer all six. Data at rest and data on an arrow suffer mostly T, I and D. A person or outside system can be faked (S) or can deny an action (R).

One threat may fit two letters. Don't spend meeting time on the right one. Write the threat down and go on.

### Abuse cases find what STRIDE misses

STRIDE is good at technical threats. It is weak at people who use the product exactly as built, for the wrong purpose. For those, turn user stories round:

- As a reseller, I want to reserve all 200 packs of a scarce medicine and never pay.
- As an ex-partner, I want to see the delivery address that this account uses now.
- As a support agent, I want to look up what my neighbour takes.
- As a customer, I want a refund and the parcel.

None of these breaks a login or injects anything. All of them hurt somebody. Product managers and support staff are often better at this list than engineers, so invite them.

### Rank, then choose one of four answers

You will find 20 to 40 threats and have time for five. Score each from 1 to 3 for **likelihood** (how easy, how tempting, how exposed) and **impact** (who is hurt, how many, can it be undone). Multiply, and talk only about the order at the top.

Then every threat gets exactly one answer:

1. **Remove it.** Don't store the medicine list on the phone at all.
2. **Reduce it.** Check the signature, limit the rate, ask for the login again.
3. **Move it.** Let the provider's page take the card, so that card numbers never reach you.
4. **Accept it**, in writing, with a name and an end date.

Moving a risk is never complete. If the provider takes the card, a fake payment page inside your app is still your problem.

> [!SENIOR]
> Say what you are **not** protecting against, and why. "A thief with an unlocked phone can order to the saved address. We accept that for orders under 50 euros, because the parcel goes to the owner's home." Clear limits show more judgement than a list of 40 attacks.

### The checkout, worked through

A session on this feature could end with these eight lines. L is likelihood, I is impact.

| Arrow or part | What can go wrong | L x I | Answer |
| --- | --- | --- | --- |
| 1 order | App sends its own price | 3 x 3 | Server looks up the price |
| 3 paid event | Anyone can send it | 3 x 3 | Signature and amount check |
| 3 paid event | Old event sent again | 2 x 2 | Time limit, change status once |
| Orders | Customer reads another's order | 3 x 3 | Owner in every query, second-user test |
| Support tool | Staff look up a neighbour | 2 x 3 | Reason field, log, monthly sample |
| 1 order | Bots reserve all stock | 2 x 2 | Reservation ends after 10 minutes |
| Phone | Medicine name in a push text | 3 x 2 | Neutral text, details after unlock |
| 2 card | Stolen phone, saved card | 1 x 2 | Accept until the next review |

Look at the third column. Three threats score 9, and none of them is about encryption. Libraries solve most of the encryption part. Your business rules are yours alone.

### An hour with a team is enough for one feature

| Minutes | What happens |
| --- | --- |
| 0 to 10 | An engineer draws the feature. Others only ask what an arrow carries |
| 10 to 15 | Mark the boundaries. Name the data that would hurt people |
| 15 to 40 | Walk the arrows in order with STRIDE, then five minutes of abuse cases |
| 40 to 50 | Score. Take the top five |
| 50 to 60 | One answer, one owner, one ticket for each |

Invite four to six people: who builds it, who runs it, who knows the business, and somebody from outside the team who asks simple questions. The security engineer leads and draws little.

Do it when the design is clear and the code isn't written. Do it again when something changes the picture: a new arrow across a boundary, a new kind of data, a new kind of user.

## In practice

### From a threat to a control

The webhook from the start had this handler. It reads the event and believes it:

```python
@app.post("/webhooks/payment")
async def payment_webhook(request: Request):
    event = await request.json()
    orders[event["order"]]["status"] = event["status"]
    return {"ok": True}
```

Most payment providers sign their events. The details differ, so use the provider's library. This is the usual idea: both sides know a secret, and the signature covers the time and the exact bytes of the body.

```python
SECRET = os.environ["WEBHOOK_SECRET"].encode()

def signed_by_provider(sent_at: str, body: bytes, signature: str) -> bool:
    if not sent_at.isdecimal() or abs(time.time() - int(sent_at)) > 300:
        return False
    expected = hmac.new(SECRET, sent_at.encode() + b"." + body, hashlib.sha256)
    return hmac.compare_digest(expected.hexdigest().encode(), signature.encode())
```

A valid signature proves who spoke. It doesn't prove that the message fits your order, so the handler checks that too:

```python
@app.post("/webhooks/payment")
async def payment_webhook(request: Request):
    body = await request.body()
    headers = request.headers
    if not signed_by_provider(headers.get("x-sent-at", ""), body,
                              headers.get("x-signature", "")):
        raise HTTPException(401, "bad signature")
    event = json.loads(body)
    order = orders.get(event["order"])
    if order is None or (event["amount"], event["currency"]) != (
        order["total"], order["currency"]
    ):
        raise HTTPException(409, "event does not match the order")
    if order["status"] == "waiting" and event["status"] == "paid":
        order["status"] = "paid"
    return {"ok": True}
```

The last `if` answers the replay threat: the same event twice changes nothing the second time. In a real service, make that check and the update one SQL statement, so that two copies arriving together can't both pass.

### From a control to a test

Question four, "did we do a good job?", is best answered by tests that carry the threat's name. `send` signs an event as the provider would.

```python
PAID = {"order": "A-1007", "status": "paid", "amount": 8450, "currency": "EUR"}

@pytest.mark.parametrize("name, args, status", [
    ("T1 forged event", dict(event=PAID, secret=b"guess"), 401),
    ("T2 replayed old event", dict(event=PAID, age=3600), 401),
    ("T3 paid 1 cent", dict(event=PAID | {"amount": 1}), 409),
])
def test_threat_leaves_the_order_waiting(name, args, status):
    assert send(**args).status_code == status
    assert shop.orders["A-1007"]["status"] == "waiting"
```

A fourth test sends a correct event and expects `paid`. Without it, a handler that refuses everything would look perfectly safe.

### Keep the model beside the code

A threat model in a slide deck is dead after one release. A small file in the repository changes in the same pull request as the design:

```yaml
- id: T1
  threat: Anyone can send a "paid" event to the webhook
  answer: fix
  owner: payments
  proof: test_threat_leaves_the_order_waiting
- id: T4
  threat: Stolen phone, the open app orders with the saved card
  answer: accept
  owner: product
  until: 2026-11-30
- id: T7
  threat: Support staff can read every customer's medicine list
  answer: fix
  owner: ""
```

About 15 lines of Python in the pipeline can hold people to it. The heart of the check:

```python
for t in yaml.safe_load(open("threats.yaml")):
    if not t.get("owner"):
        problems.append(f"{t['id']}: nobody owns it")
    if t["answer"] == "fix" and f"def {t.get('proof')}(" not in tests:
        problems.append(f"{t['id']}: no test proves the fix")
    if t["answer"] == "accept" and t["until"] < datetime.date.today():
        problems.append(f"{t['id']}: acceptance ended on {t['until']}")
```

Run on 27 December 2026, it fails the build:

```text
T4: acceptance ended on 2026-11-30
T7: nobody owns it
T7: no test proves the fix
```

It can't judge whether the test is a good one. It does stop a decision from being forgotten.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with attacks instead of the drawing.** "I'd check for SQL injection and XSS" is a list you could say about any system. Ask what the system does and what data would hurt people, draw it, and let the arrows produce the threats.

> [!TRAP]
> **"It's internal, so it's trusted."** Support tools, queues and other services cross boundaries too. Ask what one stolen staff laptop or one broken service could reach.

> [!TRAP]
> **Treating a partner's honesty as proof.** You trust the payment provider. You still have to check that the message came from it, and that amount, currency and order match your own record.

> [!TRAP]
> **Forty threats and no order.** A long list with no ranking gives the work back to somebody else. Name the top three, say why, and say what you leave for later.

> [!TRAP]
> **Doing it once.** A model of last year's design says nothing about the export button added in spring. Tie the review to changes of the picture: new arrow, new data, new kind of user.

## Interview questions

### Q1. What is threat modelling, in plain words?

It's thinking through what could go wrong in a system before somebody else does it for you, and deciding what to do about it.

I use four questions. What are we working on? I draw the parts and how data moves between them. What can go wrong? I walk through the drawing and list threats. What are we going to do about it? Each threat gets an answer and an owner. Did we do a good job? I turn the answers into tests and look again when the design changes.

It's worth the hour because it finds design mistakes, which are expensive later and which scanners don't see. A scanner can tell me a library is old. It can't tell me that any stranger may mark an order as paid. The best moment is when the design is clear and the code isn't written yet.

### Q2. What is a trust boundary? Give three examples.

A trust boundary is a line where data moves between places that different people control, or that have different rights. When data crosses it, I can't rely on what the other side promised, so I check again on my side.

The first example is the phone and the API. The user owns the phone and can send any request without my app. The second is a webhook: the payment partner is honest, but the address is public, so I verify a signature. The third is inside the company: a support tool and the customer database. Staff should see one customer for one reason, with a log, and not export the whole table.

In a review I look at arrows that cross a boundary first, because most serious problems sit there. I also ask what happens in the opposite direction: what do we send out, and does the other side really need it?

### Q3. Explain STRIDE with an example for each letter.

STRIDE is a list of six kinds of threat, so that I don't forget one. I'll use a library app where people borrow e-books.

Spoofing: somebody logs in with somebody's library card number and guesses the PIN. Tampering: the app sends a changed return date and the server accepts it. Repudiation: a librarian removes a fine and there is no record of who did it. Information disclosure: changing an id shows me what another reader borrowed. Denial of service: a script reserves every copy of a popular book. Elevation of privilege: a normal reader calls the route that only librarians should use.

Each one breaks a property: authentication, integrity, proof of actions, confidentiality, availability and authorisation. I walk through the arrows of the drawing and ask all six. If a threat fits two letters I don't argue about it, because the list only exists to help me find things.

### Q4. What is the difference between a threat, a vulnerability and a risk?

A threat is something bad that could happen, for example "a stranger reads another customer's order". A vulnerability is the weakness that makes it possible: the endpoint checks that you are logged in, but not that the order is yours. Risk is how much it matters: how likely it is, combined with how bad the result would be.

The difference is practical. The same vulnerability can be a small risk in one place and a serious one in another. A missing owner check on a list of public opening hours hurts nobody. On medical orders it is an emergency.

A fourth word completes the set: a control is what reduces the risk, here the owner in the query. When I write a finding I name all four, so that a product manager can decide.

### Q5. Threat model this: a mobile app sends an order to an API, and a payment provider reports the result with a webhook.

I'd start with what would hurt: goods sent without payment, other people's orders, and card data. Then three arrows.

From app to API, the user controls everything in the request. So the server looks up prices itself, takes the user from the token, and puts the owner into every query. From app to provider, the card goes straight to the provider's page or SDK, so we never hold it. From provider to API, anyone can reach the address, so I verify the signature over the raw body, reject old events, and compare amount and currency with my own order. The same event twice must change nothing.

Then I look inside: who in support can refund, and is there a limit and a log? And one business abuse: bots that reserve stock without paying, so reservations end after some minutes.

My top three would be the price, the webhook and object access. All three are easy to try from a laptop, and all three cost money or privacy.

### Q6. What is wrong with this threat model?

```text
System: iOS app -> API gateway -> 6 services -> Postgres
Threats: 1. SQL injection  2. XSS  3. DDoS  4. Man in the middle
Mitigation: use prepared statements, WAF, TLS 1.3
Status: done
```

It would fit any system, which suggests that nobody looked at this one. The drawing shows servers and no data. I can't see what is sensitive, who uses the system, or where the boundaries are. There is no outside partner and no staff access, and real systems have both.

The threats are names of attacks. They don't say what happens to whom. "A customer reads another customer's invoice" would be a threat. Object access, first on the OWASP list for APIs, is missing.

Nothing is ranked, no answer has an owner, and "done" has no test behind it. TLS 1.3 also gets credit for more than it does: it protects the connection, not a request that the user wrote on purpose.

I'd start again with one feature, label the arrows with data, and aim for five threats with an owner and a test each.

### Q7. What are the limits of STRIDE, and what else do you use?

STRIDE is good at technical threats to parts and arrows. It is weaker in three places.

First, abuse of features that work as designed: buying all the tickets, using "share my location" to follow an ex-partner. For that I write abuse cases, which are user stories told by somebody with bad intentions. Second, privacy: collecting too much, or linking data that should stay apart, is hardly covered. LINDDUN is a method made for privacy threats, and even without it I ask of each field why we keep it and for how long. Third, one serious goal with many steps, like taking over an account. There I draw an attack tree: the goal at the top, the ways to reach it below. It shows when a strong login is useless because the recovery path is weak.

In practice I use the four questions as the frame, STRIDE for the arrows, and ten minutes of abuse cases with somebody from product.

### Q8. A team says it has no time for threat modelling. What do you do?

I make the first one small and useful for them. I ask for one hour on the feature that worries them most, not on the whole system. They draw, I ask questions, and we leave with at most five tickets in their own backlog, each with an owner.

I also remove the ceremony. No long document and no special tool: a drawing, a short list in their repository, and tests named after the threats. If the session finds one real design problem, the team usually asks for the next one itself.

If they still refuse, I look at what they build. For a feature with payments or health data I'd ask the engineering manager to make it part of the design review, and I'd explain the reason in terms of what could happen to users. For a low-risk internal page I'd let it go. I would rather have good sessions on the 10 designs that matter than a form filled in for 200.

### Q9. How would you run threat modelling across 40 teams with two security engineers?

Two people can't sit in every design meeting, so the teams have to do most of it. I'd train one or two engineers in each team by running a session with them, then watching them run one.

Next I'd sort the work with a few questions in the design template: a new public endpoint, new sensitive data, a new partner, a change to login or payment? All no means the team writes a few lines itself. One yes means a session led by the trained engineer. Payment, login and health data get one of us.

Many threats repeat, so I'd turn the answers into shared parts: one webhook library that checks signatures, one way to load an object with its owner. Then the team picks a solved answer.

I'd measure whether it works by reading incidents and pentest findings: was this threat in the model, and if not, why? Counting finished documents would only show that people can fill in documents.

### Q10. An attacker used a path that your threat model had missed. How do you handle it, and what changes?

First we stop the damage, like in any incident. The threat model comes afterwards, in the review.

There I ask where the gap was. Perhaps the arrow wasn't on the drawing, for example an export job added in spring. Perhaps the arrow was there and we asked the wrong question. Perhaps we knew the threat, accepted it, and the situation changed. Or we had an answer and no test, and the control was removed later. Each needs a different fix: a trigger for new flows, a better set of questions, an end date on acceptances, or a test.

Then I look for the same pattern in other systems, because a missed kind of threat is rarely missed once. I avoid blaming the people who were in the session. A model can never be complete, and if every miss is punished, the next lists will have 200 items and no order, which protects nobody.

### Q11. In the interview you get a drawing and ten minutes. How do you use the time?

I spend the first two minutes on questions: who uses it, what data would hurt people if it leaked, what is public, and what already exists for login. I say my assumptions out loud, so that the interviewer can correct them.

Then a minute on the drawing: I label arrows with data and mark the boundaries. For five minutes I walk the arrows in the order a request travels, and I name threats with a person and a result: "a customer changes the id and reads another person's report". I add one abuse case and one threat from inside the company, because many candidates forget both.

The last two minutes are for priority. I name three, say why they come first, give one answer each and how I'd test it. I also say what I would leave for later. A clear order with reasons is worth more than another ten attack names.

## Problem solving

### Problem 1: A photo of a prescription

Patients take a photo of a paper prescription in the app. The app asks the API for an upload address, sends the photo straight to object storage, and a pharmacist opens it in a web tool. Accepted photos are kept "for later". Find the five threats you would discuss first, with one answer each.

#### Solution

Label the arrows first: health data goes from phone to storage, and from storage to staff.

1. **A patient or stranger opens another photo.** Storage stays private. The API checks the owner and gives a read address that works for a few minutes.
2. **The upload address is used for something else.** It is valid for one object name chosen by the server, one content type, a size limit and a few minutes.
3. **The "photo" is something else.** The pharmacist's browser must never run it. Decode it and write a new image on the server, serve it from a separate domain with a fixed content type.
4. **Staff browse photos out of curiosity.** The tool shows only prescriptions in the pharmacist's queue, and each view is logged with a name.
5. **Photos are kept for ever.** Decide how long the law and the business need them, then delete automatically. A photo that is gone can't leak.

One abuse case is worth adding: the same prescription sent to three pharmacies. Only a business rule finds that.

### Problem 2: Find the missing arrow

A team shows its drawing for a gym app: `App -> API -> Postgres`. They say it's complete. Which questions do you ask to find what is missing?

#### Solution

Ask about moments, because people remember events better than boxes:

- "How does the member learn that a class was cancelled?" Push provider and e-mail service: personal data leaves.
- "What happens when the payment fails?" Payment provider and its webhook.
- "Who fixes a wrong booking, and with which tool?" The admin page, often with one shared login.
- "How does the door know that I'm a member?" A device at the gym with its own key.
- "What does the marketing team look at on Monday?" An export or an analytics SDK.
- "How does new code get there?" The pipeline, which can change everything.

The drawing grows to about nine parts, and the new ones cross boundaries.

## Recap

- Four questions: what are we working on, what can go wrong, what will we do, did we do a good job.
- Draw data on arrows, mark the trust boundaries, and look at the arrows that cross them first.
- STRIDE is a checklist of six kinds of threat. Use it to find threats, and don't argue about the letters.
- Abuse cases find what STRIDE misses: people who use a working feature for a bad purpose.
- Score likelihood and impact from 1 to 3 and take the top five. Every threat gets one answer (remove, reduce, move, accept), one owner and one proof.
- Name tests after threats, and keep the list in the repository beside the code.
- Repeat it when the drawing changes: a new arrow, new data, a new kind of user.
