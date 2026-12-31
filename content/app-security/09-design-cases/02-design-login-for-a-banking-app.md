---
title: Design Login for a Banking App
summary: "Two million customers, one phone each, and a caller who says he's from the bank: why registering a new phone is the real login, what each payment has to prove, and the way back in after a lost phone."
level: senior
tags: [security, authentication, passkeys, mobile, banking]
checked: 2026-12-27
---

## Overview

```text
SMS, 20:41    Your code is 481207. It is valid for 5 minutes.
```

A man on the phone says he's from the bank's fraud team. He needs this code to stop a payment, he says, and Ana reads it to him. He already has her password from a leaked list. The code registers his phone as hers. He adds a payee, and 84 seconds after the text message, 4,900 euros are gone.

Every check passed. The password was right, the code was right, and the new phone then approved the payment with its own fingerprint, his. The text message didn't even say what the code was for.

> "Design the login for a bank's mobile app."

Most candidates spend this round on the daily login. That's the easy part, because a known phone with a key in its chip is hard to imitate. The dangerous moment is the one that happens every three years: **a new phone says it belongs to an old customer**. Whoever passes that door has everything behind it.

So this case has three doors, and each needs its own proof: the everyday login, the approval of a payment, and the registration of a phone. A fourth door, "I lost my phone", is where most strong designs fall over.

Interviewers push on exactly that: "I dropped my phone in a lake. How do I get back in, and why can't the man on the phone use the same way?"

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| New bank or existing customers? | 2 million, most with a password today | We need a way from old to new, not only the ideal |
| App only, or web too? | App first, web later | The phone can approve the web login later |
| Which country's rules? | European Union | Two factors, and each payment is approved with amount and payee |
| Who pays when a customer is tricked? | More and more, the bank | Slowing down a thief is worth real money |
| How do people get help? | Phone line and 60 branches | Support staff are part of the login |
| Old phones? | Everything that still gets updates | Assume a key in secure hardware, but not the newest features |

**In scope:** first login, daily login, payment approval, new phone, lost phone, ending a session.

**Out of scope:** opening an account (checking who somebody is for the first time), the fraud model, and other companies that access accounts through the bank's interfaces. For those, the profile called FAPI 2.0 exists, and I'd use it.

A word on the rules, since you may be asked. Today's EU rules for **strong customer authentication** want two factors of different kinds, block after at most five failed tries in a row, end an idle session after at most five minutes, and tie each payment approval to the amount and the payee. There are exemptions, for example for small amounts and trusted payees.

The European Parliament adopted a new Payment Services Regulation in December 2026. Most of it applies 21 months after it enters into force, so not before autumn 2028. Under certain conditions, banks must then refund customers who were tricked by somebody posing as their bank.

> [!NOTE]
> Quote rules as "I'd check this with the compliance team". What counts is that you know which part of your design each rule touches.

## Step 2: What is worth stealing, and from where

The assets, in order: the power to send money, the power to **add a phone** (it leads to the first), the account data, the availability of the login.

| Starting position | Wants | How many customers |
| --- | --- | --- |
| Stranger with leaked passwords | Any account that works | Thousands at once |
| Caller with a good story | One customer to help them | A few a day per caller |
| Person holding the phone | What it can do right now | One |
| Malware on the phone | To act as the app | Every infected phone |
| Support agent, bribed or fooled | To reset a login | As many as nobody counts |

Four numbers decide a lot here.

**Leaked passwords.** Suppose someone has 3 million pairs of e-mail and password, and 0.3% fit our customers. That's **9,000 correct passwords** on day one. Spread over 100,000 home connections, each address sends 30 tries. A limit per address sees nothing. *So a password alone must open nothing.*

**Guessing codes.** A six-digit code with five tries looks safe: 5 in a million. But against 2 million customers at once, that's 2,000,000 x 5 / 1,000,000, about **10 accounts**. *So we need a limit over all accounts together, not only per account.*

**The morning of payday.** 800,000 people open the app between 7:00 and 9:00. That's 111 a second on average, say 330 at the peak. An argon2id check with the OWASP minimum takes 20 to 25 ms of one core on a small server. If everybody typed a password, that would be 7 or 8 cores. *Affordable, so cost is no excuse for a weak hash.* With a key in the phone, most mornings need no password at all.

**The lost phones.** If a phone lives three years, about 1,800 customers a day bring a new one. *New phones are daily business. The strict path must also be pleasant, or support will find a shortcut.*

## Step 3: The drawing

```mermaid
flowchart TD
  APP["App with two keys"] -->|1| LOGIN["Login service"]
  APP -->|2| PAY["Payments"]
  SUP["Support tool"] -->|3| LOGIN
  LOGIN --> DEV["Phones and keys"]
  PAY --> DEV
  LOGIN --> OUT["Notices to all channels"]
```

1. **Login and sessions.** The login service knows customers, their registered phones and the public key of each. It gives out short sessions, and renews one only with a signature from the registered phone. A copied token dies within minutes.
2. **Payments.** This service doesn't trust a session for money. It asks for a fresh signature over the payment, and checks it with the key from the same list.
3. **Support.** A tool with its own login, its own limits, and no button called "reset everything".

The app holds two keys in secure hardware (Secure Enclave on iPhones, the Keystore's protected area on Android). One works silently and proves "this is the registered phone". The other works only after a face or a finger and proves "the customer is here and agrees". Customers who use neither get the device PIN in its place, with smaller limits.

**Trace a normal morning.** Ana opens the app. The server sends a random challenge, and she looks at the phone. The chip signs the challenge, and the server checks the signature with the stored public key. That's two factors in one glance: the phone (something she has) and her face (something she is). No password travelled, so none can be stolen.

> [!NOTE]
> **Coming from mobile or backend:** a biometric check that returns `true` to your code proves nothing to the server. A changed app can always say `true`. What counts is a key that the chip refuses to use without the face. The iOS and Android wallet pages in this guide show the code for creating it.

## Step 4: One line per threat

| Who and where | Does what | Stopped by |
| --- | --- | --- |
| Stranger, leaked list | Tries 3 million passwords | Password opens nothing without a second proof. Global limits |
| **Caller, customer helps** | Registers their own phone | No code that can be read out. Waiting time for a new phone |
| **Caller, customer pays** | Has Ana send the money herself | Clear text, new-payee delay, a warning. Never fully |
| Finder of an unlocked phone | Opens the app | Face again at app start and per payment |
| Malware on the phone | Taps and reads the screen | Hidden sensitive views, limits, server-side checks |
| Copy of the server's key table | Has all public keys | Useless, public keys only check |
| **Support agent** | Moves an account to a new phone | Two people, waiting time, notice to the old phone |

The three in bold get the time. They need no broken cryptography, and in all three the system works exactly as built.

Two smaller ones belong in the notes. The login page must give the same answer for an unknown customer as for a wrong password, also in the time it takes. And blocking an account after five wrong passwords lets anyone lock Ana out on purpose. So the block applies to the password path only, and her registered phone keeps working.

## Step 5: Deep decisions

### Which login method, and why not only one

| Method | Can a caller get it by talking? | New phone? | Used for |
| --- | --- | --- | --- |
| Password | Yes | Works anywhere | Old customers, first step only |
| Code by SMS or an authenticator app | Yes, it can be read out | Works anywhere | A notice, never the only proof |
| **Passkey** | No, there's nothing to read out | Often comes along with the Apple or Google account | First step on a new phone |
| **Key in the chip** | No, and it can't be copied | Never moves | Daily login, payments |

A **passkey** is a key pair that signs only for the bank's own domain. A false website gets nothing, and Ana can't read it aloud. It usually **syncs**: it arrives on her next phone by itself. That's comfortable, and it means a passkey proves "somebody who can open Ana's Apple or Google account, or her password manager". It doesn't prove "this phone".

So I use both. The passkey says who's coming. The chip key, made on the spot, says which phone it is from now on.

For the 2 million people with a password, the app offers to create a passkey right after a normal login on a known phone. After a year, the password path becomes the exception.

### Registering a new phone

This is the real login, so it gets the most protection. New and Old are the two phones.

```mermaid
sequenceDiagram
  participant N as New
  participant B as Bank
  participant O as Old
  N->>B: passkey signs
  N->>B: chip's public key
  B->>O: new phone, stop?
  B->>N: small limits, 72 h
```

Three strengths of proof lead to three results:

1. **Passkey, and the old phone is there.** The old phone signs the new phone's public key with its own chip key, over Bluetooth, so both must be in the same room. Passkeys use the same idea when a phone signs in another device. A caller in another city fails here. Full limits at once.
2. **Passkey alone.** Probably Ana, possibly somebody with her Apple or Google account. She sees her balance and can pay known payees in small amounts. The rest opens after 72 hours.
3. **No passkey, no old phone.** Not in the app. See "lost phone" below.

The bank also has to know that the new key really sits in a chip, since a script can send a public key too. On Android, **key attestation** answers that: a certificate chain from the hardware says where the key lives and what unlocks it. On iPhones, App Attest shows that the request comes from our real app on a real device. The new public key must be part of what it signs, so nobody can swap it. If this check fails, the phone keeps its small limits.

Why not send a number to the old phone and let her type it in? Because the caller has the new phone in his hand, reads the number to Ana and says "please confirm 47". **Anything that a person can carry over by voice, a caller can ask for.**

If the law or a partner forces you to send a code, at least let the text work for you: "This code adds a NEW PHONE to your account. Bank staff never ask for it. Code: 481207".

The waiting time is a rule on the server. It looks at the age of the phone and at how it was confirmed:

```kotlin
enum class Proof { PASSWORD, PASSKEY, DEVICE_KEY, SMS_CODE, STAFF_CHECK }
enum class Act { SEE_BALANCE, PAY_KNOWN, PAY_NEW, ADD_DEVICE, CHANGE_PHONE }
sealed interface Answer {
    data object Yes : Answer
    data class Prove(val with: Proof) : Answer
    data class No(val why: String) : Answer
}
data class Device(val age: Duration, val confirmedByOldDevice: Boolean)
```

```kotlin
fun decide(act: Act, cents: Long, d: Device, proofs: Set<Proof>): Answer {
    val young = !d.confirmedByOldDevice && d.age < Duration.ofHours(72)
    return when (act) {
        Act.SEE_BALANCE -> Answer.Yes
        Act.PAY_KNOWN, Act.PAY_NEW -> when {
            young && act == Act.PAY_NEW -> Answer.No("new phone, wait")
            young && cents > 20_000 -> Answer.No("new phone, low limit")
            Proof.DEVICE_KEY !in proofs -> Answer.Prove(Proof.DEVICE_KEY)
            else -> Answer.Yes
        }
        Act.ADD_DEVICE, Act.CHANGE_PHONE -> when {
            young -> Answer.No("new phone, wait")
            Proof.DEVICE_KEY !in proofs -> Answer.Prove(Proof.DEVICE_KEY)
            else -> Answer.Yes
        }
    }
}
```

Now the evening from the beginning, then Ana's own phone:

```text
new phone, new payee, 4,900.00        No(why=new phone, wait)
new phone, known payee, 40.00         Yes
new phone, changes the phone number   No(why=new phone, wait)
old phone, new payee, no signature    Prove(with=DEVICE_KEY)
old phone, new payee, signed          Yes
```

The third line is easy to forget. If the young phone may change the phone number or add another phone, the thief first moves the warnings to himself and then waits in peace.

A real limit counts the sum over the 72 hours. One payment of 200 euros is fine, twenty of them aren't.

**The price:** an honest customer whose old phone is broken can't pay a new plumber for three days. A branch visit can shorten that. I'd have the bank decide on the number of hours, with the fraud losses on the table.

### Approving a payment

A session says "Ana logged in this morning". It says nothing about 120 euros to a garage. So each payment gets its own signature over **exactly what was on the screen**. The server writes the text, keeps it, and accepts one answer:

```python
SHA = ec.ECDSA(hashes.SHA256())
waiting = {}  # challenge id -> what the server will accept, once

def ask(user, device, order):
    cid = secrets.token_urlsafe(16)
    text = json.dumps({"id": cid, "device": device, **order}, sort_keys=True)
    waiting[cid] = {"user": user, "device": device, "text": text,
                    "until": time.time() + 120}
    return cid, text

def confirm(user, device_keys, cid, signature):
    ticket = waiting.pop(cid, None)  # one try, whatever happens next
    if ticket is None or ticket["user"] != user:
        return "refused: unknown or used"
    if time.time() > ticket["until"]:
        return "refused: too late"
    key = device_keys[user, ticket["device"]]  # the key we stored at enrolment
    try:
        key.verify(signature, ticket["text"].encode(), SHA)
    except InvalidSignature:
        return "refused: this is not what was signed"
    return "accepted: " + ticket["text"]
```

```python
phone = ec.generate_private_key(ec.SECP256R1())  # in the app: inside the chip
keys = {("ana", "phone-1"): phone.public_key()}
order = {"amount": "120.00 EUR", "payee": "City Garage", "iban_end": "4410"}

cid, text = ask("ana", "phone-1", order)
good = phone.sign(text.encode(), SHA)
print(confirm("ana", keys, cid, good)[:8])  # -> accepted
print(confirm("ana", keys, cid, good))      # -> refused: unknown or used

cid, text = ask("ana", "phone-1", order)
forged = text.replace("4410", "9907")
print(confirm("ana", keys, cid, phone.sign(forged.encode(), SHA)))
# -> refused: this is not what was signed
```

The server verifies **its own copy of the text**, never a text that the app sends back, or an attacker could send a matching pair of text and signature for another payment. The app draws the screen from the same text that it signs. If the screen says "City Garage" and the signed text says something else, the signature proves nothing.

EU rules ask for this under the name **dynamic linking**: a changed amount or payee makes the approval worthless.

### When the customer is the one who's fooled

Now the caller changes his plan. Ana should move her money to a "safe account" herself, on her own phone, with her own face. Every signature is real.

No login stops this. What helps is slowing down and telling the truth at the right moment:

- A first payment to a new payee above some amount waits a few hours and can be cancelled.
- The screen says what the caller won't: "Is somebody on the phone asking you to do this? That's fraud. We never move money to safe accounts."
- The app can show "we're not calling you" when no agent has a call open with this customer.
- iOS 27 has a system signal (Trust Insights) for "this person is probably being coached right now". It needs the user's permission. A strong value adds friction, and "unknown" doesn't mean safe.

> [!SENIOR]
> Say openly that this threat remains, and that it probably costs more than all the technical ones. Then give it an owner: product, fraud team and login team together, with one number, the money lost to payments that customers approved themselves.

### The phone in the lake

Recovery has to be **as strong as the door it replaces**. If it isn't, attackers use only that.

| Way back | Proof | Then |
| --- | --- | --- |
| Synced passkey on the new phone | Passkey | 72 hours of small limits |
| Branch | ID card, checked by staff in a guided form | Full after a day |
| Remote identity check | Reading the chip of the ID document, and a live video of the face | 72 hours of small limits |
| Letter with a one-time code | Access to the postbox, plus the password | A week, only with small limits at first |

Not on the list: mother's name, date of birth, the last three payments, a code by SMS alone. All of these are for sale or can be asked for by phone.

Every way back does three more things. It sends a notice to **all** known channels, including the old phone. It gives the old phone a "that wasn't me" button that works during the waiting time. And it ends all other sessions.

Support agents can **start** a recovery and can't finish one. If the customer cries and the manager shouts, the tool still has no button for it. That protects the agent too.

## Step 6: Notice, stop, leave

**Notice**

| Signal | Normal | Wakes somebody |
| --- | --- | --- |
| Password right, second proof fails | Rare, spread out | Many customers in one hour: a leaked list fits |
| New phone, then a new payee within 72 hours | A few a day | A cluster from one region or one phone model |
| Recoveries per support agent | 5 to 10 a day | One agent with 40 |
| "That wasn't me" pressed | Near zero | Every single one |

**Stop.** Three switches, each with a person who may use it at night: end all sessions of one customer, stop all registrations of new phones, and lower the limits for young phones to zero. The second one hurts honest people for some hours and stops a wave completely.

**Leave.** Customers who approve a payment themselves. Malware on a phone with old software, where we reduce limits but don't lock people out. And the Apple or Google account that holds the passkey, which we don't control.

**Rollout.** Employees first. Then the rule for young phones for everybody, because it needs no new app, only the date on which each phone was registered. Passkeys come after that. The order follows the harm, not the technology.

## What each level covers

- **Mid-level:** two factors, argon2id, short sessions, tokens in Keychain or Keystore, limits on tries.
- **Senior:** a chip key instead of a biometric `true`, signatures over amount and payee, new phones with a waiting time, recovery as strong as the login, limits over all accounts, the same answer for unknown users.
- **Staff:** puts a price on each hour of waiting, gives fraud by persuasion an owner, treats the support tool as part of the login, and moves 2 million passwords to passkeys without losing the old customers.

## Pitfalls and interview traps

> [!TRAP]
> **"We add an SMS code, so it's two-factor and safe."** It stops a stranger with a leaked list. It doesn't stop someone who talks to the customer, or who has moved the phone number to their own SIM card. NIST calls SMS a restricted method.

> [!TRAP]
> **"Face ID succeeded, so we log in."** On its own, that's a sentence from an app you don't control. The server needs a signature that the chip only makes after the face.

> [!TRAP]
> **"Passkeys solve it."** They solve false websites. A synced passkey follows the Apple or Google account, so a new phone still needs its own key and a waiting time.

> [!TRAP]
> **A strong front door and a weak back door.** Forty minutes of chips and signatures, and then "if they lose the phone, they answer some questions". The interviewer will ask, so bring it up yourself.

## Interview questions

### Q1. How should the daily login of a banking app work?

The phone was registered once, and at that moment the app made a key pair in its secure chip. The server knows the public half.

At each login the server sends a random challenge. The customer shows their face or finger, the chip signs the challenge, and the server checks the signature. That gives two factors at once: the phone, and the person. No password is typed, so none can be stolen or guessed.

The server then gives a short session. After five idle minutes the app asks again, which is also the limit in today's EU rules.

The trade-off is that the key can't move. A new phone needs a new registration, and I put most of my effort there, since that's where an attacker will try. For the daily case, this is both the safest and the fastest option.

### Q2. Why isn't `biometricPrompt.onSuccess` or `evaluatePolicy` returning true enough?

Because it's an answer to the app, and the server never sees any proof. On a phone that somebody controls, a tool can change that `true`, or skip the call and send the next request directly.

So I tie the biometric check to a key. The private key lives in the Secure Enclave or the Android Keystore, with a rule that it can only be used after a fresh face or finger. The app asks the chip to sign the server's challenge. Without the person, there's no signature, whatever the code says.

I also set the key to become invalid when a new finger or face is added. Otherwise somebody who knows the PIN adds their own finger and is the customer.

What remains is malware that waits until the real person signs. Against that, the signed text must contain the payment.

### Q3. Passkey or a key bound to the device: which one do you choose for a bank?

Both, for different questions.

A passkey answers "who is this?" on a phone I've never seen. It can't be typed into a false site or read to a caller. But it usually syncs through the Apple or Google account, and can be moved between password managers. So it doesn't tell me that this is one certain phone.

A key made in the chip and never copied answers "is this the phone we registered?" I use it for the daily login and for every payment.

So on a new phone: passkey first, then a new chip key, then small limits for 72 hours, or full limits at once if the old phone nearby confirms.

NIST accepts synced passkeys at its middle level, AAL2, but not at AAL3. That fits: good for coming in, not for the highest amounts alone.

### Q4. What is wrong with this recovery flow?

```text
1. Customer taps "New phone"
2. App asks for e-mail and date of birth
3. We send a 6-digit code by SMS
4. Code is right: new phone registered, old phone removed
5. Confirmation e-mail
```

It's much weaker than the login it replaces, so every attacker will take this path.

The e-mail and the date of birth are in many leaks. The code can be read to a caller, or arrives at the attacker who moved the number to their own SIM card. So one phone call gives away the account.

Step 4 removes the old phone at once, so the real customer loses the one channel that could say "that wasn't me". The new phone has full rights in the first second. And an e-mail that says "confirmation" doesn't look like an alarm.

I'd ask for a passkey, a branch visit or a real identity check. Then I'd keep the old phone active, send it a notice with a stop button, and give the new one small limits for some days.

### Q5. How do you stop someone from testing millions of leaked passwords against your login?

I assume that some of them are right. So the main defence is that a correct password opens nothing by itself.

Then I limit on several levels. Per account, five wrong tries block the password path, not the registered phone. Per address helps only against amateurs, since a big attack uses thousands of home connections with a few tries each. So I also watch the total: the share of failed logins, and the number of different accounts per minute. When this jumps, everybody without a known phone gets an extra check.

I check the limits before the password hash, because each argon2 check costs CPU and a flood would become an outage.

And I compare new passwords with a list of leaked ones. Customers whose password fits such an attack must set a new one, even if nothing else happened.

### Q6. The product team wants to drop the 72-hour limit because customers complain. What do you say?

I'd ask for numbers before I defend it. How many customers hit the limit, how many complain, and how much money did the rule save in the last quarter? If nobody knows, that's the first thing to fix.

Then I look for a version that hurts fewer people. Most people who change phones still have the old one. If it confirms nearby, there's no waiting at all. A branch visit shortens it. A payee they've used for two years can stay open with a higher limit.

What I'd keep: no new payee and no change of phone number in the first days without a stronger proof. That's the exact path of the fraud.

If they still want to drop it, it's a business decision with an amount next to it. I'd ask for a test with 5% of customers and a signature from the person who owns the fraud losses.

### Q7. How would you add a login for the web bank later?

I'd offer passkeys in the browser first. They work with the bank's domain, so a copied site gets nothing.

The tempting option is a QR code: the website shows it, the app scans it and approves. Then an attacker opens our website, copies the code to their own page or reads it out, and the customer approves **the attacker's** browser. The second factor doesn't help, because the customer really does approve. There's a standard about this since August 2026, RFC 10027 on flows across devices.

If we need it, the app shows what's being opened and roughly where, the code lives for a minute, and a check that both devices are near each other is worth a lot.

Payments started in the browser are still approved in the app, with amount and payee on the phone's screen. So a hijacked browser can look, but it can't pay.

### Q8. Malware on the customer's phone can read the screen and tap. What can you still do?

I accept that I can't win on that phone, so the server carries the weight.

In the app I make it harder. On Android I hide the balance and the confirm button from accessibility services that aren't declared as assistance tools, block overlays on the payment screen, and mark it as not recordable. Each payment needs the face, so malware can't tap at night by itself.

It can still wait and change what the customer sees. So on the server I look at what's unusual: a new payee, the highest amount so far, a session that moves through screens faster than a person. Then the payment waits, or we call.

App Attest and Play Integrity add a signal about a changed app or an unsafe phone. I use it to lower limits, never as the only judge.

And new payees with a delay limit the damage in all of these cases.

### Q9. Would you pin certificates in this app?

By default no, even for a bank. The connection is already protected by TLS, and a false certificate would have to come from an authority that the phone trusts. That's rare, and public certificates are logged, so it gets noticed.

The risk on the other side is large. Certificate authorities are changing their keys these years, lifetimes get shorter, and one wrong pin locks out 2 million customers until they update the app. In December 2026, Google advised against pinning roots and intermediates.

What protects the money in my design doesn't depend on the connection: each payment is signed by a key in the chip. Someone in the middle can't change the payee.

If the regulator or a contract demands pinning, I pin keys that the bank controls, with backups that aren't in use yet and an end date after which the app stops pinning.

### Q10. It's Saturday night, and the number of new phones is six times higher than usual. What do you do?

I first ask whether it's good or bad. A new phone model came out on Friday? Then the share of confirmations by an old phone should be normal, and support is quiet. I check that ratio, the "that wasn't me" button, and whether the phones share a model, a region or a network.

If it looks like an attack, I use the switch that sets the limits for young phones to zero. That stops the money and lets honest people still see their account. If it goes on, I stop new registrations and put a clear text in the app.

Then I look at how they get in. All with the old password path? Then I close that path first. All through one support agent? Then I block that login.

On Sunday we list the affected customers from the log, end those sessions and call them, starting with the ones who have a new payee.

### Q11. How do you move 2 million customers from passwords to this design?

In the order of harm, and without a deadline that locks people out.

Week one: the server starts to treat young phones differently. It needs no new app and stops the most expensive fraud.

Then the app update: after a normal login on a known phone, it makes the chip key and offers a passkey in the same step. Most active customers are through within a few months.

After that I raise the pressure slowly. Password logins from unknown phones get smaller limits, then need an extra proof. I watch the share of people who fail and the calls to support, per app version.

The last few percent have old phones, or don't use the app. They get a letter and help in a branch. I'd keep the old path for them with very small rights, and publish its size each month until somebody can decide to close it.

## Problem solving

### Problem 1: The shared family tablet

A couple uses one tablet. Both are customers with their own accounts. The app registers "the device" for whoever logs in first. The other one calls support each week. Design the change without weakening anything.

#### Solution

The mistake is in the model: one device, one customer. A registration is really a **pair of customer and device**, with its own chip key.

So the tablet holds two entries. Each person makes their own keys at registration, and the server stores `(customer, device, public key, since when)`. The payment ticket names both, so a signature for one account never counts for the other. In the code above, the keys are already stored per user and device.

There's a problem that keys don't solve: the tablet knows several faces or fingers, and the chip accepts any of them. It can't tell the bank **whose** finger it was. So on a shared device, the partner's finger can open the other person's key.

Options, from simple to strict:

1. Say it clearly at registration: "Everyone who can unlock this tablet can pay from your account."
2. On devices where the customer says "shared", ask for a personal app PIN that the **server** checks, with five tries, together with the device key.
3. Allow only viewing there, and approve payments on each person's own phone.

I'd offer 2 and 3 and let the customer choose. And the switch between two people must clear everything of the first: memory, cache, notification texts and the picture in the app switcher.

### Problem 2: The helpful support tool

The bank wants fewer calls. A product manager proposes: "If the caller's phone number matches our records, the agent sees a green tick and may register a new phone directly." What do you answer?

#### Solution

A phone number shown on a call can be faked, and a number can be moved to another SIM card. A green tick makes it worse, because it tells the agent to stop thinking. So the tick would become the attacker's tool.

What reduces calls safely:

- **Turn it around.** The agent starts a check, and the question appears in the app on the registered phone: "Are you talking to us right now? This is agent Sam, about: card." The customer approves with their face. It also helps the customer to know that the caller is real.
- **Without a phone** (the reason for many calls), the agent opens the recovery and sends the link to the identity check or books a branch visit. The agent can't end it.
- **Measure** the reasons. If 60% of calls are "I have a new phone and still have the old one", then the registration screen is the problem, and the fix is there.

## Recap

- The daily login is the easy door. Registering a new phone is the real login, and recovery is the back door to it.
- Anything a person can read out, a caller can ask for. Passkeys and chip keys can't be read out.
- A passkey says who is coming. A key made in the chip says which phone it is.
- New phones start with small limits, no new payee, and no change of phone number.
- Each payment gets a signature over amount and payee. The server checks it against its own copy of the text.
- Limit tries over all accounts together. Five tries each on 2 million accounts still open about ten.
- Recovery needs a proof as strong as the login, a notice to the old phone, and a waiting time with a stop button.
- Support can start a recovery and can't finish it.
- Customers who are talked into paying remain. Slow down new payees, say the truth on the screen, and give the loss an owner.
