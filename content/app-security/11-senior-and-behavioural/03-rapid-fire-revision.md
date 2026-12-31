---
title: Rapid-Fire Revision
summary: "119 short questions with answers you can say in ten seconds, in the order of the track, plus the limits, numbers and look-alike words to have ready before a security interview."
level: core
tags: [security, revision, flashcards, api-security, mobile-security]
checked: 2026-12-27
---

## Overview

The interviewer writes one line on the board: "What is this? One sentence."

```text
eyJzdWIiOiI4ZjNhMiIsInJvbGUiOiJudXJzZSJ9
```

"The middle part of a JWT. It's encrypted." The interviewer turns the laptop round and types:

```text
$ echo eyJzdWIiOiI4ZjNhMiIsInJvbGUiOiJudXJzZSJ9 | base64 -d
{"sub":"8f3a2","role":"nurse"}
```

There was no key. The text is encoded, so everybody can read it. The candidate knows that, and would have explained it well in a longer question. Under time pressure, the wrong word came out first.

In security, such a word changes the meaning. Encrypted or encoded, severity or risk, origin or site: the interviewer hears a gap where there may only be tiredness.

This page is for the evening before. It doesn't teach. The groups follow the track, so a weak group tells you which section to open again. Give the direct answer, one reason, and stop.

## Numbers to know

Nobody expects you to know every limit. These come up often, or decide a design.

| Fact | Value |
| --- | --- |
| Argon2id, OWASP's minimum | 19 MiB, 2 rounds, 1 lane |
| Password length, NIST | At least 15 alone, 8 with a second factor |
| Session id | 64 random bits at least, better 128 |
| Clock difference for a JWT | 30 to 60 seconds |
| AES-GCM | 12-byte nonce, 16-byte tag |
| CVSS bands | High from 7.0, Critical from 9.0 |
| ASVS 5.0.0 | 345 requirements, 253 up to level 2 |
| AWS KMS, one call | Encrypts at most 4,096 bytes |
| Play Integrity | 10,000 token requests a day by default |
| Public certificate, December 2026 | At most 200 days |

Sums that turn "looks big" into an answer:

| Situation | Result |
| --- | --- |
| Six-digit code, 1,000 tries a second, no limit | All tried in 17 minutes |
| One six-digit code each, five tries on 2 million accounts | About 10 accounts open |
| 100 login tries a minute from one address | 144,000 a day |
| 3 million leaked pairs, 0.3% fit | 9,000 correct passwords |
| Six characters, a to z and 0 to 9, 4.9 million live links | A hit in about 444 tries |

## Pitfalls and interview traps

> [!TRAP]
> **A word with several owners.** A nonce in AES-GCM must never repeat under one key. A nonce in a CSP lets your own script run. In OpenID Connect, it ties the ID token to this login. Say which one you mean.

> [!TRAP]
> **A list code without its year.** "A05" is misconfiguration in 2021 and injection in 2025. The same goes for old ASVS numbers.

> [!TRAP]
> **"Yes, we have that" as an answer.** TLS, MFA, row-level security: each stops some attackers and not others. Name one that it stops, and one that it doesn't.

> [!TRAP]
> **Going on after the answer.** The third extra sentence is usually the one that you can't defend. Stop, and let them choose where to go deeper.

> [!TRAP]
> **A guessed number.** "I don't remember the exact limit, I'd look it up. It matters because..." is a good answer. A confident wrong one makes them test the others.

## Interview questions

### Words, threats and lists

### Q1. Encoding, encryption, hashing: who can turn each one back?

Encoding: everybody. Encryption: whoever has the key. A hash: nobody, but if the possible inputs can be listed, somebody can try them all and compare.

### Q2. A stranger can mark an order as paid. What is the threat, and what is the vulnerability?

The threat is what could happen: the fake "paid". The vulnerability is why it can: the webhook accepts any sender. Risk adds how likely it is and how bad.

### Q3. Do IDOR and BOLA mean different things?

Practically the same. IDOR is the older word, BOLA comes from the API world. The server knows who you are and forgets to ask whether this object is yours.

### Q4. CVE or CWE?

A CVE is one hole in one product. A CWE is a kind of mistake, such as SQL injection. That's why you compare findings over the years by CWE.

### Q5. Fixed, mitigated, accepted: what do you promise with each word?

Fixed: the hole is gone. Mitigated: it's harder to use. Accepted: we know and leave it, with an owner, a reason and an end date.

### Q6. Which four questions carry a threat model?

What are we working on, what can go wrong, what will we do about it, and did we do a good job? The second needs a drawing with data on the arrows.

### Q7. What do the letters of STRIDE stand for?

Spoofing, tampering, repudiation, information disclosure, denial of service, elevation of privilege. It's a checklist for each arrow, so that you don't skip a kind of threat.

### Q8. Deny by default, fail closed: which case does each cover?

Deny by default covers a rule that nobody wrote. Fail closed covers a check that couldn't run, such as a timeout. A system can have one without the other.

### Q9. What is break glass?

An emergency path. A named, trained person may go ahead after giving a reason, it's visible to others, and somebody reviews it afterwards. It suits a hospital, where a blind "no" can hurt people.

### Q10. Where is SSRF in the OWASP Top 10 of 2025?

Inside A01, Broken Access Control. In 2021 it was A10. That place now belongs to Mishandling of Exceptional Conditions. In the API list of 2023, SSRF still has its own place, API7.

### Q11. Can a product be certified against the OWASP Top 10?

No. The Top 10 names risks and sets no requirement you could pass, and OWASP certifies nobody. ASVS has requirements you can check, so offer a level and a report.

### Q12. What is wrong with calling a CVSS base score "the risk"?

It rates the weakness under pessimistic assumptions. Risk needs your setup, your data and a likely attacker. A 5.3 on customer data can be more urgent than a 9.3 in a build tool.

### Q13. EPSS or KEV: what does each one tell you?

EPSS estimates the chance of attacks somewhere in the next 30 days. KEV lists holes that have already been used. Both need a CVE, so they say nothing about bugs in your own code.

### Web attacks and defences

### Q14. Why can't a bound parameter change an SQL query?

Because the database parses the query before the value arrives. The value is then only data, whatever quotes it contains.

### Q15. Which parts of an SQL query can't be bound parameters?

Names of columns and tables, and the sort direction. Map the client's word to a fixed list that you wrote.

### Q16. You removed `shell=True`. What can a hostile value still do?

Begin with a `-` and be read as an option by the program, for example to write a file. Mark the end of the options with `--`, and check the shape of the value.

### Q17. What is second-order injection?

A value is stored correctly and does its harm later, when other code reads it and builds a query or a command from it. A value from your own database is still a stranger's value.

### Q18. Name the three types of XSS and where the text comes from.

Stored: from your database. Reflected: from the current request. DOM: only inside the browser, for example from the part after `#`, which your server never sees.

### Q19. What does `HttpOnly` stop, and what not?

It stops a script from reading the cookie. The script can still act as the user while the page is open. So it limits theft, not use.

### Q20. Can a page with a CSP nonce sit in a shared cache?

No. The nonce must be new for each response. If everybody gets the same stored page, everybody can know the nonce.

### Q21. Which CSP directives does `default-src` not cover?

The three to remember are `base-uri`, `form-action` and `frame-ancestors`. Set them yourself.

### Q22. Where does React not protect you from XSS?

In `dangerouslySetInnerHTML`, spread props from an API, HTML strings in libraries, links from users before React 19, and JSON that the server prints into a script tag. Normal text is encoded.

### Q23. Same origin or same site?

An origin is scheme, host and port. A site is wider: all subdomains of your domain belong to it. CORS uses the origin, `SameSite` cookies use the site.

### Q24. CORS shows a red error. Did the request reach the server?

It may have. A simple request is sent and does its work, only the answer is hidden. CORS opens reading in browsers, and it means nothing to curl.

### Q25. Does an API with bearer tokens in a header need a CSRF defence?

Not for those requests. CSRF works because browsers attach cookies by themselves. Only your own script can add the `Authorization` header.

### Q26. `SameSite=Lax` or `Strict` for the session cookie?

Usually `Lax`: the cookie comes along when a user follows a link to your page. With `Strict`, people who click a link in an e-mail arrive signed out.

### Q27. What does the prefix `__Host-` guarantee?

The browser accepts the cookie only with `Secure`, `Path=/` and no `Domain`. So a weak subdomain can't plant a cookie with that name in your app.

### Q28. Which header stops clickjacking today?

`Content-Security-Policy` with `frame-ancestors`. It says who may show your page in a frame. A CSRF token doesn't help, because the user really clicks in your page.

### Q29. No endpoint takes a URL. Where can SSRF still come from?

From libraries that fetch by themselves: PDF and SVG converters, XML parsers, link previews. A customer's text in an invoice can hold an image tag.

### Q30. What is DNS rebinding?

A name gives a harmless address when you check it and an internal one when you connect. So check the address of the connection itself, for each redirect too.

### Q31. What does IMDSv2 protect?

The cloud credentials at `169.254.169.254`. A client must first get a token with a `PUT` and a special header, which a forged simple `GET` can't do. It doesn't stop SSRF against other targets, such as your internal admin page.

### Q32. Zip slip or zip bomb?

Zip slip: an entry named `../something` is written outside the folder. Zip bomb: a small archive unpacks to gigabytes. So check resolved paths, and count the bytes while unpacking.

### Q33. Why is `pickle` dangerous for data from a queue?

Loading it can run code. Whoever can write to the queue then runs code in every service that reads it. Use a format that holds only data, such as JSON.

### Login and identity

### Q34. Why does Argon2id use so much memory?

Attackers use graphics cards with thousands of small cores. If each guess needs 19 MiB, they can't run one on every core. It costs your server memory too, so limit parallel checks.

### Q35. What does bcrypt do with a very long password?

It reads only the first 72 bytes. Some libraries drop the rest silently, newer ones raise an error. Know which one yours does.

### Q36. What does a pepper add to a salt?

A salt is different for each user and stored beside the hash. A pepper is one secret kept outside the database, so a stolen table alone is useless. Lose it, and everybody needs a new password.

### Q37. Why doesn't a strong password hash help against credential stuffing?

Nobody attacks your table. The attacker types correct passwords that leaked from another site. A passkey, a second factor and a check for leaked passwords help.

### Q38. What does a passkey sign?

A fresh challenge from your server and the real origin of the page, among other things. A fake site has another origin, so its answer is worthless at yours.

### Q39. Can you change the `rpId` of your passkeys later?

No. Existing passkeys stop working with a new value. Related origins let a second domain use the old one, where browsers support it. Choose with care: `example.com` also covers every forgotten subdomain.

### Q40. Why can't the server hash a TOTP secret?

It needs the secret itself to compute the same code as the phone. So encrypt it, with a key that isn't in the database.

### Q41. How many TOTP codes are valid at one moment?

Usually three: the current 30-second step and one on each side, because clocks drift. Remember the last used step, so that each code works once.

### Q42. Which second factors survive a fake login page?

Passkeys and security keys, because they check the address. A code that a person types can be passed on in real time, and so can a push approval.

### Q43. What makes push approval safer against tired users?

The login page shows a number, and the user types it into the app. Also limit how many pushes one account can get.

### Q44. Idle limit or absolute limit: who is stopped by each?

The idle limit helps with a computer left open. The absolute limit stops a thief, who could keep the session busy for ever.

### Q45. What stops session fixation?

A new session id at login, and again at each rise in rights. The id that the attacker planted before the login is then worth nothing.

### Q46. An old refresh token comes back. Is it theft?

Perhaps. It can also be a lost answer or a widget that refreshed at the same time. So accept the previous token until the new one has been used. If it comes back after that, end the login.

### Q47. HS256 or ES256 for tokens that many services check?

ES256. With HS256, everyone who can check a token can also create one. With a key pair, the services hold only the public key.

### Q48. In which order do you check a JWT?

Algorithm against your own list, type, key id, signature, then issuer, audience and expiry. Only after that do you read the user and the scopes.

### Q49. What is the trick in JWT algorithm confusion?

The attacker uses your public key as the shared secret and signs with HS256. A verifier that believes the header accepts it. So your code names the one algorithm it allows.

### Q50. In which order do you replace a JWT signing key?

Publish the new key under a new `kid`, wait for the caches, sign with it, wait until old tokens have ended, then remove the old one.

### Q51. Your API can't reach the key server. 401 or 503?

503. The token may be good, you just can't check it. A 401 would tell apps to throw away a valid login.

### Q52. OAuth or OpenID Connect for "Sign in with"?

OpenID Connect. OAuth says what an app may do. An access token doesn't prove that somebody has just logged in to your app, the ID token does.

### Q53. `state`, `nonce`, PKCE verifier: what does each one tie together?

`state` ties the return to this browser. The verifier ties the code to the client that started. `nonce` ties the ID token to this login attempt.

### Q54. By what do you recognise a user who comes from an OpenID Connect provider?

By `iss` and `sub` together. An email can be unverified, or typed in by an administrator.

### Q55. What does DPoP change about a stolen access token?

The token is tied to a key, and each request needs a small signed proof. A copy without the key is useless. Code that runs inside your app can still use it.

### Q56. What is XML signature wrapping in SAML?

The check looks at the signed element, and your code reads the name from another one in the same document. Read only what was signed, with a maintained library.

### Q57. What does SCIM do that single sign-on doesn't?

It tells your product when somebody leaves. Single sign-on only stops new logins. Ending sessions, refresh tokens and API keys is still your job.

### Authorisation

### Q58. RBAC, ABAC, ReBAC: what does each decide by?

Roles: what is your job? Attributes: facts such as time or department. Relationships: is this your patient or your folder? Most real systems use all three.

### Q59. Why isn't the check at the gateway enough?

The gateway sees a path and a token. It doesn't know whose object 981 is. And a queue worker never passes it. The exact check belongs where the object is loaded.

### Q60. 403 or 404 for somebody else's object?

404, the same as for an id that doesn't exist. Use 403 when the caller may see the object but may not do this action.

### Q61. Do random UUIDs replace the owner check?

No. They stop guessing and limit the damage. Ids are also copied into links, logs and tickets.

### Q62. What is mass assignment?

The server copies all fields from the request, so a client can set `role` or `price`. Name the allowed fields in an input model. An output model does the same for what leaves.

### Q63. For whom does Postgres skip row-level security?

Superusers, roles with `BYPASSRLS`, and the table's owner unless you `FORCE` it. Normal views and `SECURITY DEFINER` functions run with their owner's rights. So the app's role should own no tables.

### Q64. Why is a plain `SET app.tenant_id` risky with a connection pool?

After a commit the setting stays on the connection, and the next customer inherits it. Set it for one transaction only, with `set_config(..., true)`.

### Q65. Where does tenant separation often fail outside the database?

In caches, queues, search, files, exports and logs. The usual example is a cache key without the tenant.

### API security

### Q66. Why does a limit per IP address fail in both directions?

An attacker can rent thousands of addresses, and thousands of honest phones can share one. Count per account, per target and in total as well.

### Q67. Which entry of `X-Forwarded-For` can you believe?

Only those that your own proxies added, so read from the right. The first value is written by the caller.

### Q68. What is SMS pumping?

Somebody requests many codes to expensive numbers and shares the income. Each request looks normal. Limit by number range, set a daily budget, and watch for codes that never come back.

### Q69. Why is plain SHA-256 fine for API keys and wrong for passwords?

A key with 256 random bits can't be guessed at any speed. People choose guessable passwords, so those need a slow hash.

### Q70. What must the signature of a signed API request cover?

Method, full target, time, nonce and a hash of the body. Whatever is missing can be changed, or sent again.

### Q71. What does mutual TLS prove?

Which service is calling, because the caller holds the private key. It doesn't say what that service may do, or for which user. You still need rights per route.

### Q72. How do you limit an API that is one GraphQL endpoint?

By the cost of a query, its depth and its page sizes. Count guesses, for example of voucher codes, inside the function that checks them, because aliases can call it 500 times in one request.

### Q73. What is gRPC's default deadline?

None. A call can wait for ever and hold a thread. Set one on every call, and a maximum on the server.

### Q74. A webhook has a good signature. What else do you check?

That it's fresh, that its id is new, and that the order it names belongs to this sender. Save the id and the event in one transaction, or a crash in between can lose the event.

### Q75. How can a login reveal who has an account with a neutral message?

By time. If only a known user costs a password hash, one answer takes 2 ms and the other 200. Status and size can differ too.

### Mobile security

### Q76. Keychain or Keystore: what does each one hold?

The Keychain stores the secret itself. The Android Keystore stores a key, and you keep the encrypted file. So a restored backup can bring a file that nobody can open.

### Q77. A stolen phone is locked. Can its default files be read?

Often yes, because their keys stay in memory from the first unlock until the next restart. So choose a stricter class for the worst data.

### Q78. What survives when you delete and reinstall an iOS app?

Keychain items can. So an old token may still be there. On Android, the Keystore key dies with the app.

### Q79. Why can deleted rows still be found in a SQLite database?

The write-ahead log can keep the old page after the `DELETE`. One database file per account makes signing out simple: remove the files.

### Q80. Would you pin certificates in 2026?

By default no. Certificates and keys change more often now, and a wrong pin cuts off every installed app. If a rule demands it, use keys you control, a backup pin and an expiry.

### Q81. Do apps trust a root certificate that the user installed?

On Android not by default, if the app targets API 24 or later. On iOS yes, after the user switches on full trust, and at once if device management installed it.

### Q82. Does App Transport Security cover a Flutter app?

Not the traffic of Dart's own HTTP client. The same goes for Android's network security config, and for SDKs with their own TLS library.

### Q83. Why is an https redirect better than a custom scheme for login?

Any app can register the same scheme. A verified https address opens only the app that your domain lists. PKCE still protects a code that was caught.

### Q84. What does a successful Face ID check tell your server?

Nothing by itself. It tells the app that somebody enrolled on this phone was there. The server needs a signature from a hardware key that is released only after it.

### Q85. Why is `endsWith("clinic.example")` a bad host check?

`my-clinic.example` passes, and anybody can register it. Parse the address and compare the whole host.

### Q86. Who can call an object from `addJavascriptInterface`?

Every frame in the page, an advert's iframe included, and you don't learn who it was. `addWebMessageListener` works with a list of origins and names the sender.

### Q87. Which flag belongs on a `PendingIntent` for another app?

`FLAG_IMMUTABLE`, with an explicit intent. Otherwise the receiver can fill in empty fields, and your app carries it out in its own name.

### Q88. Does R8 hide an API key?

No. It renames classes and methods, and text stays as it is. A secret belongs on the server. A key that only identifies the app may ship if you restrict it at the provider.

### Q89. What must an attestation be tied to?

To this request's content, to a fresh challenge from your server, and to your app. Otherwise one genuine phone produces a statement that a script sends thousands of times.

### Q90. MASVS or MASTG?

MASVS says what should be true for an app. MASTG says how to test it. The old levels L1 and L2 are gone from MASVS. Today they're profiles in the testing guide.

### Q91. Why do you test the built app and not only the repository?

SDKs add permissions and exported components while the manifests are merged. Those lines aren't in your code.

### Cryptography

### Q92. Does SHA-256 make phone numbers anonymous?

No. Ten million numbers with one prefix are hashed and compared in seconds. An HMAC with a secret key prevents that, but the holder of the key can still link the data to people.

### Q93. HMAC or signature?

An HMAC needs the same secret on both sides, so both could have made it. A signature is made with a private key, and anybody can check it with the public one.

### Q94. What does AEAD add to plain encryption?

A tag that shows any change. If one bit differs, decryption fails and gives no text. AES-GCM and ChaCha20-Poly1305 are the usual ones.

### Q95. How do you avoid repeating an AES-GCM nonce?

Take 12 random bytes for each message and store them in front of the data. The standard allows about 4 billion messages per key that way. Constants and restarted counters cause repeats.

### Q96. What do you get from `Cipher.getInstance("AES")` in Java?

ECB mode, where equal blocks give equal results, so patterns stay visible. Write the full name, `AES/GCM/NoPadding`.

### Q97. What does TLS promise, and where does it end?

Identity of the server, secrecy and integrity, between two endpoints. It doesn't say that the site is honest. And a token in the URL still lands in logs.

### Q98. The certificate chain is valid. What else must a client check?

The name. A genuine certificate for `shop.example.com` proves nothing about `pay.example.com`. A raw `SSLSocket` in Java doesn't compare it by itself.

### Q99. What is forward secrecy?

Each connection has fresh keys that are thrown away. Somebody who steals the server's private key next year can't read traffic recorded today. TLS 1.3 gives you that in a normal handshake.

### Q100. Why are there two keys in envelope encryption?

The data key encrypts the data, however big. The master key encrypts only the data key and never leaves the key service, where each use is logged and can be stopped.

### Q101. A data key leaked. Does rotating the master key help?

No. The old data still opens with the leaked key. Encrypt that data again with a new data key.

### Q102. How do you search for an exact value in an encrypted column?

With a blind index: a second column with an HMAC of the value. It reveals which rows are equal, so don't use it for columns with few values.

### Q103. What happens when you delete a master key?

Everything under it is lost, backups included. AWS first waits 7 to 30 days: the key stops working at once, but you can still bring it back. Safer: disable it and wait.

### Secure delivery

### Q104. A pull request only removes and moves lines. Why read it for security?

Because checks get lost there: a filter, a limit, a decorator. In Flask, moving `@app.get` below the login decorator opens the route to everybody.

### Q105. SAST, DAST, SCA: what does each one look at?

SAST reads your code. DAST attacks the running app from outside. SCA compares your packages with known holes. None reliably finds a missing owner check, so test with two users.

### Q106. The security scan is green in every build. What do you test?

Whether it can turn red. `semgrep scan` ends with 0 even when it finds something, unless you add `--error`. Put an obvious bug on a branch and see.

### Q107. What does a lock file promise?

The same packages as last time. It doesn't say that they're good. With npm 10, a changed address with a changed hash passes without a word. npm 12 stops it. Review changes to the lock file.

### Q108. What is an SBOM for?

It lists what is inside one release. When a library has a hole, you search the lists and see which releases contain it.

### Q109. A pentest finding is fixed. What do you do before you close it?

Look for the same mistake elsewhere: the old API version, the export, the PDF. A finding is an example, not the whole problem.

### Q110. Which two fields does `security.txt` require?

`Contact` and `Expires`. The date should be less than a year away. The file counts only for the host that serves it, and it gives no permission to test.

### Q111. A key was pushed to a public repository. First step?

Revoke it. If it could have been copied, it was, and rewriting the history doesn't take it back. Then look for what was created with it.

### Q112. How long do you have to report a data breach under the GDPR?

To the authority within 72 hours after you became aware of it, weekends included, unless a risk to people is unlikely. The first report may be incomplete. Involve legal on day one.

### Design and senior questions

### Q113. What is the blast radius of a stolen thing?

Everything that somebody can reach with it. A carer's unlocked phone opens 3,000 doors or one, depending on a single rule on the server. Count it before you name a control.

### Q114. What is the most dangerous moment in a banking login?

A new phone that says it belongs to an old customer. Whoever passes gets everything behind it. If the old phone isn't there to confirm, start with small limits and a waiting time.

### Q115. What should a payment signature on the phone cover?

Amount and payee, from the text the user saw. The server compares it with its own copy. Then a changed payee makes the signature useless.

### Q116. A share link has 128 random bits. Which problem is left?

Forwarding, browser histories and logs. It's a password in an address. Give it an end date, and offer "only these people" where it matters.

### Q117. Through which three doors does money leave a payments API?

Refunds, payouts, and the change of the bank account for payouts. The last one gets the least attention and can redirect a shop's whole income.

### Q118. Who may accept a security risk?

The person responsible for what would be lost. A product owner can decide about the shop's own losses, not about patient data. Write down what, who and until when.

### Q119. Security says no to a feature. What has to come with it?

Another way to get the work done. Otherwise people send ID cards by e-mail, and the risk moves to a place where nobody looks.

## Recap

- Take one group at a time. Say the answer aloud before you open it, because reading feels like knowing.
- Write down the ones you missed, and repeat only those. What you miss twice needs its topic: Overview, Traps and Recap.
- Practise look-alike words in pairs: encoded and encrypted, severity and risk, origin and site.
- With every control, name one attacker it stops and one it doesn't.
- With every list code, say the year. With every nonce, say whose.
- Direct answer, one reason, stop. Ten seconds are enough.
- Prepare one true story from your own work: something you found, stopped or repaired.
- Stop an hour before bed. Tomorrow, repeat the missed ones once and close the page.
