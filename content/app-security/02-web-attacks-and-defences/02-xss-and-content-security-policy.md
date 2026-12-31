---
title: XSS and Content Security Policy
summary: "How text from a user becomes a script in your page or WebView, which encoding fits which place, where React stops helping, and how a nonce policy and Trusted Types catch what slips through."
level: core
tags: [xss, csp, trusted-types, react, webview]
checked: 2026-12-27
---

## Overview

One page of a library catalogue shows nothing but a stray `really does"};`. All other books work. The API answer is valid JSON, and the server renders it into the page like this:

```javascript
`<script>window.BOOK = ${JSON.stringify(book)};</script>`
```

```text
Uncaught SyntaxError: Invalid or unexpected token
```

The book is called "What `</script>` really does". `JSON.stringify` did its job: the string is correct JavaScript. But the browser's **HTML** parser reads the page first. It knows nothing about JavaScript strings, and it ends the script at the first `</script>` it sees. The rest of the title becomes part of the page.

A broken page is the harmless version. If a title can end your script, a title can also start a new one.

That is **cross-site scripting (XSS)**: somebody's text runs as code in your page, in another user's browser. The name is old and misleading. The point is that the script runs with **your** origin. It can do what the signed-in user can do.

The defence has layers: put text into the page in the right way, clean HTML that must stay HTML, and add a **Content Security Policy** that stops scripts you didn't ship.

Interviewers ask for the three types, then go to the part that shows experience: "You use React, so are you safe?" and "How would you roll out a CSP on an old site?"

## How it works under the hood

### What a foreign script can do

It runs inside the page, next to your own code. So it can read what the page shows, read `localStorage`, change the form that the user is filling in, and call your API.

An `HttpOnly` cookie can't be read by a script. That's worth having, but it's a small comfort. The script doesn't need the cookie: it sends requests from the page, and the browser attaches the cookie for it. CSRF tokens don't help either, because the script can read them.

So "we keep the token in an HttpOnly cookie, XSS can't hurt us" is wrong. It limits the harm to the time the page is open. That's a real gain, and not more.

### Three ways in

| Type | Where the text comes from | Typical place |
| --- | --- | --- |
| Stored | Your database | Names, comments, titles, file names |
| Reflected | The current request | Search page, error page |
| DOM | The browser only | `location.hash`, `postMessage`, `localStorage` |

**Stored** is the worst for most products: one entry reaches everybody who opens the page, and often the person with the most rights. A support agent reads the message in an admin tool that nobody has reviewed.

**DOM-based** XSS never touches your server. The part of a URL after `#` isn't sent at all. So server logs, a firewall and server-side encoding can't see it.

### The place decides the encoding

To **encode** means to write a character so that the parser reads it as text: `<` becomes `&lt;`. Each place in a page has its own parser, so each has its own rule.

| Place | What is dangerous | What to do |
| --- | --- | --- |
| Between tags | `<` `&` | HTML encoding (templates do it) |
| In an attribute | Also quotes | Always quote it, encode quotes |
| In a URL (`href`) | `javascript:` | Allow only `https`, `http`, `mailto` |
| In a script | `</script>` | JSON with `<` written as `\u003c` |
| In CSS or in `onclick` | Almost everything | Don't put data there |

Here is the attribute rule with a harmless value. A helper encodes `&`, `<` and `>`, and forgets quotes. The nickname is `x" data-test="added`:

```text
<img alt="${encode(nick)}">

quotes not encoded:  alt=x   data-test=added
quotes encoded:      alt=x" data-test="added
```

In the first line the user added an attribute to your tag. An attribute can also be an event handler.

This is why you encode **on output**, not on input. When a name is saved, you don't know yet whether it will go into HTML, a CSV file, an email or a Swift label. If you encode early, the app one day shows `O&#39;Brien`.

### HTML that must stay HTML

Sometimes users may write bold text and links. Encoding would show them the tags. Then you need a **sanitiser**: it parses the HTML, keeps the elements on a list and drops the rest.

Three rules:

- Use a maintained library. DOMPurify is the usual one in JavaScript. A regular expression can't parse HTML.
- Clean it as the **last** step before it enters the page. If you change the string afterwards, the result is unchecked again.
- Allow what you need. A comment needs `p`, `b`, `i`, `a` and lists, not `style`, `form` or `img`.

Browsers are getting this built in, as `element.setHTML()`. Chrome 146 and Firefox 148 have it, Safari doesn't yet (December 2026). Until every browser you support has it, keep the library.

### What a policy adds

A **Content Security Policy (CSP)** is a response header. It tells the browser which scripts may run in this page:

```http
Content-Security-Policy: script-src 'nonce-ujhz+fU8PRvpb8YlFBwTXQ=='
  'strict-dynamic'; object-src 'none'; base-uri 'none'
```

(It's one line on the wire.) A **nonce** is a random value, new for each response. The server writes it into the header and into its own script tags. A script that came in through a title doesn't know the nonce, so the browser refuses it. Inline handlers such as `onclick="..."` and `javascript:` links are refused as well.

- `'strict-dynamic'`: a script with the nonce may load more scripts. Host lists are then ignored.
- `object-src 'none'` closes old plug-in content.
- `base-uri 'none'` stops an injected `<base>` tag from sending your relative script paths to another server.

The older style is a list of hosts: `script-src 'self' cdn.example.com`. It's weak, because one CDN carries thousands of files, and some of them can be used to run other code. A nonce asks "did we write this tag?" instead of "which server is it from?".

```mermaid
flowchart TD
  A["Text from a user"] --> B{"Should it be HTML?"}
  B -->|no| C["Encode for its place"]
  B -->|yes| D["Sanitise, last step"]
  C --> E["Page"]
  D --> E
  E --> F{"A script got in anyway?"}
  F -->|no nonce| G["Browser refuses it"]
```

### Trusted Types: close the sinks

A **sink** is a function that turns a string into code or HTML: `innerHTML`, `document.write`, `eval`. DOM-based XSS always ends in one.

With the CSP directive `require-trusted-types-for 'script'`, the browser refuses plain strings in those places. Only a value that went through a policy of yours is accepted. So the question "is there DOM XSS in 200,000 lines?" shrinks to "are these two policies right?".

All main browser engines have had it since February 2026. Before you switch it on, check your libraries: any of them that writes strings into `innerHTML` will break.

## Code examples

### Data inside a script tag

The repair of the opening example is one replacement:

```javascript
const inScript = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
```

`\u003c` is `<` for JavaScript and six harmless characters for HTML. The test uses a real HTML parser (jsdom) and a value that is hostile to every place at once:

```javascript
const NASTY = `</script><b data-test="1">O'Brien & "friends"</b>`;
const page = (book) =>
  `<body><h1>x</h1><script>window.BOOK = ${inScript(book)};</script></body>`;

test('a strange title stays text', () => {
  const { window } = new JSDOM(page({ title: NASTY }), {
    runScripts: 'dangerously',
  });
  assert.equal(window.BOOK.title, NASTY);
  assert.equal(window.document.querySelector('[data-test]'), null);
});
```

The two checks belong together. The first says the title arrived **unchanged**. The second says that it created **no element**. A test with only the second would also pass when the page shows nothing.

`runScripts: 'dangerously'` is right here, since the page is our own. Never use it with a page that you didn't write.

### React: what it does and what it doesn't

React encodes text in `{name}` and in attributes. These are the holes that remain, with the output of React 19:

```tsx
<p>{'<b>test</b>'}</p>
// <p>&lt;b&gt;test&lt;/b&gt;</p>            safe

<p dangerouslySetInnerHTML={{ __html: '<b>test</b>' }} />
// <p><b>test</b></p>                        your job to clean it

const props = JSON.parse(block);          // "rich block" from the API
<p {...props} />
// <p><b>test</b></p>                        same hole, but no visible name
```

The third one is what reviewers miss. Whoever controls `block` can send `dangerouslySetInnerHTML` as a key. Pick the fields that you need by name.

Three more places: a `ref` with `.innerHTML`, a chart or editor library that takes HTML strings, and links. React 19 replaces a `javascript:` link with an error. React 18 only warns in development. Check links yourself, so that it doesn't depend on the version:

```tsx
const WEB = new Set(['https:', 'http:', 'mailto:']);

export function safeHref(value: string): string | undefined {
  try {
    const url = new URL(value);
    return WEB.has(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function UserLink({ to, children }: { to: string; children: ReactNode }) {
  const href = safeHref(to);
  return href ? <a href={href} rel="noopener nofollow">{children}</a> : <>{children}</>;
}
```

```text
https://choir.example.com   a link
javascript:note()           plain text
 JavaScript:note()          plain text
java\nscript:note()         plain text
```

`new URL` reads the text as the browser will read it: it ignores the space, the capital letters and the line break. A check with `startsWith('javascript:')` misses all three.

### Cleaning user HTML

```javascript
const OPTIONS = {
  ALLOWED_TAGS: ['p', 'b', 'i', 'a', 'ul', 'li'],
  ALLOWED_ATTR: ['href'],
};
element.innerHTML = DOMPurify.sanitize(comment, OPTIONS);
```

```text
in:       <p onclick="note()">Hi <b>Ana</b> <a href="javascript:note()">map</a></p>
          <style>p{color:red}</style><script>note()</script>
default:  <p>Hi <b>Ana</b> <a>map</a></p><style>p{color:red}</style>
options:  <p>Hi <b>Ana</b> <a>map</a></p>
```

Look at the second line. The default is safe against scripts, but it keeps `style`. A comment could then hide your buttons or draw a false login form. That's why you write your own list.

### A nonce policy in Express

```javascript
app.use((req, res, next) => {
  res.locals.nonce = crypto.randomBytes(16).toString('base64');
  next();
});
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: [(req, res) => `'nonce-${res.locals.nonce}'`, "'strict-dynamic'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      requireTrustedTypesFor: ["'script'"],
    },
  },
}));
app.get('/', (req, res) => {
  res.set('Cache-Control', 'private, no-store')
     .send(`<script nonce="${res.locals.nonce}" src="/app.js"></script>`);
});
```

Two requests give two different nonces, which is the first thing to test. The `Cache-Control` line matters just as much. If a CDN stores the page, everybody gets the same nonce for hours, and it's no secret any more.

A site of static files can't make a nonce per response. Use a **hash** of each inline script in the policy (`'sha256-...'`), or have no inline scripts at all.

### Rolling it out on an old site

Send the policy first as `Content-Security-Policy-Report-Only`. The browser blocks nothing and reports what it **would** block. The header `Reporting-Endpoints` gives an address a name, and the directive `report-to` in the policy uses that name. All main browsers support it since March 2026, so add the old `report-uri` next to it for earlier versions. The main fields of a report:

```json
{
  "type": "csp-violation",
  "body": {
    "documentURL": "https://shop.example.com/basket",
    "effectiveDirective": "script-src-elem",
    "blockedURL": "inline",
    "disposition": "report"
  }
}
```

Expect noise: browser extensions insert scripts too, and you will see reports for code that you never wrote. Group by directive and page, and look for groups that every user has.

1. Report only, for two weeks, with the strict policy.
2. Give your own tags the nonce. Move `onclick` attributes into scripts.
3. Enforce on one page with little traffic, then on login and payment, then everywhere.
4. Keep reporting on. A sudden new group is either a bug of yours or an attack.

### The same bug in a WebView

A native app builds JavaScript as well, usually without noticing it:

```text
weak    webView.evaluateJavaScript("show('\(name)')")
```

For the name O'Brien the call fails with a syntax error. For another name it would be code, inside a page that may talk to your native bridge.

- iOS: `callAsyncJavaScript("show(name)", arguments: ["name": name], ...)`. The value travels as an argument.
- Android: `"show(" + JSONObject.quote(name) + ")"`. The value becomes a proper JavaScript string.

In a WebView with a bridge, XSS isn't limited to the page. The script can call whatever the bridge offers: files, contacts, a token. So load only your own pages there, and keep the bridge small.

> [!SENIOR]
> Rank your pages before you start. The login page, the payment page and the internal admin tool come first: they have the most valuable users and often the oldest code. "We added CSP to the marketing site" is the easy half of the work and the less useful one.

## Pitfalls and interview traps

> [!TRAP]
> **"We use React, so XSS is solved."** React encodes text. It doesn't check `dangerouslySetInnerHTML`, spread props from an API, HTML strings in libraries, or JSON that the server prints into a script tag.

> [!TRAP]
> **"HttpOnly cookies protect us from XSS."** They stop the theft of the cookie. The script can still act as the user while the page is open.

> [!TRAP]
> **A policy with `'unsafe-inline'` in `script-src`.** It allows exactly what an attacker adds. Many sites have such a header, and a checklist calls it done. (If the same directive has a nonce, modern browsers ignore `'unsafe-inline'`. Then it's only there for very old ones.)

> [!TRAP]
> **"`default-src` covers the rest."** It doesn't cover `base-uri`, `form-action` or `frame-ancestors`. Set those three yourself.

> [!TRAP]
> **Cleaning on input only.** Old rows, imports and a second app that writes to the same table never went through your filter. The page that shows the text must protect itself.

> [!TRAP]
> **Treating CSP as the fix.** It stops scripts, and not injected text, false forms or links. When a policy blocks an attack, you still have a hole to close.

## Interview questions

### Q1. What is XSS, and what are its types?

XSS means that text from one user runs as code in another user's browser, on our site. The script has our origin, so it can read the page, call our API and act as the signed-in user.

There are three ways in. **Stored**: the text is in our database, for example a profile name, and it reaches everybody who opens the page. **Reflected**: it comes from the request, for example a search word that the page repeats, so the victim must open a prepared link. **DOM-based**: our own JavaScript takes a value in the browser, such as the part after `#`, and writes it into `innerHTML`. The server never sees that one.

The defence is the same for all three: treat text as text in the place where it enters the page, sanitise when it must be HTML, and add a CSP as a second layer.

### Q2. Why do we encode on output and not when the data comes in?

Because only the output knows the place. The same name goes into HTML text, an attribute, a script, a CSV file, an email and a native label. Each has its own special characters.

If I encode for HTML when I save, the mobile app shows `O&#39;Brien`, and the same value is still dangerous inside a script tag. And data that came in another way, through an import or an older version, was never encoded.

So I store what the user typed, and validate it for meaning: length, allowed type. The template encodes when it prints.

The one thing that I check early is the kind of value. A field that's called "website" must be an `https` URL. That's validation, and it keeps `javascript:` links out of the database, but the page still checks again.

### Q3. Is a React app safe from XSS?

It's much safer than string templates, because text and attributes are encoded by default. But I'd look at five places.

`dangerouslySetInnerHTML`, which should only get sanitised HTML. Props that are spread from an API answer, because that key can be hidden in them. Links from users: React 19 blocks `javascript:` URLs, React 18 only warns. Libraries that take HTML strings, such as editors, tooltips and charts. And server rendering: the state that's printed into a script tag needs `<` written as `\u003c`.

A lint rule can forbid `dangerouslySetInnerHTML` outside one wrapper component that sanitises. So there's a single place to review.

Then a CSP with a nonce covers the case that I missed.

### Q4. What is a CSP nonce, and what must be true for it to protect you?

It's a random value that the server makes for each response. It stands in the `script-src` directive of the header and in our own script tags. The browser runs a script only if the values match. An injected tag doesn't have it.

Three things must be true. It's random and long, 128 bits is usual. It's **new** for each response, so the page can't sit in a shared cache. And it's added only to tags that we wrote. If a proxy or a template helper adds the nonce to every script tag in the finished HTML, it also signs the attacker's.

I combine it with `'strict-dynamic'`, so that our loader can load its parts, and with `base-uri 'none'` and `object-src 'none'`.

For pure static sites I use hashes instead.

### Q5. What is wrong with this policy?

```http
Content-Security-Policy: default-src 'self';
  script-src 'self' 'unsafe-inline' https://cdn.example.net; img-src *
```

`'unsafe-inline'` allows any inline script, and that's the most common form of XSS. So against XSS this policy does very little.

The CDN host is the second problem. If it's a public CDN, it carries many libraries, and some old ones can execute text from the page. An attacker only has to point a script tag there.

Third, `base-uri`, `form-action` and `frame-ancestors` are missing, and `default-src` doesn't cover them. An injected form could send data to another site, and other sites can put this page into a frame.

`img-src *` is less serious, but it leaves an easy way to send data out in an image address.

I'd move to a nonce with `'strict-dynamic'`, add the three missing directives, and test it in report-only mode first.

### Q6. Your session cookie is HttpOnly. Does XSS still matter?

Very much. `HttpOnly` means that JavaScript can't read the cookie, so the attacker can't carry the session away and use it next week. That's a real reduction.

But a script in the page doesn't need the value. It calls `fetch('/api/transfer')`, and the browser adds the cookie. It reads the CSRF token from the page. It shows the user a false password field. All of that happens on our real domain.

So I explain it as time: without `HttpOnly`, the attacker has the account until the session ends. With it, they have it only while the page is open.

For actions that matter, such as a new payout account, I ask for a fresh passkey check. A script can't press the user's finger on the sensor. The dialog should say what is being confirmed, since the script could still ask at a clever moment.

### Q7. When is sanitising needed, and what do people get wrong?

When the user's HTML must stay HTML: comments with bold text, emails in a webmail, content from an editor. If plain text is enough, I encode and don't sanitise at all.

Common mistakes: a home-made regular expression. Browsers repair broken HTML in surprising ways, so the regex and the browser see different documents. Changing the string **after** cleaning, for example to add link icons. Keeping the library's default list, which is made to block scripts and may still allow styles that cover the page. And not updating it, although new bypasses are found and fixed each year.

I prefer a format without HTML, such as Markdown with raw HTML switched off. The renderer then creates only the elements that I chose. Links in it still need the protocol check.

### Q8. A colleague wants to add a tag manager so that marketing can add scripts without a release. What do you say?

I'd say what it means: everybody with access to that tool can run code on our pages, for all users, without review. A stolen marketing account is then as strong as a stolen deploy key.

So I look for a middle way. The tag manager isn't loaded on login, payment and account pages. There it has no business need that's worth the risk, and card rules ask us to list and justify every script on the payment page. On content pages it may run, with two people needed to publish, strong login, and alerts for changes.

Technically, `'strict-dynamic'` would let the manager load anything. So for sensitive pages I give it no nonce at all.

If the only need is page counts, a small event endpoint of our own is cheaper than this discussion.

### Q9. How would you introduce CSP to a ten-year-old web shop?

I start with the target policy in report-only mode and collect for about two weeks. Then I group the reports by page and directive, and ignore extension noise. That gives me a real list of inline scripts, handlers and foreign hosts.

I fix in the order of value: payment and login first. Template helpers add the nonce, so developers don't write it by hand. `onclick` attributes move into scripts. Unknown third-party tags get an owner or are removed.

Then I enforce page by page, with a switch that turns it back to report-only in a minute. A wrong policy on the payment page costs real sales, so support and the shop owner know the date.

A new page must have the strict policy from the first day. Otherwise the list grows while I shorten it. After three months I'd want all sensitive pages enforced and the rest dated.

### Q10. Ten minutes after a release, CSP reports jump from 50 to 40,000 an hour. What do you do?

First: do users have a problem? I check the error rate and the orders, and I look at the largest group of reports: which page, which directive, which script.

If the blocked address is ours, it's a release bug, for example a new bundle host or a template that lost its nonce. Then I roll back or switch that page to report-only, and repair it in calm. A classic cause is a CDN that keeps the HTML while the edge makes a new header each time, so the two nonces differ.

If the blocked script is unknown and appears for users in many browsers, I treat it as a possible attack. I look for where it comes from: a stored field, a third-party tag that changed, a dependency in the new build. The policy may be holding it back, but the hole is open, and very old browsers don't enforce it.

If it's a single browser version or one extension, I filter it.

### Q11. Can there be XSS in a native mobile app?

In the native views, no. A `UILabel` or a Compose `Text` doesn't parse HTML scripts. But as soon as there's a WebView, yes.

I look at two things. First, how native code calls the page: `evaluateJavaScript("show('\(name)')")` is injection, and the name O'Brien already breaks it. I pass the value as an argument on iOS, or as a quoted JSON string on Android.

Second, the bridge. JavaScript in the page can call the native functions that we expose. So a small XSS in a help page can become access to a token or a file. I load only our own origin, open other links in the system browser, and check the origin in the bridge handler. The bridge offers a few narrow functions, never "read file" or "get token".

The server sends a CSP for these pages too. WebViews enforce it like browsers do.

## Problem solving

### Problem 1: The search page

Find the problems in this handler and repair it.

```javascript
app.get('/search', async (req, res) => {
  const q = req.query.q ?? '';
  const hits = await catalogue.find(q);
  res.send(`
    <input name=q value=${encode(q)}>
    <p>Results for ${q}</p>
    <script>track(${JSON.stringify({ q, count: hits.length })})</script>
  `);
});
```

`encode` handles `&`, `<`, `>` and both quotes.

#### Solution

Three places, three different mistakes:

1. **The attribute has no quotes.** `encode` can't help there: a search for `cat data-test=added` creates a new attribute, since a space ends the value.
2. **The paragraph isn't encoded at all.**
3. **The script tag** breaks on `</script>`, although the JSON is correct.

```javascript
res.send(`
  <input name="q" value="${encode(q)}">
  <p>Results for ${encode(q)}</p>
  <script nonce="${res.locals.nonce}">
    track(${inScript({ q, count: hits.length })})
  </script>
`);
```

There's a fourth, quieter one: `?q=a&q=b` makes `req.query.q` an array. Check that it's a string and limit its length.

The better repair is a template engine that encodes by default, and one helper for data in scripts. Then nobody has to remember three rules on each line. The test loads the page in jsdom with the `NASTY` value and checks that no element with `data-test` exists.

### Problem 2: Profile pages with colour

A school platform wants to let pupils style their profile: their own HTML and CSS, "like in the old days". The product owner loves it. Design something that you could defend.

#### Solution

Free HTML and CSS on the main site is a no: the profile page has the origin of the platform, and a teacher who opens it is signed in. Even without scripts, CSS can cover the page with something false.

Ask what they really want: colours, a picture, a layout. That can be **data**: a theme from a list, two colours checked as `#rrggbb`, blocks for text and pictures. The page renders it with our own components. This covers most of the wish with no HTML at all.

If free HTML is really needed, change the **origin**, not only the filter. Serve the user content from a separate registered domain, in an `iframe` with `sandbox` and without `allow-same-origin`. There's no session cookie on that domain, so a script there has nobody to act as. Sanitise as well, and send a CSP without scripts.

Say the cost: a second domain, reports from users about bad content, and moderation. For pupils, moderation alone may decide for the first option.

## Recap

- XSS is somebody's text running as code with your origin. It acts as the signed-in user.
- The place decides the encoding: text, attribute, URL and script have different rules.
- Encode on output, sanitise as the last step, and keep the list of allowed tags short.
- JSON in a script tag needs `<` written as `\u003c`.
- React leaves raw HTML, spread props, links, libraries and server state to you.
- A nonce is new for each response, so such pages don't belong in a shared cache.
- Roll out CSP in report-only mode first, sensitive pages before the rest.
- Trusted Types reduce DOM XSS to the review of a few policies.
- `HttpOnly` limits theft, not use.
- In a WebView, pass values as arguments and keep the bridge small.
