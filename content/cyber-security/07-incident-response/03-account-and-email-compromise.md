---
title: Account and Email Compromise
summary: "A mail that passes every check and is still fraud: how to tell an imitation from a stolen mailbox, revoke access in the right order, find what was read, and save the money in the first hours."
level: core
tags: [email, account-takeover, bec, revocation, payment-fraud]
checked: 2026-12-30
---

## Overview

A bakery gets a mail from its flour mill: "Please use our new bank account from this month." The accountant is careful and asks IT to check the technical part. IT runs a script over the mail:

```text
From         "Orders, Mill" <orders@mill.example>
Reply-To     mill.orders@mailbox.example
Return-Path  <orders@mill.example>
checks       mx1.bakery.example dkim=pass spf=pass dmarc=pass

stations, oldest first
09:13:58 from [198.51.100.90] (unknown [198.51.100.90])
09:14:07 from mail.mill.example (mail.mill.example [192.0.2.25])
09:14:09 from mx1.bakery.example (mx1.bakery.example [10.20.0.5])
```

Right domain, right server, all checks passed, and it answers a real mail about invoice 2291. IT says it's genuine. The bakery pays 18,400 euros to a criminal.

The checks were right. They prove which **domain** sent the mail. They say nothing about **who** was sitting at the mailbox. Somebody had logged in as the mill, from an address that the mill doesn't know.

**Account compromise** means that a stranger uses a real account. When the target is mail and the aim is money, it's called **business email compromise** (BEC). It's quiet, needs no malware, and is expensive: the FBI counted 3.05 billion dollars of reported losses in 2025.

Interviewers like it because it tests order. "A mailbox was taken over. What do you do, in which order, and how do you know what they read?"

## How it works under the hood

### Imitation or stolen mailbox?

The first question decides who has the incident.

| | Imitation | Stolen mailbox |
| --- | --- | --- |
| Address | `orders@rnill.example` or only the name | The real one |
| SPF, DKIM, DMARC | Can pass, for the false domain | Pass, for the real domain |
| Knows old mails | Rarely | Yes, answers in the thread |
| Whose problem | Yours: warn, block, report | The owner's too, and right now |

Look at `rnill` again: that's r and n, which look like an m. A criminal can register such a domain and set up SPF, DKIM and DMARC correctly. So "all passed" is no help in either column. The DNS and Email Security topic in this track explains the three checks.

A mixed form is common. The attacker reads along in a stolen mailbox at one company, then writes from a look-alike domain, because they'd lose the stolen mailbox if somebody noticed.

### What the attacker does inside

The attacker got in with a phishing page, a stolen session or a password used twice. The Attacks on Identity topic covers these ways. What follows is similar in most cases:

1. **Search** for "invoice", "payment", "bank", "contract".
2. **Hide:** a rule moves mails with these words into a folder nobody opens, such as RSS Subscriptions.
3. **Stay:** connect an app, add a login method or a device, set up forwarding.
4. **Wait** for a real invoice, then answer in the thread with new bank details.

Step 2 is why the owner notices nothing. The customer asks "is that really your new account?", and the question goes straight into the hidden folder.

### What survives a new password

This table is the heart of the topic. "We reset the password" is only sure to handle the first row.

| What they have | How long it lives | What ends it |
| --- | --- | --- |
| The password | Until changed | Reset |
| An open session | Hours to weeks | Revoke sessions |
| An access token already issued | Often up to an hour | Blocking the account, for apps that check at once |
| A connected app | Until removed | Revoke the permission |
| Their own login method or device | Until removed | Delete it |
| App passwords | Until deleted | Delete one by one |
| Rules, forwarding, delegates | Until removed | Look and delete |

Sessions depend on the system. In Entra, a reset ends those that began with the password, but those that began without it, for example with a passkey, can stay. So always revoke them all.

An **app password** is a separate password for an old program that can't do a second factor. A **delegate** is another mailbox that may read this one.

Look at the connected app. A login page asks "Mail Backup Pro wants to read your mail". Whoever agrees gives that app its own key. It needs neither password nor second factor afterwards. That's called **consent phishing** when a criminal owns the app.

### The order

```mermaid
flowchart TD
  A["Block sign-in"] --> B["End all sessions"]
  B --> C["Export rules, apps, methods, logs"]
  C --> D["Remove what they added"]
  D --> E["New password, new login method"]
  E --> F["Unblock, watch"]
  C --> G["What was read and sent?"]
  G --> H["Warn people, call the bank"]
```

**Block first.** Microsoft's guide begins with disabling the account, too. If you reset the password while a session is open, the attacker sees the owner's "your password was changed" mail and may act. A blocked account gives you time for the rest.

**Export before you delete.** The rule shows which words they looked for, so it shows what they wanted. The app's name and the time of the permission help you find other victims. Ten seconds for a copy.

**The new password and login method last,** with the person in front of you or on a video call. Never mail the new password to the account that you're repairing. And reach the owner by phone, since the attacker reads the mailbox.

If the account can't be blocked, for example an emergency line for patients, do the password, the sessions and the methods within the same few minutes, and stay in the logs.

### What was read?

The boss, the lawyer and the customers all ask this. With luck, the mail system wrote it down.

In Microsoft 365, the record is called `MailItemsAccessed`. It's on by default for users with an E3 or E5 licence. It comes in two kinds, and the difference decides your report:

- **Bind:** one message was opened, and the record names it. You can count.
- **Sync:** Outlook on a desktop copied a whole folder. Then everything in that folder counts as read.

If your system has no such record, the honest answer is: the whole mailbox could have been read, from the first foreign login until the block. Mails with attachments, contracts and passwords in old messages included. Then legal decides with that.

Logs have an end date. In Entra, sign-in logs stay 7 days in the free version and 30 days with P1 and P2, so export them on the first day.

### When money has moved

Here the clock is hours. Whoever makes the payments calls the **bank's fraud line** now, not after the analysis. Say "fraud, please recall and freeze", with amount, account and time. Then police, because banks abroad react faster to an official report.

It can work. In 2025, the FBI's team started its recall process in 3,900 cases and got 58% of the money frozen. After some days the money has usually moved through several accounts.

Then stop the next payment: hold all open changes of bank details of the last weeks, and check each by phone.

## In practice

### Read a mail's path yourself

Each server adds a line `Received` on **top**, so the oldest is at the bottom. Save the mail as a file with all headers. This small program reads it, without opening anything in the mail:

```python
import sys
from email import policy
from email.parser import BytesParser
from email.utils import parsedate_to_datetime

with open(sys.argv[1], "rb") as f:
    mail = BytesParser(policy=policy.default).parse(f)

for name in ("From", "Reply-To", "Return-Path"):
    print(f"{name:12} {mail[name]}")
for result in mail.get_all("Authentication-Results", []):
    print("checks      ", *(p.split()[0] for p in result.split(";") if p.strip()))

print("\nstations, oldest first")
for line in reversed(mail.get_all("Received", [])):
    route, _, stamp = " ".join(line.split()).rpartition(";")
    try:
        when = f"{parsedate_to_datetime(stamp.strip()).astimezone():%H:%M:%S}"
    except ValueError:
        when = "no date "
    print(when, route.split(" by ")[0])
```

I trust only the lines that my own servers wrote. A sender can invent everything below them, including a false `Authentication-Results` line. That's why the server's name is printed: it must be yours. (A well-set-up server also removes incoming lines that use its own name.)

Now the same mail, sent from the look-alike domain. These lines change:

```text
From         "Orders, Mill" <orders@rnill.example>
Return-Path  <orders@rnill.example>
checks       mx1.bakery.example dkim=pass spf=pass dmarc=pass
09:14:07 from out7.mailhost.example (out7.mailhost.example [203.0.113.61])
```

In the first mail, the clue is the oldest line together with `Reply-To`. The mail started at 198.51.100.90, an address on the internet, and the answers would go to another domain. For the mill, that address is gold: it's what they search for in their login log. (Both mails were made for this page.)

### Split the owner from the stranger

The mill's audit log has the owner and the attacker under the same name. The **session** separates them. This is a small table with the log's important columns:

```sql
SELECT session, address, min(at) AS first, max(at) AS last,
       group_concat(DISTINCT operation) AS did
FROM audit
WHERE user = 'nora'
GROUP BY session, address
ORDER BY first;
```

```text
s-11 | 192.0.2.10    | 28 09:02 | 28 12:20 | UserLoggedIn,MailItemsAccessed,Send
s-27 | 198.51.100.90 | 28 11:47 | 29 09:13 | UserLoggedIn,MailItemsAccessed,
                       New-InboxRule,Consent to application.,Send
s-31 | 203.0.113.118 | 28 13:40 | 29 02:10 | MailItemsAccessed
```

The columns are session, address, first and last time, and what was done. The long line is wrapped here. `s-11` is Nora in the office. `s-27` is the stranger, with the address from the oldest station: login, reading, a rule, an app, and on the 29th the mail to the bakery. `s-31` has no login at all, and that's the interesting one. It started after the app was connected, so it's probably the app. A new password alone wouldn't have stopped it.

### The commands, for Microsoft 365

```text
Update-MgUser -UserId nora@mill.example -AccountEnabled:$false
Revoke-MgUserSignInSession -UserId nora@mill.example
Get-InboxRule -Mailbox nora@mill.example -IncludeHidden | Format-List
Get-Mailbox nora@mill.example | Format-List Forwarding*,DeliverTo*
```

If the accounts are copied from an Active Directory in the office, disable the user there as well, or a later sync may switch the account on again.

`-IncludeHidden` matters, because rules can be made that Outlook doesn't show. In this case, the rule looks like this, cut to the important fields:

```text
Name                       : .
SubjectOrBodyContainsWords : {invoice, payment, bank}
MoveToFolder               : RSS Subscriptions
MarkAsRead                 : True
```

A name of one dot, money words, a forgotten folder, marked as read. A rule like this deserves an alert of its own, on every mailbox.

In Google Workspace, suspending the user is the matching first step. Google's help says that it also resets sign-in cookies and app tokens. App passwords, login methods, filters, forwarding and delegates still need a look.

> [!NOTE]
> **Coming from mobile or backend:** you know the difference between an access token and a refresh token. A password reset in a company account is the same story: the reset changes how you get the next token. It doesn't call back the ones that are already out, and an app with its own grant never needed the password.

## Pitfalls and interview traps

> [!TRAP]
> **"SPF, DKIM and DMARC pass, so the mail is genuine."** They prove the domain. A stolen mailbox passes, and a look-alike domain passes too, for itself.

> [!TRAP]
> **"First I reset the password."** Alone, it leaves sessions, apps, methods and rules alive. Block the account, end the sessions, then clean up. Say why in that order.

> [!TRAP]
> **Asking the sender by reply if it's really them.** You ask the attacker, who says yes. Call a number that you already had, not the one in the signature.

> [!TRAP]
> **Closing the case after one mailbox.** The attacker wrote to the address book from it. Search for the same address, app and rule words in all other accounts.

> [!SENIOR]
> Offer the control that survives a perfect mail: a change of bank details is confirmed by phone on the old number and released by a second person, for everyone, also when the managing director is in a hurry. It costs ten minutes per change. No mail filter gives the same protection.

## Interview questions

### Q1. A colleague's mailbox has been taken over. What do you do, in which order?

I block the account first and end all sessions, so that the attacker loses access while I work. I reach the colleague by phone, because their mail isn't safe.

Then I save the state before I change it: inbox rules including hidden ones, forwarding, delegates, connected apps, login methods, devices, admin roles, and the sign-in and audit logs.

Then I remove what the attacker added. The colleague gets a new password and registers a login method again, with me checking who they are. After that I unblock the account and keep a close watch on it.

In parallel, someone looks at what was read and what was sent. People who got a false mail are warned by phone or from another account. If money is involved, the bank comes before everything else. And legal hears about it on the same day, because a mailbox nearly always contains personal data.

Last, I search all other accounts for the same address, app and rule.

### Q2. Why isn't a password reset enough after an account takeover?

Because the password is only one of the ways in. An open session keeps working with its tokens. An app that got permission has its own access and never asks for the password. A login method that the attacker added, such as their phone, may let them set a new password again. App passwords live on separately. And a forwarding rule sends mails out even if the attacker never comes back.

Some systems end sessions with a reset, some don't, and tokens already issued may work for up to an hour. So I don't rely on it.

I block the account, revoke sessions, then remove unknown methods, devices, apps, app passwords, rules, forwarding and delegates. The new password comes after that, just before I open the account again.

A quick test at the end: is there any activity after the block that doesn't come from us? If a session without a login appears, I've missed something, most often an app.

### Q3. A mail with new bank details passes SPF, DKIM and DMARC. Can the accountant trust it?

No. The checks say that a server allowed by this domain sent the mail and that the domain in the From line matches. That's useful against somebody who simply writes a false sender.

Two cases pass all the same. In one, the mail comes from a real mailbox that a stranger controls. In the other, it comes from a very similar domain which belongs to the criminal, and its own records are perfect.

So technology can't answer this question. A process can: every change of bank details is confirmed by calling a number that we had before, and a second person releases it.

I'd still look at the mail, for the investigation: is the reply address on another domain, is the domain name exactly right, from which address did it start? But I wouldn't let the accountant decide based on headers.

### Q4. How do you read the Received headers of a suspicious mail?

From the bottom to the top. Each server puts its line on top, so the oldest is the lowest. A line says who handed the mail over, who took it, and when.

First I find the line that my own mail server wrote. From there upwards I can trust it. Everything below was already in the mail when it arrived, so a sender may have invented it.

In my server's line, the interesting part is the address in brackets, because the server saw it itself. The name before it is only what the other side claimed.

Then I compare: does the time jump, does the path fit the sender, is there a first station that looks like a home connection or a rented server? I also look at `From`, `Reply-To` and `Return-Path`, and at the result line of my own server.

It's evidence, not proof. The mail of a stolen account looks nearly perfect, and only the first station may give it away.

### Q5. How do you find out which mails an attacker has read?

First I need the attacker's sessions. I take the sign-in log, separate the foreign address, device and session from the owner's, and get a start and an end.

Then it depends on the mail system. Microsoft 365 writes `MailItemsAccessed`. If a record is of the kind Bind, it names single messages, and I can list them. If it's Sync, Outlook copied a whole folder, and I must count all of it as read.

I also look at searches, downloads, sent mails and the rule. A rule with "invoice" and "bank" tells me what they were after.

If there's no such log, or it has already expired, I say it plainly: we have to assume that everything in the mailbox was read. "No evidence of access" without a log that would show it isn't an answer.

The result goes to legal as a list: which people, which kind of data, since when.

### Q6. What is wrong with this incident ticket?

```text
Mailbox of the sales assistant sent odd mails to 40 customers.
- password reset, user informed by mail
- user confirmed: "it works again"
- mails deleted from Sent Items
- closed
```

The reset may leave sessions, apps and login methods in place, and nobody checked them. There's no word about rules or forwarding either.

The user was informed by mail, into a mailbox that the attacker might still read. "It works again" tells us that the user can log in. It says nothing about the attacker.

Deleting the sent mails removes evidence, and it isn't what the 40 customers need. They must be warned, because they trust this sender. One of them may be paying a false invoice right now.

And the most important question is missing: how did the attacker get in, and is it only this account?

I'd reopen it, block the account, end the sessions, export and clean up rules, apps and methods, warn the customers by another way, and search the other mailboxes for the same address and rule.

### Q7. Finance says: "We paid 60,000 euros to a false account this morning." What are your first steps?

The phone comes first. Finance calls our bank's fraud line now and asks for a recall and a freeze, with amount, receiving account and time. In parallel somebody files a police report, because the receiving bank often needs it. Every hour lowers the chance. In the cases that the FBI's team worked on in 2025, more than half of the money could be frozen, so it's worth running.

Next, we stop everything similar: open payments to new accounts wait until somebody has called the supplier on a known number.

Then I find out where the false details came from. Was it a look-alike domain, or was one of the two mailboxes taken over? Ours or the supplier's? I save the original mail as a file with all headers, not as a screenshot or a forward.

Insurer and legal are informed on the same day.

And I protect the person who paid. They fell for a professional trick and reported it quickly, which is exactly what we need next time.

### Q8. What is consent phishing, and why doesn't multi-factor authentication stop it?

The victim gets a link to the real login page of Microsoft or Google. There, an app asks for permission: "Mail Backup Pro would like to read your mail." The victim is properly logged in, with the second factor, and clicks "Accept". The app belongs to the criminal.

Nothing was stolen in the usual sense. The user gave a permission, so the app gets its own tokens and reads the mail through the official interface. No password, no login page, no second factor afterwards. A password reset doesn't touch it.

In the logs, I see a new app permission, then access without an interactive login.

What stops it: employees can't approve unknown apps that want mail or files. They send a request, and an administrator decides, with a list of allowed apps. Existing permissions need a clean-up as well, because a new setting only affects new ones.

### Q9. The supplier's mailbox was hacked, and we paid the attacker. Is that our incident or theirs?

Both, and each has its own work.

The supplier has the intrusion. They have to block the account, find out what was read and inform the other customers who may get the same mail. We can help by sending the original mail with headers, because it contains the address from which the attacker sent it.

We have a fraud case and a weak process. We recall the payment, report it, and check if we got more mails like this one. Our side of the conversation was also in that mailbox: prices, names, perhaps contracts. So we ask what of ours was read.

Who carries the loss is a question for the lawyers and the insurers, and I'd stay out of it in every call and mail.

What I'd change on our side doesn't depend on that answer: call back on a known number for every change of bank details. Then the next hacked supplier costs us a phone call.

### Q10. Twelve mailboxes were taken over in one week. How do you handle this differently from a single one?

With twelve I stop treating them as twelve tickets. There's one cause, probably one attacker, so I need a lead and a common list.

First I look for what they share: the same phishing mail, the same app, the same address, one group of people, no strong login method. Then I search everybody for those signs. There may be thirty.

The blocking is done for all of them together, by a script that I've tested on one account: disable, end sessions, export rules, apps and methods. If I do it one after the other, the attacker sees it and moves on.

I close the cause in the same hour: remove the phishing mail from all mailboxes, block the app in the whole company, block the weak login method.

Then people. The help desk needs a script and more hands, because twelve or thirty colleagues can't work and must be identified again safely. That's a moment when attackers like to call the help desk as well.

### Q11. How do you explain to the managing director that their own account must be blocked now?

By phone, short, with the choice already prepared. "Somebody else is logged in to your mailbox since 11:47 and has read mails about the purchase contract. I'd like to block the account for about 40 minutes. You'll get a clean laptop and a new login from me in person. Your assistant tells people that you're reachable by phone."

I'd name what waiting means: that person can write in your name to the bank right now.

I ask for the block, and I don't need a discussion about whose fault it was. If they refuse, I say who else can decide by our rules, and I note the time. It's better if the rule exists before: the security lead may block any account, without exception, and informs afterwards.

Afterwards I'd use the moment. People in this position get the strongest login method and a separate account for admin tasks, because their names are worth the most to a criminal.

### Q12. What would you change in a company so that a stolen mailbox does little damage?

I'd work on three points.

Make the theft harder: login that can't be phished, such as passkeys, from devices we manage. No old protocols that accept only a password. No app permissions without approval.

Make it visible: alerts for a new rule with money words or an odd folder, for forwarding to the outside, for a new login method right after a login from a new network. Keep sign-in and mail access logs for at least some months.

Make it worth less. Bank details are changed only after a call back. Contracts and lists with personal data live in a document system with its own rights, not in a mailbox from 2015. Mails older than an agreed time are deleted or archived.

If I had to start with one, I'd take the payment rule. It costs a few minutes per change, works from tomorrow, and also helps against a perfect imitation by voice or video.

## Problem solving

### Problem 1: Find the cause in five lines

A travel agency reset Karim's password on Monday at 10:00 and ended his sessions. On Wednesday, customers again got false payment links from him. The log since then:

```text
Mon 10:02  password changed by admin          (help desk)
Mon 10:05  login ok, method: phone app        198.51.100.10  office
Mon 22:14  password reset by user, self-service
Mon 22:15  login ok, method: text to phone    203.0.113.24
Wed 08:30  40 mails sent                      203.0.113.24
```

What did the help desk miss, and what are your steps?

#### Solution

At 22:14, "the user" reset the password alone and logged in with a text message to a phone. Karim uses the phone app. So the attacker had added their own phone number to the account before Monday, and with it they passed the self-service reset. The help desk changed the password and left the second key in the door.

**Steps:** block the account, end the sessions. Export the login methods with the date when each was added. That date tells you how long the attacker has been in. Delete the foreign number, check rules, apps and forwarding. Then set the account up again with Karim present.

**Warn the customers** who got links, from another account and with a phone number they can check.

**Search:** is the same phone number registered on other accounts? That one query can find more victims.

**Change:** the repair checklist gets the line "login methods, with date". And a new method triggers a message to the user through a second way, so that Karim would have asked about it days ago.

### Problem 2: Write the message to the customers

Between Tuesday 16:05 and Thursday 09:20, a stranger used the mailbox of your sales assistant Ines. They read 230 mails and sent false bank details to three customers. Another 60 customers had mails in that mailbox. Who gets which message, and by which way?

#### Solution

**The three** get a call within the hour, on numbers from your own customer list. "The mail with new bank details isn't from us. Have you paid?" If yes, their bank's fraud line is next. A mail follows after the call.

**The 60** get a mail on the same day, from a different sender that they know, checked by legal:

> A stranger had access to the mailbox of one of our employees from Tuesday to Thursday, and may have read mails between us. Our bank details have **not** changed. If you get a mail about new details, please call the number in your contract. We can't rule out that prices and contact names were read. If you have questions, call me: (name, number they already have).

It says what happened, what might be affected, and what they should do. It doesn't name Ines, and it contains no link and no attachment, because it asks people to be careful with exactly that.

Two mistakes to avoid: sending it from Ines's mailbox, and writing "no data was affected" while you know about 230 read mails.

## Recap

- SPF, DKIM and DMARC prove a domain, never the person at the keyboard.
- Imitation or stolen mailbox? Look at the exact domain, `Reply-To`, and the oldest station.
- Trust only header lines written by your own servers.
- Order: block, end sessions, export, remove, new password and method, unblock, watch.
- Apps, methods, devices, app passwords, rules, forwarding, delegates and some sessions survive a reset.
- Separate the owner from the stranger by session and address. A session without a login points to an app.
- No access log means that everything may have been read. Export logs on day one.
- Money gone: bank's fraud line first, then police. Hours decide.
- The strongest control is a call back on a known number, for everyone.
