---
title: Cookies, CSRF and the Same-Origin Policy
summary: "What one website may do to another in the same browser: origin and site, what CORS really allows, how forged requests work, and the cookie flags and server checks that stop them."
level: core
tags: [csrf, cors, cookies, same-origin-policy, samesite]
checked: 2026-12-27
---

## Overview

A developer opens a test page on `offers.example`. Its script sends an order to your API. The console turns red:

```text
Access to fetch at 'https://api.example.com/orders' from origin
'https://offers.example' has been blocked by CORS policy: No
'Access-Control-Allow-Origin' header is present on the requested resource.
```

The ticket gets the comment "good, we're protected" and is closed. Then somebody looks at the orders table. There is a new row: one coffee.

The browser sent the request. The server did the work. What CORS blocked was the **answer**: the script on the other page wasn't allowed to read it.

That is the heart of this topic. A browser keeps many websites open side by side and holds the cookies of all of them. The rules decide which site may **send** what, **read** what and **show** what. Sending is mostly allowed. Reading is mostly not.

**Cross-site request forgery (CSRF)** uses that gap: another site makes your browser send a request, your cookie goes along, and the server thinks it was you.

Interviewers ask this to every backend and web engineer, and nearly everybody mixes up three things: origin and site, CORS and CSRF, `HttpOnly` and `SameSite`.

## How it works under the hood

### Origin and site are two different lines

An **origin** is scheme, host and port together. A **site** is the scheme plus the registrable domain, the part that you can buy. Compared with `https://app.example.com`:

| Address | Same origin? | Same site? |
| --- | --- | --- |
| `https://app.example.com/menu` | yes | yes |
| `https://api.example.com` | no | yes |
| `https://app.example.com:8443` | no | yes |
| `http://app.example.com` | no | no |
| `https://example.com.evil.example` | no | no |

Where does the registrable part end? Browsers use a public list. It knows that `shop.co.uk` is one owner. It also knows that `ana.github.io` and `ben.github.io` belong to two people, so they're two sites.

Remember which rule uses which line. JavaScript's access and CORS use the **origin**. `SameSite` cookies use the **site**, which is wider. A forgotten blog on `blog.example.com` is another origin, but the same site as your app.

### What the same-origin policy forbids

The **same-origin policy** is the browser's basic rule: a script may only read things from its own origin. Other origins are handled like this:

- **Send**: allowed. A form can post anywhere. A script can start a simple `fetch` to anywhere.
- **Embed**: allowed. Images, scripts, styles and frames may come from other places.
- **Read**: forbidden. The script can't see the answer, or look into the frame.

It protects the user, not your server. A curl command, a mobile app and another server have no such policy.

### CORS opens the door, it doesn't lock it

**CORS** (cross-origin resource sharing) is how a server says "this other origin may read my answers". Without any CORS header, the strict rule stays. So every CORS header you add makes things **more** open.

For some requests the browser asks first. That question is the **preflight**, an `OPTIONS` request:

| Request | Asked first? |
| --- | --- |
| `GET`, or `POST` with a form or `text/plain` body | No, it's just sent |
| `POST` with `Content-Type: application/json` | Yes |
| `PUT`, `PATCH`, `DELETE` | Yes |
| Any request with your own header | Yes |

The first row exists because plain forms could always do this, long before CORS. Here is what happened in the opening:

```mermaid
sequenceDiagram
  participant P as Other site
  participant B as Browser
  participant S as Your API
  P->>B: fetch POST, text/plain
  B->>S: POST /orders
  Note over S: Order is saved
  S-->>B: 200, no CORS header
  B--xP: Answer is hidden
```

The server accepted JSON in a `text/plain` body, so there was no preflight. The order needed no login either. With a login cookie, the next part decides.

### Cookies go along by themselves

A cookie is attached by the **browser**, whoever started the request. That is comfortable and it's the root of CSRF. A token in an `Authorization` header is different: only your own script can add it.

`SameSite` tells the browser when to leave the cookie out:

| Value | Cookie is sent from another site |
| --- | --- |
| `Strict` | Never |
| `Lax` | Only when the user goes to your page by a link (top-level `GET`) |
| `None` | Always (needs `Secure`) |
| Not set | Depends on the browser |

The last row surprises people. Chromium browsers treat a missing value as `Lax`, with an exception: a cookie younger than two minutes also goes with a cross-site `POST` that opens a page (a form, not a `fetch`). Safari and Firefox have no such default. So always write the value yourself.

`Strict` has a price. A user who clicks a link in an email arrives signed out, because even that first `GET` comes from elsewhere. Common choice: `Lax` for the session, `Strict` for a second cookie that is needed for sensitive changes.

### The other flags

```http
Set-Cookie: __Host-session=k3v9; Max-Age=28800; Path=/; HttpOnly;
  Secure; SameSite=Lax
```

(One line on the wire.)

- **`HttpOnly`**: scripts can't read it. That is about XSS, not CSRF.
- **`Secure`**: only over HTTPS.
- **No `Domain`**: only this exact host gets it. `Domain=example.com` would send it to every subdomain, also to the blog that an agency runs.
- **`__Host-`** in the name: the browser accepts the cookie only with `Secure`, `Path=/` and no `Domain`. So a weak subdomain can't plant a cookie of the same name in your app.

`Path` is not a security border: a page under another path of the same host can still get at it. Ports aren't one either: a cookie from `localhost:3000` also goes to `localhost:8000`.

### How a forged request is stopped

Three things help, in this order.

**1. A `GET` never changes anything.** `Lax` lets top-level `GET` requests through with the cookie, and link previews and crawlers open links as well. `GET /unsubscribe?all=1` is a bug even without an attacker.

**2. Ask the browser who started it.** Browsers add `Sec-Fetch-Site` to each request over HTTPS. A page can't change that header. Its values are `same-origin`, `same-site`, `cross-site`, and `none` for an address typed by the user. For a change, you accept `same-origin`. Very old browsers don't send it, and then you compare the `Origin` header. OWASP now documents this check as a full defence, not only as an extra.

**3. Or use a token.** Your page contains a random value that another site can't read, and each form sends it back. With a server session you keep it there. Without one, sign it together with the session id. It's still the normal way in Django, Rails or Laravel, and if your framework does it for you, leave it on.

`SameSite` stands beside these as a second layer. It isn't enough alone, because a sister subdomain counts as the same site.

## Code examples

### CORS: the weak check and the right one

People often need two or three allowed origins and write a rule for them:

```javascript
const weak = (origin) => origin.endsWith('example.com');

const ALLOWED = new Set(['https://app.example.com', 'https://admin.example.com']);
const strict = (origin) => ALLOWED.has(origin);
```

```text
                            weak    strict
https://app.example.com     true    true
https://notexample.com      true    false
http://old.example.com      true    false
null                        false   false
```

Anybody can register `notexample.com`. And the third line lets a page over plain HTTP in, which someone on the same Wi-Fi can change.

`null` is a real value: sandboxed frames send it. It looks like "nothing", so people put it on the list. Don't.

```javascript
app.use((req, res, next) => {
  const origin = req.get('Origin');
  res.vary('Origin');
  if (ALLOWED.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Credentials', 'true');
  }
  next();
});
```

`Vary: Origin` tells caches that the answer depends on this header. Without it, a CDN can hand the header for `app` to `admin`, and one of them fails at random. (The preflight answer needs the allowed methods and headers too. A maintained CORS library with an exact list does all of this.)

> [!WARNING]
> The worst version is one that copies any `Origin` into the answer and allows credentials. It turns the same-origin policy off for your API. A browser refuses `*` together with credentials for exactly this reason, and copying the header walks around that safety.

### A CSRF check with Fetch Metadata

```javascript
const OWN = new Set(['https://app.example.com']);
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function sameOriginOnly(req, res, next) {
  if (SAFE.has(req.method)) return next();
  const site = req.get('Sec-Fetch-Site');
  const ok = site
    ? site === 'same-origin'
    : OWN.has(req.get('Origin'));
  return ok ? next() : res.status(403).json({ error: 'cross-origin request' });
}
```

The test is a table. Each row is one situation:

```text
Sec-Fetch-Site: same-origin         200
Sec-Fetch-Site: cross-site          403
Sec-Fetch-Site: same-site           403    the forgotten blog
Origin: https://app.example.com     200    old browser, our page
Origin: null                        403
(neither header)                    403
```

The last row is a decision. No header means "not a modern browser": a mobile app, a script, a partner. If such clients use a cookie on the same routes, they'd be blocked. Give them a bearer token and their own routes, or let requests without both headers pass and accept that small gap.

### Go has it built in

Since Go 1.25 the standard library does the same check. It chose the other answer for the last row:

```go
mux := http.NewServeMux()
mux.HandleFunc("POST /email", changeEmail)

guard := http.NewCrossOriginProtection()
if err := guard.AddTrustedOrigin("https://admin.example.com"); err != nil {
	log.Fatal(err)
}
handler := guard.Handler(mux)
```

```text
same-origin  https://app.example.com     204
cross-site   https://offers.example      403
same-site    https://blog.example.com    403
same-site    https://admin.example.com   204
(no headers)                             204
```

Know this difference before you say "the framework handles it". It lets clients without headers in, and it always lets `GET` through.

### A signed token, when you need one

```javascript
const sign = (sessionId, random) =>
  crypto.createHmac('sha256', key).update(`${sessionId}|${random}`).digest('hex');

export function issueToken(sessionId) {
  const random = crypto.randomBytes(16).toString('hex');
  return `${sign(sessionId, random)}.${random}`;
}

export function validToken(sessionId, token) {
  const [mac = '', random = ''] = String(token).split('.');
  const a = Buffer.from(mac), b = Buffer.from(sign(sessionId, random));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

The token for Ana's session is valid for Ana and refused for Ben. That's the test to write, because the common mistake is a token that only has to **exist**. If it isn't bound to the session, an attacker takes one from their own account and puts it into the forged form.

### Frames: who may show your page

**Clickjacking** puts your real page, invisible, over a harmless one. The user thinks they press "Play" and presses "Delete account". There's no forged request here. The click is real, so no CSRF check can see it.

```http
Content-Security-Policy: frame-ancestors 'none'
X-Frame-Options: DENY
```

`frame-ancestors` is the modern header, and it can also list allowed partners. The second is for old browsers. A `SameSite=Lax` cookie helps as well: inside a frame on another site, your page is loaded signed out.

### postMessage: talking to a frame on purpose

A checkout page holds a payment frame, and the frame reports success with `postMessage`. Any window that has a reference to yours can send such a message, so the receiver must check the sender:

```javascript
const PARTNER = 'https://pay.example.com';

function makeListener(frame, onPaid) {
  return (event) => {
    if (event.origin !== PARTNER || event.source !== frame) return;
    if (event.data?.type !== 'paid') return;
    onPaid(String(event.data.orderId));
  };
}
window.addEventListener('message', makeListener(iframe.contentWindow, showPaid));
```

With three test messages (right, wrong origin, right origin but another frame) only the first arrives. When you send, name the receiver: `postMessage(data, PARTNER)`, never `'*'` with anything private in it.

And `showPaid` only changes the screen. Whether the order is paid, the server learns from the payment provider.

> [!NOTE]
> **Coming from mobile or backend:** a native app that sends a bearer token has no CSRF problem and needs no CORS. Another app can't attach your token. The nearest relative is a deep link that changes something without asking, so let links open screens and never act. The moment your app uses a WebView with a login cookie, you're back in the browser's world, with all the rules on this page.

> [!SENIOR]
> Count your subdomains. `SameSite`, `Domain` cookies and many CORS rules trust the whole site. One old marketing page with XSS, or a DNS entry that points to a cloud service you no longer use, sits inside that trust. Put user content and experiments on a **separate registered domain**. It's a small yearly cost and removes a whole class of questions.

## Pitfalls and interview traps

> [!TRAP]
> **"CORS protects our API."** It relaxes a browser rule. It doesn't stop requests from arriving, and it means nothing to curl, apps or servers. Protection comes from login and permission checks.

> [!TRAP]
> **"We only accept JSON, so there's no CSRF."** Only if the server really refuses other content types. Express and FastAPI do by default. But a handler that calls `await request.json()` in Starlette or a Next.js route, or Go's `json.NewDecoder`, never looks at the header. Then a simple `fetch` can send the JSON as `text/plain` without a preflight.

> [!TRAP]
> **"`SameSite=Lax` is the default, so CSRF is dead."** It's the default in Chromium browsers only, new cookies have a two-minute gap there, a `GET` still carries the cookie, and all subdomains count as the same site.

> [!TRAP]
> **Mixing up `HttpOnly` and `SameSite`.** `HttpOnly` is about scripts reading the cookie (XSS). `SameSite` is about other sites sending it (CSRF). You need both, for different reasons.

> [!TRAP]
> **"A CSRF token also helps against XSS."** A script in your own page reads the token and uses it. With XSS, all CSRF defences are open.

> [!TRAP]
> **Forgetting the login form.** An attacker can sign the victim in to the **attacker's** account. The victim then saves an address or a card there. Protect the login request like every other change.

## Interview questions

### Q1. What is the difference between an origin and a site?

An origin is scheme, host and port. `https://app.example.com` and `https://api.example.com` are two origins. A site is the scheme and the registrable domain, so both belong to the site `example.com`.

It matters because the browser uses different lines for different rules. Script access, storage and CORS work by origin. `SameSite` cookies work by site.

So a page on `blog.example.com` can't read my app's answers. But a request from it carries my `Lax` or even `Strict` cookie, since it's the same site. If that blog has a hole, `SameSite` doesn't help me.

For shared hosting there's a public list of suffixes. On `github.io` each user is a separate site, although the names look related.

### Q2. What does CORS do, and what doesn't it do?

By default a script can't read an answer from another origin. CORS lets a server make exceptions: with `Access-Control-Allow-Origin` it names an origin that may read.

It doesn't protect the server. A simple `POST` from another page still arrives and runs, and only the answer is hidden from the script. Tools outside a browser ignore CORS completely.

For requests that a plain form couldn't make, such as `DELETE` or JSON bodies, the browser sends a preflight and asks for permission first. There the request really is held back if the server says no. People see this case and conclude that CORS is a firewall.

My rule for a public API: login and permission checks do the protecting. CORS lists exactly the web apps that need to read answers, and nothing else.

### Q3. Explain a CSRF attack and two ways to stop it.

The user is signed in to my shop, with a session cookie. They open another page. That page has a hidden form that posts to `shop.example.com/email` with a new address, and submits it. The browser sends the request and adds my cookie, because cookies depend on where a request goes. My server sees a valid session and changes the email. Next comes a password reset.

First defence: check who started the request. For each change the server requires `Sec-Fetch-Site: same-origin`, or a matching `Origin` in old browsers. A page can't fake those headers.

Second: a CSRF token bound to the session. The other site can't read it, so it can't send it.

`SameSite=Lax` on the cookie is a layer under both. And no `GET` may change anything.

### Q4. What is wrong with this CORS setup?

```javascript
res.set('Access-Control-Allow-Origin', req.get('Origin'));
res.set('Access-Control-Allow-Credentials', 'true');
```

It copies whatever origin asks and allows cookies. So each website may read our answers as the signed-in user, if the cookie is sent. The rule "no `*` with credentials" exists to stop this, and the code walks around it.

How bad it is depends on the cookie. With `SameSite=None`, any site can read the user's data. With `Lax`, a foreign site gets no cookie, but a weak subdomain does. I wouldn't let my safety hang on that.

It also lacks `Vary: Origin`, so a cache can give one origin's header to another.

The fix is an exact list: `if (ALLOWED.has(origin))`. No `endsWith`, no regular expression with a forgotten dot, no `null`. If the API is public and has no cookies, a plain `*` is honest and fine.

### Q5. Walk me through the flags you'd set on a session cookie.

`Secure`, so that it never travels over plain HTTP. `HttpOnly`, so that a script can't read it. `SameSite=Lax`, so that forms on other sites don't carry it. `Path=/`, and no `Domain`, so that only this host gets it.

I name it with the prefix `__Host-`. Then the browser itself enforces `Secure`, the path and the missing `Domain`, and a subdomain can't plant a cookie with this name.

The lifetime depends on the product. The browser's `Max-Age` is only for comfort. The real limit is on the server, which ends the session after some idle time and after a fixed maximum.

The value is a random id, not user data. I'd use `Strict` for an internal admin tool, where nobody arrives from an email link.

I test it by reading the header in an automated test, since flags get lost in refactoring.

### Q6. Users report that they're signed out when they come from a link in our newsletter. Why?

The session cookie is probably `SameSite=Strict`. The click starts on another site, the webmail, so the browser leaves the cookie out of that first request. The server shows the login page. If the user then reloads or clicks a link on our page, they're signed in again, which makes the report confusing.

I'd confirm it in the network view: the first request has no `Cookie` header, the second does.

The usual repair is `Lax`. It sends the cookie on top-level `GET` navigation and still leaves it out of cross-site posts. For that, no `GET` may change anything, so I check that first.

If the team chose `Strict` for good reason, I use two cookies: a `Lax` one that says who is signed in for reading, and a `Strict` one that is required for changes. That gives both, at the cost of more code.

### Q7. Our widget runs in iframes on customers' websites. In Safari, users can't stay signed in. What's going on?

The widget's cookie is a third-party cookie there: the page belongs to the customer's site, the frame to ours. Safari blocks those, and Firefox keeps them separate for each site. Chrome still allows them by default, so our tests in Chrome were green.

First, a cookie in a foreign frame needs `SameSite=None; Secure` anyway. Then I look at what the widget really needs.

If a separate login on each customer site is fine, I use the `Partitioned` flag: one cookie jar for each embedding site. Safari has it reliably only since 26.2, so I test older versions. If the user should be recognised, the Storage Access API can ask, after a click. Often the best design has no cookie. The customer's server gets a short-lived token from us and hands it to the frame, and our script keeps it in memory.

And the frame needs `frame-ancestors` with the customers' domains, because we now allow framing on purpose.

### Q8. What is clickjacking, and why don't CSRF tokens stop it?

Another site loads my page in an invisible frame and places it over something harmless. The user presses what they see, and the click lands on my button.

The request that follows is completely genuine: my page, my script, my token, the right origin. So nothing that checks the request can notice it. The user was tricked, not the server.

The fix is to forbid framing with `Content-Security-Policy: frame-ancestors 'none'`, plus `X-Frame-Options: DENY` for old browsers. If partners must embed one page, I allow it for this page and these domains only, and keep dangerous buttons off it.

For actions like deleting an account I also ask for something that isn't one click: type the name, or confirm with a passkey.

### Q9. Review this: we moved the API from `app.example.com/api` to `api.example.com`. What changes for security?

The page and the API are now two origins on one site. So the browser needs CORS to let the app read answers, and preflights add a round trip for JSON requests. I set an exact list with one origin, allow credentials for it, and add `Access-Control-Max-Age`, so that preflights are cached. The app must call `fetch` with `credentials: 'include'`, or no cookie goes along.

The cookie should be host-only on `api.example.com`. The tempting shortcut is `Domain=example.com`, but then every subdomain receives the session.

My CSRF check must change too. Requests from the app now say `Sec-Fetch-Site: same-site`, not `same-origin`. If I simply allow `same-site`, the blog and all other subdomains are in. So for `same-site` I compare the `Origin` with the list.

And I'd ask whether we need the move. Keeping `/api` on the same host through the proxy avoids CORS, keeps the strict cookie rules and saves the preflights. "It looks cleaner" isn't worth that.

### Q10. Security wants a CSRF defence in 60 internal services within a month. How do you do it?

I don't ask 60 teams to add tokens to forms. I look for one place that all requests pass, usually the gateway or a shared middleware.

There I add the check for changes: `Sec-Fetch-Site` must be `same-origin`, otherwise the `Origin` must be on that service's list. First it only counts and logs, by service and route. After a week I know the exceptions: a partner's callback, an old tool, a form on another subdomain. Those get an entry with an owner and a reason.

Then I enforce, small services first. The error text says what happened and whom to ask.

At the same time I search for `GET` routes that change something, because the check doesn't cover them. That's the slow part, and it needs the teams.

I'd report two numbers: services enforcing, and open exceptions. New services get it switched on by default.

### Q11. A user's email address was changed, and they say they didn't do it. How do you find out whether it was CSRF?

I start with the log line of that change: time, session id, IP address, user agent, `Origin`, `Referer` and `Sec-Fetch-Site`, if we keep them. In a CSRF case the session, the address and the device are the user's own, and the origin is foreign or `null`.

If the device is unknown, it's rather a stolen session or password. If everything is normal and same-origin, I think of XSS, or of somebody at the user's computer.

Then I look for more: other accounts with the same foreign origin or the same new address pattern.

I restore the address, end all sessions, and tell the user. Whatever the cause was, one weakness is clear: the change went through with no second check. An email change should ask for a fresh login and send a message to the **old** address, with a way to undo it. That limits all three causes.

## Problem solving

### Problem 1: Can they or can't they?

Your app is on `https://app.example.com`. The session cookie is `SameSite=Lax; Secure; HttpOnly`, host-only, and there are no other defences. Which of these work for a stranger, and why?

1. A form on `offers.example` posts to `/email`.
2. A link in a chat goes to `/account/close?confirm=yes`.
3. A script on `blog.example.com` (same company, has XSS) posts to `/email`.
4. A script on `offers.example` fetches `/profile` and reads it.

#### Solution

1. **No.** `Lax` leaves the cookie out of a cross-site `POST`. The server sees an anonymous request.
2. **Yes**, if that address changes something. It's a top-level `GET`, so the cookie goes along. The fix is a `POST` with a confirmation page.
3. **Yes.** The blog is the same site, so the cookie is sent. The script can't read the answer, and it doesn't need to. This is the case for a `Sec-Fetch-Site` check.
4. **No**, for two reasons. The cookie isn't sent, and without a CORS header the answer is hidden anyway.

A candidate who gets number 3 right has understood the difference between origin and site.

### Problem 2: The API that serves everyone

One API has three clients: your web app on `app.example.com` with a cookie, your mobile app with a bearer token, and partner servers with API keys. A developer proposes one CSRF middleware for all routes that rejects requests without an `Origin`. What breaks, and what's the better design?

#### Solution

Mobile apps and servers send neither `Origin` nor `Sec-Fetch-Site`, so they'd all get `403`. The web app's own `GET` requests break too: a browser sends no `Origin` with a same-origin `GET`. The first quick repair is usually "skip the check when the header is missing", and nobody writes down why that's acceptable.

Bind the check to **how the request was authenticated**, not to the route or a missing header:

```javascript
app.use(authenticate);   // sets req.auth.kind: 'cookie', 'bearer' or 'apiKey'

app.use((req, res, next) =>
  req.auth?.kind === 'cookie' ? sameOriginOnly(req, res, next) : next());
```

A request with both a cookie and a token must have a fixed order: if an `Authorization` header is present, only that counts, and a bad token gives `401`. It never falls back to the cookie.

The login route has no session yet, so it isn't covered by this line. Add the check there by hand.

Tests: each client kind with a normal change, the cookie client with `cross-site`, and a request with a bad token plus a good cookie.

## Recap

- Other sites may send requests to you. They may not read the answers.
- Origin is scheme, host and port. Site is wider and includes all your subdomains.
- CORS opens reading for named origins. Use an exact list, and never copy the `Origin` header.
- CSRF exists because browsers attach cookies by themselves. A bearer token in a header isn't affected.
- For changes, require `Sec-Fetch-Site: same-origin` with an `Origin` fallback, or a token bound to the session.
- Set `SameSite` yourself. Defaults differ between browsers.
- `__Host-`, `Secure`, `HttpOnly`, no `Domain`: the session cookie in one line.
- A `GET` never changes anything.
- `frame-ancestors` stops clickjacking, and a message listener checks origin and source.
- Keep risky content on another registered domain.
