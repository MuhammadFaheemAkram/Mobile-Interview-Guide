---
title: Passwords and Passkeys
summary: "How to store passwords so that a stolen table is worth little, why stolen lists beat most logins, and how a passkey removes the shared secret altogether."
level: core
tags: [passwords, argon2id, passkeys, webauthn, credential-stuffing]
checked: 2026-12-27
---

## Overview

A ferry company updates its Python packages. Tests are green. The next morning a few customers can't log in, and all of them say that they are typing the right password. They are.

```text
bcrypt 4.3.0   checkpw(typed)                    -> True
bcrypt 4.3.0   checkpw(typed[:72] + b"XXXXX")    -> True
bcrypt 5.1.0   checkpw(typed)                    -> ValueError: password
               cannot be longer than 72 bytes, truncate manually if necessary
```

These customers use long passphrases. The bcrypt algorithm reads only the first 72 bytes, and the old library dropped the rest without a word. So the second line was true for years: the end of the password could be anything. The new version refuses to pretend. The repair: cut the input to 72 bytes in your own code, then move these accounts to Argon2id.

A **password** is a secret that both sides know: the user types it and the server checks it. Everything that goes wrong follows from that. It can be stolen from the server, typed into a fake page, or used again on another site. A **passkey** is a key pair. The private half stays with the user's device or password manager, and the server only holds a public key, which is useless to a thief.

Interviewers start with "how do you store passwords?" and then move to the parts people haven't prepared: what the attacker does with a list of logins from another site, what exactly a passkey signs, and what happens when the user loses the phone.

## How it works under the hood

### What a slow hash buys

A hash turns a password into a value that can't be turned back. The attacker with a stolen table doesn't turn anything back. They hash guesses and compare. So the only question is what one guess costs.

I measured both on the same small shared machine, one core, from Python:

| | Guesses per second | Ten million common passwords, one user |
| --- | --- | --- |
| SHA-256 with a salt | about 2,800,000 | under 4 seconds |
| Argon2id, 19 MiB, 2 rounds | about 47 | more than 2 days |

A real attacker uses graphics cards and is much faster in both rows. The gap is the point, and memory widens it: a card with thousands of small cores can't give each one 19 MiB.

A **salt** is a random value stored beside each hash. It makes two users with the same password look different, so the attacker must work on each user separately. It isn't secret.

A **pepper** is one secret for all users, kept outside the database. A stolen table alone is then useless. The price: you can only change it user by user, at their next login, so keep its version number in each row. If you lose it, everybody needs a new password.

### Which algorithm and which numbers

The OWASP password storage guide gives these minimums (December 2026). The times are from my machine, 4 cores and shared, so read them only against each other.

| Algorithm | Minimum | One hash here |
| --- | --- | --- |
| Argon2id, first choice | 19 MiB, 2 rounds, 1 lane | 21 ms |
| scrypt, if there is no Argon2 | N=2^17, r=8, p=1 | 290 ms |
| bcrypt, old systems only | cost 10, input up to 72 bytes | 53 ms |
| PBKDF2-SHA256, if rules demand it | 600,000 rounds | 89 ms |

Minimums are where you start. Raise the cost until a login takes as long as your servers can afford, and stay under one second.

The cost is yours as well. Forty logins at the same moment, on those 4 cores:

| Setting | Checks at once | Logins per second | Peak memory |
| --- | --- | --- | --- |
| 19 MiB, 2 rounds, 1 lane | 4 | 124 | 94 MB |
| 19 MiB, 2 rounds, 1 lane | 40 | 71 | 523 MB |
| 64 MiB, 3 rounds, 4 lanes | 4 | 19 | 275 MB |
| 64 MiB, 3 rounds, 4 lanes | 40 | 11 | 2,422 MB |

Letting everybody in together was slower and used far more memory. So put a queue in front of the hash, about one check per core. Without it, anyone can stop your API by sending wrong passwords.

### The rules users should meet

NIST, the US standards body, published the final version 4 of its login guideline (SP 800-63B) in July 2025. It binds US agencies, and most of the industry uses it as the reference. It ended several habits:

- **Length counts.** At least 15 characters if the password is the only thing checked, 8 if a second factor always follows. Accept at least 64.
- **No forced mix** of capitals, digits and symbols, and **no change every 90 days**. Both lead to `Summer2026!` and then `Autumn2026!`.
- **Change on evidence**: when the password has shown up in a leak, or the account was attacked.
- **Compare a new password with a blocklist** of common and leaked ones.
- **No hints and no security questions.** Let password managers fill the field, and allow paste.

bcrypt can't meet the 64-character rule for everyone. In Arabic or Greek script a letter takes two bytes, so 72 bytes are used up after 36 letters.

### Credential stuffing: the right password, the wrong person

**Credential stuffing** means taking email and password pairs that leaked from one site and trying them on another. It works because people use a password again. Your hashing doesn't matter here, because nobody attacks your table.

It also defeats the first limit that people build. The attacker has thousands of addresses and tries each account once or twice:

| Signal | A forgetful user | Stuffing |
| --- | --- | --- |
| Failures per account | many, one account | one or two, very many accounts |
| Failures per address | few | few |
| Accounts that don't exist | rare | a large share |
| Overall success rate | steady | drops suddenly |

So watch the whole login, not only single accounts. A success rate that falls from, say, 85% to 30% in ten minutes is the alarm that a per-address limit never raises.

What stops it, in order of effect: a passkey or a second factor, refusing passwords that are known to be leaked, then limits and bot checks. Locking an account after five failures is the weakest tool, because an attacker can lock out your customers on purpose. Slow the attempts down instead. NIST sets a ceiling of 100 failures in a row.

### What a passkey signs

A passkey is made for one **relying party**: your service, named by a domain, the `rpId`. The standard behind it is **WebAuthn**. Level 3 became a W3C Recommendation in August 2026.

```mermaid
sequenceDiagram
  participant K as Passkey
  participant B as Browser
  participant S as Server
  B->>S: sign in
  S-->>B: challenge
  Note over B: right site?
  B->>K: rpId, hash
  Note over K: face or PIN
  K-->>B: signature
  B->>S: signature
  Note over S: public key fits?
```

The signature covers two blocks. **Client data** is written by the browser: the challenge and the **origin**, the real address of the page. **Authenticator data** is written by the device or password manager: a hash of the `rpId`, a counter, and flags.

| Flag | Meaning | What the server does |
| --- | --- | --- |
| User present | Somebody touched it | Require it at sign-in |
| User verified | Unlocked with biometrics or PIN | If missing, count one factor only |
| Backup state | It is synced to an account | Note it, don't refuse it |

This is why a passkey resists phishing. On `clinic-example.com` the browser won't offer the passkey of `clinic.example.com`, whatever the user believes. And if something did sign, the wrong origin is inside the signed data.

A passkey isn't "biometric login". The fingerprint never leaves the phone. It unlocks the key, and the server sees only a flag.

### Synced, exported, lost

Most passkeys are **synced**: Apple, Google or a password manager keeps an encrypted copy, so a new phone has them. Some are **device-bound**, such as those on a hardware key.

So:

- A synced passkey is as safe as the account that syncs it. NIST accepts it at its middle level (AAL2) and not at the highest (AAL3).
- It doesn't prove that this is the same phone as last week. Passkeys can also be moved between managers now. For "this device", use a separate key in the phone's secure hardware.
- The **counter** was meant to find copied keys. Synced passkeys normally report 0 for ever, so it only says something about hardware keys.

> [!NOTE]
> **Coming from mobile or backend:** it is the idea of an SSH key with two additions. The key is tied to a domain, and the browser or the operating system enforces that. Your app proves that it belongs to the domain with the same association files that you know from universal links and app links.

### Recovery is the weak door

You add passkeys, and the login page still says "Forgot your password?". The attacker reads the same page.

An account is as strong as the **weakest way in** that is still open. A passkey beside a password protects users from their own habits, and it doesn't stop somebody who has the password. The gain comes when you treat a password login on a new device as suspicious, and later let users remove the password.

Ask people to register two passkeys in different places, before they need the second.

## Code examples

### Checking a passkey on the server

This uses the `webauthn` package for Python. The challenge is stored on the server and works once:

```python
import secrets
import time

from webauthn import verify_authentication_response, verify_registration_response
from webauthn.helpers import base64url_to_bytes

SITE = {
    "expected_rp_id": "clinic.example.com",
    "expected_origin": "https://clinic.example.com",
    "require_user_verification": True,
}
pending = {}    # attempt id -> (challenge, expiry); in production Redis
passkeys = {}   # credential id -> one row per passkey


def start() -> tuple[str, bytes]:
    attempt, challenge = secrets.token_urlsafe(16), secrets.token_bytes(32)
    pending[attempt] = (challenge, time.time() + 300)
    return attempt, challenge   # attempt goes into a cookie, challenge to the page


def take(attempt: str) -> bytes:
    challenge, expiry = pending.pop(attempt, (b"", 0))   # works once
    if expiry < time.time():
        raise PermissionError("attempt unknown, used or expired")
    return challenge
```

Registration stores a public key. A user has several rows, one for each passkey:

```python
def register(user_id: int, attempt: str, credential: dict) -> None:
    done = verify_registration_response(
        credential=credential, expected_challenge=take(attempt), **SITE
    )
    if done.credential_id in passkeys:
        raise PermissionError("passkey already registered")
    passkeys[done.credential_id] = {
        "user_id": user_id,
        "public_key": done.credential_public_key,
        "sign_count": done.sign_count,
        "synced": done.credential_backed_up,
    }


def login(attempt: str, credential: dict) -> int:
    challenge = take(attempt)
    row = passkeys.get(base64url_to_bytes(credential["id"]))
    if row is None:
        raise PermissionError("unknown passkey")
    done = verify_authentication_response(
        credential=credential,
        expected_challenge=challenge,
        credential_public_key=row["public_key"],
        credential_current_sign_count=row["sign_count"],
        **SITE,
    )
    row["sign_count"] = done.new_sign_count
    return row["user_id"]
```

`user_id` in `register` comes from the logged-in session, never from the request. Otherwise a stranger can add their passkey to your account. The check for a known credential id stops them from overwriting your row.

I tested it with a small software authenticator that signs whatever it is told, which a real browser wouldn't do:

```text
honest                 user 7
sent a second time     attempt unknown, used or expired
in a new attempt       Client data challenge was not expected challenge
look-alike site        Unexpected client data origin "https://clinic-example.com",
                       expected "https://clinic.example.com"
phone was not unlocked User verification is required but user was not verified ...
counter 3 after 5      Response sign count of 3 was not greater than current
                       count of 5
```

Each line is worth a test in your own project. If you have apps, `expected_origin` becomes a short fixed list: an Android app sends `android:apk-key-hash:` and the SHA-256 hash of its signing certificate, in URL-safe Base64, as its origin.

### The browser side

With `mediation: "conditional"` the passkey appears in the autofill list of the user name field, so people don't need to know the word:

```javascript
async function signIn() {
  const start = await fetch("/passkey/start", { method: "POST" });
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(
    await start.json(),
  );
  const credential = await navigator.credentials.get({
    publicKey,
    mediation: "conditional",
  });
  return fetch("/passkey/finish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(credential.toJSON()),
  });
}
```

Call it when the login page loads, because the request waits in the background until the user picks a passkey. The input needs `autocomplete="username webauthn"`. If the page was open longer than your challenge lives, fetch a new challenge and start again. `create()` has a conditional form too: right after a password login, it can add a passkey without a dialog. In that one case the flags for user present and user verified are normally missing, so accept that there and nowhere else. The strict `SITE` settings above would refuse it.

### Moving old hashes without a mass reset

Say you inherit plain SHA-256 hashes. Waiting for each user to log in leaves the sleeping accounts exposed. So wrap the old values today, and replace each one at its next login:

```text
before      5b1c0a...                                   (SHA-256)
today       sha256+$argon2id$v=19$m=19456,t=2,p=1$...   (Argon2id of the hash)
next login  $argon2id$v=19$m=19456,t=2,p=1$...          (Argon2id of the password)
```

The marker `sha256+` tells the login code to hash the typed password with SHA-256 first. Test one more case: the stolen old hash, typed as a password, must fail.

### Asking whether a password has leaked

The Pwned Passwords service answers this without learning the password. You send the first 5 characters of its SHA-1 hash and get back every known ending with a count. Then you look for your own ending in the list. For `Summer2026!` it looks like this, with invented counts:

```text
GET https://api.pwnedpasswords.com/range/F1DF7
Add-Padding: true

0018A45C4D1DEF81644B54AB7F969B88D65:1
1A9D60CD46A2E09691E504C4E09A4DA9A7A:412
```

The second line is ours, so the password is refused. `Add-Padding` hides the size of the answer by adding false lines with the count 0: ignore those. SHA-1 is only an index into a public list here, not protection. If the service is down, let the user continue and check at the next login: a sign-up page that depends on a third party is a bad trade.

## Pitfalls and interview traps

> [!TRAP]
> **"We encrypt the passwords."** Encryption can be undone by whoever has the key, and the thief who took the database often takes the key too. Passwords are hashed with a slow function. No service should be able to tell a user their old password.

> [!TRAP]
> **Hashing before bcrypt to get round 72 bytes.** A raw SHA-256 value can contain a zero byte, and some bcrypt libraries stop reading there. A plain old hash inside bcrypt can also be tested directly against another leak. If you're stuck with bcrypt, OWASP's form is an HMAC with a pepper, base64, then bcrypt.

> [!TRAP]
> **Choosing the `rpId` in a hurry.** A passkey keeps it for life: with a new value, the old passkeys no longer work. `login.example.com` works there and below it. `example.com` works on every subdomain, including the forgotten marketing site, which can then ask for a signature too. That's one more reason to compare the full origin. If you own several domains, WebAuthn's **related origins** let a listed second domain use the same `rpId`, in browsers that support it.

> [!TRAP]
> **Trusting the library with the challenge.** It compares two values you give it. If the server takes the expected challenge from the request, an old answer works for ever. Store it on the server, and delete it at the first use.

## Interview questions

### Q1. How do you store passwords, and why not SHA-256?

As an Argon2id hash with a random salt per user, using a known library. My starting point is the OWASP minimum of 19 MiB and 2 rounds, and I raise it after measuring on our own servers.

SHA-256 is made to be fast. Whoever steals the table hashes guesses until one matches, and a fast hash helps them. On one ordinary core I can compute millions of SHA-256 hashes a second and only around fifty of Argon2id. The memory also matters, because a graphics card can't give 19 MiB to each of its thousands of cores.

The settings are stored inside each hash, so I can raise the cost later and renew each row at the next login. The cost is ours too: I limit how many checks run at once, or a flood of wrong passwords takes the service down.

### Q2. What is the difference between a salt and a pepper?

A salt is random, different for each user, and stored next to the hash. It makes equal passwords look different and forces the attacker to attack each user alone. It isn't a secret.

A pepper is one secret value for the whole system. It lives outside the database, in a vault or a key service. If only the database leaks, for example through SQL injection or a lost backup, the hashes can't be attacked at all.

I always have a salt, because the library adds it. A pepper is an extra layer with a real cost. If it gets lost, all users must set a new password, since no hash can be checked any more. If it leaks, I can only move each user to a new one at their next login, and force a reset if the table may have leaked too. I'd add it where the damage is high and the team already runs a key service well.

### Q3. Which password rules would you set for a new consumer app today?

I follow the current NIST guideline. At least 15 characters if the password alone opens the account, at least 8 if a second factor always follows, and I accept 64 or more. No required symbols, and no change every 90 days, because people answer both with a predictable pattern.

I check a new password against a list of leaked and common ones, and I tell the user why it was refused. I let password managers fill and paste. No security questions.

Then I'd say that rules for passwords are the second-best investment. For a new app I'd offer a passkey at sign-up, so that many users never create a password. That takes away reuse and phishing together, which no length rule can do.

### Q4. What is credential stuffing, and why don't limits per IP address stop it?

The attacker takes email and password pairs leaked from another site and tries them on ours. Some fit, because people use one password in several places.

A limit per address assumes one source that tries many times. Here there are thousands of addresses, often home connections, and each tries a few accounts once. Every single counter stays low.

I look at the whole picture: the success rate of all logins, the share of unknown emails, the number of accounts with exactly one failure. To stop it, a second factor or a passkey is the strongest answer. I also refuse passwords found in leaks, and ask for an extra step when a correct password comes from a new device. I avoid locking accounts hard, because then the attacker can lock out customers.

### Q5. Explain to a product manager what a passkey is.

Today a customer and our server share a secret. It can be guessed, stolen from us, or typed into a fake page. A passkey replaces that with a lock and a key. We keep the lock, the customer's phone or password manager keeps the key, and it never leaves in readable form.

To sign in, the customer unlocks the phone as usual. There is nothing to remember and nothing to type. A fake site gets nothing, because the phone checks the address itself and won't use the key there. If our database is stolen, the locks are worthless.

What it needs from us: a second way in for people who lose their devices, and patience, since both methods will exist side by side for years.

### Q6. What exactly does the server check when a passkey answer arrives?

First, that the challenge inside the signed data is the one I created for this attempt, that it's still fresh, and that it hasn't been used. That stops replay.

Then the origin: it must be exactly our site or our app. And the hash of the relying party id must be ours. These two carry the phishing resistance.

Then the flags. The user must have been present. If I treat the passkey as a complete login, the user must also be verified, meaning unlocked with biometrics or a PIN. Without that flag it's one factor.

Last, the signature, with the public key stored for this credential id, and the counter if it isn't zero. The user comes from my own row for that credential, not from a field in the request. I use a library for the parsing and keep one test for each of these failures.

### Q7. Is one passkey enough for multi-factor login?

Yes, if the user verified flag is set. The factors are something you have, the private key, and something you are or know, the biometric or PIN that unlocked it. Both happen in one gesture.

The usual objection is syncing: the key also exists in a cloud account. NIST answered that in 2025: synced passkeys are accepted at its middle level, as long as the cloud copy is encrypted and protected by strong login. Only the highest level needs a key that can't leave its hardware.

So for a shop, a clinic portal or a work tool I accept it alone. For an administrator of a payment system I'd ask for a device-bound key. And I check the flag on the server, because the option in the request is only a wish.

### Q8. What is wrong with this code?

```python
@app.post("/passkey/finish")
def finish(body: PasskeyLogin):
    user = users.get(body.user_id)
    verify_authentication_response(
        credential=body.credential,
        expected_challenge=base64url_to_bytes(body.challenge),
        expected_rp_id="example.com",
        expected_origin=body.origin,
        credential_public_key=user.passkeys[0].public_key,
        credential_current_sign_count=0,
    )
    return create_session(user)
```

The expected values come from the caller. A signature that was captured once can be sent again with its own old challenge, so replay works. With `body.origin` the phishing check is gone as well: the page says who it is and we agree. The challenge must come from server storage and work once, and the origin must be a constant.

User verification isn't required, so a stolen security key that asks for no PIN would be enough. The count is fixed at 0, so a copied hardware key is never noticed.

`passkeys[0]` breaks for a user with two passkeys. I find the row by the credential id and take the user from that row. Errors aren't handled either, so a bad signature becomes a 500.

### Q9. You find a users table with unsalted MD5 hashes. What do you do?

I assume that it could leak tomorrow, so I don't wait for users to come back. I wrap every existing hash today: Argon2id over the MD5 value, with a marker in the row. That needs no action from anyone, and the weak values are gone from the live table in a day.

At the next login I check the wrapped form, and if it's right I store a direct Argon2id hash of the password. After some months the wrapped rows belong to people who don't come back.

Then the parts that get forgotten: old backups, exports, the analytics copy and test databases still hold MD5. I'd also look for signs that the table already left the house. If so, this is an incident with resets and notices, and the migration is only one piece of it.

> [!SENIOR]
> Size the job before you promise a day. Two million rows at 21 ms are almost 12 hours of one core. Run it in batches beside the login traffic, and never with the login servers' last free core.

### Q10. A user signs in with a passkey, but attackers still take accounts over. Where do you look?

At the doors beside the passkey. My first suspect is the fallback: the password still works, and nobody asks more when it's used from a new country. Next is the reset by email, then the support desk that can switch off protection after a phone call.

After that, the time after login. Malware on a laptop can copy the session cookie, and then no login method helps. I'd check whether sessions move between devices.

And I'd check whether adding a passkey is protected. If a stolen session is enough to register a new one, the attacker has made themselves a permanent key.

I'd group the stolen accounts by login method and by the last change before the theft, and close the door that shows up most.

### Q11. How would you roll out passkeys to five million existing users?

In stages, with a number for each. First, support on the server and in settings, for staff and volunteers, to find problems with devices and wording.

Second, offer it at the moment when it helps: right after a successful password login, or after a reset. Browsers can now add one quietly after a password login. At sign-in it appears in the autofill list, so nobody has to choose a method.

Third, treat password logins on new devices as risky. Only then let people delete the password.

I'd measure the success rate and time of each method, how many users have two ways back in, and the number of recovery cases per thousand users. If recovery goes up, I stop and fix that first. The apps and the website must use the same relying party id from day one.

> [!SENIOR]
> Name who pays: support. Budget for the help desk, write its script before the launch, and agree that nobody will "just switch it off" for a caller.

### Q12. During a sale, login takes 8 seconds and the API pods are killed for memory. What is your first thought?

Password hashing without a limit. Each check with, say, 64 MiB needs that memory while it runs. When 200 people log in together, that's more than 12 GB, and the pod dies. The restarts push users to try again, which makes it worse.

At once: limit how many hashes run in parallel per pod, about one per core, and put the rest in a short queue that answers "try again" when it's full. Then add pods. I'd also check that it's really customers. If the success rate has collapsed, it's stuffing, and the answer is a block at the edge.

Later: move hashing into its own small service or pool, so that a login storm can't take the shop down, and choose settings with a load test. I wouldn't lower the cost below the OWASP minimum to win speed.

## Problem solving

### Problem 1: A leak at another company

On Monday a news site reports that a large forum lost 30 million emails with passwords in plain text. You run a parcel service with 2 million users. Nothing of yours was stolen. What do you do this week?

#### Solution

Expect stuffing within hours, and use the list before the attackers do.

1. **Watch** the overall login success rate and the share of unknown emails, with an alarm.
2. **Protect the risky step.** A correct password on a new device gets one more check: a code, or a passkey if the user has one.
3. **Find the affected users.** You can't read your own passwords, but at each login you hold one for a moment. Check it against the leaked list then. If it's there, ask for a new one and end the other sessions.
4. **Tell those people plainly**: we weren't attacked, your password is known from another site.

Don't force a reset for all 2 million. It trains people to click reset links in the same week in which attackers send fake ones.

## Recap

- Argon2id, at least 19 MiB and 2 rounds, a salt per user, a pepper only if you can look after it.
- bcrypt reads 72 bytes. Know what your library does with the rest.
- Hashing costs you memory and CPU too: allow about one check per core at a time.
- Length and a leaked-password check, no forced symbols, no calendar changes.
- Stuffing uses correct passwords from many addresses. Watch the overall success rate.
- A passkey signs a fresh challenge and the real origin, so a fake site gets nothing.
- The server stores the challenge, uses it once, and requires the user verified flag.
- Synced passkeys are fine for most products, and they don't identify one device.
- Old doors stay open until you close them: password, reset, support desk.
