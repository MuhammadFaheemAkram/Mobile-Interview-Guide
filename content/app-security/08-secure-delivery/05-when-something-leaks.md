---
title: When Something Leaks
summary: "The first hours for a product team: a key in a public repository, a report that customers can see each other's data, a hole in a library on Friday. What to stop, what to save, whom to tell."
level: senior
tags: [incident, leaked-key, evidence, gdpr, response]
checked: 2026-12-27
---

## Overview

A developer pushes a storage key to a public repository and notices it soon. This is the evening, put together the next day from the Git log, the ticket and the storage provider's log:

```text
16:31  git push, settings.py contains the key
16:33  ListBuckets          203.0.113.77   not our address
16:52  history rewritten, ticket closed: "key removed"
17:05  GetObject, 8,112 x   203.0.113.77
09:10  key deactivated
```

The developer worked carefully between 16:31 and 16:52, on the wrong thing. The key was read two minutes after the push. From then on it didn't matter what the repository showed. The key worked for another 16 hours.

When something leaks, the natural reaction is to clean up. The right one is to **take away its value**. A key that no longer works can stay in the history for ever.

This page is for the team that builds the product. It takes three cases that you'll meet: a leaked key, a broken access rule, and a library with a fresh hole. How to lead an incident, with roles, updates and a review, is in the Incidents and Postmortems topic of the DevOps track. A security incident adds three things: somebody may be working against you, you need evidence, and the law has a clock.

Interviewers ask about the order of your steps. "A key is on GitHub. Talk me through the next hour" is a complete question.

## How it works under the hood

### Four jobs, and their order

| Job | The question | Typical mistake |
| --- | --- | --- |
| **Stop** | How do we end the access now? | Cleaning up first |
| **Save** | What proves what happened? | Rebuilding the server at once |
| **Find out** | Who, what, since when? | Guessing "nobody used it" |
| **Tell** | Who has to know, and by when? | Waiting until all is clear |

```mermaid
flowchart TD
  A["Something leaked"] --> B["One person leads, legal knows"]
  B --> C["Stop the access"]
  B --> D["Save logs and copies"]
  C --> E["Find out who and what"]
  D --> E
  E --> F["Repair, replace, tell people"]
```

Stop and save run at the same time, by two people if you have them. If you must choose, stop first. There's one exception: if stopping would destroy the only evidence, such as a server whose disk is gone afterwards, take the copy first.

Write notes from the first minute, with times: what you saw, what you changed, who decided. Later, nobody remembers if the key was dead at 17:10 or at 18:10, and that hour can decide whether ten people are affected or ten thousand.

### Case 1: a key is out

"Out" includes a public repository, a log, a chat with a supplier, a screenshot, a support ticket and an app that anybody can download. **If it could have been copied, it was copied.** You can't prove the opposite.

What to do depends on what kind of key it is:

| What leaked | Kill it by | What people forget |
| --- | --- | --- |
| Cloud or provider key | Deactivate, then replace | Sessions made with it live on |
| Database password | New password, end open sessions | Old connections stay open |
| Key that signs tokens | New key, stop trusting the old one | Everybody has to log in again |
| Refresh or integration token | Revoke at the provider | Data that was already exported |
| Key inside a mobile app | A server in between, then revoke | Old app versions still use it |

The third column is where incidents come back. Deactivating a cloud key doesn't end what was started with it: on AWS, temporary credentials that somebody created with the key can live up to 36 hours. The attacker may also have made a second user at once. So after the key itself, look for everything that was **created** with it.

Losing a signing key is the worst of these. Whoever has it can write a valid token for any user without ever logging in. The signature doesn't tell real tokens from false ones, so all of them have to go.

### Can you revoke it without an outage?

People hesitate because "production uses this key". A good system can hold **two valid keys** at the same time: create the new one, switch the services over, turn off the old one. That's minutes, if it was practised.

If you can't do that, compare honestly. A read-only key for public images can wait an hour. A key that can read customer data can't: ten minutes of errors are better than ten more minutes of open data.

Deactivate before you delete, if the provider offers it. Then you can go back if you hit the wrong key, and the log still knows its name.

### Is it even a secret?

Some values look like keys and are more like a name tag: the public key of a payment form, a Firebase configuration, a map key in an app. They're meant to be seen. Their protection is a limit: this app, this website, this one API, this quota.

But what a key may do can change. Google's API keys were long treated as such name tags. In February 2026 the company Truffle Security reported nearly 3,000 public ones that could also call the Gemini API, because somebody had switched it on in the same project. Since June 2026 that API refuses keys without a restriction. So give every public key a narrow list of allowed APIs, and set a spending alarm.

### Case 2: customers can see each other's data

A report says that `/invoices/{id}` shows other people's invoices. There's no key to turn off. Your options, from fast to slow:

1. **Switch the feature off,** with a flag or a rule at the gateway. A missing invoice page for two hours is acceptable.
2. **Put a check in front:** a small, ugly, correct one.
3. **Repair it properly** and look for the same mistake in other places.

At the same moment somebody saves the access logs, because they answer the questions that everyone will ask: how many people, which data, since when. If your logs hold the user and the object's id for each request, this takes an hour. If not, you have to assume the worst: everyone, everything, since the release with the mistake.

### Case 3: a library, on Friday

At 16:00 there's an advisory for a framework that you use on the internet. A public exploit follows in the evening. The order:

1. **Are we affected?** Version, setting, feature. The list of ingredients (SBOM) answers the first, the advisory the other two.
2. **What helps in minutes?** Switch the feature off, a rule at the gateway, less network access. Such rules buy time, and attackers find ways around them.
3. **Patch in order of exposure,** through the normal pipeline.
4. **Look back.** Was somebody in before the patch?

Step 4 gets forgotten. A patch closes the door. It doesn't remove an attacker who's already inside. In December 2025, a hole in React Server Components allowed anybody to run code on a server without a login. The advice for systems that were still unpatched after the first day was to update **and** to replace all secrets of the application.

A week later came fixes for two more holes in the same code, and one was incomplete at first. After a big hole, plan a second round.

### The law, in outline

You need this to call the right people in time. The decision isn't yours: **ask your legal team, on the first day**.

- **GDPR (EU).** A personal data breach is reported to the authority within **72 hours** after the company became aware of it, unless a risk to people is unlikely. Weekends count. It's fine to send what you know and add the rest later.
- **"Aware"** means a reasonable degree of certainty that personal data was compromised. A short check is allowed, and you should begin it at once.
- **The people themselves** are told, without undue delay, if the risk for them is high.
- **If you process data for a customer,** you tell that customer without undue delay. Their decision depends on you, and the contract may name a number of hours.
- **Every breach is written down,** also the ones that you don't report.
- **EU Cyber Resilience Act.** This one is for makers of commercial products with software in them, mobile apps included. If a hole in the product is actively exploited, or a severe incident hits its security, they send a first warning within 24 hours and more detail within 72. This applies since 11 September 2026.

Other countries, sectors and card companies have their own rules. In December 2026 there's a proposal for 96 hours instead of 72, and only for breaches with a high risk, but it isn't law.

## In practice

### Rewriting history doesn't take it back

Put an invented key into a small test repository and push it. Then rewrite the history and push with `--force`. A scan of a fresh clone looks perfect:

```text
$ gitleaks git . --redact=80
INF no leaks found
```

In the repository on the server, the old commit is still there for anyone who knows its number:

```text
$ git --git-dir=remote.git show 2f7f2fb:settings.py
STORAGE_BUCKET = "menus"
AWS_ACCESS_KEY_ID = "AKIA...
```

GitHub's documentation says the same: old commits can stay reachable by their number, in pull requests, forks and clones. Its advice is to revoke first. After that there's often no need to rewrite at all.

### The first ten minutes with a cloud key

```bash
# 1. Stop it. Inactive can be undone, deleted can't.
aws iam update-access-key --user-name menu-upload \
  --access-key-id AKIAIOSFODNN7EXAMPLE --status Inactive

# 2. What did it do? (management calls of the last 90 days)
aws cloudtrail lookup-events --lookup-attributes \
  AttributeKey=AccessKeyId,AttributeValue=AKIAIOSFODNN7EXAMPLE

# 3. Did it leave something behind?
aws iam list-users --query 'Users[].[UserName,CreateDate]' --output text
aws iam list-access-keys --user-name menu-upload
```

Then block the temporary sessions that the key created. Attach this to the same user, with the minute after step 1 as the time:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Deny", "Action": "*", "Resource": "*",
    "Condition": {
      "DateLessThan": { "aws:TokenIssueTime": "2026-12-27T17:10:00Z" }
    }
  }]
}
```

It blocks only sessions that are older than this time, so a new key for the same user keeps working. What people miss:

- **Roles.** If the key could take on a role, the policy on the user doesn't reach those sessions. Use "Revoke active sessions" on each of these roles.
- **The search.** It covers one region at a time, so try them all. Calls that manage users appear in `us-east-1`. Sessions have key IDs of their own, so search by user name too.
- **Reads.** This history shows who created a user, not who read which file. For that, logging of reads must have been on before.
- **Quarantine.** When AWS finds a key in public, it may attach a policy with this word in its name to the user. It blocks a list of dangerous actions, not everything. Your own steps are still needed.

### Who saw what?

For the invoice case, take each successful request and add the real owner from the database. Then the question is one line: where is the user not the owner?

```bash
jq -rs 'map(select(.user != .owner)) | group_by(.user)[]
  | [.[0].user, length, ([.[].owner] | unique | length),
     .[0].ts, .[-1].ts] | @tsv' access.jsonl
```

```text
31    2    1   2026-12-11T10:04:00Z  2026-12-11T10:04:00Z
907   212  22  2026-12-09T02:00:00Z  2026-12-09T02:35:10Z
```

The columns are user, requests, other customers, first and last time. The two are very different. User 31 opened two invoices of one other customer in the same minute, maybe from a shared link. User 907 read 212 invoices of 22 customers at night, one every ten seconds. That's a program.

So don't say "some users were affected". Say "invoices of 23 customers were read by two accounts between 9 and 11 December", if no customer is in both groups. Legal and support can work with that sentence.

Save the logs under another account, where nobody deletes them, and write down when you took the copy. Then work on a second copy.

### Telling the customers

> **We made a mistake with your invoices.**
>
> Between 1 and 14 December, a fault in our app made it possible for other customers to open invoices that weren't theirs. We know that three of yours were opened on 9 December. They show your name, address and what you bought. They don't show card or bank details.
>
> We closed the fault on 14 December at 15:20 and have reported it to the data protection authority.
>
> You don't have to change your password. Please be careful with calls or mails that mention these purchases. If you have questions, reply to this message, and a person will answer.

It says what happened, which data of **yours**, what we did, what you should do and where to ask. Legal reads it first, and support gets it an hour before the customers.

> [!NOTE]
> **Coming from mobile or backend:** an app has a leak that you can't roll back. A key in version 5.2 stays on phones and in archives of old app files. So the repair is always on the server: the old versions keep working through a new address that you control, or you force an update. Plan which one before you revoke.

## Pitfalls and interview traps

> [!TRAP]
> **"We deleted the commit."** Does the key still work? That decides everything else.

> [!TRAP]
> **"There's no sign that anybody used it."** First ask if you would see it. No log of reads means no answer, and that's what you have to report.

> [!TRAP]
> **Starting the clean-up on the affected machine.** A new image removes the traces that you need. Cut it off from the network but don't switch it off, because its memory is evidence too. Copy memory, disk and logs, then build a new one next to it.

> [!TRAP]
> **Discussing it in the big channel.** Somebody may read along, and half-true sentences get forwarded. Use a small private channel. If accounts of colleagues could be affected, use another tool.

> [!SENIOR]
> Prepare the answers that take longest. How do we replace each key without an outage, and when did we last do it? Which log shows who read an object, and how long do we keep it? Who can switch a feature off at night? Who from legal answers on a Saturday? Practise one of these each quarter.

## Interview questions

### Q1. A developer pushed an API key to a public repository. What do you do in the first hour?

First I make the key worthless: deactivate it at the provider. If production needs it, I create a second key, switch over, and turn the old one off, in minutes if possible. If it can read customer data, I accept a short outage.

At the same time somebody saves the provider's log for this key from the time of the push. Programs watch public repositories, so I assume it was read within minutes.

Then I look at what it could do and what it did: calls from unknown addresses, new users or keys, exported data, new machines in regions we don't use. Sessions that were made with the key have to end too.

If personal data was reachable, legal hears it in this first hour.

Cleaning the Git history comes last, and often I don't do it at all, since the key is dead. Afterwards we ask why there was a long-lived key, and switch on push protection.

### Q2. Why isn't it enough to remove the secret from the Git history?

Because the history isn't the only copy. Everyone who cloned or forked the repository has it. On the server, old commits stay reachable by their number, for example through a pull request. Programs that watch public repositories read a push within minutes and store what they find.

So after a perfect clean-up the key is still out there, and it still works. Only revoking it changes this.

Rewriting also has a price. All commit numbers after that point change, open pull requests break, and one colleague who pushes from an old clone brings the secret back.

I use it for data that I can't revoke, such as a customer list. Then I do it with the code host's support, so that cached copies go too. For a key I revoke, check its use, and leave the old commit alone.

### Q3. How do you replace a key that production uses, without downtime?

With a time in which both keys are valid. I create the second key, put it into the secret store, and let the services take it, by a reload or a rolling restart. Then I check in the provider's log that no request comes with the old key any more. Only then do I deactivate it, and I delete it some days later.

For a key that checks signatures it's similar. The new key first goes to all the places that verify, then we sign with it, and the old one leaves when the last old signature has expired. In a leak, I can't wait for that last part. The old key must go now, and users log in again.

What breaks this in practice is one forgotten user of the key: a cron job, a script, a partner. The log by key id shows them.

I'd practise it on normal days.

### Q4. What is wrong with this incident note?

```text
18:05  key found in public repo (support team's storage)
18:20  repo set to private
18:25  asked in #general who knows this key
18:40  old commits removed, no unusual activity seen
18:45  closed
```

The key was never revoked. Making the repository private and removing commits doesn't touch the copies that others already have. At 18:45 the case is closed and the key works.

"No unusual activity seen" has no source. Which log, for what time, and does that log even show reads? Without this, the sentence is only a hope.

It also doesn't say since when the key was public. Fifteen minutes and nine months are different incidents.

It's the support team's storage, which probably holds screenshots and files from customers. So personal data is possible, and nobody told legal.

I'd reopen it: deactivate the key now, find the time of the first push, get the storage access log for that period, and call legal with these facts.

### Q5. A user reports that they can see another customer's orders. Lead the first two hours.

I thank them, ask for the time and the address, and ask them to stop there. Then I try it with two test accounts. If it's real, it's an incident with one person in charge.

The first action is to end the exposure. If the order page has a switch, I turn it off, or a gateway rule blocks this route. We can live without order history for a while. A second person copies the access logs to a safe place.

Then two questions in parallel. The developers look for the cause and for other routes with the same mistake. Somebody else counts: which requests returned an object that didn't belong to the caller, by whom, for which customers, since when? The release with the fault gives the start.

Legal and management know within the first hour, with facts and open points. The clock for reporting may be running.

After two hours I want to have: closed, a tested fix on the way, a first number of affected customers, and a sentence that support can use.

### Q6. What do you need in your logs so that you can answer "whose data was read?" later?

For each access to personal data: which user or service, acting for whom, which object by its id, which action, when, from which address or device, and the result. A request id connects this with the other logs. For lists and exports, the filter and the number of rows.

I don't write the content, tokens or full request bodies. A log like that is a second copy of the sensitive data, with more readers.

The log should live in a place where the application can write and not delete, and the time must be right on all machines. How long to keep it is a decision between "we find out in March what happened in January" and not storing too much about people. Many teams choose some months, and legal should agree.

Then I'd test it with a random invoice: who opened it last week? If that's hard on a quiet day, we can't answer it in an incident.

### Q7. What should an engineer know about the 72 hours in the GDPR?

That there's a clock, when it starts, and that I'm not the one who decides about reporting.

If personal data was lost, changed or seen by the wrong people, the company tells its data protection authority within 72 hours after it became aware, unless a risk to people is unlikely. Aware means a reasonable degree of certainty. A short check is fine, and I can't use it to delay. Weekends count.

It doesn't need the full story. A first report with what we know, and more later, is normal. If the risk for the people is high, they must be told too. And if we process the data for another company, we inform them quickly, since their clock depends on us.

So my job is to call legal on the first day, not when I'm finished, and to give facts with times: which data, how many people, since when, what's closed. Whether it's reported is their decision.

### Q8. There's a critical hole in a framework you use, and an exploit is public. You've patched. Are you done?

No. The patch stops new attacks through this door. It says nothing about the hours before.

I look at the time between the first known attacks, or better the publication, and our patch. In this window I search the logs for the patterns from the advisory, for processes that the web server doesn't normally start, for outgoing connections to new addresses, for new users, jobs and files.

If the hole allowed running code, I have to assume that the secrets of this application could be read: database password, provider keys, signing keys. For a system that was open on the internet for more than a short time, I replace them, even with no proof of use, and I build the servers new instead of cleaning them.

I also check that the patch is really everywhere: old versions, a forgotten test system, the copy at a partner.

And I plan for a second update. After a big hole, many people look at the same code, and more fixes often follow within days.

### Q9. You find a server key inside your published mobile app. Millions have installed it. What now?

I treat it as public, for as long as this version exists. Anybody can open the app file and read it. Hiding it better in the next version changes nothing.

The first question is what it can do. If it can read data or cost money, I limit it today at the provider: fewer rights, a lower quota, only the calls that the app needs. Then I look in the log for use that doesn't come from the app.

I can't just revoke it, because old versions would stop working. So I build a small endpoint on our server that makes the call with a key that stays there, and checks the user and a limit. The new app version uses it. When the share of old versions is small enough, or at once if the damage is bigger than a broken feature, I revoke the old key and force an update.

Afterwards I'd scan each build for keys before it goes to the store.

### Q10. How do you decide between keeping the service up and closing it during a security incident?

I compare two damages for the next hour, and I say them aloud. Closed: we lose a certain number of orders and some trust. Open: more people's data leaves, or somebody goes deeper into our systems, and that can't be undone.

If personal data or money is flowing out right now and I have no smaller step, I close it. An outage ends, a leak doesn't.

Usually there's something smaller. Switch off one feature, block one route, set the service to read-only, log out everybody, or take one server from the network. I look for the smallest cut that really stops it, and I check that it does.

I'd want this agreed before: the person in charge of the incident may switch off any feature without asking, and a complete shutdown needs one call to a named manager.

### Q11. What do you change after a leaked key, apart from telling people to be careful?

I ask why the key existed, why it could be pushed, why it could do so much, and why we took so long.

Existed: many keys can go. A role for the service or a short-lived token for CI leaves nothing to commit. Pushed: a check on the laptop and push protection on the server. Our own keys get a prefix, so a scanner recognises them. Too much power: this key could read all buckets, and the job needed one folder. Each service gets its own narrow key. Too slow: revoking needed a person with a certain right, and nobody was sure what would break. So we write the steps down and practise one rotation each quarter.

I choose two or three of these with an owner and a date, not fifteen.

"Be more careful" isn't on the list. The person who did it knows it already. If they're blamed, the next one will delete the commit quietly and not tell us, and this costs hours that we need.

## Problem solving

### Problem 1: Put it in order

Saturday, 11:00. A partner calls: a file with your customers' names and phone numbers can be downloaded from a link without a login. It's an export in your storage. You have two people. Put these steps in order, and say which run in parallel.

- Write to the customers
- Find out why exports are public
- Close access to the file
- Call the legal contact
- Copy the storage access log
- Check for other public exports
- Delete the file

#### Solution

1. **Close access to the file** (person A). Remove the public right. Don't delete it: you need to know what was in it.
2. **Copy the storage access log** (person B, at the same time). Note when it begins. If reads weren't logged, that's an important fact as well.
3. **Check for other public exports** (A). The same job has probably made more than one. Close them all.
4. **Call the legal contact,** within the first hour. It's a Saturday, and the 72 hours don't stop. Give them: names and phone numbers, how many rows, open since when, who found it.
5. **Find out why** (A), and stop the job that creates public files, so that tonight's run doesn't open it again.
6. **Count and decide** with legal: who downloaded, how high is the risk, who has to be told?
7. **Write to the customers,** when the facts are clear and legal has agreed.
8. **Delete the file** at the end, when nobody needs it as evidence.

Deleting first destroys the answer to "what exactly was in it?".

### Problem 2: The signing key in the backup

Your API signs login tokens with one key (HS256, valid for 30 days). A backup with the configuration was in an open storage folder for two weeks. The key was inside. The log shows one download from an unknown address nine days ago. What does this mean, and what do you do tonight and next month?

#### Solution

**What it means:** whoever has the file can create a valid token for any user, administrators included. Such a token looks correct. You can't search for "false" ones by signature. Also, everything else in that backup is out: database password, provider keys.

**Tonight:**

1. Close the folder and save its log.
2. Create a new signing key and stop accepting the old one at once. All users have to log in again. Tell support first, but don't wait for a notice in the app.
3. Replace all other secrets from the backup, together and not one by one.
4. Look in the API log at the last nine days for signs: tokens whose issue time has no matching login, admin actions from new addresses, one address with many users.
5. Call legal. Access to all accounts was possible, so this is about personal data even without proof.

**Next month:** sign with a private key that stays in a key service, so that verifying services and backups only have the public part. Use access tokens of minutes with refresh tokens that you can revoke. Keep configuration with secrets out of the normal backup. And practise the change of keys, with a key id in the token, so next time only one group has to log in again.

## Recap

- Take away the value first: revoke, then investigate, then tidy up.
- If it could have been copied, it was. Rewriting Git history doesn't take a key back.
- Look for what was created with the key: sessions, users, new keys, machines in other regions.
- Stop and save at the same time. Copy logs before you rebuild anything.
- "No sign of use" counts only if you have a log that would show it.
- After a patch, look back. Code execution on a server means that its secrets are replaced.
- Call legal on day one. The GDPR clock is 72 hours from awareness, weekends included, and a first report may be incomplete.
- Tell customers in plain words which of their data was seen and what they should do.
- Practise key rotation, the "who read this?" query and the off switch on a quiet day.
