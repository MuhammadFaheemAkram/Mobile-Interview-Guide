---
title: Multi-Factor and Account Recovery
summary: "Which second factors stop which attacks, how a relay page defeats a typed code, when to ask again, and why the reset path decides how safe an account is."
level: advanced
tags: [mfa, totp, phishing, step-up, account-recovery]
checked: 2026-12-27
---

## Overview

The account belongs to a physiotherapist who gets her payments through a clinic platform. She has a strong password and an authenticator app. This is the audit log of her account on a Tuesday:

```text
14:02:11  user      login.password_failed
14:02:40  user      login.password_failed
14:09:03  agent:41  mfa.reset          "customer has a new phone"
14:10:55  agent:41  password.reset     "read out a temporary one"
14:11:20  user      login.new_device
14:12:02  user      totp.enrolled
14:18:47  user      payout.changed
```

She was with patients the whole afternoon. The caller who reached agent 41 was polite, knew her date of birth and was in a hurry. Nobody guessed a code or broke the authenticator. The second factor was simply taken off, by a person whose job is to help.

**Multi-factor authentication (MFA)** means that the user proves who they are in two different ways: something they know (a password), something they have (a phone, a key), something they are (a fingerprint). Two passwords are still one factor.

**Account recovery** is what happens when one of those is gone. It's part of the login, even if another team owns it.

Interviewers like this topic because the first answer, "we add a code from an app", is so easy to question. Can the code be phished? What if the user presses "approve" at midnight? And what does your support desk do when somebody calls?

## How it works under the hood

### What each method stops

| Method | Password from a leak | Fake login page | Stolen phone number |
| --- | --- | --- | --- |
| Code by SMS | stops it | no | no |
| Code from an app (TOTP) | stops it | no | stops it |
| Push with a number to type | stops it | no | stops it |
| Passkey or security key | stops it | stops it | stops it |

Even the weakest row is a large step up from a password alone, because most attacks are lists of leaked passwords. So don't refuse SMS to people who have nothing else. Offer something better first.

**Email isn't in the table.** The NIST login guideline (SP 800-63B-4, July 2025) doesn't accept a code by email as a second factor. The same mailbox usually also resets the password, so both "factors" fall together. It has its place as a confirmation of the address and as one part of recovery.

NIST calls SMS and voice **restricted**: allowed if you warn the user, offer an alternative and have a plan to leave. The weak part is the phone number. In a **SIM swap** the attacker persuades the phone company to move the number to their own card.

### Why a typed code can be phished

The word to know is **relay**. The fake page doesn't keep the code for later. It passes everything on at once:

```mermaid
sequenceDiagram
  participant U as User
  participant F as Fake page
  participant R as Real site
  U->>F: password
  F->>R: password
  R-->>F: code please
  F-->>U: code please
  U->>F: 492 817
  F->>R: 492 817
  R-->>F: session cookie
```

The code is right, fresh and used once. All your checks pass, and the attacker holds the session. A push message has the same hole, because the user really is logging in at that moment and expects the question.

A method is **phishing resistant** if the proof itself contains the address of the site. A passkey does that: the browser puts the real origin into the signed data. A person who reads a code and types it can't do it. NIST says so directly: nothing that a human copies counts.

### Inside a TOTP code

**TOTP** (time-based one-time password) is small enough to explain at a whiteboard. Phone and server share a random secret, handed over in the QR code. Both compute an HMAC (a keyed hash) of the number of 30-second steps since 1970, and cut it to six digits.

Four consequences:

- **The server stores the secret in readable form**, because it must compute the same code. It can't be hashed. Encrypt it with a key that isn't in the database.
- **Clocks drift.** Servers usually accept the step before and after as well, so three codes are valid at any moment.
- **A code must work once.** Without a record of the last used step, somebody who watched the screen has up to 90 seconds.
- **Guessing works without a limit.** With three valid codes in a million, 231,000 tries give an even chance. At 10 a second that takes under seven hours. With five tries per 15 minutes, an attacker who keeps going for a whole year has about a 41% chance.

That last number surprises people. A limit per time window isn't enough. After some failures in a row, stop accepting codes for this account and ask for another way in. NIST allows at most 100.

> [!NOTE]
> **Coming from mobile or backend:** never send the expected code to the app and compare it there. An attacker can read what the app receives and call the API without it. The app may show the field, count the tries for a nicer message and fill the SMS code. The decision belongs to the server.

### Push messages and tired people

An attacker with the password sends login requests again and again until the user presses "approve" to make it stop. This is **push fatigue**, or push bombing.

The current rule: the user must carry something across. The login page shows a number, and the user types it into the app. Showing the same number on both sides and asking "is it the same?" no longer meets the NIST guideline, because a tired person says yes.

Also limit how many pushes an account can get, show the place and the action in the message, and offer a button "this wasn't me" that ends the attempt and marks the password as known to somebody else.

### Step-up: ask again when it matters

A login in the morning says little about who holds the phone in the evening. **Step-up authentication** asks for a fresh proof just before a sensitive action: changing the payout account, adding a passkey, showing full card data, exporting everything.

Two values in the session are enough: which method was used last, and when. The endpoint says what it needs, and the server answers "prove it again" if that isn't met. For OAuth APIs there's a standard form of this answer, RFC 9470: a `401` with the error `insufficient_user_authentication` and the wanted age or level.

For payments, tie the proof to the action. "Approve login" and "Approve 900 euros to a new account" are different questions, and the user should see the second one.

### Remembered devices

"Don't ask on this device for 30 days" is a trade, and usually a good one: people who see fewer questions look harder at each one.

What the device holds is a long random token, stored hashed on the server with the user, a name and an end date. It replaces the second factor for this account only, never the password. It ends when the password changes, when MFA is reset, and when the user removes it from the list.

A cookie that says `mfa_done=true` isn't device trust. Neither is a device fingerprint: anyone can send the same values.

### Recovery, by what was lost

The rule that keeps you honest: **recovery must ask for as much as login does.** If login needs two proofs and recovery one email, then every account is protected by one email.

| Lost | Reasonable way back |
| --- | --- |
| Password only | Link by email, and the second factor still asked |
| Phone, has a saved code | Password plus the saved code |
| Phone, no saved code | Two channels, for example email link plus SMS, and a waiting time |
| Everything | Repeat the identity check from sign-up, or no recovery |

For accounts with two factors, NIST accepts two recovery codes that come through different ways, or one code plus a factor that still works, or a repeated identity check. A code saved by the user has at least 64 random bits and is stored hashed. A code by SMS lives for 10 minutes at most, one by email for 24 hours.

The strongest tool costs nothing: **time and noise**. Tell every known address and device at once, wait, and let the owner stop it:

```mermaid
stateDiagram-v2
  [*] --> Waiting: request, all channels told
  Waiting --> Stopped: owner says no
  Waiting --> Ready: 72 hours passed
  Ready --> Limited: new factor added
  Limited --> Normal: 7 days, no complaint
```

In the **limited** state the user can work, but can't change the payout account or export data. How long to wait depends on the damage: minutes for a recipe app, days for money.

## Code examples

### Checking a TOTP code once

A library such as `pyotp` computes codes. It doesn't know which code was already used, so that part is yours:

```python
def code_at(secret: bytes, step: int) -> str:
    mac = hmac.digest(secret, step.to_bytes(8, "big"), "sha1")
    at = mac[-1] & 15
    number = int.from_bytes(mac[at : at + 4], "big") & 0x7FFFFFFF
    return f"{number % 1_000_000:06}"


def check_totp(user_id: int, typed: str, now: float) -> bool:
    row = db.execute("select secret from totp where user_id = ?", (user_id,)).fetchone()
    if row is None:
        return False
    current = int(now // 30)
    for step in (current - 1, current, current + 1):
        if hmac.compare_digest(code_at(row[0], step).encode(), typed.encode()):
            claimed = db.execute(
                "update totp set last_step = ? where user_id = ? and last_step < ?",
                (step, user_id, step),
            )
            return claimed.rowcount == 1
    return False
```

The `update` does the work. It succeeds only if this step is newer than the last one, and the database lets only one of two simultaneous requests win:

```text
the user                              True
same code, 5 seconds later            False
next code, phone clock is 20 s ahead  True
code from 90 seconds ago              False
```

SHA-1 is fine here. TOTP uses it inside an HMAC, and some authenticator apps support nothing else. The failure counter with its limit goes around this function.

### Recovery codes that work once

```python
def new_codes(user_id: int, count: int = 10) -> list[str]:
    codes = [secrets.token_hex(8) for _ in range(count)]   # 64 bits each
    db.execute("delete from recovery_code where user_id = ?", (user_id,))
    db.executemany(
        "insert into recovery_code values (?, ?, null)",
        [(user_id, hashlib.sha256(c.encode()).hexdigest()) for c in codes],
    )
    return codes   # shown once


def use_code(user_id: int, typed: str) -> bool:
    clean = typed.replace("-", "").replace(" ", "").lower()
    done = db.execute(
        "update recovery_code set used_at = ? "
        "where user_id = ? and code_hash = ? and used_at is null",
        (time.time(), user_id, hashlib.sha256(clean.encode()).hexdigest()),
    )
    return done.rowcount == 1
```

A fast hash is enough, because 64 random bits can't be guessed like a password. A six-digit code is different: its hash is reversed in a moment, so keep it short-lived and limited. Send a message whenever a recovery code is used, and say how many are left.

### Asking for fresh proof on one endpoint

```python
def fresh(methods: set[str], max_age: int):
    def check(session: Annotated[Session, Depends(current_session)]) -> Session:
        too_old = time.time() - session.proved_at > max_age
        if too_old or session.method not in methods:
            raise HTTPException(403, {"error": "step_up", "use": sorted(methods)})
        return session

    return check


Strong = Annotated[Session, Depends(fresh({"passkey"}, max_age=300))]


@app.put("/me/payout-account")
def change_payout(session: Strong) -> dict[str, bool]:
    return {"changed": True}
```

```text
passkey, just now        200 {'changed': True}
passkey, one hour ago    403 {'detail': {'error': 'step_up', 'use': ['passkey']}}
app code, just now       403 {'detail': {'error': 'step_up', 'use': ['passkey']}}
```

The app sees `step_up`, runs the passkey, and sends the request again. It's a rule on the endpoint, so an old app version can't skip it.

### Finding the pattern in your audit log

One query would have shown the clinic case the same day:

```sql
select r.account, r.actor, r.at as reset_at, c.event, c.at
from audit r
join audit c on c.account = r.account
where r.event in ('mfa.reset', 'password.reset')
  and c.event in ('payout.changed', 'email.changed', 'export.created')
  and c.at between r.at and datetime(r.at, '+7 days')
order by c.at;
```

```text
5120  agent:41  2026-11-03 14:09:03  payout.changed  2026-11-03 14:18:47
5120  agent:41  2026-11-03 14:10:55  payout.changed  2026-11-03 14:18:47
```

The date function is SQLite's. Run the query every few minutes and hold the payout. Later, turn it into the limited state above, so that nobody has to read a report.

## Pitfalls and interview traps

> [!TRAP]
> **"We have MFA, so phishing is solved."** Only if the method checks the site's address. A relay page passes on SMS codes, app codes and push approvals in real time. Say "phishing-resistant MFA" and mean passkeys or security keys.

> [!TRAP]
> **A session that is already logged in while the code is still open.** After the password, the server creates a normal session and the app shows the code screen. Every API call works without the code. Until the second factor passes, the session may reach only the endpoint that checks it.

> [!TRAP]
> **Reset link as a full login.** The link by email sets a new password and then signs the user in, past the second factor. The reset replaces the password, nothing else.

> [!TRAP]
> **Switching MFA off without MFA.** If a stolen session is enough to remove the factor or add a new one, the attacker does that first. Ask for the existing factor, and tell all known devices.

> [!TRAP]
> **Security questions.** The answers are on social media, in old leaks, or known by an ex-partner. NIST forbids them. The same goes for date of birth and the last four digits of a card at the support desk.

## Interview questions

### Q1. What counts as a second factor?

A proof of another kind than the first. There are three kinds: something you know, something you have and something you are. A password plus a PIN is one kind twice, so it's one factor.

It must also fail separately. A code by email is weak because the mailbox often resets the password too. Whoever has the mailbox has both. NIST doesn't accept email as a second factor for that reason.

A fingerprint on a phone isn't checked by my server. It unlocks a key on the phone. So the server sees something you have, and it can learn that the user was verified on the device. That's why a passkey can count as two factors in one gesture, while "Face ID was successful" as a value sent by the app counts as nothing.

### Q2. How does an authenticator app work, and can it work without internet?

Yes, it needs no connection. At setup the server creates a random secret and shows it in a QR code. From then on both sides compute the same thing: a keyed hash over the current 30-second step, cut down to six digits.

The server accepts one step before and after, because phone clocks drift. It must remember the last step that was used, so a code works once, and it must limit wrong tries, because six digits are only a million values.

The weak side is that both hold the same secret. The server has to store it in readable form, so I encrypt it with a key from outside the database. And the user can be tricked into typing the code on a fake page, which no clock prevents.

### Q3. Rank SMS codes, authenticator apps, push and passkeys.

Passkeys and security keys first. They're the only ones on the list that resist phishing, because the site's address is part of what gets signed.

Then push with a number that the user types into the app, and authenticator codes. They stop leaked passwords and SIM swaps. A relay page still gets through. Plain "approve or deny" push is weaker, because people press approve to end the noise.

SMS comes last. The phone number can be moved to another card, and the messages cost money. I'd still offer it to people without another option, since it stops the mass attacks with leaked lists.

What I'd build: passkey as the default, app codes as the second offer, SMS with a note, and stronger rules for staff and administrators, who get no SMS.

### Q4. An employee typed the code on a fake page. Why did MFA not help?

The page was a relay. It sent the password to the real site, showed the user the real question for a code, and passed the code on within seconds. The real site saw a correct, fresh code and created a session. The attacker keeps the session cookie.

Nothing was wrong with the code. It simply says nothing about where it was typed.

First I end all sessions of this employee and remove any factor or mail rule added since. A new password alone doesn't stop a running session. Then I look at which other employees opened the same address.

The lasting fix is a method bound to the address: passkeys or security keys for staff, with the typed codes switched off. If codes stay as a fallback, the fake page just asks for the fallback.

### Q5. What is push fatigue, and how do you design against it?

The attacker already has the password and starts login after login. The victim's phone rings all evening, and at some point they press approve, by accident or to get peace.

I change the action so that it can't happen by reflex. The login page shows a number, and the user has to type it into the app. Somebody who isn't logging in has no number. "Is this the same number?" with yes and no isn't enough.

Then I limit the number of pushes per hour, show the city and the app that asks, and add "this wasn't me". That button ends the attempt and forces a new password, because someone clearly knows it.

An alarm belongs on it as well: five refused pushes and then an approval is worth a call, not a log line.

### Q6. When would you ask a logged-in user to authenticate again?

Before actions that are hard to undo or that change who controls the account: a new payout account, a new email, a new passkey, switching MFA off, a full export, a large payment to a new receiver.

I store in the session how and when the user last proved who they are. The endpoint says what it needs, for example a passkey within five minutes. If that isn't met, the API answers with a clear error, the app asks for the proof and sends the request again.

I wouldn't put it on every second screen. People who are asked all the time stop reading. For money I show the amount and the receiver in the question itself, so that the user confirms this payment and not just "something".

### Q7. What is wrong with this reset flow?

"The user types an email. If the account exists we send a six-digit code, valid for 24 hours. With the code they set a new password and are signed in."

The page tells strangers which emails have accounts, unless both cases show the same answer in about the same time.

Six digits for 24 hours can be guessed if tries aren't limited per account. I'd use a link with a long random token, stored hashed, valid for 15 to 60 minutes, and dead after one use. A newer link ends the older one.

Signing in at the end skips the second factor. After the reset the user logs in the normal way.

Missing: other sessions must end, and the owner must be told through every channel we have, not only the mailbox that may be stolen. And I'd watch the endpoint, because it also sends mail to people who never asked.

### Q8. A user lost their phone and has no recovery codes. What does your product do?

It depends on what the account protects, and I'd write it down before launch.

For an ordinary product: they prove the password and a link by email, we tell all known channels at once, and then a waiting time runs, perhaps 72 hours. Anyone with a device that's still logged in can stop it. After that they add a new factor, and for a week the account can't change payout data or export everything.

For a bank or a health record, two messages aren't enough. The user repeats the identity check from the beginning, with a document or in a branch.

For an end-to-end encrypted product the honest answer may be that data can't be recovered. The better investment is before the loss: ask for a second passkey or codes at sign-up, and remind people who have only one way in.

> [!SENIOR]
> Give the number that decides it. Suppose 0.5% of users lose access per year. With a million users that's 5,000 cases. At 20 minutes each it's one full-time person, and self-service recovery has a clear budget.

### Q9. How do you protect the support desk against callers who pretend to be the customer?

I take the decision away from the conversation. An agent under pressure from a convincing caller will help sooner or later, so the tool must not let one person finish it.

An agent can start a recovery, never complete it. The system sends the messages, runs the waiting time and asks for the proof. For staff accounts, the agent calls back on the number from the company directory, or a manager confirms on video.

What the caller knows proves little. Date of birth, address and last order are in old leaks.

Every reset is logged with the agent's name and reason, and I look at resets followed by a payout change. The FBI and CISA describe exactly this route in their advisory from July 2025: callers first learn the reset steps, then get the MFA moved to their own device.

> [!SENIOR]
> Talk about the agents' targets. If they're measured on call length and friendliness only, they'll skip the check. Change the target together with the process, and test it with agreed, announced exercises.

### Q10. How would you add "remember this device" without weakening MFA?

The device gets its own long random token in a secure cookie or in the phone's protected storage. On the server I keep its hash, the user, a readable name, the date and an end after 30 days. At the next login the password is still needed, and the token replaces only the second factor.

I end it when the password changes, after a recovery, and when the user removes it from the device list. I don't accept it for step-up. A payout change always needs a fresh proof.

I wouldn't use IP address or browser details as trust. They can be copied. They're useful in the other direction: if a remembered device suddenly appears from another country, I ask again.

For an administrator I'd leave the feature out, or limit it to a working day.

### Q11. You must bring MFA to 400,000 customers who never had it. How?

I start with the reason and the numbers: how many accounts are taken over per month, and what it costs. That decides how hard I push.

Then by risk. Staff and administrators first, with passkeys and no exceptions. Next, customers with stored money or payout rights, as a requirement with a date. For everybody else I offer it after login, and I ask for it only when something is unusual, such as a new device.

Recovery comes before the launch, not after it. Each person gets two ways back in at setup. I'd open it to 1%, then 10%, and watch three numbers: completed logins, support cases, and taken-over accounts.

If completed logins drop, I stop and fix the flow. A second factor that drives customers away may soon be switched off by management.

### Q12. At 2 am an alert says that MFA was reset for 60 accounts in one hour. What do you do?

I find out who did it. Sixty resets by one agent name look like a stolen staff account or a tool that is being misused. Resets by many users through self-service point to a hole in the flow.

First I stop the bleeding: switch off the reset function for everybody, block that agent's session, and hold payouts and exports for the 60 accounts. A closed reset at night costs little.

Then I end all sessions of these accounts and undo factors added after the reset. I keep the logs and write down times as I go.

In the morning: contact the 60 people by a channel that wasn't changed, and find out what was read or paid. The legal team decides about reports, with a clock that has already started.

After it: a limit on resets per agent and per hour, which could have stopped this at five.

## Problem solving

### Problem 1: Two factors on paper

A payroll app lets people log in with password and TOTP. The recovery page offers: "Lost your authenticator? We send a link to your email. It switches the authenticator off." The password reset also goes to the email. How many factors does an attacker need, and how do you repair it without locking honest people out?

#### Solution

One: the mailbox. A link resets the password, a second link removes the TOTP, and both arrive in the same place.

Repair it in this order:

1. The link starts a recovery and doesn't finish it. Every other channel gets a message with a "stop" button: SMS, push to the logged-in app, a second email address.
2. A second, different proof is needed: a saved recovery code, a code by SMS to a number that wasn't changed in the last 30 days, or a check by the employer's HR administrator. In payroll, that administrator really knows the person.
3. After recovery, the bank account can't be changed for 7 days.
4. At the next login, users with only one way back are asked to add another.

Test it like an attacker: log in as a test user, give yourself only the mailbox, and try to reach the bank account page.

## Recap

- Two factors are two kinds of proof that fail separately. Email plus password usually fails together.
- A code that a person types can be relayed. Only passkeys and security keys check the address.
- TOTP: encrypt the secret, accept a step once, and stop after a fixed number of failures.
- Push needs a number to carry across, and a limit.
- Sensitive actions need fresh proof, checked by the endpoint itself.
- Recovery must be as strong as login. Add time, messages to all channels, and a limited state.
- Agents start a recovery. The system finishes it.
- Watch resets followed by changes of payout, email or exports.
