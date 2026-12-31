---
title: DNS and Email Security
summary: "How the name system becomes a filter and an alarm, what SPF, DKIM and DMARC each prove, why a fake mail can pass two of them, and how to reach enforcement without losing your own mail."
level: core
tags: [dns, email, spf, dkim, dmarc, phishing]
checked: 2026-12-30
---

## Overview

The accounts team pays an invoice because a mail from a director told them to. Afterwards, somebody opens the mail's hidden lines and is confused:

```text
From: Lena Ortiz <lena.ortiz@example.com>
Authentication-Results: mx.example.com;
  spf=pass smtp.mailfrom=mailer.example.net;
  dkim=pass header.d=mailer.example.net;
  dmarc=fail (p=none) header.from=example.com
```

Two checks say "pass". Lena never wrote this. Both checks told the truth: the mail really came from `mailer.example.net`, with a real signature of `mailer.example.net`. Neither of them looked at the line that people read, `From`. The third check did. It failed, and the company's own policy said: do nothing.

This page is about two old systems that every company needs and every attacker uses. **DNS** turns names into addresses, so most attacks ask it a question at some point. That makes it a cheap place to block and a good place to watch. **Email** was built without any proof of the sender. **SPF**, **DKIM** and **DMARC** were added later, as three DNS records.

Interviewers ask for the difference between the three, and very often the answer stops at "SPF is a list of addresses". The better questions come next: how do you get to a strict policy without losing invoices, and which fake mails still arrive after that?

## How it works under the hood

### DNS as a filter

Before a laptop talks to a fake login page, it asks for the page's address. If your **resolver** (the server that answers names for your machines) refuses, the connection never starts. This works for every program that uses your resolver, without an agent.

This is **protective DNS**. You feed the resolver with a list of bad names. The format most servers understand is a **response policy zone** (RPZ), which looks like a normal zone file:

```text
login-check.example.net      CNAME .            ; no such name
*.login-check.example.net    CNAME .
updates.example.net          A     10.30.2.99   ; our own warning page
```

A machine that asks gets a false answer, and the resolver writes down who asked:

```text
$ dig login-check.example.net
status: NXDOMAIN

client 10.30.1.23#60953 (login-check.example.net): rpz QNAME NXDOMAIN
  rewrite login-check.example.net/A/IN via login-check.example.net.block.rpz
```

The second part matters more than the first. The attack is stopped, and you know **which** laptop wanted to go there. Something on that laptop still needs to be found.

NIST's guide on secure DNS, renewed in March 2026, recommends protective DNS wherever it's feasible. You can buy it as a service, and the UK, for example, offers it free to schools and public bodies.

### DNS as a signal

Even without a block, the query log tells stories. What a defender looks for:

| You see | It may be |
| --- | --- |
| A name that nobody in the company asked before | New tool, or a fresh attack domain |
| Hundreds of names that don't exist, from one laptop | Malware guessing its server's name |
| Very long, random names under one domain | Data hidden in names: a **DNS tunnel** |
| The same name every 60 seconds, day and night | A program that reports home |
| `TXT` questions from a normal laptop | Rare. Worth a look |

Each has harmless causes too. Antivirus products and CDNs also use long random names. So these are questions to ask, not verdicts.

The log needs the time, the client, the name, the type and the answer. The answer is important: months later, when you learn that an address was bad, you want to know which name pointed to it.

### Keep the machines on your resolver

A filter only works if it gets the questions. **DNS over HTTPS** (DoH) encrypts DNS inside a normal web connection. That's good for people in a café. In a company, a browser or a malware that brings its own DoH server walks past your filter and your log.

The usual answer has three parts. Set the browser policy so that it uses the company resolver. Block ports 53 and 853 (DNS over TLS) and known public DoH servers for everything except your resolver. And let your own resolver speak encrypted DNS too, so nobody in the office network can read the questions. NIST asks for exactly this: encrypted, but to your resolver, and applications must not go around it.

**DNSSEC** is something else. It signs the answers, so a resolver can detect a forged one. It hides nothing and blocks nothing. Your resolver should validate it. Signing your own zone is good, and it can take your domain offline if you get the key change wrong.

### A mail has two senders

This is the fact that makes everything else simple. A letter has an envelope and a sheet of paper inside, and both name a sender.

- The **envelope sender** (`MAIL FROM`) is used between servers, for example to return a mail that can't be delivered. People don't see it.
- The **header sender** (`From:`) is what the mail program shows.

Nothing forces them to be the same, and there are honest reasons for the difference: a newsletter service sends in your name, with its own envelope address for the bounces.

### SPF, DKIM and DMARC, one sentence each

| Check | Question | Looks at |
| --- | --- | --- |
| SPF | May this server send for this domain? | Envelope sender, server's address |
| DKIM | Was this mail signed by this domain, and is it unchanged? | A signature in the header |
| DMARC | Does one of the two belong to the `From` that people see? | `From`, and your policy |

**SPF** is a list of allowed servers in a TXT record. **DKIM** is a public key in DNS, and your mail server signs with the private one. In your zone they look like this:

```text
example.com.                TXT "v=spf1 ip4:192.0.2.25 ~all"
s1._domainkey.example.com.  TXT "v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0B..."
_dmarc.example.com.         TXT "v=DMARC1; p=quarantine; rua=mailto:d@example.com"
```

**DMARC** adds the missing link, called **alignment**. It passes if SPF **or** DKIM passed, and the domain that passed belongs to the same organisation as the `From` domain. `bounce.example.com` and `example.com` belong together. `mailer.example.net` and `example.com` don't.

```mermaid
flowchart TD
  M["Mail arrives, From: example.com"] --> S{"SPF or DKIM passed?"}
  S -->|no| F["DMARC fails"]
  S -->|yes| A{"For a domain of example.com?"}
  A -->|no| F
  A -->|yes| P["DMARC passes"]
  F --> D["Your policy: none, quarantine or reject"]
```

DMARC also sends you reports. With `rua=`, the large receivers mail you a daily summary: which servers sent in your name, how many mails, and what passed. For many companies, that's the first complete list of who sends mail for them.

### What changed in 2026

DMARC moved onto the IETF's standards track in May 2026, as **RFC 9989**. Before, it was only an informational document. Old advice that you should drop:

- `pct=` is gone. The plan "reject 10%, then 25%" no longer exists. There's `t=y` for a test phase: receivers are asked to act one level milder, so `reject` becomes `quarantine`, and `quarantine` becomes `none`. A receiver with older software ignores the unknown tag and applies your policy in full.
- `np=` is new: a policy for subdomains that don't exist. Nobody should send from `payroll.example.com` if you never created it, so `np=reject` is a good first step, once the reports show no forgotten service that uses such a name.
- The main domain is found by asking DNS upwards, name by name, and no longer from a public list of suffixes.

The standard also says two uncomfortable things about `p=reject`. A domain whose people write to **mailing lists** should not publish it, because lists change the mail and break the signature. And receivers must not reject a mail only because your policy says so. They should look at other evidence, and otherwise treat it like quarantine.

> [!NOTE]
> **Coming from mobile or backend:** DKIM is close to a signed webhook: the public key is in DNS, and the signature covers chosen headers and the body. If anything on the way changes the content, the check fails. A valid signature says **who** signed, not whether you should trust them.

## In practice

### Evaluate a mail as a receiver does

The logic of DMARC fits on one screen. `TXT` is a dictionary with the DNS records of a small lab, and `passed_domains` are the domains for which SPF or DKIM said "pass":

```python
def tags(record):
    pairs = (part.split("=", 1) for part in record.split(";") if "=" in part)
    return {key.strip(): value.strip() for key, value in pairs}

def dmarc_record(domain):
    record = TXT.get("_dmarc." + domain, "")
    return tags(record) if record.startswith("v=DMARC1") else None

def org_domain(domain):
    labels = domain.lower().split(".")
    walk = [".".join(labels[i:]) for i in range(len(labels))]
    found = [name for name in walk if dmarc_record(name)]
    return found[-1] if found else domain.lower()

def dmarc(from_domain, passed_domains):
    own, org = dmarc_record(from_domain), org_domain(from_domain)
    record = own or dmarc_record(org)
    if record is None:
        return "none (no record)"
    if any(org_domain(d) == org for d in passed_domains):
        return "pass"
    policy = record.get("p", "none")
    if not own:
        policy = record.get("sp", policy)
    return f"fail (policy {policy})"
```

It's simplified: no `np`, no `t`, no strict mode, no limit on the walk. A real receiver uses a tested library.

Five test mails, signed with `dkimpy` and checked with `pyspf`, gave this. The policy of `example.com` was `reject`:

| Mail with `From: ...@example.com` | SPF | DKIM | DMARC |
| --- | --- | --- | --- |
| Real, from our server | pass | pass | pass |
| Newsletter service, signs as us | pass, for its own domain | pass | pass |
| Real, forwarded by another server | softfail | pass | pass |
| Mailing list added `[team]` and a footer | pass, for the list | **fail** | **fail** |
| The fake from the opening | pass, for its own domain | pass, for its own | **fail** |

Read the third line and you see why DKIM matters more than SPF. Forwarding changes the server, so SPF breaks, and the signature survives. The fourth line shows the price: an honest mail fails.

And one more, with `From: lena.ortiz@example-invoices.test`: SPF pass, DKIM pass, **DMARC pass**. The attacker owns this name and set it up properly. DMARC protects your exact domain, and nothing that only looks like it.

### The way to enforcement

1. **Publish `p=none` with `rua`.** Nothing changes for your mail, and reports begin to arrive. They're XML, so use a service or a small script to read them. The standard says at least a month here, and as long again at `quarantine`.
2. **List the senders.** You'll find the office mail, the shop, the newsletter, the ticket system, the scanner on the third floor, and something from marketing that nobody mentioned.
3. **Fix each one.** Best is a DKIM signature with your domain. An SPF entry alone breaks when mail is forwarded.
4. **Give machines their own subdomain**, for example `mail.shop.example.com`. A problem with the newsletter then doesn't touch the mail of your people.
5. **`p=quarantine`.** Start with a domain that matters less. Watch the reports and the help desk.
6. **`p=reject`**, if you like first with `t=y`, for domains that only machines use, and for domains that send no mail at all.

What about the domain where people write? Many companies publish `reject` there and accept trouble with mailing lists. The standard advises against it, and `quarantine` is a respectable end for that domain.

Doing nothing isn't an option for large senders. Gmail, Yahoo and Outlook.com ask everybody who sends about 5,000 mails a day to have SPF, DKIM and a DMARC record of at least `p=none`, and mail without it can be refused.

A domain that never sends mail is the easy case. It gets three records in five minutes:

```text
parked.example.com.          TXT "v=spf1 -all"
_dmarc.parked.example.com.   TXT "v=DMARC1; p=reject"
parked.example.com.          MX  0 .
```

> [!WARNING]
> SPF allows at most 10 further DNS lookups. Each `include:` costs at least one, and they contain others. In a test record with 12 services, the first ones passed. For the last ones the answer was `permerror: Too many DNS lookups`. So the newest service fails, and the record looks fine. Remove services that you no longer use.

### Encryption on the way

SPF, DKIM and DMARC don't encrypt. Mail servers use TLS between each other when both offer it, and an attacker in the middle can suppress the offer. **MTA-STS** is a small file on your web server, announced in DNS, that tells other mail servers "only deliver to us with TLS and a valid certificate". It works with senders that check it. Its sister, TLS-RPT, sends reports about failures.

> [!SENIOR]
> Mail rules protect your name at other companies. They do little against mail that comes **from** a real, hacked mailbox of your supplier: every check passes, because it is the supplier's server. Against that, only a process helps: a new account number is confirmed by a call to a number you already had. Say this when somebody in the room thinks DMARC ends payment fraud.

## Pitfalls and interview traps

> [!TRAP]
> **"SPF passed, so the sender is real."** SPF checks the envelope sender, which nobody sees. Anyone can pass SPF for a domain of their own and write your director into `From`.

> [!TRAP]
> **Stopping at `p=none`.** It's a monitor. A company can have it for five years and be as easy to imitate as on the first day. Ask what the policy is and since when, and who reads the reports.

> [!TRAP]
> **"DMARC stops phishing."** It stops one kind: mail with your exact domain in `From`. Look-alike domains, hacked mailboxes and a false display name such as `"Lena Ortiz" <lena.ortiz.office@freemail.example>` pass.

> [!TRAP]
> **Blocking a domain and closing the ticket.** The DNS block hides the symptom. The program that asked for this name is still on the laptop, and it may have a second name.

> [!TRAP]
> **Mail that enters by a side door.** Some cloud mail systems accept mail for your users directly, without a login and in the name of your own domain. A separate mail filter in front never sees it. In Exchange Online this is Direct Send. The switch to reject it left preview in November 2026: on for new customers, off for existing ones. Check yours.

## Interview questions

### Q1. What do SPF, DKIM and DMARC each do?

SPF is a list in DNS of servers that may send for a domain. The receiver compares it with the address that delivers the mail. It checks the envelope sender, which users don't see.

DKIM is a signature. The sending server signs the body and chosen headers with a private key, and the receiver finds the public key in DNS. It proves which domain signed and that the content wasn't changed.

DMARC connects both to the `From` address that people see. It passes when SPF or DKIM passed for a domain of the same organisation. It also carries my policy for failures, none, quarantine or reject, and an address for reports.

The short version: SPF is about the server, DKIM is about the content, DMARC is about the name on the screen. I need all three, and DMARC only protects once the policy is stronger than none.

### Q2. A phishing mail shows spf=pass and dkim=pass, but the sender is forged. How is that possible?

Both checks passed for the attacker's own domain. They bought a domain, published a correct SPF record and signed the mail with their own key. Then they wrote our director's address into the `From` line.

SPF looks at the envelope sender, and DKIM looks at the domain in the signature. Neither compares it with `From`. So "pass" only means: this mail really comes from that other domain.

DMARC makes the comparison. Here it fails, since neither of the domains belongs to ours. If the mail arrived anyway, our policy is probably still `p=none`, or the receiving side doesn't act on it.

When I read such a header, I don't look at the word "pass" first. I look at the domain behind it, `smtp.mailfrom` and `header.d`, and compare it with `header.from`.

### Q3. How would you bring a company of 2,000 people from p=none to enforcement?

First visibility: `p=none` with a report address, for four to eight weeks, so that monthly and quarterly senders appear too. From the reports I make a list of all systems that send in our name, and find an owner for each.

Then I repair. Each service gets a DKIM signature with our domain. Marketing and automatic mail move to subdomains of their own. Things that nobody owns are switched off, after a warning.

Then I tighten. Subdomains that don't exist get `np=reject` first, once the reports show that no forgotten system uses one in its `From`. Pure machine domains go to `quarantine` and then to `reject`. The main domain follows with `quarantine`.

I tell the help desk before each step, and I keep a way back: it's one DNS record with a short TTL. The technical part is small. The work is finding the owner of a system from 2016 that sends the invoices.

### Q4. Should everybody publish p=reject?

For domains that only machines use, and for domains that never send mail, yes. There's little to lose, and it gives the clearest protection.

For a domain where people write mail, it's a real decision. Mailing lists often change the subject or add a footer. That breaks the signature, and SPF is only valid for the list's own domain. So honest mails of our people fail DMARC at other companies. The standard of 2026 says plainly that such domains should not publish `reject`.

Many companies do it anyway, because forged mail in their name costs them more than lost list mail. Both can be right. I'd choose `quarantine` for the people's domain as a normal end point, move to `reject` if we're attacked a lot and few people use lists, and write down why.

### Q5. What is wrong with this record?

```text
example.com. TXT "v=spf1 include:_spf.one.example include:_spf.two.example
             include:_spf.three.example a mx ptr +all"
```

The end is the worst part. `+all` means that every server in the world may send for this domain. The list before it has no effect. It should be `~all` or `-all`.

`~all` marks others as suspicious, `-all` as forbidden. Because some receivers reject on `-all` before they look at DKIM and DMARC, many teams use `~all` and let DMARC decide.

`ptr` is slow and unreliable, and the SPF standard says not to use it. `a` and `mx` may be leftovers: does the web server really send mail?

And each `include` counts towards the limit of 10 lookups, along with whatever it contains. Above the limit, SPF gives an error for every service that stands late in the list. I'd list which services still exist, and remove the others.

### Q6. How does DNS help you detect an attack?

Most attacks need a name at some point: a phishing page, a download, a control server. All those questions go through my resolver, so one log covers laptops, servers, printers and phones, including devices that can't have an agent.

I look for names that are new in the company, for domains registered a few days ago, for a machine that gets many "doesn't exist" answers, and for very long random names under one domain, which may be data on its way out. I also look for a steady rhythm.

It's also my time machine. When a partner tells me that a domain was used by attackers in October, I can say within a minute who asked for it and when.

The limits: malware can use an address without a name, or bring its own encrypted DNS. So I only allow my resolver to talk DNS to the outside, and I treat other attempts as a signal.

### Q7. A supplier's invoice arrives with a new bank account. SPF, DKIM and DMARC all pass. Can accounts pay it?

No, not on that basis. The checks say that the mail came from the supplier's mail system. They don't say that the supplier wrote it. A hacked mailbox passes every check, and attackers like to answer inside an existing conversation, so even the history looks right.

A change of bank account is always confirmed another way: somebody calls the supplier, on the number from the contract or our own system, not the one in the mail. A second person approves the change. The first payment to a new account waits a day.

I'd also report it to the security team, since it may be the first sign that our supplier has an intruder, and tell the supplier by phone.

This rule must hold when the director is in a hurry. So it has to come from the director, before the first case.

### Q8. How do you handle look-alike domains?

I separate three jobs: know, reduce, react.

To know, I watch new registrations and new certificates for names that resemble ours. Certificates are published in open logs, so a fake login page often shows up there on its first day. Commercial services do this too.

To reduce, I register a few obvious variants and give them records that forbid mail. Not hundreds: there are endless variations.

To react, I have a procedure: evidence, a report to the registrar and the hosting company, reports to the browser block lists, and a block in our own DNS and mail filter within minutes. The takedown itself can take days, and I tell people so.

Inside the company, a banner on external mail helps a bit. Phishing-resistant login helps much more, because a passkey doesn't work on a wrong domain, however good it looks.

### Q9. After you moved to quarantine, a department says that customers no longer receive their order confirmations. What do you do?

First I look at the policy question: can I take the pressure off? The change is one DNS record. If orders are affected, I go back to `p=none` and tell everybody. I don't rely on `t=y` here, because older receivers ignore it. A day of weaker protection is better than lost orders.

Then the cause. The aggregate reports show which server sent these mails and what failed. I ask for one mail that arrived in a spam folder and read its header. Typical: a new shop system sends with our `From`, signs with its own domain and isn't in our records.

The fix is a DKIM key for our domain in that system, or a move to its own subdomain with its own records. I test with a real mail to two large providers and check that `header.d` is ours.

Afterwards, the gap: this system started after our inventory. New services that send mail need a step in the purchase process, and the reports need a reader, every week.

> [!SENIOR]
> Mention the numbers before you tighten: "99.6% of our mail passes, the rest are these four senders, two of them forged". A manager can approve that. "We think it's fine" is how projects get rolled back for good.

### Q10. DNSSEC, DoH and protective DNS: which problem does each solve?

DNSSEC solves forged answers. The zone owner signs the records, and a validating resolver notices a fake. Everybody can still read the question and the answer.

DoH, DNS over HTTPS, solves reading and changing on the way between the device and the resolver. It's encrypted, but the resolver still sees everything, and it could lie.

Protective DNS solves "this name is real, and it's bad". The resolver knows a list of dangerous names and refuses to answer. The other two would happily deliver the correct address of a phishing page.

So they don't replace each other. For a company I'd start with protective DNS and its log, since it stops attacks tomorrow. Then encrypted DNS to our own resolver, and validation switched on. Signing our own zone comes later, with an automated key change, because a mistake there makes the whole domain disappear.

### Q11. Your resolver blocked a request to a known malware domain. Is the incident over?

No, it has just begun. The block means that one connection failed. It also means that something on that machine wanted to reach the domain.

I look up which device and user it was, and what else happened there around that minute: which program asked, what it downloaded, which other new names it asked for before and after. Malware often has several addresses, and another one may not be on my list.

The answer can be harmless. A person clicked a link in a mail, the page didn't open, and that's all. A mail scanner or a security tool may have looked the name up. The rhythm helps: one question at 10:14 looks like a click, one every five minutes looks like a program.

If I can't explain it, the machine gets isolated and examined. And I ask who else received that mail.

## Problem solving

### Problem 1: Read four headers

The company is `example.com`, policy `p=none`. Say for each mail whether it's fine, forged or a configuration mistake, and what you'd do.

```text
A  spf=pass  mailfrom=example.com             dkim=pass d=example.com
   from=example.com
B  spf=pass  mailfrom=bounce.crm.example.org  dkim=pass d=crm.example.org
   from=example.com
C  spf=fail  mailfrom=example.com             dkim=pass d=example.com
   from=example.com
D  spf=none  mailfrom=vps7.example.net        dkim=none
   from=example.com
```

#### Solution

**A** is fine. Both checks pass for our own domain.

**B** can't be decided from these lines. It fails DMARC, because both domains belong to somebody else. That's exactly what a forged mail looks like, and also what our own customer tool looks like if nobody set up DKIM for it. Ask: do we use `crm.example.org`? If yes, it's a mistake to repair before we enforce. If no, it's forged.

**C** is fine. DKIM passes for our domain, so DMARC passes. SPF failed because the mail was forwarded, or because one of our servers is missing in the record. If the address belongs to us, add it.

**D** looks forged. No proof at all, sent by a rented server. It could still be a forgotten script of ours on some machine, so I look for the address in our inventory before I enforce. After enforcement, this mail goes to quarantine without anybody looking at it.

### Problem 2: One laptop, one hour of DNS

```text
10:02  A    intranet.corp.example.com          NOERROR
10:03  A    parcel-fee-check.example.net       NOERROR
10:03  A    parcel-fee-check.example.net       NOERROR
10:09  A    cdn7.sync.example.net              NOERROR
10:14  A    cdn7.sync.example.net              NOERROR
10:19  A    cdn7.sync.example.net              NOERROR
10:24  A    cdn7.sync.example.net              NOERROR
```

Tell a possible story, and say what would prove or disprove it.

#### Solution

**A possible story.** At 10:03, the person opened a link about a parcel fee. A few minutes later, something new on the laptop asks for the same name every five minutes. So the page may have delivered a program that now reports to its owner.

**What speaks against it.** The two may have nothing to do with each other. The second name could belong to an ordinary app that was opened at 10:09. Five minutes is a common interval for harmless software too.

**What decides it.** Did other machines ask for `cdn7.sync.example.net`, and since when? If half the company does, it's probably a product. When was the domain registered? Which process on the laptop makes the request, and when was its file created? Which mail contained the first link, and who else got it?

**Meanwhile.** Block both names, since a block costs little. If the process can't be explained in a quarter of an hour, isolate the laptop. Then talk to the person kindly: what they saw on that page is the best information you'll get, and they'll only tell you if nobody shouts.

## Recap

- DNS is a filter, a log and a time machine. Block bad names, keep the answers, and make sure every device uses your resolver.
- A blocked name is the beginning of an investigation, because something on the machine asked for it.
- A mail has two senders. SPF checks the hidden one, people read the other one.
- SPF: which server. DKIM: who signed, and unchanged. DMARC: does one of them belong to the visible `From`, and what then.
- DMARC is RFC 9989 since May 2026. `pct` is gone, `t=y` and `np=` are new.
- DKIM usually survives forwarding, SPF doesn't. After a mailing list, often neither passes for your domain.
- `p=none` protects nobody. Machine domains go to `reject`, domains of people to `quarantine` or a conscious `reject`.
- Look-alike domains and hacked mailboxes pass every check. A call to a known number stops the payment.
