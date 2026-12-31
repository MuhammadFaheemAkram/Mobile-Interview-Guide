---
title: OAuth and OpenID Connect
summary: "The code flow with every random value explained, why an access token is no proof of login, which flow fits which caller, and how a stolen token becomes useless."
level: senior
tags: [oauth, openid-connect, pkce, dpop, login, api-security]
checked: 2026-12-27
---

## Overview

Two reviewers have approved this. It's the server side of a "Sign in with" button. The app gets an access token from the login provider and posts it to the shop:

```python
@app.post("/login/social")
def social_login(access_token: str = Body(embed=True)):
    r = provider.get("/userinfo",
                     headers={"Authorization": f"Bearer {access_token}"})
    r.raise_for_status()
    user = find_or_create_user(email=r.json()["email"])
    return start_session(user)
```

It works in every test. The provider confirms the token, and the email is right.

Now think of a free quiz app with the same button. Mina plays the quiz, so the quiz owner holds an access token for Mina. The owner posts it to **this** endpoint and is logged in to the shop as Mina. The code asks "is this token good?" and never "was it made for us?".

**OAuth 2.0** is a way to give an app limited access to an API without giving it a password. **OpenID Connect** (OIDC) is a thin layer on top that answers a second question: who has just logged in, and to which app?

Mixing those two up is the most common serious mistake here. Interviewers know that. They let you draw the flow, then point at one value, such as `state`, `nonce` or the verifier, and ask what breaks without it. Then they ask about a TV, a background job and a stolen token.

## How it works under the hood

### Four roles, two kinds of client

| Role | In plain words | Example |
| --- | --- | --- |
| Resource owner | The person | Mina |
| Client | The app that wants access | The shop app |
| Authorisation server | Checks the person, hands out tokens | `login.example.com` |
| Resource server | The API that accepts tokens | `api.example.com` |

A **confidential client** runs on a server and can keep a key. A **public client** runs in a phone app or a browser page, where anybody can read what is inside. Many rules depend on this one difference.

### The code flow, value by value

This is the flow for every case with a person and a browser. The client first makes three random values and keeps them: `state`, `nonce` and the PKCE **verifier**.

```mermaid
sequenceDiagram
  participant C as Client
  participant B as Browser
  participant L as Login server
  C->>B: state, nonce, hash
  B->>L: Person logs in
  L-->>B: code, state
  B-->>C: code, state
  C->>L: code, verifier
  L-->>C: Tokens
```

Follow the values through one login, and see who holds what:

```play
oauth-code-flow
```

The first request goes through the browser (long lines are wrapped here). The `code_challenge` is the SHA-256 hash of the verifier:

```http
GET /authorize?response_type=code&client_id=shop-app
  &redirect_uri=https%3A%2F%2Fshop.example.com%2Fcallback
  &scope=openid%20orders%3Aread
  &state=k9Jq0m3tVx&nonce=p2Lw8zRb4N
  &code_challenge=Y1RgI9XonbIhLLnlTAT7DKAlyFHKbvWccVWm2_iP2uA
  &code_challenge_method=S256 HTTP/1.1
Host: login.example.com
```

The browser comes back with a **code**. It's short-lived and works once. The client swaps it for tokens in a direct call, which the browser never sees:

```http
POST /token HTTP/1.1
Host: login.example.com
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code&client_id=shop-app
&code=7f1c...&redirect_uri=https%3A%2F%2Fshop.example.com%2Fcallback
&code_verifier=2jpBCvGO4ty44q8_OSy_hdxM2mQumfaQXODrcytMLXM
```

Those two PKCE values really match. You can check it in a terminal:

```bash
printf %s 2jpBCvGO4ty44q8_OSy_hdxM2mQumfaQXODrcytMLXM \
  | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d =
```

Why the extra step with a code? The redirect travels through the browser: address bar, history, other apps on a phone. A code in that place is useless without the verifier. A token in that place would be enough.

### What each value protects

| Value | Who checks it | Stops |
| --- | --- | --- |
| `code_verifier` (PKCE) | Login server | A stolen code being used |
| `state` | Client, on return | A redirect that this browser never started |
| `nonce` | Client, inside the ID token | An ID token from another login being put in |
| `iss` in the redirect | Client | A mix-up between two login servers |

The attack behind `state` is not obvious. An attacker starts a login with **his** account, stops at the redirect, and makes your browser open that address. Now your browser is connected to his account. If the feature is "connect your cloud drive", your next upload goes to his drive.

PKCE stops this too, if the login server enforces it, because your browser's client has no matching verifier. RFC 9700 accepts PKCE, `nonce` or a one-time `state` for it. Most libraries send all three.

### Three tokens, three readers

| | ID token | Access token | Refresh token |
| --- | --- | --- | --- |
| Says | Who logged in, when, to which app | What the holder may do | Give me a new access token |
| Read by | The client | The API | The login server |
| Audience | Your client id | The API | None, it's opaque |
| Life | Minutes, used once | Minutes | Days to months |

**The ID token never goes to an API as a key. The access token never proves a login to a client.** The opening example broke the second half.

A **scope** such as `orders:read` limits what the client may do. It doesn't give the user new rights. A token with `orders:read` still can't read somebody else's order, and the API must check that itself.

### Redirect addresses

The login server sends the code to `redirect_uri`, so this address decides who gets it. The server keeps a list per client and compares **the whole text, exactly**.

Every softer rule has been broken. `https://shop.example.com/*` includes the page `/go?url=...` that forwards to any site. `*.example.com` includes the forgotten marketing site that someone else can claim. The one exception is the port of a `127.0.0.1` address for desktop tools, which changes each time.

### Which flow for which caller

| Caller | Use | Watch out for |
| --- | --- | --- |
| Web or mobile app with a person | Code flow with PKCE | Exact redirects |
| Service, no person | Client credentials | A key pair is better than a shared secret |
| TV, printer, command line | Device flow | Tricking a person into approving |
| Service acting for a person | Token exchange | Narrower scope at each step |

Two old flows are gone. The **implicit** flow put the token into the redirect. The **password** flow let the app collect the password itself. RFC 9700, the security best practice of January 2025, says to avoid the first and forbids the second.

"OAuth 2.1" collects these rules in one document. In December 2026 it's still a draft, so quote RFC 9700 when you need authority. For browser apps there is RFC 10017 (August 2026). Its first choice is a **backend for frontend**: a small server keeps the tokens, and the page has only a cookie.

In the **device flow** the TV shows a short code, and the person types it on a phone. An attacker can start that flow himself and send the code with a friendly message: "enter this to join the call". The victim approves on the real site, with a real second factor. RFC 10027 says to use it only where the device has no browser.

### Making a stolen token useless

A normal access token is a bearer token: a copy works anywhere. **DPoP** (RFC 9449) ties it to a key. The client creates a key pair, on a phone in the secure hardware. The access token contains the fingerprint of the public key. With every request the client sends a small signed proof. The proof's header carries the public key, so the API can compare its fingerprint with the one in the token:

```http
GET /orders HTTP/1.1
Host: api.example.com
Authorization: DPoP eyJhbGciOiJFUzI1NiIs...
DPoP: eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6...
```

```json
{
  "jti": "-qYPujHJhUlDGIiM", "iat": 1798370958,
  "htm": "GET", "htu": "https://api.example.com/orders",
  "ath": "Aqrc1BdU26BqgRRIY53pcqrm0fg9hUSUfbTjTVmMCx8"
}
```

The proof names the method, the address and the hash of the token. A small test API that checks all this gave these answers:

```text
the app                      200
same proof again             401 proof used before
token as Bearer              401 bound token sent as Bearer
thief's own key              401 key is not the one in the token
proof for GET, call DELETE   401 proof is for another request
```

The third line is easy to forget: without that check, a thief simply leaves the proof out. Between servers, **mTLS** does the same job with a client certificate. Neither helps against code that runs inside your own page or app, because that code can ask for a proof as well.

## In practice

### What the token endpoint must check

If you ever run your own login server, this is its most attacked function. `codes` holds what was asked for at the start. A confidential client has already proved who it is, with its key or secret, before this runs:

```python
def s256(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def redeem(code: str, client_id: str, redirect_uri: str, verifier: str | None):
    grant = codes.get(code)
    if grant is None or grant["expires"] < time.time():
        raise OAuthError("invalid_grant: unknown or expired code")
    if grant["client_id"] != client_id:
        raise OAuthError("invalid_grant: code belongs to another client")
    if grant["used"]:
        revoke_tokens_from(code)
        raise OAuthError("invalid_grant: code used twice")
    grant["used"] = True  # in a real database: one atomic UPDATE
    if grant["redirect_uri"] != redirect_uri:
        raise OAuthError("invalid_grant: redirect address differs")
    challenge = grant.get("code_challenge")
    if challenge is None or verifier is None:
        raise OAuthError("invalid_grant: PKCE is required")
    if not hmac.compare_digest(s256(verifier), challenge):
        raise OAuthError("invalid_grant: wrong verifier")
    return issue_tokens(grant)
```

```text
the real app               ok, user usr_8f3a2c
stolen code, no verifier   invalid_grant: PKCE is required
stolen code, guess         invalid_grant: wrong verifier
used a second time         invalid_grant: code used twice
other client               invalid_grant: code belongs to another client
login without challenge    invalid_grant: PKCE is required
after 60 seconds           invalid_grant: unknown or expired code
```

"Login without challenge" is the **downgrade**: an attacker removes the challenge at the start, and a careless server then skips the check at the end. A code that arrives twice means that two parties have it, so the tokens from the first use are taken back too.

### The social login, done right

The client sends the **ID token**, and the shop checks that it was made for the shop:

```python
def verify_id_token(id_token: str, expected_nonce: str) -> dict:
    claims = jwt.decode(
        id_token,
        provider_keys.get_signing_key_from_jwt(id_token),
        algorithms=["ES256"],  # what this provider documents
        issuer="https://accounts.example.net",
        audience="shop-app",   # our own client id
        options={"require": ["exp", "iat", "iss", "aud", "sub", "nonce"],
                 "strict_aud": True},
    )
    if not hmac.compare_digest(claims["nonce"], expected_nonce):
        raise jwt.InvalidTokenError("nonce is not from this login")
    return claims
```

```text
our login      ok 1122
quiz app       InvalidAudienceError: Audience doesn't match (strict)
old login      InvalidTokenError: nonce is not from this login
```

`strict_aud` accepts one expected id. If your iOS and Android apps have different client ids, pick the right one per login. The server creates the nonce, keeps it with the login attempt and deletes it after one use. Then the user is found by **`iss` plus `sub`**, never by email. The provider promises that `sub` stays the same and is never given to another person. An email can change its owner.

Better still, let your server do the whole code flow. Then the ID token comes straight from the provider's token endpoint and never passes through the app.

## Pitfalls and interview traps

> [!TRAP]
> **"OAuth is for login."** Plain OAuth says what an app may do. It doesn't tell the app who is there. For a login you need OpenID Connect and its ID token.

> [!TRAP]
> **"PKCE is only for mobile apps."** RFC 9700 says must for public clients and should for confidential ones. It also stops a stolen code from being injected into your own server's login.

> [!TRAP]
> **Putting a client secret into an app.** It comes out with a text search in the app file. Register the app as a public client and use PKCE.

> [!TRAP]
> **Finding the user by email.** At some providers the email isn't verified, or an administrator can type any address. Use `iss` and `sub` as the key. Link to an existing account only after that account's owner has logged in too.

> [!TRAP]
> **Asking for every scope at the start.** "Read, send and delete all your mail" for a calendar feature scares users, and it makes your database worth stealing. Ask for one scope at the moment you need it.

> [!TRAP]
> **Checking `state` against nothing.** Some code compares the returned `state` with a value from the same address, or only checks that it exists. It must match the one stored for **this browser**, and it must be deleted after use.

## Interview questions

### Q1. What is the difference between OAuth 2.0 and OpenID Connect?

OAuth gives an app limited access to an API, without the app seeing the password. The result is an access token, and the API reads it. OAuth itself doesn't tell the app who the person is.

OpenID Connect adds that. The client asks for the scope `openid` and gets an ID token: a signed statement that this person logged in, at this time, to this client id.

So "let this app read my calendar" is OAuth, and "sign in with" is OpenID Connect. Both can happen in the same flow.

The difference matters for security. An access token isn't made for the client, so accepting one as proof of login lets any other app with a token for the same user log in as them. An ID token has the client's own id as its audience, so I can check that it was made for me.

### Q2. Walk me through the authorisation code flow with PKCE.

The client creates a random verifier and sends its SHA-256 hash with the login request, through the browser. It also sends its client id, the redirect address, the scopes, and random values for `state` and `nonce`.

The user logs in at the login server. The app never sees the password. The server redirects back with a short-lived code and the same `state`. The client compares `state` with the stored one.

Then the client calls the token endpoint directly with the code and the original verifier. The server hashes the verifier and compares. It also checks that the code is unused, belongs to this client, and was asked for with this redirect address. Then it returns the access token, the ID token and perhaps a refresh token.

The point of the two steps is that only the code travels through the browser, and a stolen code is useless without the verifier.

### Q3. What are state, nonce and the PKCE verifier for? Aren't they the same?

They overlap, but each is checked in a different place.

`state` is checked by the client when the browser comes back. It proves that this browser started this login. Without it, an attacker can make your browser finish **his** login, and you upload files into his account.

The verifier is checked by the login server. It proves that whoever swaps the code also started the flow, so a stolen code is worth nothing.

The `nonce` ends up inside the ID token and is checked by the client. It ties that token to this login attempt, so an old or stolen ID token can't be put in.

RFC 9700 says that PKCE or the nonce can also cover the attack that `state` was made for. I still send all three. It costs nothing, and I don't depend on every provider enforcing PKCE.

### Q4. A mobile app sends your backend a Google or Apple login. What exactly do you accept and check?

I accept an ID token or an authorisation code, never an access token.

With an ID token I check the signature against the provider's published keys with a fixed algorithm, the issuer, and the audience, which must be one of **our** client ids. iOS and Android often have different ids, so the list has a few exact entries. Then the expiry and the nonce that my backend created for this attempt.

I store the user under issuer plus `sub`. Google's documentation says plainly that the email can change and isn't unique, and that `sub` is the key. With Apple the email may be a relay address.

If the email matches an existing password account, I don't connect them silently. The user logs in to the old account once, and then I link.

After that I issue our own session. The provider's token has done its job.

### Q5. Which OAuth flow do you use for a TV app, a nightly job, a website and a mobile app?

Website and mobile app: the code flow with PKCE. On the website the server is a confidential client, and I keep the tokens there. The mobile app is a public client and uses the system browser.

The nightly job has no person, so it uses client credentials: the job logs in as itself. I prefer a signed assertion with a private key to a shared secret, or an identity that the cloud platform gives to the workload.

The TV uses the device flow. It shows a short code, and the person approves on a phone. I keep the scopes narrow and the code short-lived, because people can be talked into entering a stranger's code.

I'd use neither the implicit nor the password flow. The first leaks tokens in the address, and the second teaches people to type their password into other apps.

### Q6. What is wrong with this callback?

```javascript
app.get("/callback", async (req, res) => {
  const tokens = await exchangeCode(req.query.code);
  const user = decodeJwt(tokens.id_token);
  req.session.userId = (await db.userByEmail(user.email)).id;
  res.redirect(req.query.next ?? "/");
});
```

There's no `state`. Anyone can send a link with a code from their own login, and the victim's browser ends up in the attacker's account.

`exchangeCode` gets no verifier, so PKCE seems to be missing. The ID token is only decoded. Coming straight from the token endpoint over TLS, its origin is known, but the audience, expiry and nonce still have to be checked.

The user is found by email. The key should be issuer plus `sub`.

The session id isn't renewed at login, which allows session fixation. And `next` is an open redirect: `/callback?next=https://...` sends people anywhere after a real login. I'd allow only paths on our own site.

I'd replace the function with a maintained OIDC library and keep only the user lookup.

### Q7. Why must an OAuth redirect address match exactly?

Because the login server sends the code there. Whoever controls that address gets the code, so a loose rule gives logins away.

Suppose the rule is "starts with `https://shop.example.com`". Then `https://shop.example.com.attacker.example` matches. With a wildcard for subdomains, one forgotten subdomain that points to a deleted service is enough. With a wildcard for paths, any page that forwards to another address is enough.

PKCE makes a stolen code much less useful. I still want both, since the attacker may have started the flow and may know the verifier.

So the server keeps a list of full addresses per client and compares text. Preview deployments make teams ask for wildcards. There I'd use a separate client in the test environment, or one fixed callback that forwards to a checked list. For local desktop tools the port may vary, and nothing else.

### Q8. What does DPoP do, and when is it worth the work?

It ties a token to a key that the client holds. The access token contains the fingerprint of the client's public key, and every request carries a fresh signature over the method, the address and a hash of the token. A copied token without the key is useless.

It helps when tokens leak from logs, proxies, backups or a partner's database. It doesn't help when the attacker runs code inside the app or page, because that code can request signatures too. It also doesn't sign the body.

The costs are real. Each client needs key handling, each API needs the check plus a memory of used proof ids, and clock problems turn into 401s.

I'd use it for payment and health APIs and for long-lived refresh tokens of public clients. Banking profiles such as FAPI 2.0 require DPoP or mTLS. For an ordinary shop, short tokens and refresh rotation come first.

### Q9. Service A gets a user's token and must call service B. What do you send?

Not the same token, if I can avoid it. If B accepts tokens that were made for A, then every service can act as the user everywhere, and one broken service opens all of them.

A better way is **token exchange**, RFC 8693. A sends the user's token to the login server, proves its own identity, and gets a new token with audience B and only the scopes needed there. The new token can also say that A acts for the user, which makes the audit log honest.

The price is one more call. A can cache the result for the token's life.

If B's work isn't about the user, for example resizing a picture, A uses its own client credentials.

What I wouldn't do is send a header like `X-User-Id` with no proof. In a small system behind mTLS some teams accept that, and I'd want it written down as a decision with a date.

### Q10. How should a backend service prove its identity to the login server?

With something that can't be copied out of a log. A `client_secret` is a password: it's sent on every token request and ends up in configuration files.

With `private_key_jwt` the service signs a short statement with its private key, and the login server knows only the public key. With mTLS the certificate does the same. In a cloud I'd look first at the workload identity of the platform, so that there's no stored key at all.

One detail is new. The audience of that signed statement should be the login server's **issuer identifier**, not the address of the token endpoint. Researchers found that a client which works with several login servers could be tricked into signing a statement that was valid at another one. RFC 10070, from November 2026, makes the issuer the only accepted value, so old clients may need a change before the server is updated.

### Q11. A single-page app needs login. Where do the tokens live?

On a server, if the app handles anything personal or commercial. That's the backend for frontend: a small server does the code flow, keeps the tokens, and gives the browser a cookie with `HttpOnly`, `Secure` and `SameSite`. RFC 10017 from August 2026 lists it first.

The reason is script injection. A script in the page can read anything that the page can read, so tokens in `localStorage` or memory can be sent away and used elsewhere. With a cookie the attacker can only act while the page is open, and through my server, where I can limit and log it.

The cost is a server to run, and the return of CSRF, since cookies are sent by themselves. A required custom header solves most of that.

For a low-risk tool I'd accept the page as a public client with PKCE, short access tokens in memory and rotated refresh tokens. I'd say aloud which risk I'm accepting.

### Q12. A partner's integration was hacked, and it held OAuth tokens of 300 of your customers. What do you do in the first hour, and what do you change later?

First I revoke all tokens of that client at the login server, and block the client so that it can't refresh. That needs one switch per client. If it doesn't exist, that's my first finding.

Then I find out what the tokens did: calls by this client id, by customer, compared with a normal week, with source addresses and exports. Customers need that list. Legal and support join in the first hour, not on the second day.

Something close to this happened in August 2025, when tokens of the Drift chat integration opened Salesforce data at many companies. The thieves then searched the data for cloud keys and passwords.

Later I'd cut the scopes per partner, allow each client only from its own addresses, prefer bound tokens, expire unused grants, and alert when one client suddenly exports far more than usual.

> [!SENIOR]
> The weak point is inventory. Ask who can list, today, every third party that holds a token to your customers' data, with scopes and last use. If nobody can, build that before the next control.

### Q13. How do you test an OAuth integration before release?

The happy path is the smallest part. I write down what must fail and run it against a local login server.

For the client: a return with a wrong or missing `state`, the same return address opened twice, an ID token with another audience, an old nonce, and a login that the user cancels. For the login server's configuration: a redirect address with one extra character, a token request without a verifier, a code used twice.

Then the slow failures that appear only in production: an expired refresh token, a user who withdraws consent at the provider, and a provider that answers after 20 seconds.

I put the configuration under review as well, because most holes are settings. A test that reads the registered redirect addresses and fails on a wildcard or a `http://` entry takes an hour to write.

## Problem solving

### Problem 1: The photos in the wrong account

Your note app has "Connect cloud drive". Support has two users who say that their exports appear in a stranger's drive. The callback endpoint takes `code`, swaps it, and stores the refresh token for the user who is logged in to your app. Find the cause and fix it.

#### Solution

The endpoint accepts any code from any browser. Somebody started "Connect" with his **own** drive account and stopped before the last step. He sent the return address, with his code in it, as a link. The victim, logged in to your app, opened it within the minutes that a code lives. Your server connected the attacker's drive to the victim's account, and exports go there from then on.

An honest accident does the same, for example a return link copied into a team chat.

The fix has four parts:

1. When "Connect" starts, create `state` and a verifier, and store both with the **user id and session**, for ten minutes.
2. On return, load the attempt by `state`. It must belong to the same session. Delete it, then use its verifier.
3. Show the result: "Connected to drive account m...@example.com. Is this yours?"
4. Clean up. List all connections whose drive email differs from the user's email, or where one drive account is connected to several users. Ask those users to confirm, and pause the exports until they do.

A test for this: start the flow as user A, open the return address as user B, expect a refusal and no stored token.

## Recap

- OAuth is about access, OpenID Connect about who logged in. An access token is no proof of login for a client.
- Code flow with PKCE for every case with a person. Client credentials for services, device flow only without a browser.
- `state` ties the return to this browser, the verifier ties the code to its owner, `nonce` ties the ID token to this attempt.
- Redirect addresses match exactly. A soft rule gives away logins.
- ID token: signature, `iss`, `aud` is your own client id, `exp`, `nonce`. The user key is `iss` plus `sub`, not email.
- Scopes limit the app. The API still checks whose object it is.
- DPoP and mTLS make a copied token useless, but not code that runs inside your app.
- Quote RFC 9700 and RFC 10017 for rules. OAuth 2.1 is still a draft in December 2026.
- Be able to list and revoke every client that holds tokens for your users' data.
