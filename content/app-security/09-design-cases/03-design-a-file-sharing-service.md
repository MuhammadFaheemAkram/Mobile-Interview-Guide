---
title: Design a File Sharing Service
summary: "Files from strangers, links that anyone can forward, and folders with inherited rights: who may read what right now, how fast a 'stop sharing' really works, and why user files need a domain of their own."
level: senior
tags: [security, files, access-control, share-links, sandboxing]
checked: 2026-12-27
---

## Overview

The pull request is called "Shorter share links". One reviewer has already written "nice".

```python
ALPHABET = string.ascii_lowercase + string.digits
link = "".join(random.choices(ALPHABET, k=6))   # 36**6 = 2,176,782,336
```

Two billion combinations look like plenty. Then somebody asks the database how many links are alive: 4,900,000.

So a stranger who types six random characters finds a real file about once in 444 tries. At 50 tries a second, that's one file every nine seconds. They don't choose whose file. They don't need to: payslips, passports and floor plans arrive by themselves.

A share link looks like an address. In truth it's **a password that we print into a URL**, and people forward it, paste it into chats and leave it in browser histories.

> "Design a service where people upload files and share them with others."

Three questions make this a security case. **Who may read this file right now?** Rights come from folders, groups and links, and they change. **How fast does "stop sharing" work?** Copies of the permission may be on their way. And **what do we do with a file from a stranger?** We store it, open it to make a preview, and show it to somebody who trusts our name.

This page assumes that uploading and syncing work. The File Sync case in the System Design track covers those.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Who uses it? | Companies and schools, 5 million people | Admins want rules for everyone |
| Can people without an account open a file? | Yes, by link | The link is the only proof |
| Which files? | Any, up to 5 GB | Some will be hostile |
| Previews? | Images, PDF, office files | We open strangers' files on our servers |
| Must our staff be unable to read files? | No, but it must be visible | Encryption on the server, logged access |
| How fast must a removal work? | "At once" | Ask what that means in seconds |

**In scope:** folders, sharing with people and by link, previews, downloads, removal, the log for admins.

**Out of scope:** typing together in one document, copyright claims, search inside files.

> [!NOTE]
> "At once" is worth a follow-up. I'd offer: "New downloads stop within a minute. A download that's already running may finish. A copy on somebody's laptop is gone from our control." Few people say no to that, and it saves an expensive design.

## Step 2: What is worth stealing, and from where

The assets, in order: the content of files, the right to read them later, the names of files ("Dismissal_M_Keller.docx" says enough), and the trust in our domain.

The last one surprises people. If we serve any file under our name, someone will upload a false login page and send **our** link to the victims.

| Starting position | Wants | Reaches |
| --- | --- | --- |
| Stranger without an account | Any file with a link | All live links, if they can be guessed |
| A person who had access until yesterday | The same files today | Whatever still works |
| A member with a changed id in the request | Other people's files | Everything, if one check is missing |
| An uploader with a prepared file | Our servers, or the reader's session | The preview worker, the reader's browser |
| A stolen account | All its files, quickly | Everything shared with it, too |

Numbers with a decision each:

- **The link.** With 128 random bits and 4.9 million live links, a billion tries a second for a whole year would still find a file with a chance of less than one in a million billion. *The length solves guessing completely. It doesn't solve forwarding.*
- **The rights.** Suppose 60,000 requests a second at the peak need the question "may this person read this file?" *It has to be cheap, so people will want to cache the answer. A cached yes is a delay in every removal.*
- **The mass download.** A normal person opens 20 files a day. A stolen account can fetch 20,000 in an hour. *Count per person, or nobody notices.*

## Step 3: The drawing

```mermaid
flowchart TD
  B["Client"] -->|1| API["API"]
  B -->|2| RAW["File domain"]
  API --> DB["Rights"]
  API -->|3| W["Previews"]
  RAW --> ST["Storage"]
  W --> ST
```

1. **The API**, on `app.example.com`, has the login and all decisions. It answers "yes, and here is a ticket for this one file, valid for 60 seconds".
2. **The file domain** is a completely different site, such as `example-files.net`. It has no login and no cookies. It gives out bytes against a ticket.
3. **Preview workers** open the uploaded files. They have no network and no database login. A small helper outside hands in one file from storage and saves the pictures that come out.

**Trace one download.** Ben clicks on a file. The API looks up his rights, now, not from a list made at login. It writes "Ben, file 9, version 3" to the log and creates a ticket: a signed URL for exactly this object. The browser follows it to the file domain. A minute later the URL is worthless.

The storage itself is private. If a bucket is public, everything above is decoration.

> [!SENIOR]
> Point at the boundary that isn't obvious: **between storage and our own preview worker**. The file came from a stranger, and it's still a stranger's file after we stored it. "Internal" describes where it lies, not how far you can trust it.

## Step 4: One line per threat

| Who and where | Does what | Stopped by |
| --- | --- | --- |
| **Stranger** | Guesses links | 128 bits, alerts on 404s |
| Stranger | Finds a link in a chat or a log | End date, login for sensitive folders |
| **Removed member** | Uses an old ticket or a cached right | Short tickets, no cached yes |
| Member | Changes the file id | One rights function for every call |
| **Uploader** | HTML file that runs in the reader's session | Other domain, download only |
| Uploader | File that breaks the converter | Sandbox without network |
| Uploader | False login page behind our name | Other domain, scanning, report button |
| Stolen account | Downloads or overwrites everything | Limits, alerts, old versions kept |
| Our staff | Opens a customer's file | Own path, reason needed, visible in the log |

I'd go deep into links, removal and the hostile file, in that order. The rights function comes first, because everything uses it.

## Step 5: Deep decisions

### Who may read this file, right now?

A file sits in a folder, which sits in a folder. Rights are given on any level and hold for everything below. So the question is "walk up from the file to the root, and look for a grant on the way".

```python
ROLE = """
WITH RECURSIVE up(id, parent, deleted) AS (
  SELECT id, parent, deleted FROM nodes WHERE id = :file
  UNION ALL
  SELECT n.id, n.parent, n.deleted FROM nodes n JOIN up ON n.id = up.parent
)
SELECT max(CASE g.role WHEN 'editor' THEN 2 WHEN 'viewer' THEN 1 END)
FROM up JOIN grants g ON g.node = up.id
WHERE g.person = :who AND (g.until IS NULL OR g.until > :now)
  AND NOT EXISTS (SELECT 1 FROM up WHERE deleted)
"""

def role(who, file, now=2000):
    row = db.execute(ROLE, {"who": who, "file": file, "now": now})
    return [None, "viewer", "editor"][row.fetchone()[0] or 0]
```

A school as an example. Ben may read the folder of class 4b. Ana may edit everything. A guest had one file until yesterday. (Rights for groups would be one more join.)

```python
print(role("ben", "trip.pdf"), role("ben", "salaries.xlsx"))
# -> viewer None
print(role("ana", "salaries.xlsx"), role("guest", "trip.pdf"))
# -> editor None

db.execute("UPDATE nodes SET parent = 'staff' WHERE id = 'trip.pdf'")
print("after the move:", role("ben", "trip.pdf"))    # -> None

db.execute("UPDATE nodes SET deleted = 1 WHERE id = 'staff'")
print("after the delete:", role("ana", "trip.pdf"))  # -> None
```

Look at the third result. **Moving a file is a change of rights.** Nobody clicked on "share", and Ben has lost access. The other direction is the dangerous one: someone drags `salaries.xlsx` into a folder that 200 parents can read. So the app asks before such a move: "200 more people will be able to open this."

One function, used by reads, previews, thumbnails, search results, exports and links. Most leaks in products like this come from the second way to the same file: the thumbnail that skips the check, or the search result that shows the name.

**At large scale** you can't walk the tree on each request. The usual answer is a permission service of the Zanzibar kind (OpenFGA and SpiceDB are open-source ones), or a stored list of effective rights per folder. Both can add a delay between "removed" and "really removed". Know how long yours is. Such services also let you ask for a fresh answer, which is slower: use that right after a removal and for sensitive files.

### Links: four decisions

```python
links = {}  # sha256 of the token -> what the link opens

def make_link(file_id: str, days: int, people: set | None = None) -> str:
    token = secrets.token_urlsafe(16)              # 128 random bits
    links[hashlib.sha256(token.encode()).hexdigest()] = {
        "file": file_id, "until": time.time() + days * 86400,
        "people": people, "active": True}        # None: anyone with the link
    return f"https://share.example.com/s/{token}"

def open_link(token: str, person: str | None) -> str | None:
    link = links.get(hashlib.sha256(token.encode()).hexdigest())
    if link is None or not link["active"] or time.time() > link["until"]:
        return None                                # one answer for all: 404
    if link["people"] is not None:
        if person is None:
            return "sign in"
        if person not in link["people"]:           # a login alone isn't enough
            return None
    return link["file"]
```

**Random.** `secrets`, never `random`, whose next values can be calculated from earlier ones. 22 characters are ugly, and nobody types a link anyway.

**Hashed.** The table holds only hashes, so a copy of the database opens no file. A plain SHA-256 is enough here, because a token with 128 random bits can't be guessed from its hash. That's different from passwords. The cost: we can't show an old link again, only make a new one.

**With an end.** Default 14 days, and the company's admin can set a maximum. Links without an end are the main reason why 4.9 million of them are alive.

**With a page in between.** The link opens a page with the file name and a button. Many chat apps and mail scanners open links by themselves. If the link gave the file directly, "downloaded once" would be used up before a person saw it. The page also sends `Referrer-Policy: no-referrer`, so the link doesn't travel to other sites, and tells search engines not to list it.

What no length helps against: **a forwarded link works for whoever gets it.** So offer two kinds and name them honestly: "Anyone with the link" and "Only these people". The second needs a login, or a code to the mail address that was invited. For a company, I'd make the second one the default.

### "Stop sharing" and its real speed

The user clicks, and the row in the database changes in a millisecond. What still works?

| What was given out before | Works for |
| --- | --- |
| Right cached in the API for 5 minutes | Up to 5 minutes |
| Signed storage URL | Until its end, up to 7 days on S3 if you allow it |
| Copy in a CDN that ignores the login | Until the cache time ends |
| A download that has started | Until it's finished |
| A file on a laptop, a screenshot | For ever |

A **signed URL** is a small permission slip: whoever has it can use it, as often as they like, until it ends. S3 checks the time at the start of the request and doesn't ask our database.

Three ways to deal with it:

| Option | Removal works | Costs |
| --- | --- | --- |
| Everything through our API | At once | We carry all bytes, 5 GB files too |
| Signed URL for 60 seconds | In a minute | Large downloads must ask again when they break |
| Check at the edge on each request | At once, almost | More moving parts, a call per request |

I'd take 60 seconds. For a file marked "strictly confidential", the first option, since those are few and mostly small. And the button tells the truth: "Nobody can open it any more. Ben downloaded it on Tuesday." **That last sentence is worth more than a faster removal**, because now the owner knows what really happened.

### A stranger's file on your server

The preview worker opens files with large, old libraries for images, PDF and office formats. Assume that one of them has a hole, and that somebody will send the file that fits. The question then is what the attacker finds on the other side.

So it's a box without anything in it. It takes one file and gives back pictures:

```bash
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65534:65534 \
  --memory 512m --cpus 1 --pids-limit 32 --tmpfs /tmp:size=64m \
  -v "$PWD/in:/in:ro" -v "$PWD/out:/out" preview-worker
```

The folder `out` must belong to user 65534, or the worker can't write its pictures. Docker has no option for a time limit here, so the helper stops the container after, say, 30 seconds.

A shell with the same options shows what an attacker would meet first:

```text
$ wget -T 2 -qO- http://192.0.2.10/
wget: can't connect to remote host (192.0.2.10): Network unreachable
$ touch /in/x
touch: /in/x: Read-only file system
$ touch /etc/x
touch: /etc/x: Read-only file system
```

No network means no call to the cloud's metadata address and no direct way to carry data out. The limits stop the picture of 50,000 x 50,000 pixels that is small on disk and huge in memory. A fresh container per file means that one customer's file never meets another's.

A shared kernel remains. For hostile files from the whole internet, I'd put this into a small virtual machine or a runtime like gVisor. For a company's internal tool, the container is fine.

The preview is an **image that we made**. Ana looks at our pixels, not at the stranger's document. Only the download gives her the original.

### A stranger's file in your reader's browser

Now the other side. Someone uploads `invoice.html`. If it opens under `app.example.com`, its script runs with Ana's login and can read her files. An SVG picture can hold scripts, too.

Two layers, and I want both. The first is the **separate site**. `example-files.net` has no cookies and no login, so a script there has nothing to take. A subdomain such as `files.example.com` is weaker, since cookies can be shared between subdomains and it counts as the same *site*.

The second is a set of headers that make the browser store the file instead of running it:

```python
IMAGES = {"image/png", "image/jpeg", "image/webp"}

def file_headers(name: str, detected: str) -> dict:
    show = detected in IMAGES           # detected by us, not told by the uploader
    kind = "inline" if show else "attachment"
    return {
        "Content-Type": detected if show else "application/octet-stream",
        "Content-Disposition": f"{kind}; filename*=UTF-8''{quote(name, safe='')}",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
    }
```

For a file called `trip "4B".html`, this gives:

```http
Content-Type: application/octet-stream
Content-Disposition: attachment; filename*=UTF-8''trip%20%224B%22.html
X-Content-Type-Options: nosniff
Content-Security-Policy: sandbox; default-src 'none'
Cache-Control: private, no-store
Referrer-Policy: no-referrer
```

The list names what may be **shown**. Everything unknown is a download. The other way round, a list of dangerous types, is never complete. And the name is encoded, because the uploader chose it.

If storage serves the file directly, these headers must be set there. A signed S3 URL can fix the type and the disposition as part of what's signed. The others come from the CDN in front. Then the ticket is the CDN's own signed URL, and the bucket answers only the CDN.

> [!NOTE]
> **Coming from mobile or backend:** the same file can hurt an app. Don't open a shared HTML or SVG file in a WebView that has your session or a bridge to native code. Hand it to the system viewer or show the preview image.

### Should even we be unable to read the files?

Sooner or later the interviewer asks for end-to-end encryption, where only the users' devices have the keys.

| You gain | You lose |
| --- | --- |
| A break-in at our side gives cipher text | Previews, search and virus scans on the server |
| We can't hand over the content, even when an authority asks | "I forgot my password" means the files are gone |
| A strong promise for sales | Links for people without the app get complicated |

For schools and companies I'd choose encryption on the server, with a **separate key per customer** in a key service, and log each use of our own access. A customer with a real need could bring their own key and take it away again.

Then I'd say what this doesn't protect against: someone who breaks into the API reads what the API can read.

## Step 6: Notice, stop, leave

**Notice**

| Signal | Probably | Response |
| --- | --- | --- |
| Many 404s on `/s/` from few addresses | Somebody guesses links | Slow them down, check that no hit followed |
| One person, 500 downloads in an hour | Stolen account, or a leaver | Pause downloads, ask for a login with a second factor |
| 2,000 files changed in ten minutes | Ransomware on a synced laptop | Stop that device, keep all old versions |
| One link, 10,000 openings in a day | False login page, or a popular film | A person looks at it |
| A preview worker crashes on the same file | Broken or prepared file | No retry after three, keep it for analysis |

**Stop.** Switch off one link, all links of one account, or all outside links of one company. End all sessions of a person. Turn previews off completely: people see an icon, and downloads go on. You'll want that on the day a hole in the PDF library is published.

**Leave.** Copies that people have made. Screenshots. Two members who share one login. And files that were infected before any scanner knew them: we scan at upload, again when new signatures arrive, and tell those who downloaded.

## What each level covers

- **Mid-level:** private bucket, signed URLs, a check of the owner on each file, type and size limits at upload, HTTPS.
- **Senior:** one rights function for all paths, long random tokens stored as hashes, tickets of 60 seconds, a separate site for user files, a sandbox without network, and an honest answer on how fast a removal works.
- **Staff:** makes "only these people" the default for companies, asks what 4.9 million live links are for and ends most of them, gives admins a report they'd act on, and decides against end-to-end encryption with reasons that a customer accepts.

## Pitfalls and interview traps

> [!TRAP]
> **"The link is random, so it's private."** Random stops guessing. It doesn't stop forwarding, browser histories, chat previews and logs. Give links an end, and use a login where it matters.

> [!TRAP]
> **"We use presigned URLs, so storage handles security."** Storage checks a signature and a clock. It doesn't know that Ben was removed ten minutes ago. The decision is made when you sign, so sign late and for a short time.

> [!TRAP]
> **User files on the app's own domain.** An uploaded HTML or SVG file runs with the reader's login. A new domain costs a few euros a year.

> [!TRAP]
> **Trusting the type that the uploader sends.** `Content-Type: image/png` is a claim. Look at the bytes, and still treat the file as hostile, because a file can be a valid picture and something else as well.

> [!TRAP]
> **Checking the download and forgetting the thumbnail.** Each second way to the same content needs the same function: preview, search, export, e-mail notice, activity list.

## Interview questions

### Q1. How long must a share link be, and how do you calculate it?

I compare the number of possible links with the number of live ones. Six characters from 36 give about 2.2 billion. With 4.9 million live links, one random try in 444 hits a file. That's useless.

With 128 random bits, about 22 characters, even a billion tries a second for a year has practically no chance. So I use that, from a cryptographic random source, never from the ordinary `random` function.

Then I say what length doesn't solve. A link gets forwarded, ends up in chats, histories and logs. So links have an end date, the owner sees when they were opened, and sensitive folders allow only named people who log in.

I also store only a hash of the token, so a leaked database doesn't open any files.

### Q2. A user clicks "stop sharing". How do you make sure that it works, and how fast?

The rights live in one place, and every new request asks there. So the next click by the removed person fails.

What remains are permissions that I've already given out. A signed storage URL works until it ends, and storage doesn't ask my database. So I sign for 60 seconds, right when the person clicks. I don't put signed URLs into lists or e-mails.

I don't cache a "yes" for longer than I can explain. If performance forces me to, I remove the cached entry when the rights change, and still give it a short life in case that message gets lost.

A running download may finish, and copies on laptops are outside my control. I'd tell the owner who has downloaded the file and when. For the few strictly confidential files, I stream through the API, so each request is checked.

### Q3. Why do user files need their own domain?

Because a browser gives a page the rights of the site it comes from. If someone uploads an HTML file and it opens under my app's address, its script can act as the logged-in reader: read files, change shares, create links.

On a separate site without login and cookies, the same script finds nothing.

I'd use another registered domain, not a subdomain. Subdomains can share cookies with the main site, and browsers treat them as the same site, which weakens SameSite protection.

There's a second reason. Sooner or later somebody uploads a false login page, and mail filters put the domain on a block list. I'd rather have that happen to the file domain than to the address where all customers log in.

On top, I send `attachment` for everything except a few image types, `nosniff`, and a sandbox policy.

### Q4. What is wrong with this endpoint?

```python
@app.get("/files/{file_id}/download")
def download(file_id: str, user: User = Depends(current_user)):
    f = db.get(File, file_id)
    if f.is_shared or f.owner_id == user.id:
        url = s3.generate_presigned_url(
            "get_object", Params={"Bucket": B, "Key": f.key},
            ExpiresIn=604800)
        return {"url": url, "name": f.name}
    raise HTTPException(403)
```

`is_shared` asks whether the file is shared with **anybody**, not with this user. So every logged-in person can download every shared file by its id. The check must ask for this person's right.

The URL lives for seven days, which is S3's maximum. It can be forwarded, and removing the share doesn't end it. I'd use 60 seconds.

The URL has no fixed type and disposition, so an uploaded HTML file may open as a page. It runs on the storage address, not on ours, but it's still a handy false login page. I'd fix both in the signature.

There's no log, so nobody can say later who fetched the file. And a missing file crashes with a 500, because `f` is `None`, while a foreign one gives 403. So a stranger learns which ids exist. I'd answer 404 for both.

### Q5. How do you make previews of files that may be hostile?

I assume the converter will be broken one day, and design for that day.

The worker gets one file and returns images. It has no network, no login to anything, a read-only file system, an unprivileged user, and limits for memory, time and processes. Each file gets a fresh container. If someone takes it over, they find their own file and nothing else.

A helper outside the box takes jobs from a queue, hands in the file and stops the box after 30 seconds. It checks the result as well: is it really a PNG of a sensible size? The output comes from a place that I've declared untrusted.

For files from the open internet I'd use a stronger wall than a container, such as a small virtual machine.

And I keep an off switch. On the day a hole in the library is published, I turn previews off, and downloads continue. That costs comfort for a day, no data.

### Q6. Folders inherit rights. Where do such models go wrong?

In three places. First, moves. Dragging a file into another folder changes who can read it, and nobody thinks of it as sharing. So the app says how many people will gain access, and the log records it as a change of rights.

Second, exceptions. "This folder, but not that file inside" is hard to reason about. Each exception makes the answer to "who can see this?" harder. I'd avoid denies inside a tree and tell people to use a separate folder.

Third, speed. Walking up the tree for each file in a list is slow, so people store the result. Then a change at the top must update thousands of rows, and for some seconds the old rights hold.

I'd test with a table: person, file, expected role, and run it after moves, removals and restores from the bin. And I'd give owners one screen that answers "who can open this, and why?"

### Q7. A teacher's account is taken over. What stops the attacker from taking everything in an hour?

The rights don't help, since the attacker is the teacher. So I need volume and habit.

A person opens perhaps 20 files a day. At 200 in an hour, the system asks for a second factor again. At 500, downloads pause and an admin gets a message. "Download the whole folder" as one zip counts with all its files, not as one download.

New device, new country and a mass download together are a strong signal, even at smaller numbers.

Damage by writing is the other half. The attacker could encrypt or delete everything. So old versions and deleted files stay for 30 days, and no ordinary user can shorten that.

Afterwards, the log must say exactly which files were opened. That decides whether the school informs 20 families or 2,000. I'd design the log for that question.

### Q8. How do you stop people from using your service to spread malware or false login pages?

I accept that it'll happen, and make it short and unattractive.

Files with public links get scanned when they're uploaded and again when the scanner learns something new. HTML is never shown, only downloaded, so a false login page doesn't work as a page. New accounts can create few public links, and each link has a limit on downloads per day.

The page before the download has a "report" button, and a report reaches a person within hours. A link that's opened 10,000 times in a day gets looked at without a report.

Everything runs on the file domain, so a block list hits that and not the login page.

What I wouldn't do is block file types for paying companies without asking. An engineering office sends programs and scripts all day. For them, the admin decides.

### Q9. A customer asks: "Who has opened this contract since March?" What do you need to answer that?

A log written at the moment of the decision, not reconstructed from web server logs. One line per event: who or which link, which file and version, when, from where, what kind (preview, download, export), and the result.

For links without a login, the honest answer is "somebody with this link, from this address, at this time". If the customer needs names, they need the other kind of link.

The log must be hard to change. The service can add lines, not edit them, and it's stored apart from the app's database. Admins of the customer can search it for their own files only.

Then the limits. How long do we keep it? I'd say a year, and tell the customer. And the log is personal data about employees, so who may look at it is itself a right.

I'd also check that previews are in it. Many systems log only downloads, and people read in the preview.

### Q10. On Monday you learn that a cached permission let removed members read files for up to a day. How do you handle it?

First I stop it: shorten the cache to seconds or turn it off, and watch whether the database can take that. If it can't, I remove cached entries on each change of rights, and keep a short life as a safety net.

Then the size. From the log I select every read after a removal: person, file, time. That gives a list of real cases, not "all customers may be affected".

I bring in the people for data protection on the same day. If personal data was read by someone without the right, a clock of 72 hours may run in the EU, and that's their call, not mine.

Affected customers get a plain message with their own list.

The lasting fix is a test: remove a person, and check after five seconds that every path refuses, including previews and search. It runs all day in production with a test account, because this mistake came from a setting, not from code.

### Q11. The company has 4.9 million live links. Most are years old. How do you clean that up without breaking customers' work?

I'd start with data: how many were opened in the last 90 days? I'd expect a small part. That number changes the discussion from "you'll break everything" to "it concerns these few".

Then in steps. New links get an end date from today, 14 days by default. Links that nobody has opened for a year are switched off, not deleted, so one click by the owner brings them back. Owners get one message with a list, not one mail per link.

For links in use, I ask the company's admins to choose a maximum. Many will want 90 days and exceptions for a few, such as a price list on the website.

I'd run it with ten customers first and count the support calls.

Short links with six characters can't stay, however often they're used. Those get a new address, and the old one shows a page that asks the visitor to contact the owner.

## Problem solving

### Problem 1: The link with a password

Customers want links with a password for people without an account. A colleague proposes: the page asks for the password, compares it in JavaScript, and then calls the download. Design it properly, and say what it's worth.

#### Solution

A check in JavaScript is a hint, not a lock. The download call works without it, for anyone who reads the page's code.

On the server:

1. `POST /s/{token}/unlock` with the password in the body. The server compares it with a slow hash (argon2id), since people choose short ones.
2. If it fits, the server answers with a ticket for this file, valid for some minutes and bound to this link.
3. The download needs the ticket. No password in the URL, or it ends up in logs and histories.
4. At most ten wrong tries per link per hour, for all visitors together. A limit per address isn't enough. Yes, a stranger with the link could lock it for an hour. That's acceptable here.
5. Switching the link off kills its tickets.

**What is it worth?** It helps if the link leaks and the password doesn't. Most people send both in the same e-mail, and then it's worth nothing. So the page for creating it says: "Send the password another way, for example by phone."

If a customer wants to be sure who opens the file, I'd steer them to "only these people", with a code to the invited address. It gives a name in the log, and that person can be removed later. A shared password can't do either.

### Problem 2: The zip export

"Download folder as zip" runs as a background job, because big folders take minutes. When it's ready, the user gets an e-mail with a link. Find four ways in which this leaks files, and fix each.

#### Solution

1. **The job checks nothing.** It gets a folder id and packs everything. If the folder holds a subfolder that this user can't read, it's in the zip. *The job runs with the user's rights and asks the same function for each file.*
2. **Time passes.** The user is removed from the folder while the job runs, or before they click. *Check again at the download, not only at the start.*
3. **The link in the e-mail is a signed URL** with a life of a week. It gets forwarded. *The mail links to a page in the app. There the user is logged in, and the click creates a ticket for 60 seconds.*
4. **The zip stays in storage**, a copy without rights and without an owner. A year later, somebody finds a bucket with 80,000 exports. *Delete after 24 hours with a storage rule, not with a job that might fail. Encrypt it with the customer's key.*

A fifth one for the log: one line "exported folder 12" hides 900 files. Write down each file, or the question "who has seen this contract?" gets a wrong answer.

## Recap

- A share link is a password in a URL. 128 random bits, stored as a hash, with an end date.
- Length stops guessing. It doesn't stop forwarding, so offer "only these people" and make it the default where it matters.
- One rights function for every path: read, preview, thumbnail, search, export.
- Moving a file changes who can read it. Tell the user how many people gain access.
- "Stop sharing" is as slow as the oldest permission you gave out. Sign late, for about 60 seconds.
- Tell the owner who has already downloaded the file. That's more honest than a promise of "at once".
- Previews run in a box without network, logins or other people's files, and have an off switch.
- User files live on a separate site, and everything except a few image types is a download.
- A stolen account passes every rights check. Count downloads per person, and keep old versions.
- Log the decision with person, file and version, so that you can say who has to be informed.
