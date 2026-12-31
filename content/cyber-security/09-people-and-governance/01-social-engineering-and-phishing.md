---
title: Social Engineering and Phishing
summary: "Why a perfect imitation gets past careful people, which payment and help desk rules survive it anyway, and how to get the first report within minutes instead of days."
level: core
tags: [phishing, social-engineering, deepfake, payment-fraud, help-desk]
checked: 2026-12-30
---

## Overview

A mail arrives in the accounts team of a furniture maker. It's a reply in a conversation that has run for three weeks. The order number is right, the amount is right, the tone is right.

```text
From: Lena Hart <lena.hart@oak-supplies.example>
Subject: RE: RE: Order 20418, final invoice
Authentication-Results: mx.example.com;
  spf=pass smtp.mailfrom=oak-supplies.example;
  dkim=pass header.d=oak-supplies.example;
  dmarc=pass header.from=oak-supplies.example

Please note our new bank account on the attached invoice.
```

Every check passes because the mail really comes from Lena's mailbox. Somebody else is logged in to it. They have read the conversation and waited for the invoice.

So what should the reader have noticed? Nothing. That's the honest answer, and this page starts from it. The payment is stopped, or not, by what the company does with **any** new bank account.

**Social engineering** means getting a person to do something for an attacker: pay, give access, open a file, reset a password. **Phishing** is the version that arrives as a message. By phone it's called **vishing**, by text message **smishing**, and aimed at one chosen person it's **spear phishing**.

Interviewers rarely want the list of names. They ask: "A director calls finance on video and wants a transfer. Which control helps?" or "Would you run phishing tests on your staff?" They listen for processes and for respect for colleagues.

## How it works under the hood

### Four levers

The stories change every year. What they press on doesn't:

| Lever | How it sounds | Why it works |
| --- | --- | --- |
| Authority | The director asks you | Saying no feels risky |
| Urgency | Today, before the deadline | No time to ask somebody |
| Helpfulness | I'm new and locked out | It's your job to help |
| Routine | One more invoice, one more login | Nobody checks the hundredth |

A fifth element often joins them: **secrecy**. "Please don't discuss this, it's a confidential purchase." It removes the colleague who would have said "that's odd".

These levers work on clever people, because they use good qualities. A help desk is there to help. A finance clerk is there to pay on time. So "our people are the weakest link" is a poor sentence in an interview. People are often the only sensor that sees the call at all.

### Four doors

**Mail.** It leads to a false login page, a file, or a plain request without any link. That last one has nothing a filter could detonate or block.

**Voice.** A call to an employee ("we're updating your login method") or to the help desk ("I've lost my phone"). In Mandiant's own investigations of 2025, voice phishing was the first step in 11% of cases and email phishing in 6%. Microsoft's response team counted 23% for phishing in its 2026 report. Different customers, different counting: quote either number with its source.

**Chat and text.** Teams, Slack, WhatsApp, SMS. People trust a company chat more than mail, and an outside account can often write into it.

**Meetings.** Voices and faces can be copied. In 2024 the engineering company Arup lost a reported 25 million dollars after an employee in Hong Kong joined a video call with imitated colleagues. In March 2025, the police in Singapore described a similar call with a false chief executive: more than 499,000 US dollars were sent. The bank was told at once, and the money was stopped within two days.

### Signs, and their limit

These are worth teaching, because they catch the lazy majority:

- The request changes a **payment**, a **login method** or **access**.
- It comes on another channel than usual, or asks you to move to one.
- It's urgent **and** private.
- The link's real domain, the part just before the first single slash, isn't the one you know.
- You're asked to type a code that somebody gave you, or to read one out.

Bad grammar used to be on this list. Language models write clean text in every language, so good spelling proves nothing.

A password manager is a better link reader than any person: it doesn't offer the password on a wrong domain. A passkey goes further and can't be used there at all. The topic Attacks on Identity shows how login attacks look in the logs.

Now remember the furniture maker. A list of signs has a hole for every attack that has none.

### Rules that survive a perfect imitation

Ask of each risky step: **what if the voice, the face, the address and the knowledge are all perfect?** A good rule still holds, because it doesn't depend on recognising anybody.

```mermaid
flowchart TD
  A["Request: new bank account"] --> B["Enter it, not usable yet"]
  B --> C["Second person calls the number on file"]
  C --> D{"Supplier confirms?"}
  D -->|no| E["Stop, report it"]
  D -->|yes| F["Third person releases"]
  F --> G["Waiting time, then payable"]
```

1. **Call back on a number you already had.** Never the one in the message, and never "stay on the line, I'll connect you". The direction of the call is the control.
2. **Two people for a payment,** and more above an amount. Both look at the source, not at each other's tick.
3. **A new account waits.** Two days cost little, and they give the real supplier or a colleague time to notice.
4. **No exceptions from above.** The director signs a sentence like this: "I'll never ask you to skip these steps. If I do, it isn't me, or I'm wrong."

The fourth one decides if the others live. A rule that the boss skips on Fridays is a rule the attacker skips too.

### The help desk is a login page with a voice

In April 2025, attackers called about an account of the British retailer Co-op. The caller posed as a colleague and answered the security questions. The account was reset, and misused about an hour later. The company told Parliament about it. Its team cut access fast, so no ransomware ran, but members' data had been copied.

Security questions test knowledge. An attacker can buy knowledge or find it on a professional network: employee number, manager's name, date of birth. Mandiant's advice from January 2026 replaces them:

- A live video call with an identity document next to the face.
- A call back to the number in the personnel file.
- Approval from the manager through another channel.
- For administrators, no reset by phone at all.

Each of these can be beaten alone. Video is the weakest against copied faces, so don't let it stand alone for powerful accounts. The person at the desk also needs permission to say "I can't do that by phone", with a boss who backs it.

> [!NOTE]
> **Coming from mobile or backend:** treat the help desk like an API endpoint. "Reset MFA for this user" is the most powerful call you have. Who may call it, how is the caller authenticated, what does it log, how many calls an hour, and who gets a message when it was used?

### Reporting beats spotting

Assume 200 people get the same mail. If one of them reports it after five minutes, you can remove it from 199 mailboxes. That one report is worth more than twenty people who silently delete it.

So the thing to build is a fast report:

- **One button** in the mail program, and one phone number for calls.
- **An answer to every report,** even "this one was real, thank you".
- **No punishment for a click.** The sentence you want to hear is "I typed my password there, ten minutes ago." Nobody says it to a person they fear.
- **Somebody acts at once:** find all copies, remove them, look for who clicked, end their sessions.

The British cyber agency NCSC says the same in its guidance: blaming users for clicks doesn't work, and people who fear punishment won't report their mistakes.

### Training, honestly

Researchers tested over 19,500 employees of UC San Diego Health for eight months and published the result in 2025. Groups that got training after a click had a failure rate only 1.7 percentage points lower than the group without. In three quarters of the training sessions, people stayed less than a minute on the page. The message mattered far more: under 2% clicked on one lure, more than 30% on another.

It's one hospital group, and it measured clicks, not reports. Still, it fits what many teams see. Training doesn't make people immune. What it can do: explain the reporting button, explain the payment rule, and practise the "no".

## In practice

### A test that measures the right thing

If you run a simulated phishing mail, look at the reports. This is invented data for 240 people, with the minutes after sending:

```python
import csv

rows = list(csv.DictReader(open("sim.csv", newline="")))
clicked = [r for r in rows if r["clicked_min"]]
reported = sorted(int(r["reported_min"]) for r in rows if r["reported_min"])
told_us = [r for r in clicked if r["reported_min"]]

print("got the mail:         ", len(rows))
print("clicked:              ", len(clicked))
print("reported:             ", len(reported))
print("clicked, then told us:", len(told_us))
if reported:
    first = reported[0]
    later = sum(int(r["clicked_min"]) > first + 10 for r in clicked)
    print("first report after:   ", first, "minutes")
    print("clicks saved if we remove the mail 10 min later:", later)
```

```text
got the mail:          240
clicked:               32
reported:              107
clicked, then told us: 12
first report after:    7 minutes
clicks saved if we remove the mail 10 min later: 25
```

The usual headline is "13% clicked", with a red arrow. The useful one is the last line: with a report after 7 minutes and a removal at minute 17, 25 of 32 clicks never happen.

It also shows the weak point. Of 32 people who clicked, 20 told nobody. Are they ashamed, or didn't they notice? Ask a few, privately. Never publish names or a ranking by team.

Some subjects are off limits for a test: bonuses, layoffs, illness, a sick child. They work well, and they cost you the trust that you need for reports. Tell HR, and the works council where there is one, before you start.

### The payment rule as code

Rules on paper bend when it's late. The finance system can hold them:

```sql
CREATE TABLE phone (
  id INTEGER PRIMARY KEY, supplier TEXT NOT NULL,
  number TEXT NOT NULL, known_since TEXT NOT NULL
);
CREATE TABLE bank_change (
  supplier TEXT NOT NULL, new_account TEXT NOT NULL,
  entered_by TEXT NOT NULL, entered_at TEXT NOT NULL,
  called_by TEXT, called_phone INTEGER REFERENCES phone(id),
  called_at TEXT, released_by TEXT, released_at TEXT,
  CHECK (called_by IS NULL OR called_by <> entered_by),
  CHECK (released_by IS NULL OR
         (called_by IS NOT NULL AND
          released_by NOT IN (entered_by, called_by)))
);
```

Payments read only this view:

```sql
CREATE VIEW payable AS
SELECT b.supplier, b.new_account FROM bank_change b
JOIN phone p ON p.id = b.called_phone AND p.supplier = b.supplier
WHERE p.known_since <= datetime(b.entered_at, '-60 days')
  AND b.called_at >= b.entered_at
  AND b.released_at >= b.called_at
  AND datetime('now') >= datetime(b.released_at, '+2 days');
```

Three tries in SQLite. In the first, one person does two jobs. In the second, the phone number is only a week old. In the third, everything is as it should be, and the release was more than two days ago:

```text
refused: CHECK constraint failed: called_by IS NULL OR called_by <> entered_by
saved ends 4471  payable: []
saved ends 7730  payable: [('Oak & Son', 'ends 7730')]
```

The line with `known_since` closes a hole that many paper rules have. A patient attacker first sends a harmless "our phone number has changed" and only weeks later the new account. A call to the "number on file" then reaches the attacker. So a change of phone number needs the same care as a change of bank account.

A new supplier has no old number. Take it from an independent source, such as the signed contract, and let somebody approve that case by hand.

A real view would also pick only the newest account. And the code can't know if the call really took place. It makes the lie harder: three people would have to be wrong, over two days.

### Money has left: the first hour

1. **Call your bank now,** by phone, and ask for a recall. Minutes count. For cases in 2025 where the FBI started its own recall process, 58% of the money was frozen.
2. **Report it to the police** or the national fraud office. They have direct lines between banks.
3. **Call the supplier** on the known number. If it's their mailbox, they have an incident and other customers at risk.
4. **Keep the mail with its full headers.** Don't answer it, and don't let the attacker know.
5. **Look for more:** other open invoices of this supplier, other changes this month, and your own mailboxes.
6. **Thank the person who spoke up.** The next case depends on it.

## Pitfalls and interview traps

> [!TRAP]
> **"We train people to recognise it."** Then the follow-up is a mail from a supplier's real mailbox. Name the rule that works when nothing can be recognised.

> [!TRAP]
> **"SPF, DKIM and DMARC passed, so it's genuine."** They say that the domain sent it. They don't say who sat at the keyboard, or that the domain is the one you think.

> [!TRAP]
> **Calling back on the number in the signature.** The control is only as good as where the number came from, and when it was last changed.

> [!TRAP]
> **Judging a test by the click rate.** Choose an easy mail and it falls, choose a mean one and it rises. Time to the first report says more about your defence.

> [!TRAP]
> **"MFA stops phishing."** Codes and push approvals can be passed on in real time, and a caller can get the help desk to register a new phone. Phishing-resistant login closes the first, only a process closes the second.

> [!SENIOR]
> Offer finance something, don't only demand. "If you follow these four steps and it still goes wrong, it's never your fault, and here is the director's signature." A clerk with that sentence can say no to a voice that sounds exactly like the boss.

## Interview questions

### Q1. What is social engineering, and why does it work on intelligent people?

It's getting a person to do something for the attacker: pay an invoice, reset a password, approve a login. No software has to be broken.

It works because it uses qualities we want. People respect authority, help a colleague in trouble, keep deadlines and do routine work without thinking about each step. A good attacker picks somebody whose job is exactly that, like the help desk or accounts, and takes away the time to ask.

Intelligence doesn't protect much. Being tired, busy or new matters more, and that's all of us on some day.

So I wouldn't build the defence on everyone noticing. I'd find the few steps that hurt, such as paying a new account or resetting MFA, and make them safe even if the person is completely convinced. Training then explains those steps and makes it easy to report.

### Q2. A colleague forwards you a suspicious mail. What do you look at?

First what it wants, because that tells me the danger: a login, a file, a payment, a call.

Then the sender's domain in the header, not the display name. `Authentication-Results`, written by our own mail server, shows if SPF, DKIM and DMARC passed and for which domain. A pass for a look-alike domain is worthless, and a pass for the right one can still be a hijacked mailbox.

I look at link targets without opening them on my own machine. Our mail or sandbox tools do that.

Then I turn from the mail to the company: who else got it, who clicked, who typed something, is there a new login or inbox rule? If the mail is bad, I have all copies removed and the sender and the link blocked, and I check those people's sessions. For a hijacked supplier I don't block the whole domain. I call them.

And I answer the colleague quickly, with thanks. This person was our alarm.

### Q3. An employee says: "I think I just entered my password on a false page." What do you do?

I thank them and ask three things: when, which page, and did they approve a prompt or enter a code? I tell them not to delete anything.

Then I act on the account and don't wait for proof. I block the sign-in and end all sessions. I note and remove what was added: login methods, mail rules, app permissions, devices. Then I set a new password and only then open the account again. If I only change the password, a stolen session keeps working.

Next I read the logs since that minute: logins from new addresses, mail that was opened or sent, files that were downloaded. If there's a sign of use, it's an incident and gets a lead.

In parallel somebody finds the other recipients and removes the mail.

At the end I tell the person what happened and that calling was right. If it took them five minutes to call, I'd say so in the next team meeting, without the name.

### Q4. The finance team gets a video call. The director's face and voice ask for an urgent, secret transfer. Which control helps?

One that doesn't depend on recognising the director. I assume the imitation is perfect.

The rule is: no payment instruction is accepted in a call, whoever is in it. The clerk ends the call and dials the director's number from the company directory. A second person has to release the payment. A new recipient's account isn't usable for two days. Urgent and secret together mean stop and tell security.

I wouldn't rely on tricks such as asking the person to turn their head. They may help today, and the technology improves. Detection software can be an extra signal, no more.

The hard part is the culture. The director has to say in public that nobody gets in trouble for calling back, and then has to be patient when it happens. In a real case in Singapore in 2025, telling the bank at once got the money back, so I'd practise that call as well.

### Q5. Would you run simulated phishing tests? How?

Yes, a few, if we agree on what they're for. I use them to test our process: does a report come, how fast, does the button work, does the SOC remove the mail? I don't use them to grade people.

I'd tell staff that tests happen. HR and the works council know the plan. Subjects such as bonuses, layoffs or illness are excluded. Results are shown for the company, never by name, and nobody is punished.

The number I follow is the time to the first report, then the share who report, and how many of those who clicked told us. The click rate alone depends mostly on how mean the mail was. The British NCSC warns that such tests can cost trust, so if staff feel tricked, I stop.

I'd also be honest about training. In a large experiment at a US hospital group, the failure rate of people trained after a click was only 1.7 percentage points lower. So most of the money goes into passkeys, mail filtering and payment rules, and the rest into making reporting easy.

### Q6. What is wrong with this help desk rule?

```text
Password or MFA reset by phone:
1. Ask for full name, employee number, manager's name
2. If all three are correct, reset
3. Send the temporary password to the number the caller gives
4. For executives, please be quick
```

Steps 1 and 2 test knowledge that isn't secret. Names and managers are on professional networks, and employee numbers are in old leaks and on badges.

Step 3 gives the key to the caller. The number has to come from the personnel file, so an attacker's phone never gets anything.

Step 4 makes the check weakest where the damage is largest.

It also logs nothing and tells nobody. I'd write: we call back on the number on file, the manager approves in another channel, or the person comes in with a badge. Executives need two of these, and administrators get no reset by phone at all. The user gets a message on all known channels: "Your login method was changed. Not you? Call us." New login methods raise an alert.

And one sentence for the agent: you may always say no.

### Q7. How would you protect supplier payments from a hijacked supplier mailbox?

The mail will look perfect, so I put the control into the change of bank details.

A new account is entered but can't be used. A second person calls the supplier on a number that we've had for a while. A third one releases it, and it becomes payable two days later. The finance system enforces this, not a PDF.

I treat a change of phone number like a change of account, because a patient attacker changes the number first. I also look at the start of the relationship: new suppliers get the same check, or people simply create a new one.

The price is delay and some annoyed suppliers. I'd put the process into our contracts, so they expect the call. And I'd test it once a quarter with a harmless change request that we send ourselves.

### Q8. Phishing makes up 23% in one report and 6% in another. Which one is right?

Probably both. They count different things.

Microsoft's 23% in 2026 is phishing as first access in the cases of its own response team. Mandiant's 6% is email phishing in its own investigations of 2025, and it lists voice phishing separately at 11%. Different customers, different definitions, and in both only companies that called for help with a serious case.

So I wouldn't say "X% of all attacks start with phishing". I'd say "in this vendor's cases".

For a decision, our own data is better: what our filter stops, what people report, and what our last ten incidents began with. The outside reports help with the direction. In 2025, Mandiant saw exploited holes and phone calls more often than mail, so a budget that goes only into mail training would be out of date.

### Q9. How has AI changed social engineering, and what do you do differently?

It made quality cheap. Clean text in every language, a letter that fits one person, a copied voice, a face in a video call. What used to need a skilled group now scales.

So I stop teaching signs that depend on poor quality. Spelling mistakes, a strange accent and stiff wording are no longer useful. The same goes for "I know her voice".

What doesn't change is what the attacker needs in the end: money sent to a new account, a login approved, a file opened, an app connected. There are only a few such steps in a company, so I protect those: call back on a known number, two people, waiting time, phishing-resistant login, admin approval for new apps.

I also give staff a normal way to check each other. "I'll call you back" has to be as ordinary as locking a screen.

### Q10. Your company has 2,000 employees and money for one project against phishing. What do you choose?

Phishing-resistant login, so passkeys or security keys, first for administrators, finance, HR and the help desk, then for everyone. It removes the largest group: a false login page can't use what the person gives it.

A key doesn't stop everything. I'd also block sign-in by device code, where a person types an attacker's code on the real page, and let only administrators approve new apps.

Two more things cost process rather than money. The reset path must be as strong as the key, or attackers simply call the help desk. And the payment rule has to exist, because a hijacked supplier needs no login of ours.

I wouldn't buy a bigger training package first. The evidence for a strong effect is thin, and people's time is expensive: one hour for 2,000 people is a full working year.

I'd check the choice with our own data first. If eight of the last ten incidents were stolen sessions, it's right. If they were payments, I'd start in finance.

I measure it: the share of logins with a resistant method, and the time until the first report.

### Q11. An executive clicked, and asks you to keep it quiet. How do you handle it?

I'd help first: end the sessions, check the account and the login methods, look for forwarding rules. An executive's mailbox is a valuable one, so I treat it as serious until the logs say otherwise.

Then I'm clear about what I can promise. I won't tell the story around the company. But it's recorded as an incident like any other, the people who need to act know, and if personal data was reachable, legal has to hear it. Hiding it isn't mine to decide, and a hidden case looks far worse later.

I'd say it like this: "This happens to careful people. You called quickly, and that was the most useful thing to do."

Then I ask for something in return: would they tell the story themselves in the next company meeting? "I clicked, I called, it was fine" from a director improves reporting more than any campaign.

If they pushed me to delete the record, I'd say no and bring in my manager.

## Problem solving

### Problem 1: The new starter

Monday, 08:40. A caller tells the help desk: "I'm Jonas, I started today in logistics. My laptop is here, but the app asks for a code and I never got one. My manager is Petra, she's in a meeting until eleven. I have to do the safety training by nine." The agent sees that a Jonas really starts today. Write what the agent does, and what the process should have been.

#### Solution

**On the call:** all four levers are there: he needs help, has a deadline, names a manager, and it's normal for a first day. Every fact could come from a public post about the new job.

1. Friendly, no reset: "I'll call you back in five minutes on the number we have."
2. The number comes from the personnel file. If none is there, reception checks: is he in the building? Then somebody meets him with his ID.
3. Petra or her deputy confirms through the company chat or in person. "She can't be reached" isn't a reason to skip it.
4. The training can wait. The agent writes to the training team, so that Jonas has no pressure.
5. The call is logged, also if it was real.

**The process:** a first day shouldn't need a phone call. Hand over the laptop in person or by post to a checked address. Give a one-time pass that is valid for a short time, issued through the manager. Register the passkey during that first session. After that, "new and locked out" is rare, and it stands out.

### Problem 2: Write the rule for the shop managers

A chain has 60 small shops. Attackers call the shops, claim to be head office, and ask the staff to buy gift cards and read out the codes, "for a customer campaign". Two shops lost money. Write a rule that fits on one card next to the phone, and say how you'd know it works.

#### Solution

> **Nobody at head office will ever ask you for gift card codes, passwords or cash by phone. Not even the director.**
>
> If somebody asks: say "I'll call you back", hang up, call 4400.
>
> You can't do anything wrong by hanging up.

It names three things that are never asked for. So staff don't have to judge the caller. It gives a sentence to say, because hanging up on a boss is hard. It has one number, and it promises protection.

**Help from the system:** the till limits the number of gift cards in one sale without a second person, and cards become active only after some hours, if the supplier allows it.

**How you'd know:** count calls to 4400, not only losses. If the number is zero, the card isn't read. After four weeks, let somebody from the security team call five shops and see what happens. Head office has agreed to it and all shops know that such tests exist. A shop that hangs up on you gets a cake.

## Recap

- The best attacks have no visible sign. Build rules that hold when voice, face and address are perfect.
- Call back on a number you already had, use a second and third person, let a new account wait.
- A change of phone number is as dangerous as a change of bank account.
- Security questions prove nothing. The help desk is a login, with the same need for strong checks.
- Passing SPF, DKIM and DMARC shows which domain sent a mail, not who was typing.
- One fast report protects everyone else. Answer each one, and never punish a click.
- Measure time to first report. The click rate mostly measures the test.
- Training alone changes little. Passkeys, payment rules and the reporting button do the work.
- Money gone: call the bank first, then the police, then the supplier.
