---
title: Security for App and API Engineers
summary: "One small feature, a profile photo, seen by somebody who wants to misuse it: every station from the screen to the backup, what goes wrong there, which part of the track owns it, and six habits."
level: core
tags: [application-security, attack-surface, api, mobile, concept-map]
checked: 2026-12-27
---

## Overview

"A user can set a profile photo." Three points, one sprint, and the test is green. A week after the release, somebody who has never met Ana opens her profile, saves the picture and asks the file where it was taken:

```text
camera     ExampleCam
latitude   48 deg 12' 30.0" N
longitude  16 deg 22' 12.0" E
```

She took it in her kitchen. The phone wrote the position into the file, the app sent the file, the server stored it and gives it to everyone who asks. No line in this feature is broken, and nobody attacked anything. It does exactly what the ticket says.

The ticket describes a user who wants what we want. **Security starts with the second question: who else can use this, and what would they get out of it?**

This page takes that one feature and follows it the way such a person would, from the button on the screen to the backup in the storage. At each station you see what goes wrong, what stops it, and which part of the track explains it. Then a payment gets the same treatment, more briefly.

Interviewers like small features for the same reason. "Users can upload a photo. What could go wrong?" needs no special knowledge, and within five minutes it shows whether you think beyond the happy path.

## The journey of a photo

```mermaid
flowchart TD
  A["1. The phone picks a photo"] --> B["2. It travels"]
  B --> C["3. Who is sending?"]
  C --> D["4. Whose photo is it?"]
  D --> E["5. What is in the file?"]
  E --> F["6. Where is it stored?"]
  F --> G["7. Who gets to see it?"]
  G --> H["8. What stays afterwards?"]
```

### 1: The phone picks a photo

The app runs on a device that belongs to the user. The user can change it, and so can malware on it. Everything that the app checks is a favour to honest people: a clear message before a slow upload.

- **Goes wrong:** the app keeps a copy of the photo in a folder that ends up in a backup, or writes the upload address with the token into a log.
- **What stops it:** the system's photo picker, so that the app sees one photo and not the whole library. Temporary files that are deleted. No tokens in logs.
- **Read:** Storing Data on the Phone, Reverse Engineering and Tampering.

### 2: It travels

Between phone and server are a café network, a phone company and several machines that you don't know. TLS makes sure that they can't read or change the photo, and that the other side really is your server.

- **Goes wrong:** somebody turned certificate checks off for a test, and the line went into the release.
- **What stops it:** the platform's default behaviour, left alone.
- **Read:** Network Security and Pinning, TLS and Certificates.

### 3: Who is sending?

The server sees bytes. A token or a session cookie says which account they belong to. That's **authentication**: who are you?

- **Goes wrong:** the token never expires, still works after "log out", or is accepted although it was made for another service.
- **What stops it:** a well-known library, short lifetimes, a way to end a session on the server.
- **Read:** Sessions and Tokens, JWT in Depth, OAuth and OpenID Connect.

### 4: Whose photo is it?

Now comes the station where most real holes are. Ben is logged in, correctly. His request says "set the photo of user 41". User 41 is Ana. **Authorisation** asks: may *this* caller do *this* to *that* object?

- **Goes wrong:** the server checks the login and then trusts the number.
- **What stops it:** take the user from the token and leave the number out of the request. Where a number is needed, the query contains the owner.
- **Read:** Object-Level Access, Roles, Attributes and Relationships.

### 5: What is in the file?

The name says `me.jpg`, the header says `image/jpeg`. Both are text that the sender chose. The file can be a web page, a program, or a picture that is small on disk and huge in memory.

- **Goes wrong:** a program that decodes pictures is fed by strangers. A hole in it, or its hunger for memory, becomes your problem.
- **What stops it:** a limit on bytes before you read all of them, a limit on pixels before you decode, and a new picture made from the old one.
- **Read:** SSRF, Files and Deserialisation. For how often somebody may try: Rate Limits and Abuse.

### 6: Where is it stored?

- **Goes wrong:** the file name from the request becomes part of a path. Or "import your photo from a link" makes your server open an address inside your own network. Or the storage bucket can be listed by everyone.
- **What stops it:** names that the server invents, private storage, and a very strict view on addresses that come from users.
- **Read:** SSRF, Files and Deserialisation. For links: GraphQL, gRPC and Webhooks. For several customers in one storage: Multi-Tenant Isolation.

### 7: Who gets to see it?

The photo goes back out, into browsers and other apps. Each of them has to be told what it is.

- **Goes wrong:** a stored "picture" is really HTML and runs in the browser under your domain. Or a cache keeps a private photo and shows it to the next person. Or the profile answer contains the e-mail address next to the photo, because the whole record was sent.
- **What stops it:** a fixed content type, a cache header that says "private", a check of who may look, and an output model with only the wanted fields.
- **Read:** XSS and Content Security Policy, Errors, Logs and Data Exposure.

### 8: What stays afterwards?

Ana deletes the photo. Is it gone? There's the resized copy, the cache near the user, the message to a partner, the backup.

- **Goes wrong:** "deleted" means that a column is empty and the file still answers at its old address.
- **What stops it:** a list of all copies, made on the day when you design the feature.
- **Read:** Errors, Logs and Data Exposure, and When Something Leaks.

> [!SENIOR]
> Nobody can protect eight stations equally well in one sprint. Say which one you'd do first and why. Here it's station 4, because everybody with an account can use it with one changed number. The memory problem at station 5 needs a little more knowledge and hurts everyone at once, so it comes second.

## In practice

### The version from the ticket

This is a small FastAPI service. It checks the login, and it passes the test "Ana uploads a photo and sees it".

```python
@app.put("/users/{user_id}/photo")
async def set_photo(user_id: int, request: Request, authorization: str = Header()):
    if authorization not in USERS:
        return Response(status_code=401)
    (STORE / f"{user_id}").write_bytes(await request.body())
    (STORE / f"{user_id}.type").write_text(request.headers["content-type"])
    return {"ok": True}


@app.get("/users/{user_id}/photo")
def get_photo(user_id: int):
    kind = (STORE / f"{user_id}.type").read_text()
    return Response((STORE / f"{user_id}").read_bytes(), media_type=kind)
```

Now four requests that weren't in the ticket, sent by Ben, who has an ordinary account:

```text
Ben sets Ana's photo     200
<b>test</b> as a photo   200, served as text/html
169 megapixels           200, 0.5 MB on disk, 507 MB when decoded
12 MB of random bytes    200
```

The third line deserves a second look. A single-colour picture of 13,000 by 13,000 pixels is tiny as a file. Each pixel needs three bytes in memory, so the program that makes the thumbnail suddenly needs half a gigabyte. A size limit on the file doesn't see it.

### The same feature, a little suspicious

The first repair removes a parameter. If the address has no user number, nobody can send a wrong one:

```python
@app.put("/me/photo")
async def set_photo(request: Request, me: int = Depends(caller)):
    data = await asyncio.to_thread(clean, await read_limited(request))
    name = secrets.token_urlsafe(16)
    (STORE / name).write_bytes(data)
    old, PHOTO_OF[me] = PHOTO_OF.get(me), name
    if old:
        (STORE / old).unlink(missing_ok=True)
    return {"ok": True}
```

`caller` turns the token into a user or answers 401. `read_limited` counts the bytes as they arrive and stops with 413 above 10 MB, so the memory never holds more. The name is random and has nothing to do with the request. The old file goes away.

The heart is `clean`. It doesn't try to recognise bad files. It makes a new picture:

```python
def clean(data: bytes) -> bytes:
    try:
        img = Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP"])
        if img.width * img.height > MAX_PIXELS:
            raise HTTPException(413)
        img = ImageOps.exif_transpose(img).convert("RGB")
    except Image.DecompressionBombError:
        raise HTTPException(413)
    except (OSError, SyntaxError, ValueError):
        raise HTTPException(415)
    img.thumbnail((512, 512))
    fresh = Image.new("RGB", img.size)
    fresh.paste(img)
    out = io.BytesIO()
    fresh.save(out, "JPEG", quality=85)
    return out.getvalue()
```

`Image.open` in Pillow reads only the header, so the pixel count is known before anything is decoded. For extreme sizes it refuses by itself, with the `DecompressionBombError`. Only the pixels are copied into `fresh`. The position, the camera name and everything else in the old file stay behind.

Reading needs a decision that the ticket never mentioned: who may look?

```python
@app.get("/users/{user_id}/photo")
def get_photo(user_id: int, me: int = Depends(caller)):
    name = PHOTO_OF.get(user_id)
    if name is None or not may_see(me, user_id):
        raise HTTPException(404)
    headers = {"X-Content-Type-Options": "nosniff",
               "Cache-Control": "private, no-cache"}
    return Response((STORE / name).read_bytes(),
                    media_type="image/jpeg", headers=headers)
```

The same requests again, plus one from a user whom Ana has blocked:

```text
position in the download  none
Ben sets Ana's photo      405, the route no longer exists
blocked user looks        404
<b>test</b> as a photo    415
169 megapixels            413
12 MB of random bytes     413
```

It's still a sketch. The photo names live in memory, nothing limits how often somebody uploads, and files from strangers should be decoded in a separate process with little memory and no rights. But each further step is now a small one.

### The other feature: a payment

With money, the same walk has other stations. Read each row as "somebody will try this":

| Somebody could | What stops it | Read |
| --- | --- | --- |
| Send their own price in the request | The server calculates it from the item | Threat Modelling |
| Press twice, or repeat the call | One key for each purchase, stored | Design a Payments API |
| Send a fake "paid" message | Signature on the callback, checked | GraphQL, gRPC and Webhooks |
| Refund somebody else's order | Right for the role and the order | Object-Level Access |
| Try stolen cards, one cent each | Limits by card, account and device | Design a Payments API |
| Read card numbers in logs | Never have them. The provider takes them | Errors, Logs and Data Exposure |

None of these rows is a programming error in the usual sense. The code works. It believes somebody whom it shouldn't.

> [!NOTE]
> **Coming from mobile or backend:** a bug is found when users complain. A hole produces no complaint, because the person who finds it is happy. So "nobody has reported anything" is no sign that all is well.

## Six habits

### Ask who else can call this

Every route, deep link, message and exported screen can be used by somebody whom you didn't have in mind. Your own app is one possible client. A script with ten lines is another.

### Say what must never happen

Write one sentence for each feature before the code: "Nobody sees a photo of a person who has blocked them." A requirement in this form can be tested. "It must be secure" can't.

### Decide on the server

The app may hide a button, check a form, show a lock. The decision itself belongs where the user can't change it.

### Take the safe thing apart from the risky thing

Text for the database goes in as a parameter. Files from strangers are decoded in a corner without rights. Each time data and instructions are kept apart, a whole family of mistakes ends.

### Test as the other user

For each test "Ana can", write "Ben can't". It costs five lines and finds the most common hole there is.

### Plan the end

How is it deleted, how is a key changed, how do you turn the feature off tonight? The answers are cheap on the first day and expensive in the first incident.

## Pitfalls and interview traps

> [!TRAP]
> **"Only our app calls this API."** Anybody can watch what their own phone sends and repeat it. Attestation services such as App Attest and Play Integrity give a useful signal, but they don't know whether Ben may change Ana's photo.

> [!TRAP]
> **Stopping at the login.** "The endpoint is protected, you need a token." A token is easy to get: you register. Ask what a normal, logged-in, curious user can do.

> [!TRAP]
> **Believing the label.** File name, `Content-Type`, price, role and user number in a request are claims. Use them only after you've found out for yourself.

> [!TRAP]
> **A long random address as a permission.** It protects against guessing. It doesn't protect against forwarding, browser history, logs or a person who has been blocked since then.

> [!TRAP]
> **Listing twenty dangers.** In an interview, name the two that you'd fix first and give a reason. The full list can come afterwards.

## Interview questions

### Q1. You're asked to build "users can upload a profile photo". What do you ask before you write code?

I ask about people first. Who may see the photo: everyone, contacts, only logged-in users? What happens after blocking somebody or deleting the account? Are there children among the users?

Then about the file. Where does it go, who opens it later, does a partner get it?

From the answers I write down what must never happen. For example: nobody changes another person's photo, no photo tells where it was taken, one upload can't slow down everybody else.

Those three sentences decide most of the design. The user comes from the token, not from the address. The server makes a new picture from the uploaded one, so position data and strange content disappear. There are limits on bytes, pixels and attempts.

It takes ten minutes and saves the discussion after the release. I'd put the sentences into the ticket, because then they become tests.

### Q2. What is the difference between authentication and authorisation?

Authentication answers "who are you?". Authorisation answers "may you do this, to this object, now?".

The first happens once for a request, usually in one shared place such as a gateway or a middleware. The second depends on the object. Only the code that knows invoices can know who may read invoice 1042. That's why it's forgotten more often: there's no single place that can do it for everyone.

A typical hole looks fine at first sight. The route needs a token, the token is checked properly, and then the handler loads whatever id was in the address.

In HTTP, 401 means that I don't know who you are. 403 means that I know you, and the answer is no. For objects of other people I often send 404 instead, so that the answer doesn't confirm that the object exists.

### Q3. Our API is only used by our own mobile app. Is that a protection?

No. Whoever has the app has everything that the app has. They can watch their own traffic with a proxy, unpack the app, and send the same requests from a script with different numbers.

A key inside the app doesn't change that. It's in every copy, so it's published.

App attestation helps a bit. Apple and Google can confirm that a request comes from a real copy of my app on a real device. That makes mass abuse more expensive, and I'd use it for sign-up or for payments. But it says nothing about rights. A real user on a real phone can still ask for somebody else's order.

So I build the API as if everybody could call it, with their own account and with bad intentions. After that, whatever the app adds is welcome.

### Q4. Input validation: in the app, on the server, or both?

Both, for different reasons.

In the app it's for the person. They see at once that the photo is too large, and don't wait for an upload that fails. On the server it's for safety, because the app can be skipped. If I have to choose one, it's the server.

The two should agree, or users get strange errors. So I like one description of the rules that both sides use, for example a schema from which client code is generated.

Validation isn't the whole defence, though. It says whether a value has the right shape. A valid name like `O'Brien` can still break a query that was glued together, and a valid order number can belong to somebody else. So after validation come two more questions: may this caller use this value, and am I passing it on in a safe way?

### Q5. What is wrong with this endpoint?

```python
@app.post("/orders")
def create_order(body: dict, user=Depends(current_user)):
    total = body["price"] * body["quantity"]
    order = db.save_order(user.id, body["item_id"], body["quantity"], total)
    payments.charge(user.card_id, total)
    return order
```

The price comes from the client. Anybody can send 0.01, and the card is charged with that. The server has to look up the price of the item itself.

The quantity has the same problem in another form. With `-3` the total becomes negative, and depending on the provider that's an error or a refund. It needs a type and a range.

There's no protection against a repeated request. If the app loses the connection and tries again, the customer pays twice. I'd ask for one key for each purchase and store it with the order.

And the order is saved before the payment. If the charge fails, there's an unpaid order that may be delivered. It needs a state such as "waiting for payment".

What's good: the user comes from the session, not from the body. The test I'd write first is the simplest one: send a wrong price and expect that it has no effect.

### Q6. What is an attack surface, and how do you make it smaller?

It's the sum of all places where somebody from outside can put something in or get something out: routes, forms, uploads, deep links, webhooks, admin pages, open ports, and also the libraries that touch this data.

The best way to make it smaller is to remove things. An old API version that three users still need, a debug page, a file format that nobody asked for. What doesn't exist needs no defence.

Next I narrow what stays. The admin page isn't reachable from the internet. The upload accepts three formats and not thirty. The database user of the service can't create tables.

I'd start with a list, because you can't shrink what you don't know. Comparing the routes in the code with those that were really called in the last month is a good first step. It usually shows something that everybody thought was switched off.

### Q7. Why isn't it enough to check the type of an uploaded file?

The extension and the `Content-Type` header are written by the sender. The first bytes of the file, which many libraries look at, are a better sign, but a file can begin like a picture and contain something else later on.

Even a perfect picture can hurt. It can carry the position of a private home. It can be half a megabyte on disk and half a gigabyte in memory. Or it can be built to hit a mistake in the decoder.

So I don't try to prove that the file is good. I limit bytes and pixels, let a decoder with an allowlist of formats read it, and save the pixels as a new file. I throw the original away or keep it private. When I serve it, I set the type myself and add `nosniff`.

The decoder is the risky part, so it runs in a separate worker with little memory, a time limit and no way to the network.

### Q8. Should photos have secret addresses, or should each request be checked?

It depends on what the photo is worth.

For a public avatar, a random address behind a CDN is fine. It's fast and cheap, and everybody may see it anyway. The random part stops people from walking through all numbers.

For private photos I want a check. The straightforward way is that each request goes through my service, which asks "may this person see it?". It's exact, but all traffic passes through my servers.

The usual middle way is a signed address: the API checks once and gives out a link that works for a few minutes, and the storage or CDN delivers the file. The price is a gap. During these minutes the link works for anyone who has it, also after a block. So I keep the time short and never put such links into e-mails.

With millions of photos I'd use signed links and measure two things: the share of CDN hits, and how long a revoked photo can still be opened. The product owner has to accept the second number.

### Q9. Ana blocks Eve, but Eve still sees Ana's new photo the next day. Where do you look?

I follow the photo backwards from Eve's screen.

First, does Eve's app even ask? It may show the old file from its own cache. "New photo" is a useful hint: if it's really new, the app got it after the block, so the cache isn't the explanation.

Then I'd call the API as Eve. If the photo comes back, look at the check. Maybe it was added to the profile page and not to the photo route, or not to the search results and the comments. That's typical: one rule, five places, one forgotten.

If the API says 404, something between us answers: a CDN that keeps photos by address and doesn't know who is asking. Then the header or the cache rule is wrong.

The lasting repair is one function that decides who may see what, used by every route that returns people. And a test that goes through all of these routes as a blocked user, so that the sixth place can't be forgotten.

### Q10. Support staff want to see an app "as the user" to help faster. How do you build that?

I ask what they really need. Often it's three facts, such as app version, last error and subscription state. A small support page with these is safer than a full view.

If they do need the view, then: read only, for one user, for a short time, with a reason such as the ticket number. The person logs in as themselves, with a strong second factor, and the system notes "employee 12 looks at user 41". It must never look as if user 41 did something.

I'd hide what help doesn't need: messages, card details, health data. Changing the password or the e-mail address isn't possible in this mode.

And somebody reads the log. A simple rule helps: show me employees who opened more profiles than usual, or profiles without a ticket.

I'd also tell users that this exists, in the privacy text or even with a note in the app. If that feels uncomfortable, the design isn't right yet.

### Q11. The photo feature has been live for two years. You find out that two million stored photos still contain positions. What do you do?

First I stop the growth: new uploads get cleaned from today. That's a small change and can go out within hours.

Then the question is who could get at the old ones. If the originals are public, I'd cut that quickly, for example by letting the delivery path remove the data before it sends the file, even if that's slow. Then nobody has to wait for the big clean-up.

The clean-up is a job in the background: list, clean, replace, count, with a limit so that it doesn't slow down the service. I test it on a thousand photos and look at the result, because a mistake would damage two million pictures. The caches have to be emptied, and I'd ask what happens with backups and with partners who got copies.

At the same time I inform the people responsible for data protection. Home addresses of users were readable. Whether it has to be reported to an authority is their decision. Under the GDPR there are 72 hours from the moment we know, so I don't wait until the repair is finished.

Afterwards I'd ask which other uploads we have.

### Q12. How do you get every product team to think like this without slowing them down?

I make the safe way the short way. If there's a ready component for uploads that limits, cleans and stores, a team uses it because it saves a day. Nobody has to know that a tiny picture can fill the memory of a server.

Then I add a question at the moment when a feature is still a ticket. Three lines are enough: who else can call this, what must never happen, what happens when we delete it. Most features need five minutes for that. If the answer contains money, permissions, files or new personal data, the team calls us for an hour.

I'd measure whether it works: how many features with these four signs came to us before they were built, and which types of finding still come back.

What I wouldn't do is a form with forty questions. People fill it in without reading, and we'd have paper instead of security.

## Problem solving

### Problem 1: Share a shopping list

A shopping app gets a new feature: "Tap Share, and the app makes a link. Whoever opens the link can see the list and tick things off, without an account." Walk through the stations. What are the three most important dangers, what must never happen, and what do you ask the product owner?

#### Solution

**What must never happen:** somebody reaches a list whose link they never got. A link gives more than this one list. The owner can't take it back.

**Three dangers, in this order:**

1. **The link is the permission.** Whoever has it is in, also after a forwarded message or a screenshot. So it needs a long random part (128 bits), and the owner sees "shared" with a button to end it. A new share makes a new link.
2. **The guest gets too much.** The route must work with the list of the link and nothing else. Can a guest rename the list, see the owner's e-mail address, or find the owner's other lists in the answer? The output is a small model of its own.
3. **Writing without an account.** Anybody can fill the list with ten thousand entries or with insults. There are limits on length, number and speed, and the text is shown as text, in the app and on the web page.

**Two smaller ones:** the link must not appear in analytics or in the `Referer` header when the page loads something from elsewhere. And chat apps open links to make a preview, so opening alone must not change anything.

**Questions for the product owner:** should a link end by itself, for example after 30 days without use? Is it important to see who ticked something off? If yes, guests need at least a name, and we have personal data.

**What I'd accept:** forwarding. A family uses it exactly for that. For a list of medicines I'd decide differently, and that's the sentence to say aloud: the same design is right for shopping and wrong for health.

## Recap

- A ticket describes the user who wants what you want. Ask who else can use the feature.
- Follow the data: phone, network, identity, ownership, content, storage, viewers, leftovers.
- Most real holes are at "whose object is it?". Being logged in isn't being allowed.
- Everything in a request is a claim, including file type, price and user number.
- Make a new picture from an uploaded one. That removes positions and surprises together.
- The best repair takes away a parameter, a format or a route.
- Write "what must never happen" before the code, and test as the other user.
- Name the two dangers that you'd fix first, with a reason.
- The rest of the track goes deeper, station by station.
