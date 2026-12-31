---
title: Security Words in Plain English
summary: "About 100 application security terms in one or two plain sentences each, grouped by theme with the topic that explains them, and 14 questions about words that interviewers ask you to tell apart."
level: core
tags: [application-security, glossary, vocabulary, communication]
checked: 2026-12-27
---

## Overview

Three tickets, opened in the same month, in two teams:

```text
Penetration test   IDOR in GET /v2/invoices/{id}                      High
Bug bounty         BOLA on the invoices endpoint                      Severe
Audit              A01:2025, CWE-639: missing access control          Major
```

Two developers start to work on them. On the second day they notice that they're editing the same line:

```diff
- SELECT * FROM invoices WHERE id = :id
+ SELECT * FROM invoices WHERE id = :id AND customer_id = :caller
```

It was one hole with four names. IDOR is the old word, BOLA the word from the API world, `A01:2025` a chapter in a famous list, `CWE-639` a number in a dictionary of mistakes. Nobody was wrong. They only came from different corners of the same field.

Security has more of these words than most fields, and people use them without explaining. This page gives each one or two plain sentences, and names the topic where it belongs. Skim it once. Come back when a word stops you.

Interviewers rarely ask "what is CSRF?". They ask for the **difference** between two words that sound alike: threat and risk, encoding and encryption, CVE and CWE. If you've only heard the words, you mix them up there. The questions at the end practise it.

They also listen to how you explain. A finding that only security people understand doesn't get repaired.

## One sentence, taken apart

> "An unauthenticated SSRF in the PDF service gives access to the metadata endpoint. CVSS 9.1, no known exploitation, we have a mitigation in place."

```mermaid
flowchart TD
  A["Anybody, no login"] -->|"an address"| B["PDF service"]
  B -->|"SSRF"| C["Internal address"]
  C --> D["Keys of the server"]
  D --> E["Our cloud storage"]
```

- **Unauthenticated:** you don't need an account. Everyone on the internet can try it.
- **SSRF:** our server can be made to open an address that a stranger chooses.
- **Metadata endpoint:** an address inside a cloud server that hands out the server's own temporary keys.
- **CVSS 9.1:** a score for how bad it could be, from 0 to 10. It doesn't say how likely it is.
- **No known exploitation:** nobody has been seen using it. That isn't the same as "nobody has used it".
- **Mitigation:** something that makes it harder or less harmful for now. The hole is still there.

In plain words: "A stranger can make our PDF service fetch the keys to our storage. We've blocked the way for now. The real repair comes this week, and we're checking whether anyone was there before us."

## The words, by theme

### Thinking about danger

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Asset | Something worth protecting: data, money, a working service | Threat Modelling |
| Threat | Something bad that could happen, and who would do it | Threat Modelling |
| Vulnerability | A weakness that makes it possible | Threat Modelling |
| Exploit | A concrete way to use a weakness | Risk and Severity |
| Risk | How likely it is, together with how much it would hurt | Risk and Severity |
| Attack surface | All places where somebody outside can put something in or get something out | Security for App and API Engineers |
| Trust boundary | The line where data comes from a place that you don't control | Threat Modelling |
| Threat model | A drawing and a list: what could go wrong here, and what do we do about it | Threat Modelling |
| STRIDE | Six kinds of threat as a memory aid: false identity, changed data, denied actions, leaks, outage, more rights | Threat Modelling |
| Abuse case | A user story told by somebody with bad intentions | Threat Modelling |
| Control | Anything that lowers a risk: a check, a limit, an alert | Secure Design Principles |
| Risk acceptance | A named person decides to live with a risk until a date | Risk and Severity |

### Principles

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Least privilege | Everyone and everything gets only the rights that the task needs | Secure Design Principles |
| Deny by default | What isn't allowed explicitly is forbidden | Secure Design Principles |
| Defence in depth | A second layer for the day when the first one fails | Secure Design Principles |
| Fail closed | When a check breaks, the answer is no | Secure Design Principles |
| Separation of duties | Nobody can do a dangerous thing alone from start to end | Secure Design Principles |
| Zero trust | A call isn't trusted because it comes from the internal network | API Keys and Service-to-Service Calls |
| Blast radius | How much one stolen or broken part can reach | Secure Design Principles |

### Lists and numbers

| Word | Plain meaning | Topic |
| --- | --- | --- |
| OWASP | A non-profit group that publishes free lists, guides and tools | The OWASP Lists |
| Top 10 | Its best-known list of the main risks in web applications. APIs and mobile apps have their own | The OWASP Lists |
| ASVS | A long list of requirements that you can check, one by one | The OWASP Lists |
| MASVS, MASTG | What a mobile app should fulfil, and how to test it | Testing a Mobile App |
| CVE | The number of one known hole in one product | Risk and Severity |
| CWE | The number of a kind of mistake, in any product | Risk and Severity |
| CVSS | A score from 0 to 10 for how severe a hole is | Risk and Severity |
| EPSS | An estimate of how likely it is that a hole will be used in the next 30 days | Risk and Severity |
| KEV | A list by a US agency of holes that are known to have been used | Risk and Severity |
| Zero-day | A hole that attackers know before there is a repair | Risk and Severity |

### Web attacks

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Injection | Data is read as an instruction, because both were put into one text | Injection |
| SQL injection | The same, in a database query | Injection |
| Prepared statement | The query and the values travel separately, so a value stays a value | Injection |
| XSS (cross-site scripting) | Somebody else's script runs in your page, with your user's rights | XSS and Content Security Policy |
| Output encoding | Writing special characters so that the browser shows them and doesn't run them | XSS and Content Security Policy |
| CSP | A header that tells the browser which scripts may run | XSS and Content Security Policy |
| CSRF | Another site makes your browser send a request, and your cookie goes with it | Cookies, CSRF and the Same-Origin Policy |
| Same-origin policy | A page may not read answers from other origins | Cookies, CSRF and the Same-Origin Policy |
| CORS | The way in which a server relaxes that rule for chosen origins | Cookies, CSRF and the Same-Origin Policy |
| Clickjacking | Another site lays your page, invisible, over its own. The user's click lands on your button | Cookies, CSRF and the Same-Origin Policy |
| SSRF | Your server opens an address that a stranger chose | SSRF, Files and Deserialisation |
| Path traversal | `../` in a file name leads out of the folder | SSRF, Files and Deserialisation |
| Unsafe deserialisation | Turning received data into objects runs code on the way | SSRF, Files and Deserialisation |

### Login and identity

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Authentication (AuthN) | Who are you? | Passwords and Passkeys |
| Salt | Random data added to each password before hashing, so that equal passwords look different | Passwords and Passkeys |
| argon2id | A hash for passwords that is slow and needs memory on purpose | Passwords and Passkeys |
| Credential stuffing | Trying stolen passwords from one site on another | Passwords and Passkeys |
| Passkey | A key pair instead of a password. The site only ever gets the public half | Passwords and Passkeys |
| MFA | Two or more different proofs, for example a password and a device | Multi-Factor and Account Recovery |
| TOTP | The six-digit code from an app that changes every 30 seconds | Multi-Factor and Account Recovery |
| Push fatigue | Sending login prompts until the tired user taps "yes" | Multi-Factor and Account Recovery |
| Step-up | Asking for a stronger proof only before a dangerous action | Multi-Factor and Account Recovery |
| Session | The server's memory that this browser or app is logged in | Sessions and Tokens |
| Bearer token | Whoever holds it may use it, like cash | Sessions and Tokens |
| Access token | What an app shows the API with each call. It should live for minutes | Sessions and Tokens |
| Refresh token | A longer-lived token, used only to get new short ones | Sessions and Tokens |
| JWT | A signed text with facts about the user. Signed, and readable by everyone | JWT in Depth |
| OAuth | A way to let an app act for me without giving it my password | OAuth and OpenID Connect |
| OpenID Connect | A layer on top of it that says who logged in | OAuth and OpenID Connect |
| PKCE | Proof that the app that collects the login is the one that started it | OAuth and OpenID Connect |
| SAML, SSO | One login for many company systems. SAML is an older format for it | Single Sign-On and SAML |

### Rights

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Authorisation (AuthZ) | May you do this, to this object? | Roles, Attributes and Relationships |
| RBAC, ABAC, ReBAC | Rights by role, by properties, or by relation ("is editor of this folder") | Roles, Attributes and Relationships |
| Policy engine | A separate program or library that answers "allowed or not?" | Roles, Attributes and Relationships |
| IDOR, BOLA | Changing a number in the request gives you somebody else's object | Object-Level Access |
| Mass assignment | Extra fields in the request are saved, such as `"role": "admin"` | Object-Level Access |
| Privilege escalation | Getting more rights than you were given | Roles, Attributes and Relationships |
| Tenant | One customer, usually an organisation, in a system that many share | Multi-Tenant Isolation |
| Row-level security | The database itself hides rows that aren't yours | Multi-Tenant Isolation |

### APIs

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Rate limit | How often somebody may call in a given time | Rate Limits and Abuse |
| Business flow abuse | Using a correct function too often or for the wrong aim, such as buying all tickets | Rate Limits and Abuse |
| API key | A long random text that identifies a program | API Keys and Service-to-Service Calls |
| mTLS | Both sides show a certificate | API Keys and Service-to-Service Calls |
| Workload identity | A program gets short-lived credentials from its platform and stores none | API Keys and Service-to-Service Calls |
| Webhook | Another company calls your API when something happens | GraphQL, gRPC and Webhooks |
| Replay | Sending a recorded, valid message again | GraphQL, gRPC and Webhooks |
| PII | Data that points to a person | Errors, Logs and Data Exposure |

### Mobile

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Keychain, Keystore | The places where iOS and Android protect secrets and keys | Storing Data on the Phone |
| Secure Enclave, StrongBox | Separate hardware that uses a key and never gives it out | Storing Data on the Phone |
| Rooted, jailbroken | The owner, or malware, has full control over the phone | Reverse Engineering and Tampering |
| Pinning | The app accepts only certain keys, not every valid certificate | Network Security and Pinning |
| App link, universal link | A web address that opens your app, confirmed by your website | WebViews, Deep Links and IPC |
| Obfuscation | Making code harder to read. It hides, it doesn't protect | Reverse Engineering and Tampering |
| Attestation | A signed statement about the app and the device, which your server checks | Reverse Engineering and Tampering |

### Cryptography

| Word | Plain meaning | Topic |
| --- | --- | --- |
| Hash | A short fingerprint of data. There's no way back, only guessing | Hashing, Encryption and Signatures |
| HMAC | A fingerprint made with a shared secret | Hashing, Encryption and Signatures |
| AEAD | Encryption that also notices changes, such as AES-GCM | Hashing, Encryption and Signatures |
| Nonce | A number that is used once | Hashing, Encryption and Signatures |
| Digital signature | Made with a private key, checked by anyone with the public one | Hashing, Encryption and Signatures |
| TLS | Encrypts a connection and shows that the server is the right one | TLS and Certificates |
| KMS | A service that keeps keys and works with them, so that programs never see them | Keys and Envelope Encryption |
| Envelope encryption | A data key encrypts the data, a master key encrypts the data key | Keys and Envelope Encryption |
| Post-quantum | Methods that should also hold against a large quantum computer | TLS and Certificates |

### Building and shipping

| Word | Plain meaning | Topic |
| --- | --- | --- |
| SAST | A tool reads your code and looks for risky patterns | Security Testing Tools |
| DAST | A tool attacks the running application from outside | Security Testing Tools |
| SCA | A tool compares your packages with lists of known holes | Security Testing Tools |
| Fuzzing | Feeding a program with a flood of strange input until something breaks | Security Testing Tools |
| False positive | An alarm without a problem | Security Testing Tools |
| Supply chain | Everything that you didn't write and still ship | Dependencies and Supply Chain |
| SBOM | The list of all parts in a piece of software | Dependencies and Supply Chain |
| Penetration test | People attack your system with permission, for a limited time | Pentests, Bug Bounty and Disclosure |
| Coordinated disclosure | The finder tells you first, and both agree on a date to publish | Pentests, Bug Bounty and Disclosure |

## Pitfalls and interview traps

> [!TRAP]
> **"The password is encrypted."** It should be hashed. What's encrypted can be decrypted by whoever has the key. People in this field hear the difference at once.

> [!TRAP]
> **"Base64 so that nobody can read it."** Base64 is a way of writing. Anyone can turn it back, without a key. The middle part of a JWT is written like this.

> [!TRAP]
> **Severity called risk.** A score of 9.8 in a library that you don't call is severe and not a big risk for you. A 5.4 on your login page may be one.

> [!TRAP]
> **Fixed, mitigated, accepted.** Fixed means the hole is gone. Mitigated means it's harder to use. Accepted means that you know and leave it. Say which one it is, above all to a customer.

> [!SENIOR]
> Leave the word out when it doesn't help the listener. "Any customer can open any other customer's invoice" moves a product manager. "We have a BOLA" doesn't.

## Interview questions

### Q1. What is the difference between a threat, a vulnerability and a risk?

A threat is something bad that could happen, together with somebody who'd do it: a competitor wants our price list. A vulnerability is a weakness that makes it possible: the export has no permission check. Risk is what comes out when I ask how likely it is and how much it would hurt.

I need all three, because each alone misleads. A weakness that nobody can reach is a small risk. A strong threat against something without a known weakness is a reason to watch, not to panic.

It matters in practice for what we do. I can't remove the threat. Competitors stay. I can remove the vulnerability, and that's usually the repair. If that takes long, I can lower the risk in another way, for example by limiting who can reach the export at all.

In a meeting I mostly talk about risk, because that's what others can compare with money and time.

### Q2. What is the difference between encoding, encryption and hashing?

Encoding changes how data is written, so that it survives a certain way of transport. Base64 is one. There's no secret, everybody can reverse it.

Encryption makes data unreadable for everyone without the key. With the key you get it back. I use it for things that I need again: a message, a backup, a refresh token on a phone.

Hashing makes a fingerprint of fixed length. There's no way back. I use it to compare: is this the same file, is this the right password?

For passwords, a fast hash such as SHA-256 is wrong, because a graphics card can try enormous numbers of guesses each second. There I take a slow one such as argon2id, with a salt.

A simple test: who should be able to get the original back? Everybody: encoding. Some people: encryption. Nobody: hashing.

### Q3. What is the difference between XSS and CSRF?

In XSS, foreign code runs inside my page. It can read what the user sees and do everything that the user can do there.

In CSRF, no foreign code runs in my page. The user is on another site, and that site makes the browser send a request to mine. The browser adds my cookie, and my server thinks that the user wanted it. The other site can't read the answer.

So the defences differ. Against XSS I encode output, avoid dangerous functions, and set a Content Security Policy. Against CSRF I make sure that the request came from my own pages, with the framework's token, a check of the request headers, and `SameSite` cookies.

They're connected in one direction. With XSS on my page, CSRF protection doesn't help, because the script can read the token and send a perfect request. The reverse isn't true.

If an API uses an `Authorization` header and no cookie, CSRF mostly disappears. XSS doesn't.

### Q4. What is the difference between a CVE and a CWE?

A CVE is one concrete hole: this product, these versions, this problem. CVE-2025-29927, for example, let a request skip the middleware of Next.js on self-hosted sites. A CWE is a kind of mistake, without a product: CWE-89 is SQL injection, wherever it happens.

I use them for different work. With a CVE I ask: do we use this version, can it be reached, where's the update? It's finished when we've updated.

With a CWE I ask: how often do we make this mistake ourselves? If five of our last twelve findings carry the same CWE, I don't need five repairs. I need one thing that makes the mistake hard, such as a query helper that always adds the tenant.

My own code normally has no CVE, because those are for products that others use. So a clean scan for CVEs says nothing about holes in the code that we wrote.

### Q5. What do CVSS, EPSS and KEV tell you, and which one do you follow?

They answer three questions. CVSS: how bad would it be? A score from 0 to 10. EPSS: how likely is it that somebody will use it in the next 30 days? A probability. KEV: has it already been used? A list by the US agency CISA.

None of them knows my system. So I add my own two questions: can it be reached from outside, and what lies behind it?

My order would be: on the KEV list and reachable, that's today. A high score and reachable, that's this week, faster if EPSS is high. Severe but not reachable goes into the normal update.

The mistake is to sort by CVSS alone. Then a team spends its week on a 9.8 in a build tool, and a 6.5 on the public login page waits.

I'd also write down why something waits. Reachable or not can change with the next feature.

### Q6. What is the difference between SAST, DAST and SCA?

SAST reads my source code. SCA reads my list of packages. DAST knows neither and attacks the running application from outside.

Each sees something that the others can't. SAST finds a query that was put together by hand, also in a branch that no test reaches. SCA finds a library with a known hole. DAST finds that a header is missing in production or that an error page shows a stack trace.

What none of them finds well is a missing permission. A tool can't know that invoice 1042 belongs to somebody else. For that I need tests with two users, and people.

If I may start with only one, I take SCA, because it brings results in an hour and few false alarms if I look at what is reachable. Then a small set of SAST rules for mistakes that we've really made. DAST comes after that, against the test environment.

### Q7. What is the difference between an ID token and an access token?

An ID token tells the app who logged in. An access token lets the app call an API. The first is for the client, the second for the server that has the data.

In OpenID Connect the ID token is always a JWT, made for exactly one app. The app checks the signature, the issuer, the audience and the time, and then shows "Hello Ana". An access token can be a JWT or only a random text. The app shouldn't care what's inside.

The classic mistake is to send the ID token to the API as proof. Its audience is the app, not the API, and it says nothing about what the app may do. The other way round is just as bad: an app takes an access token as proof of a login. That token could have been issued to a different app.

So I remember it by the receiver: who's in `aud`?

### Q8. What is the difference between a vulnerability scan, a penetration test and a bug bounty?

A scan is a program that compares my system with known problems. It's cheap, runs every night, and reports a lot, including nonsense.

A penetration test is people with permission, a fixed scope and a few days or weeks. They combine small weaknesses and understand the logic: "as a normal user I can approve my own request". The result is a report at one point in time.

A bug bounty is an open invitation. People from outside look whenever they like, and I pay for results. I get many eyes and many bad reports, and somebody has to answer all of them.

The order matters. Without scans, I'd pay testers to find missing updates. Without a team that can repair things within days, a bounty is dangerous: I'd collect holes, and strangers would know about them.

For a small product I'd take scans all the time, one good test a year or before a large change, and a simple address for reports from outside.

### Q9. What is the difference between encryption in transit, at rest and end to end?

In transit protects data on the way, usually with TLS. Whoever listens in the café gets nothing. At rest protects a disk or a backup. If somebody steals the disk, it's useless.

In both cases my server sees the data in plain text when it works with it. So neither helps if the application has a hole, or if an employee with the right access looks.

End to end means that only the devices of the users have the keys. My server passes on something that it can't read. That's strong, and it costs functions: no search on the server, no preview, no "forgot password" that brings old messages back.

I hear "all data is encrypted" often. My next question is: against whom? A database with encryption at rest gives every row to anybody who finds an SQL injection.

For most products, in transit and at rest are the basics, and particular fields get their own encryption.

### Q10. What is the difference between an HMAC and a digital signature?

Both prove that a message wasn't changed. The difference is who can create the proof.

With an HMAC, both sides have the same secret. Each can check, and each can also produce. That's fine between two parties who trust each other, such as a payment provider and my webhook. It's fast and simple.

With a signature there are two keys. Only the owner of the private key can sign, and everyone can check with the public one. So I can publish the key for checking. That's what I want when many services check a token from one login server, or when phones check an update.

It also decides what happens after a leak. If one of ten services loses a shared HMAC secret, the thief can create tokens for all ten. If a service loses a public key, nothing happens.

So: two parties, HMAC. One who speaks and many who listen, signature.

### Q11. What is the difference between a role, a permission and an OAuth scope?

A permission is one allowed action, such as "refund an order". A role is a bundle of permissions with a name, such as "support". It's given to a person.

A scope belongs to an app. When I connect a calendar app to my account, `calendar.read` limits what this app may do in my name. It can't give me more than I have.

So for a request from such an app, both have to agree: the user may do it, and the app was allowed to do it. The API then still has to ask the third question: is this *my* calendar?

A frequent mistake is to use scopes as roles. A token with the scope `admin` makes everyone an admin who can get such a token. Another one is to check only the scope and forget the object. `invoices.read` doesn't mean all invoices in the world.

### Q12. Is a six-digit code from an app as good as a passkey?

It's much better than a password alone, but no. The code can be typed into the wrong page. A copy of our login page asks for the password and the code, passes both on within seconds, and the attacker is in. The user did everything as they learned it.

A passkey can't be used that way. The browser or the system ties it to the real domain. On a fake page it simply isn't offered. That property is called resistance to phishing, and no code that a person types can have it.

I'd still offer codes, because not everybody can use passkeys on every device. For administrators and other people with much power, I'd require passkeys or security keys.

And I'd look at the side door. If a passkey can be replaced by an SMS and a friendly call to support, then the SMS is the real strength of the account.

### Q13. What is wrong with this answer to a customer?

```text
Q: How do you protect passwords?
A: All passwords are encrypted with SHA-256 and stored in base64.
   The database is encrypted at rest, so even in case of a breach
   the passwords are safe. We are OWASP certified.
```

SHA-256 is a hash and not encryption, so the first sentence mixes two things. As a hash for passwords it's also the wrong one, because it's fast. Most ordinary passwords would be guessed quickly. There's no word about a salt either.

Base64 is only a way of writing. It protects nothing, and mentioning it makes the reader nervous.

Encryption at rest helps when a disk is stolen. In a breach through the application, the database decrypts for the attacker as it does for us.

And OWASP doesn't certify companies or products. A customer who knows this stops believing the rest.

A better answer, if it's true: "We store a salted argon2id hash. We can't read your password, only check it. Users can sign in with a passkey instead. Our last external test was in May, and we share the summary." If the first part isn't true yet, I'd fix the storage before I answer.

### Q14. How do you explain a serious finding to a manager who isn't technical?

I leave out the name of the attack and begin with the effect: "Any customer with a login can open the invoices of every other customer. They only have to change a number."

Then three facts: who could do it, since when, and whether we see signs that somebody did. "It has been like this since March. We're searching the logs. So far there's nothing unusual, and I'll know more by four o'clock."

Then what we do and what I need: "The repair is small and goes out today. I need your decision on whether the export stays switched off until tomorrow."

I say what I don't know. If I promise that nothing happened, and we find something later, my next message is worth less.

I don't use a score. "8.1" leads to a talk about the number. And I send the same text in writing afterwards, because it will be passed on, and I'd like it to be passed on correctly.

## Recap

- One hole can have several names. Look for the missing line before you open a second ticket.
- Threat: what could happen. Vulnerability: why it can. Risk: how likely and how bad.
- Encoding everybody can reverse, encryption with a key, hashing nobody.
- CVE is one hole, CWE a kind of mistake. CVSS is how bad, EPSS how likely, KEV already used.
- SAST reads code, SCA reads packages, DAST attacks from outside. None finds a missing owner check well.
- Fixed, mitigated and accepted are three different promises.
- For tokens, ask who the receiver is. For encryption, ask against whom.
- Describe the effect first. Use the technical word only if it helps the listener.
