---
title: Single Sign-On and SAML
summary: "Login through a customer's own identity system: what you may believe, why XML signatures keep failing, how accounts are linked safely, and how a leaver really loses access."
level: advanced
tags: [sso, saml, oidc, scim, multi-tenant]
checked: 2026-12-27
---

## Overview

A clinic writes to your support: "We disabled her account on Friday at five. Why is there an export on Monday?" The audit log of your product agrees with them.

```text
Fri 17:00  (clinic's directory)  user nora disabled
Mon 09:12  your product          nora  export  patients.csv  session s_1
Mon 09:15  your product          nora  api key k_1  GET /patients
```

Single sign-on works perfectly. Nora can't log in any more. But she didn't log in on Monday. Her browser still held a 14-day session from the week before, and her API key has no end at all. Nobody ever told your product that she had left.

**Single sign-on** (SSO) means that people log in once, at their company's own login system, and every other product accepts that. The company's system is the **identity provider** (IdP), for example Microsoft Entra ID or Okta. Your product is the **service provider** (SP). The message between them is a signed statement, in **SAML** (XML) or in **OpenID Connect** (JSON).

This is the feature that companies ask for before they sign, so senior engineers get it early. It turns one fact upside down: a login system that **your customer** runs now decides who your users are.

Interviewers ask how SAML differs from OpenID Connect, what can go wrong when you link accounts, how one customer could reach another's data, and what happens when somebody leaves.

## How it works under the hood

### One login, step by step

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Your app
  participant I as Company IdP
  B->>S: nora@clinic...
  S-->>B: Go to your IdP
  B->>I: Request with id
  I->>I: Password, MFA
  I-->>B: Signed statement
  B->>S: Statement
  S->>S: Check, find user
  S-->>B: Session cookie
```

1. Nora types her email. Your app looks up the domain and finds the clinic's connection.
2. It sends her browser to the clinic's IdP, with a random request id.
3. The clinic checks her in its own way: password, passkey, a managed laptop. You never see it.
4. Her browser brings back the signed statement. You check it, find the user, and start **your own** session.

After step 4 the IdP is out of the picture. That's the whole reason for the export on Monday.

Both protocols also define a **single logout**, where the end of one session ends the others. Many products don't support it, or only while the browser is open. Don't count on it for leavers.

### SAML and OpenID Connect

| | SAML 2.0 | OpenID Connect |
| --- | --- | --- |
| Year, format | 2005, XML | 2014, JSON and JWT |
| The statement | Assertion | ID token |
| Travels | Through the browser, as a form | Code in the browser, token directly |
| Proof of origin | XML signature | JWT signature |
| Mobile apps | Awkward | Made for it |

SAML isn't going away. Large companies have it set up for hundreds of products, and some can offer nothing else.

For a new integration I'd offer OpenID Connect first and SAML because customers ask. Many teams put a broker in between, a hosted or open source login server that speaks SAML to the customer and OpenID Connect to the product. Then your code has only one protocol.

### What is inside an assertion

This is the part that matters, shortened, with some wrapper elements left out:

```markup
<saml:Assertion ID="_a1" IssueInstant="2026-12-27T11:31:14Z">
  <saml:Issuer>https://idp.clinic.example.com</saml:Issuer>
  <saml:Subject>
    <saml:NameID>nurse@clinic.example.com</saml:NameID>
    <saml:SubjectConfirmationData InResponseTo="_req42"
      Recipient="https://app.example.com/saml/acme/acs"
      NotOnOrAfter="2026-12-27T11:36:14Z"/>
  </saml:Subject>
  <saml:Audience>https://app.example.com/saml/acme</saml:Audience>
  <ds:Signature> ... <ds:Reference URI="#_a1"/> ... </ds:Signature>
</saml:Assertion>
```

Every field answers a question that you know from tokens. `Issuer`: who says it? `Audience`: is it for me? `NotOnOrAfter`: is it still valid? `InResponseTo`: did I ask? `Recipient`: did it arrive at the right address?

That address is the **ACS**, the assertion consumer service: your endpoint that receives the form. Remember each `ID` until it expires, so that the same assertion can't be used twice.

### Why XML signatures keep failing

A JWT signature covers a piece of text. An XML signature covers **an element inside a document**, named by its id. The signature itself sits in the same document. So the code has to do two things: check the signature, and find the user's name. If those two steps look at different elements, the check means nothing.

That's **signature wrapping**. The attacker has one real assertion of their own. They leave it in the document, so that the signature is still good, and add a second one with another name. Here is a careless reader next to the output of a careful one. Both use the same signature library:

```python
def careless(xml):
    root = etree.fromstring(xml)
    verify_signature(root)                         # finds the signed one: fine
    return root.find(".//saml:NameID", NS).text    # finds the first one
```

```text
careless, two assertions -> admin@clinic.example.com
careful,  two assertions -> SamlError: expected exactly one assertion
```

The careful reader takes the name only from the element that the signature library returns as signed. It also refuses a document with two assertions.

This isn't old history. In December 2025 PortSwigger published "The Fragile Lock", with new ways to make two XML parsers disagree. ruby-saml before 1.18.0 and the PHP library xmlseclibs before 3.1.4 were affected.

So: never write this yourself. Use a maintained library, subscribe to its security notices, and treat an update there as urgent.

### Whom may this customer speak for

Your customer controls their IdP. An administrator there can create a user with **any** email address, `ceo@other-company.example` included, and sign a perfectly valid statement about it.

So a valid signature means "the clinic says so", and the clinic may speak only for its own people. Three rules follow:

- **A connection belongs to one tenant.** What it says counts only inside that tenant.
- **Domains must be proved.** The customer puts a value that you give them into the DNS of `clinic.example.com`. Until then, the connection can't claim addresses there.
- **The key is not the email.** Store connection id plus the IdP's stable user id (`sub`, or a persistent `NameID`). Emails change, and they get reused for new people.

Microsoft had to warn about this in 2023. Apps that identified Entra users by the `email` claim could be entered by anyone who ran their own tenant and typed the victim's address into it.

### One person in two companies

Many products have one global account that can be a member of several organisations. With SSO that's a trap.

Nora works for the clinic and also helps a charity. Both use your product, and her one account belongs to both. The clinic's IdP logs her in. If that session can switch to the charity, then the clinic's administrator can read the charity's data: they only have to log in as Nora.

So the session must remember **how** it was made: connection, tenant, time. Entering another organisation needs a login that this organisation accepts.

### Joiners, movers and leavers

SSO creates accounts at first login, which is called **just-in-time** creation. It can't remove them, because a person who has left never logs in again.

**SCIM** (RFC 7643 and 7644) is the missing half. It's a small REST API that **you** offer and the IdP calls: create this user, change that group, set `active` to false. Three things are easy to miss:

- **It isn't instant.** Entra works in cycles, typically about every 40 minutes. If your endpoint keeps failing, that slows down to once a day, and after four weeks it stops.
- **Deactivating a row isn't enough.** You must end sessions, refresh tokens, API keys, device logins and scheduled exports of that user.
- **The SCIM token is powerful.** It can create an administrator. Keep it per tenant, store it hashed, and log each call.

For minutes instead of an hour there is a newer standard. With Shared Signals and its session profile **CAEP**, final since September 2025, the IdP sends you an event such as "session revoked". Support is still growing, so keep session life short as well.

## In practice

### Finding the user without opening a door

This function decides which account a login belongs to. The domain check and the tenant in both keys are what keep customers apart:

```python
identities: dict[tuple[str, str], str] = {}     # (connection, sub) -> user id
members: dict[tuple[str, str], str] = {}        # (tenant, email) -> user id
linked: set[tuple[str, str]] = set()            # (connection, user id)


def find_user(conn: Connection, sub: str, email: str) -> str:
    known = identities.get((conn.id, sub))
    if known:
        return known
    email = email.strip().lower()
    if email.rpartition("@")[2] not in conn.domains:  # proved by DNS
        raise Refused(f"{conn.tenant} may not speak for {email}")
    user = members.get((conn.tenant, email))
    if user is None:
        user = create_user(conn.tenant, email)
    elif (conn.id, user) in linked:
        raise Refused("address is linked to another login")
    identities[(conn.id, sub)] = user
    linked.add((conn.id, user))
    return user
```

```text
existing user, first SSO   clinic/u_0
same person, new email     clinic/u_0
new colleague              clinic/u_1
other tenant, same email   refused: trial-77 may not speak for nora@clinic...
new person, old address    refused: address is linked to another login
```

The email is used once, inside the tenant, to find an account that existed before SSO. After that only the stable id counts. The last line is the reused address: without the `linked` check, a new colleague who gets Nora's old address would open Nora's account. An administrator has to decide there.

New accounts start with the lowest role. Take roles from groups only where the customer has mapped them, and never let a group named "admin" mean something by itself.

### Checking the assertion

What a good library does for you, written out so that you can see the order. `signed_assertion` returns only the element that the signature covers:

```python
def read_login(xml: bytes, request_id: str, now: str) -> str:
    a = signed_assertion(xml)
    data = a.find(".//saml:SubjectConfirmationData", NS)
    if a.findtext(".//saml:Audience", namespaces=NS) != SP:
        raise SamlError("made for another application")
    if data.get("Recipient") != ACS or data.get("InResponseTo") != request_id:
        raise SamlError("not an answer to our request")
    if data.get("NotOnOrAfter") <= now:
        raise SamlError("too old")
    return a.findtext(".//saml:NameID", namespaces=NS)
```

The signature is checked with the certificate of this one connection, never with one that arrives in the document. A library also checks `NotBefore`, the issuer and repeated ids.

Send documents like these to your own test system before each release:

```text
good                     ok nurse@clinic.example.com
signed by another key    InvalidSignature: Signature verification failed
no signature             InvalidInput: Expected to find XML element Signature
second assertion added   SamlError: expected exactly one assertion
other application        SamlError: made for another application
unasked                  SamlError: not an answer to our request
ten minutes old          SamlError: too old
```

### Deactivating a user for real

Two identity providers say "this user is no longer active" in two ways:

```json
{"Operations": [{"op": "replace", "value": {"active": false}}]}
```

```json
{"Operations": [{"op": "Replace", "path": "active", "value": "False"}]}
```

The second one is what Entra sends unless a flag in the endpoint address asks for the standard form, says Microsoft's page on known SCIM issues: a capital letter, a path, and the **text** `"False"`. Accept both. In Python `bool("False")` is `True`, so a quick implementation answers 200 and keeps the leaver active.

```python
def patch_user(tenant: str, user_id: str, body: dict) -> int:
    user = users.get(user_id)
    if user is None or user.tenant != tenant:
        return 404
    for op in body["Operations"]:
        if op["op"].lower() != "replace":
            continue
        value = op["value"]
        changes = value if isinstance(value, dict) else {op["path"]: value}
        if "active" in changes:
            user.active = as_bool(changes["active"])
    if not user.active:
        end_access(user_id)   # sessions, refresh tokens, API keys
    return 200
```

`as_bool` accepts true, false and those two words as text, and refuses everything else. A real endpoint also handles `add` and `remove`.

Test it from the outside: create a user, log in on two devices, make an API key, send each of the two messages, and expect three refusals.

## Pitfalls and interview traps

> [!TRAP]
> **"SSO handles leavers."** It stops new logins. Sessions, refresh tokens and API keys that exist already go on until your product ends them.

> [!TRAP]
> **Trusting an email because the signature is good.** The signature proves which customer said it. An administrator there can type any address. Check the domain against what this customer has proved.

> [!TRAP]
> **Leaving the old door open.** The company requires SSO with a second factor, and `/login` with the old password still works. When a tenant switches SSO on, turn off passwords, password reset and other social logins for its members.

> [!TRAP]
> **Accepting statements that nobody asked for.** With **IdP-initiated** login the user clicks a tile in the company portal and arrives without a request from you, so there is no `InResponseTo` to check. Somebody else's statement could be put into your browser. Let the tile open your normal login start instead.

> [!TRAP]
> **Using `RelayState` as a redirect.** This SAML field comes back with the form and often holds the page to open next. Allow only paths of your own site.

> [!WARNING]
> Keep one emergency administrator per tenant that can log in without SSO, with a passkey and an alarm on each use. When the customer's IdP or its certificate fails, somebody must be able to repair the connection.

## Interview questions

### Q1. What is single sign-on, and what happens in one login?

People log in at one place, their company's identity provider, and other products accept that login.

The user types an email in my product. I look up the domain, find the company's connection and send the browser to their identity provider with a random request id. The company checks the person in its own way. The browser comes back with a signed statement, in SAML or OpenID Connect. I check the signature, the issuer, that it was made for my product, that it's fresh and that it answers my request. Then I find the user and start my own session.

The gain for the company is one place to require a second factor and to switch people off. For me it means no passwords for those users.

The limit is that my session lives on after the login. If somebody is switched off at the company, I find out only if I'm told, or when my session ends.

### Q2. SAML or OpenID Connect: how do they differ, and what would you offer?

Both carry a signed statement about a login. SAML is from 2005 and uses XML, posted through the browser as a form. OpenID Connect builds on OAuth and uses JSON. Only a code passes through the browser, and the server fetches the token directly.

OpenID Connect is easier to get right. The libraries are used everywhere, it fits mobile apps, and it comes with API access. XML signatures are hard, and flaws in SAML libraries return every year.

I'd offer both, because large customers have SAML in place and won't change it for one supplier. I'd recommend OpenID Connect in the setup guide.

In the code I'd want only one. A broker, hosted or open source, accepts SAML and gives my product OpenID Connect. The broker is then a very sensitive part, so somebody must own its updates.

### Q3. What is XML signature wrapping, and how do you protect against it?

An XML signature covers one element, found by its id. The document can contain more than that element. The attack keeps a really signed assertion in the document and adds a second one, with another user's name. If the code checks the signature on the first and reads the name from the second, the attacker is logged in as somebody else.

The rule against it is "read only what was signed". The verifying function returns the signed element, and all data comes from that object, never from a new search in the document. I also refuse documents with more than one assertion, require the signature on the assertion itself, and check the structure against a strict schema.

In practice I use a maintained library and keep it current. In December 2025 researchers showed new variants, and ruby-saml needed version 1.18.0. My own part is a test that sends such a document and expects a refusal.

### Q4. A customer's administrator can create any user in their identity provider. How do you stop them from logging in as another customer's user?

By never treating the email as global truth. A connection belongs to one tenant, and everything it says is valid only there.

Three checks. The tenant proves its domains with a DNS record, and the connection can only claim addresses in those domains. The user is stored under the connection id plus the provider's stable user id. And the lookup by email, for the first login, searches only inside that tenant.

The session needs care too. If one person belongs to two organisations, a login through the first one's identity provider must not open the second. I store in the session which connection made it, and check that on each switch of organisation.

I'd write this as a test: tenant B's connection sends the email of tenant A's owner, and I expect a refusal, an audit entry and no new link.

### Q5. What is SCIM, and why isn't SSO enough?

SCIM is a standard REST API for user accounts. My product offers it, and the company's identity provider calls it to create, change and deactivate users and groups.

SSO only acts when somebody logs in. A person who left the company never logs in again, so SSO never tells me. Their account stays in the list, costs a licence, and sessions or API keys may still work.

With SCIM I get a message that sets `active` to false. I must act on it fully: end sessions and refresh tokens, disable API keys, stop scheduled reports, and hand over what the user owned.

It isn't instant. Entra typically runs about every 40 minutes. So for sensitive products I also keep sessions short, for example a working day at most, so that a missed message has a limit.

### Q6. What is wrong with this SSO callback?

```python
@app.post("/sso/callback")
def callback(token: str = Form()):
    claims = verify_oidc(token)      # signature, iss, aud, exp: all correct
    user = db.user_by_email(claims["email"])
    if user is None:
        user = db.create_user(claims["email"], role=claims.get("role", "member"))
    return start_session(user)
```

The token check is fine, and the login is still open. The user is searched by email over **all** tenants. Any customer who runs their own identity provider can put my administrator's address into a token and enter that account.

The role comes straight from a claim. The customer decides what `role` contains, so they could send a role that belongs to our own staff.

There's no nonce or state, so a token from another login can be posted here.

The fix: find the connection from the issuer, check the email's domain against the proved domains of that tenant, look up by connection and `sub`, and search by email only inside the tenant for the first link. Roles come from a mapping that the customer sets up, limited to tenant roles. The session records the connection.

### Q7. How do you link an existing password account to an SSO login?

It depends on who controls the email address.

If the tenant has proved the domain and the account is a member of that tenant, I link at the first SSO login. The company controls that mailbox anyway. I tell the user by email, end the old sessions and disable the password.

If the address is outside the proved domains, such as a freelancer with a private address, I don't link by email. The user first logs in to the old account, then goes through SSO in the same session, and I store the connection. That proves both sides.

For public "sign in with" buttons I use the second way always.

The danger has a second form. Somebody registers with a password under the victim's address before the victim arrives, and waits. If the victim's SSO login is later linked to that account, both are inside. So an account whose email was never confirmed is never linked. It's replaced.

### Q8. SP-initiated and IdP-initiated login: what is the difference, and why does security care?

In the first, the user starts at my product, I create a request with a random id, and the answer has to contain that id. In the second, the user clicks a tile in the company portal, and my product receives a signed statement that it never asked for.

With no request there's nothing to compare. An attacker could take a statement for their own account and make a victim's browser post it. The victim then works inside the attacker's account. A stolen, unused statement is also easier to play in.

Companies like the tile, so I don't refuse the wish. The tile can point to a start address of my product, with the company's name in it. That starts a normal login. The user is already logged in at the company, so it takes a second and no typing.

If a customer really needs the unasked form, I allow it for that connection only, with very short validity and each assertion id accepted once.

### Q9. On Monday at 08:00 one large customer can't log in. All others are fine. What do you check?

One customer points to that customer's connection. I look at the reason in our login log: signature, audience, time, or user not found.

Wrong signature is the most likely. SAML signing certificates have an end date, and administrators replace them at quiet times. If they changed it over the weekend and we still have the old one, every login fails. I'd compare the certificate in their metadata with the one we store.

Confirm with their administrator over a known contact before changing it. "Please install this new certificate" is also exactly what an attacker would write.

If the certificate is fine, I check for a clock error, a changed user id format and a new address in their configuration.

Afterwards: store two certificates per connection so that they can overlap, read signed metadata from an address over HTTPS where possible, and warn both sides 30 days before the end date.

> [!SENIOR]
> Mention the emergency administrator. The person who can fix the connection is locked out by the same fault, and "disable SSO for them quickly" by a support agent on the phone is how accounts get stolen.

### Q10. Your product has one account per person across several organisations. Sales wants SSO. What has to change?

The meaning of a login. Until now, "logged in" was enough, and membership decided the rest. With SSO each organisation sets its own rule on how you must have logged in.

So the session gets a list of proofs: password at 09:00, clinic SSO at 09:05. Every organisation has a policy, such as "only our SSO, at most 12 hours old". Entering it checks the proofs, and starts that login if one is missing.

Otherwise the administrator of one company can log in as a member and walk into another company through the switcher. That's a data leak between customers with no bug in the SSO code.

API keys need the same care. A key made by a person in one organisation must be tied to that organisation.

I'd ship it for new sessions first, log where the policy would have refused, and talk to those customers before I turn it on.

### Q11. How fast should a fired employee lose access, and how would you reach that?

I'd ask the customer for the number, because each step costs something. Then I'd write down what we do today: SCIM about every 40 minutes, plus our session life if SCIM fails.

Level one: SCIM that ends sessions, tokens and API keys. That gives under an hour in the normal case.

Level two: sessions that ask the identity provider again every few hours, silently. That limits the damage when SCIM is broken.

Level three: events. With CAEP the provider can send "session revoked" within seconds. The standard has been final since September 2025, but not every provider and product supports it.

For a security product or a bank I'd go to level three. For a team calendar, level one is honest.

> [!SENIOR]
> Prove it with a monthly test: a robot user is disabled in a test directory, and a script measures the minutes until its session, its phone app and its API key are refused. Give customers that number.

### Q12. Build SAML support or buy it?

I'd buy or adopt it, and be exact about which part.

The protocol is the smaller half. The larger half is setup screens for administrators, domain proof, certificate changes, SCIM with the habits of each provider, and support calls about somebody else's configuration. A hosted broker sells all of that. Many ask a price per connection, so I'd check the cost against what we charge for the business plan.

An open source login server is the middle way. No price per customer, but we run it, and a flaw in it is a flaw in the front door of every customer. In 2026 one of them, authentik, had to fix signature wrapping too. So updates within days must be somebody's job.

What stays ours is the decision after the login: which tenant, which user, which role. No supplier can know that a connection may only speak for its own people. That code gets my best tests.

## Problem solving

### Problem 1: A checklist for the first enterprise customer

A bank with 4,000 users will sign if you have "SSO". You have email and password today. Write what must be true before you say yes, in a sensible order.

#### Solution

**Before the first login**

1. The bank proves its domains with a DNS record. Check it again regularly, because domains get sold.
2. One connection, tied to the bank's tenant. Setup is possible only for a tenant administrator who has just confirmed with a second factor.
3. A test mode: the connection works for two chosen users before it becomes the rule for all.

**At switch-over**

4. Existing accounts in the bank's domains are linked at first SSO login. The others get a list for the bank to decide.
5. Passwords, resets and social logins are off for members. One emergency administrator stays, with a passkey and an alarm.
6. Old sessions end within a day.

**For the rest of its life**

7. SCIM, tested with the leaver test: session, phone app and API key, all refused after deactivation.
8. Certificate end dates are watched, with warnings to both sides.
9. An audit log that the bank can export: login, connection, who changed the settings.

If time is short, SCIM is what teams drop. Then tell the bank plainly: "leavers keep access for up to 12 hours, because sessions last 12 hours", and set the session to that. A known limit can be accepted in a contract. A hidden one becomes an incident.

## Recap

- SSO moves the login to the customer's system. Your own session starts after it and lives on without it.
- SAML is XML through the browser, OpenID Connect is JSON with a direct call. Offer both, run one behind a broker.
- XML signatures fail when the check and the reader look at different elements. Read only what was signed, and keep the library current.
- A valid signature means "this customer says so". The customer may speak only for domains that it has proved, inside its own tenant.
- The user key is connection plus stable id. Email helps once, for the first link inside the tenant.
- A session remembers which connection made it. Otherwise one company's login opens another company's data.
- SCIM tells you about leavers. Ending sessions, tokens and API keys is your job.
- Switch off the old password door, and keep one watched emergency administrator.
- Measure the minutes from "disabled" to "refused", for web, phone and API key.
