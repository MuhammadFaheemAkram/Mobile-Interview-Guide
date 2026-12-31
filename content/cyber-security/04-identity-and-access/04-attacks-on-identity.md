---
title: Attacks on Identity
summary: "Spraying, push fatigue, stolen tokens, device codes, consent screens and calls to the help desk: what each looks like in the login log, which control stops it, and why a password reset isn't the end."
level: advanced
tags: [identity, phishing, token-theft, password-spraying, detection]
checked: 2026-12-30
---

## Overview

Hanna gets a calendar invitation with a link and a short code: "enter this to join the meeting". She does what the training said and checks the address bar. It's Microsoft's real login page. She types the code, touches her security key, and the page says that she's signed in. The log agrees:

```text
10:02:11  h.berg  deviceCode  50199  user has to confirm
10:02:39  h.berg  deviceCode  0      success, MFA satisfied
10:06:50  h.berg  audit       Register device
10:09:12  h.berg  mailbox     New-InboxRule ".."
```

There was no fake page and no weak password. The code belonged to a login that **somebody else** had started on their own computer. By typing it, Hanna approved that login, and the stranger received her tokens. Four minutes later they registered a device of their own, then a mailbox rule that hides replies.

Many attackers don't break in, they log in. They guess a password, steal a session, get a person to approve something, or call the help desk. Each way leaves different traces and is stopped by something different.

Interviewers like to give you five log lines and ask what happened, or to ask why a password reset didn't help.

## How it works under the hood

### What is being stolen?

| Way in | What the attacker gets | ATT&CK | What stops it |
| --- | --- | --- | --- |
| Spraying, stuffing | A password | T1110.003, .004 | Any second factor, no old protocols |
| Push fatigue | One approval | T1621 | Number to type, or passkeys |
| Relay page | Password, code **and** session | T1557 | Passkeys, managed device |
| Stolen token or cookie | A running session | T1528, T1539 | Bound tokens, short sessions |
| Device code | Tokens, approved by the user | T1528 | Blocking that flow |
| Consent screen | Lasting rights for an app | T1528 | Approval by an administrator |
| Help desk call | A fresh login method | T1684.001 | A check that the caller can't talk through |

Read the last column. No single measure appears in every row. "We have MFA" fully answers only the first one.

### Guessing: many accounts, few tries

**Credential stuffing** tries pairs of name and password that leaked elsewhere. **Password spraying** tries one likely password, such as the season and year, on every account.

Spraying is built to pass under a lockout. Entra locks an account after 10 failed tries by default, and the first lock lasts one minute. A sprayer makes one try per account and moves on, so the counters don't fill.

The careful ones also change their address for each try. In January 2024, Microsoft described how an attacker called Midnight Blizzard got into Microsoft itself: few tries against a limited number of accounts, through addresses that ordinary people use too. It worked on **one old test account without MFA**. From there they reached an old test application with strong rights, and with it the mail of employees.

So the forgotten account decides, and blocking addresses doesn't stop a patient sprayer.

### Approvals: the tired and the hurried

**Push fatigue** needs the password first. The attacker sends request after request until somebody taps "approve". The Multi-Factor topic in the App & API Security track covers the design against it. In your log it's a series of denied or expired requests followed by one success.

The newer form is a phone call: "This is IT, we're changing your MFA, please log in here with me." The person opens a page with the company's name in the address, and the caller guides them through. Google's threat team saw this pattern through 2026: the attacker adds their **own** device as a second factor, deletes the mail that announces it, and downloads files in bulk from one application after the other.

### The help desk as a way in

Co-op, a British retailer, told Parliament how its intrusion of April 2025 began. A caller posed as a colleague and answered the security questions. The account was reset, and about an hour later it was misused. Co-op noticed quickly and cut connections. No ransomware ran, but members' data had been copied.

Personal questions aren't proof. Birthday, employee number and the manager's name are in old leaks or on professional networks. What helps:

- Call back on the number in the staff directory, never on the one that called.
- A live video with an identity document next to the face.
- The manager approves by another channel.
- No resets by phone at all for administrators. They come in person or use the spare key.

The first call often only asks how a reset works. So log calls **without** a result as well.

### Tokens: the password is no longer needed

After a login, the browser or app holds a **session cookie** or tokens. An access token usually lives about an hour. A refresh token fetches new ones for weeks. Whoever copies them is logged in, with MFA already done.

They get copied in three common ways: by a relay page during the login, by malware that empties the browser's storage (an **infostealer**), or from a file that somebody shares. A browser's network recording (HAR file) contains live cookies. When Okta's support system was broken into in autumn 2023, files of 134 customers were accessed, and tokens in some of them were used to take over sessions at five.

Here's the first of the three, and what stops it:

```play
fake-login-page
```

A stolen token used later shows no new login prompt. In Entra you find it in the **non-interactive** sign-in log, which many companies don't collect. That's where tokens are renewed.

Three defences: sessions that end sooner for risky applications, tokens **bound** to the device so that a copy is useless elsewhere, and a managed device required at each renewal. In December 2026 binding doesn't cover every application and browser.

### The code from the meeting invitation

The **device code flow** was made for screens without a keyboard. The TV shows a code, you type it on your phone, and the TV is logged in. The flow can't know that you aren't standing in front of the TV:

```mermaid
sequenceDiagram
  participant A as Attacker
  participant M as Login server
  participant H as Hanna
  A->>M: Start, I am a device
  M-->>A: Code K7QF2M9XB
  A->>H: Join with this code
  H->>M: Code, security key
  M-->>H: You are signed in
  M-->>A: Tokens for Hanna
```

A passkey protects against a **false** page. This page was real. So the flow has to be blocked by a rule, except for named meeting-room devices. Microsoft linked one such kit to more than 12,000 mailboxes in 2026. Entra tenants created since July 2026 block the flow in their default settings. In an older one, check that a rule does it.

### Applications as a back door

**Consent phishing** asks for no password at all. A link opens a real consent screen: "Mail Helper wants to read your mail and keep access". One click, and the app has a token of its own. It survives a password reset, and MFA is never asked again.

The same kind of permission exists between companies. In August 2025, attackers took tokens from Drift, a chat product that many companies had connected to their Salesforce. With them they copied data from hundreds of customers for ten days. No user made a mistake, and MFA never mattered. Then they searched the copied support cases for passwords and cloud keys.

So connected applications belong in the same list as people: who approved it, what can it read, from where does it normally connect, when was it last needed?

## In practice

### What the codes tell you

Entra writes a number for each attempt. A few are worth knowing by heart:

| Result | Meaning | Think |
| --- | --- | --- |
| 50126 | Wrong password | One is a typo, many accounts are a spray |
| 50053 | Locked, or a bad address | Guessing is going on |
| 50074, 50076 | Second factor needed | **The password was right** |
| 500121 | Second factor failed | Denied push or wrong code |
| 53000, 53003 | Device not compliant, or blocked by a rule | The first proof was accepted here too |
| 50199, then 0 | User confirmed, then success | Normal, or a device code. Look at the protocol |

The third row is the one people miss: from a strange address, it means that only the second factor held.

### Finding a spray

The queries run in DuckDB on an exported log. The 382 lines are made up, a night and a Monday morning in one company. Output is shown without its borders. The first query counts **accounts per address**:

```sql
SELECT ip,
       count(DISTINCT username) FILTER (result = 50126) AS wrong,
       count(DISTINCT username) FILTER (result = 0)     AS got_in,
       list(DISTINCT username) FILTER
         (result IN (50074, 50076, 53000, 53003))       AS password_known
FROM read_csv('signins.csv')
GROUP BY ip, date_trunc('hour', ts)
HAVING wrong >= 15
ORDER BY wrong DESC;
```

```text
ip            wrong  got_in  password_known
203.0.113.24     40       0  [s.lund]
192.0.2.10       23      91  NULL
```

The first row is a spray: 40 accounts, nobody got in, and one password was right. Call `s.lund` today. The second row is the **false positive**: the company's own office on the morning after a password change. The difference is in `got_in`. People who mistype succeed a moment later.

### Finding the patient one

The second spray used a new address for each try, so the first query can't see it. Something else stayed the same, the client program and the application:

```sql
WITH per_user AS (
  SELECT agent, app, username,
         count(*) FILTER (result = 50126) AS wrong,
         count(*) FILTER (result = 0)     AS ok
  FROM read_csv('signins.csv')
  GROUP BY ALL
)
SELECT agent, count(*) FILTER (wrong BETWEEN 1 AND 2 AND ok = 0) AS once_and_gone,
       list(username ORDER BY username) FILTER (ok > 0)[:3] AS let_in
FROM per_user
GROUP BY agent, app
HAVING once_and_gone >= 15;
```

```text
agent                            once_and_gone  let_in
python-requests/2.32                        40  NULL
Mozilla/5.0 (X11; Linux) rv:78              54  [t.okafor]
```

Fifty-four accounts failed once or twice and never came back, all with the same old browser name. `t.okafor` failed nowhere and **got in**. That's an incident.

The attacker chooses that text and could copy the most common browser. So also count accounts per network operator, and compare the number of accounts with exactly one failure to a normal night.

### Impossible travel, and why it cries wolf

Two successful logins, 10,000 km apart, within 39 minutes. The query compares each login with the one before:

```sql
WITH pairs AS (
  SELECT username, ts, city, ip, lat, lon,
         lag(ts) OVER w AS ts0, lag(ip) OVER w AS ip0, lag(city) OVER w AS city0,
         lag(lat) OVER w AS lat0, lag(lon) OVER w AS lon0
  FROM read_csv('signins.csv') WHERE result = 0
  WINDOW w AS (PARTITION BY username ORDER BY ts)
), speeds AS (
  SELECT *, date_diff('second', ts0, ts) / 3600 AS hours,
         2 * 6371 * asin(sqrt(sin(radians(lat - lat0) / 2) ** 2
           + cos(radians(lat0)) * cos(radians(lat))
             * sin(radians(lon - lon0) / 2) ** 2)) AS km
  FROM pairs WHERE ts0 IS NOT NULL
)
SELECT username, city0, city, round(hours * 60) AS minutes, round(km) AS km,
       '192.0.2.200' IN (ip, ip0) AS vpn_exit
FROM speeds
WHERE km > 500 AND km > 900 * hours
ORDER BY ts;
```

```text
username  city0   city       minutes     km  vpn_exit
s.lund    Oslo    Singapore       39  10049  false
w.chen    Lisbon  Frankfurt        5   1890  true
```

`w.chen` didn't fly. Their phone uses a mobile network in Lisbon, and their laptop goes out through the company VPN in Frankfurt. That happens every day, and mobile operators and cloud proxies cause the same effect.

Mark such exits, as `vpn_exit` does, and don't drop them silently. If you excluded all company addresses, the row of `s.lund` would disappear as well, because the first of her two logins came from the office.

Alone, this signal is weak. Together with a new device or login method it's strong. Here it's the same `s.lund` whose password was found in the first query, so the two rows belong in one alert.

### The ten minutes after a login

Most of these attacks look the same afterwards, whatever the way in. Watch for a success from a new network that is followed within an hour by one of these:

- `User registered security info`: a new login method.
- `Register device`: a new device.
- A mailbox rule that forwards, deletes or hides.
- `Consent to application`, or a new credential on an existing application.
- A bulk download with an unusual client.

Put this chain into one rule. It also catches ways in that nobody has thought of yet. Then act fast, in this order: disable the account, end sessions and tokens, remove what was added, set a new password and login method, reopen, watch. The Account and Email Compromise topic in this track explains why.

## Pitfalls and interview traps

> [!TRAP]
> **"Lockout protects us from spraying."** It counts per account. A sprayer uses one or two tries per account. You have to count accounts per address, per client and per network.

> [!TRAP]
> **Waiting for the product's spray alert.** Microsoft's password spray detection fires only when an attacker has found a **valid** password. It's a report of success, not of the attack. No alert doesn't mean that nobody tried.

> [!TRAP]
> **Resetting the password and closing the ticket.** App passwords, an added login method, a consented app, mailbox rules and some sessions survive it. In Entra, a reset ends sessions that began with the password, but those that began without it, for example with a passkey, can stay. An access token that has been issued can work for up to an hour.

> [!TRAP]
> **"With passkeys we're done."** They stop fake pages. Device codes, consent screens, stolen sessions and the help desk are other doors. And as long as a weaker method is still accepted, the fake page asks for that one.

> [!TRAP]
> **Collecting only interactive logins.** The use of a stolen token appears in the non-interactive log, and applications have a third one. Without them you miss both.

## Interview questions

### Q1. What is the difference between password spraying and credential stuffing, and how do you tell them apart in a log?

Stuffing uses pairs of name and password from another site's leak. Spraying uses a few likely passwords against a long list of names.

In the log, stuffing has many names that don't exist with us, because the list comes from elsewhere. In Entra that's 50034, "no such user". Spraying normally uses real names, collected from professional networks, and the pattern is one or two failures per account across nearly the whole company.

Stuffing has a better hit rate per try, since the pair was right once. Spraying finds the people who choose the season and the year.

The defence is mostly shared: a second factor everywhere, no protocol that takes only a password, a check against known bad and leaked passwords. For detection I count accounts per address and per client, not failures per account.

### Q2. This rule has been running for a year and never caught a spray. Why?

> "Alert when one account has more than 10 failed logins within 5 minutes."

It counts the wrong thing. A sprayer makes one or two tries per account, so no account ever reaches ten. The rule finds a phone with an old password, again and again.

I'd turn it round: how many **different accounts** failed from one address, one network or one client program within an hour? With the condition that few of them succeed right after, because an office behind one address looks similar on the morning after a password change.

For slow attacks with a new address for each try, I'd compare the number of accounts with exactly one failure against a normal night, and group by client and application.

And I'd add the line that matters most: an account whose password was **right** but which stopped at the second factor or at a rule. That's the result of a spray, and a person must change a password today.

### Q3. The log shows 40 failed logins from one address, then for one user the result "second factor required". What do you do?

That one line says that the attacker knows this user's password. The second factor held.

First I check if there was a success afterwards, from any address, also in the log for token renewals. Then I look at the user's recent changes: new login method, new device, consent to an app, mailbox rules.

If nothing happened: the password is changed today, the user is told what we saw, and I ask if they got a push they didn't expect or a call from "IT".

If there was a success, I treat it as an incident: disable the account, end sessions, look, remove what was added, and only then a new password.

For the other 39 accounts nothing is needed one by one. But I check that none of them is allowed to log in without a second factor, because on such an account the attacker would now be inside.

### Q4. An attacker has a user's session token. Why doesn't MFA help, and what does?

MFA was done at the login, and the token is the result of it. Whoever presents the token is treated as the user until it ends.

Tokens leak through a relay page, through malware that reads the browser's storage, or in a file such as a browser network recording sent to a support team.

What helps, by effect: tokens bound to a device key, so that a copy fails elsewhere. A rule that asks for a managed device each time tokens are renewed. Shorter sessions for administration and finance. And systems that react to events, so that "account disabled" ends access in minutes and not at the token's end.

To detect it I need the log of token renewals: the same session suddenly from another network, another client or another country.

When it happens, resetting the password isn't enough. I revoke sessions **and** disable the account for a while, since an access token that is already out can live for up to an hour.

### Q5. How can someone with a security key, on the real login page, still lose their account?

Through a login that isn't theirs. In the device code flow a device shows a code, and a person approves it on another screen. An attacker starts such a login on their own machine and sends the code to the victim, for example as a meeting code. The victim opens the real page, types it and uses the key. The attacker's machine gets the tokens.

The key did its job: it proved that the page was real. It can't know who started the login.

So I block this flow in the login rules and allow it only for named accounts of meeting rooms. In the log I filter by the protocol field for device code, and look for the pair "confirmation needed, then success", followed by a new device within minutes.

For staff the sentence is short: type a code only if the screen that shows it is in front of you.

### Q6. What is consent phishing, and how do you find apps that were let in before you looked?

A link leads to a real consent screen, where an app asks to read mail or files. The user clicks "accept", and the app gets its own token. The attacker never sees a password, and changing it later doesn't end the access.

To stop new ones: users may approve only harmless permissions from verified publishers, and everything that touches mail, files or offline access goes to an administrator. There has to be a quick way to ask, or people will find another one.

For the old ones I export all granted permissions. A changed setting affects only new grants. I sort by what they may read and by the number of users. One user, a wide mail permission and an unknown publisher is the pattern I look at first. Then: when was it last used, from which addresses?

I remove what nobody can explain, after telling the users. For a clearly bad app I also check what it read, because the grant may be months old and that decides who has to be informed.

### Q7. A supplier that is connected to your customer system was hacked. Its tokens were stolen. What do you do in the first two hours?

First I cut the connection: revoke the supplier's tokens in **our** system, not only in theirs. We don't wait for their analysis.

Then I look at what these tokens did with us. Logins and queries by this integration in the last weeks, from which addresses, how much data. A connection that always came from two addresses and now comes from a hosting provider is clear. Attackers sometimes delete their query jobs, but the log of the calls usually stays.

Next: what was in the data? Support cases often contain passwords and keys that customers or colleagues pasted. In the Drift case of 2025 the attackers searched for exactly those. So I scan the affected fields for secrets and rotate what I find.

In parallel I inform legal and the data owner, since customer data may be affected and reporting times are running.

Later I'd narrow the token's scope and limit the addresses it may come from.

### Q8. How would you make the help desk safe against a caller who sounds perfect?

I assume that the voice is perfect and the caller knows everything about the person. So the check can't be a conversation.

For a reset the agent calls back on the number in the directory. If that phone is "lost", there's a live video with an identity document, and the manager confirms through another channel. For administrators there's no reset by phone. They keep a spare key or come in.

The tool should enforce it: no reset button without the recorded check. Otherwise one friendly agent on a busy Monday is enough.

After a reset, the account is watched for a day. A new login method plus a new network within an hour raises an alert, and the owner gets a message on all old channels.

The agents need backing when someone shouts "I'm the finance director". I'd change their targets from short calls to correct checks.

### Q9. You have 1,000 employees, a small budget and three months. Which identity defences come first?

I order them by how many ways in they close per day of work.

Week one, settings that need no project, if our licence includes access rules: block old protocols and the device code flow, require administrator approval for apps that read mail or files, and protect the registration of new login methods. Turn on alerts for new methods, forwarding rules and new administrators.

First month: no account without a second factor, and I mean the test accounts, service accounts and guests. In several known cases the way in was one forgotten account.

By month three: security keys for administrators, finance, executives and the help desk, passkeys offered to everyone. A new reset process for the help desk. All sign-in logs, including those for token renewals and applications, kept for a year.

> [!SENIOR]
> Name what stays open. After three months malware on an unmanaged private laptop can still steal a session. The answer is managed devices, and that's the next budget round. Interviewers trust a plan more when it admits its gap.

### Q10. At 2 am an alert says that 30 accounts got a new login method within an hour. What do you do?

I need one fact first: who added them? If it's one help desk account or one administrator, that account is stolen or misused, and I disable it at once. If each user did it, their passwords or sessions are in someone's hands. And I check for a planned rollout, since a night shift in another country may be enrolling keys.

If there's no harmless explanation, I stop the registration of new methods for everybody. At night that hurts nobody.

Then I look at the 30: which logged in afterwards, from where, with which roles? Those with a success and strong rights get disabled first, and I end their sessions. The added methods are removed, but I write them down before, because the phone number or device name is evidence.

I call the incident lead now, not at seven. In 2026 cases, downloads started soon after the new device appeared, so I check large exports from mail, files and the customer system.

My notes stay outside the company chat, because somebody else may be reading it.

### Q11. How do you test that your identity defences work, without attacking your own colleagues?

With accounts and people that are made for it, and with written permission from whoever owns the systems.

I create a few test users with normal rights. From a test machine outside, I try what an attacker would do in harmless form: a login by an old protocol, a device code login, consent to a test app of ours that asks for mail access, a login from an unmanaged laptop. Each must be refused or raise an alert, and I note how many minutes it took.

For spraying, I replay recorded log lines through the rule.

For the help desk, an exercise that the team knows will happen in this quarter, with a debrief that names no one.

The result is a short table: prevented, alerted, only logged, not seen. "Only logged" is next month's work.

## Problem solving

### Problem 1: Read this log

It's 11:30. A customer asks by phone why a new bank account is on an invoice. The invoice came from your colleague in sales, `k.moreau`. This is their account today:

```text
08:58  sign-in   Lyon, known laptop          0
09:14  sign-in   MFA satisfied               0      protocol: deviceCode
09:18  audit     Register device             "DESKTOP-7Q2"
09:26  token     198.51.100.44, new device   0      non-interactive
09:31  mailbox   New-InboxRule "."           from customer: move to Archive
10:40  mailbox   sent: "updated bank details"
```

What happened, what do you do now, and what must you find out?

#### Solution

**What happened:** at 09:14 `k.moreau` approved a device code that somebody else had started. The attacker registered a device at 09:18 and has used the tokens from another network since 09:26. The rule hides the customer's answers. At 10:40 they sent false bank details.

**Now, in this order:**

1. Tell the customer on the phone not to pay, and ask if anything was paid already. If so, their bank must be called within minutes.
2. Disable the account and end all sessions. The user keeps working by phone.
3. Remove the device `DESKTOP-7Q2`, check login methods and app consents, and note every detail first.
4. Remove the mailbox rule after saving a copy of it.
5. Set a new password and login method with the user on a video call. Then unblock the account and keep watching it.

**Find out:** which other customers got such a mail? Search the sent and deleted items. Which mails were read? Who else received the same invitation this morning, and who else has a device code login today?

**Then close the door:** block the device code flow for everybody except named rooms. Send a short warning to all staff today.

### Problem 2: The noisy rule

Your team has an "impossible travel" rule. It fired 220 times last month, and 219 were remote colleagues with a VPN. Your lead wants to delete it. The one real case was found by a customer, not by you. What do you propose?

#### Solution

Deleting is better than a rule that nobody reads. But the real case was in the data, so I'd rebuild it.

**Look at the 219.** Most probably come from a VPN exit, a mobile network or a second known device. Mark each cause as a column.

**Change the question.** Not "far apart", but: far apart, **and** a device or client that this person hasn't used in 60 days, **and** the address isn't a known exit of ours. Test it on last month's log. It should give the one real case and perhaps ten others.

**Raise the level** only if one of these follows within an hour: new login method, new device, mailbox rule, consent, bulk download. That combination may wake somebody up.

**Without one of these**, it goes into a daily list, or into an automatic question to the user: "Was this you, in Singapore, at 09:41?" Ask on a channel that the attacker can't read, so not by mail.

## Recap

- Spraying is one try on many accounts. Count accounts per address and per client, not failures per account.
- "Second factor needed" from a strange address means that the password is known.
- MFA by code or push stops lists of passwords, not relays. Passkeys stop relays.
- Device codes, consent screens, stolen tokens and the help desk go round a passkey. Each needs its own control.
- A stolen token appears in the log of token renewals, so collect it.
- After a strange login, look for a new method, a new device, a mailbox rule, a consent, a bulk download.
- Password reset alone leaves some sessions, apps, rules and added methods in place.
- Mark known VPN exits in travel alerts, and don't drop them.
- Connected applications are accounts too: owner, scope, normal address, last use.
