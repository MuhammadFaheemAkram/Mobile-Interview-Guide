---
title: TLS and Certificates
summary: "What TLS really promises an app, what happens in the handshake, who decides which certificates count, how client code quietly switches the protection off, and how to test that your client says no."
level: core
tags: [security, tls, certificates, mtls, post-quantum]
checked: 2026-12-27
---

## Overview

A payment terminal speaks its own protocol over a raw TLS socket. The Kotlin client trusts one certificate authority and nothing else. The review said "TLS with a private CA, looks strict". Then a tester points the name `pay.example.com` at the company's web shop:

```kotlin
val raw = Socket("pay.example.com", port)
val tls = trust("ca.pem").createSocket(raw, "pay.example.com", port, true)
(tls as SSLSocket).startHandshake()
```

```text
connected to CN=shop.example.com
```

No error. The certificate was genuine, not expired and signed by the right CA. It just belonged to somebody else, and a raw `SSLSocket` in Java doesn't compare the name. One line turns that on:

```kotlin
tls.sslParameters = tls.sslParameters.apply {
    endpointIdentificationAlgorithm = "HTTPS"
}
```

```text
refused: ... No subject alternative DNS name matching pay.example.com found.
```

**TLS** is the protocol that protects a connection: the S in HTTPS. A **certificate** is a signed statement that a public key belongs to a name. TLS is only as good as the client's checks, and those can disappear without any visible sign, because everything keeps working.

Interviewers ask what TLS guarantees, walk through the handshake, and then show a client with a check removed. Senior candidates also get mutual TLS and the move to post-quantum cryptography. How certificates are issued and renewed is a DevOps question. This page is about the client.

## How it works under the hood

### Three promises, and where they end

| Promise | Meaning | Depends on |
| --- | --- | --- |
| Identity | You talk to the owner of this name | The client's checks |
| Secrecy | Others on the way can't read it | Keys made for this connection |
| Integrity | Others can't change it unnoticed | A tag on every record |

All three hold between two points: your process and the place where TLS **ends**. That is often a CDN or a load balancer, not your code. Behind it a new connection starts, with its own protection or none.

TLS also doesn't hide that a connection exists. The network sees the addresses, the amount of data and the timing. It usually sees the host name too, because the client sends it openly at the start (**SNI**). Encrypted Client Hello (ECH) hides that name. Android 17 uses it by default for apps that target it, if the HTTP library and the server take part.

And TLS says nothing about the person who uses the app. Someone with a debugging proxy and their own trusted root can read their own traffic. That isn't a failure of TLS: they control one end.

### The handshake, as an app engineer needs it

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  C->>S: Hello, key share, name
  S->>C: Hello, key share
  Note over C,S: same keys now
  S->>C: Certificate, encrypted
  S->>C: Signature, Finished
  C->>S: Finished, request
```

You can watch it with OpenSSL against a server of your own. Here are the handshake messages of TLS 1.3, with their size in hexadecimal (other lines cut):

```text
$ openssl s_client -connect localhost:8443 -servername pay.example.com -msg
>>> TLS 1.3, Handshake [length 0610], ClientHello
<<< TLS 1.3, Handshake [length 04ba], ServerHello
<<< TLS 1.3, Handshake [length 0006], EncryptedExtensions
<<< TLS 1.3, Handshake [length 01c6], Certificate
<<< TLS 1.3, Handshake [length 0050], CertificateVerify
<<< TLS 1.3, Handshake [length 0034], Finished
>>> TLS 1.3, Handshake [length 0034], Finished
```

1. **Key shares.** Each side makes a fresh key pair for this connection and sends the public half. Both compute the same secret from it. Everything after `ServerHello` is encrypted.
2. **Certificate.** The server says who it claims to be. A certificate is public, so this alone proves nothing.
3. **CertificateVerify.** The server signs the handshake so far with the private key that belongs to the certificate. This is the proof. A copied certificate fails here.
4. **Finished.** Both sides confirm that they saw the same messages, so nobody changed the offer on the way.

The fresh keys are thrown away afterwards. Somebody who records the traffic today and steals the server's private key next year still can't read it. This is **forward secrecy**. A normal TLS 1.3 handshake always has it, TLS 1.2 only with cipher suites whose name starts with ECDHE or DHE.

### Who decides which certificates count

The client follows the signatures from the server's certificate to a root in its **trust store**. There isn't one trust store. Each platform brings its own:

| Client | Trusts | Surprise |
| --- | --- | --- |
| iPhone app | Apple's list, plus roots the user switches on | A user can add one |
| Android app | The system's list | Not the user's roots, for target 24 and later |
| Java | Its own `cacerts` file | A root on the machine may not be enough |
| Python | OpenSSL's folder, or the `certifi` package | Depends on the library |
| Slim container | Sometimes nothing | Every call fails |

So "it works with curl on the server and fails in our service" is usually two different lists.

Any of the roots can vouch for **any** name. That's the weak side of the system: one careless CA could issue a certificate for your bank. Two things limit it: public logs, and rules in your own client.

### Certificate Transparency: mistakes become visible

Since a CA can make a mistake or be attacked, clients want proof that a certificate was written into a public log. The log answers with a signed receipt, the **SCT**, which is normally built into the certificate. Chrome, Apple's systems and Firefox demand it for public CAs. Android 17 does so by default for apps that target it.

It doesn't stop a wrong certificate. It makes sure that you **can** find it, if you look. Subscribe to a monitor for your domains. An unexpected certificate is then an alert within hours.

The other side: every public certificate is public. A host called `new-loan-product.example.com` tells the world about your plans. Use a wildcard or a private CA for names that should stay quiet.

### Mutual TLS: the client shows a certificate too

In normal TLS only the server proves itself, and the user logs in later at the application level. In **mTLS** the server asks the client for a certificate as well. It fits machines: services that call each other, bank interfaces, terminals.

There's a detail in TLS 1.3 that costs people hours. The client is finished **before** the server has looked at the client's certificate. Here is a client that sends none to a server that demands one:

```text
handshake done: TLSv1.3
first read: TLSV13_ALERT_CERTIFICATE_REQUIRED
```

The connection "works", and the error comes with the first read. A health check that only connects stays green. Test mTLS with a real request.

mTLS tells you which machine is calling, not which user and not what it may do. If a proxy checks the certificate and passes the name on in a header, your service must accept that header only from the proxy. The proxy must delete it from requests that come from outside.

### Post-quantum: the first message grew

A large quantum computer could compute the shared secret from the key shares that X25519 sends. None exists that can do it. But traffic recorded today could be opened then: **harvest now, decrypt later**. For data that must stay secret for ten years, that matters now.

So clients send a **hybrid** share, `X25519MLKEM768`: the old method and a new one, ML-KEM, together. An attacker must break both. The new part is large, as a run with and without it shows:

| Offered | ClientHello | ServerHello |
| --- | --- | --- |
| X25519 only | 318 bytes | 122 bytes |
| X25519MLKEM768 as well | 1,552 bytes | 1,210 bytes |

For most apps nothing has to be written. iOS 26 and later offer it by default in `URLSession`, Go does too, and OpenSSL since 3.5. The server or CDN must support it and TLS 1.3. If not, both sides fall back to X25519.

Certificates come second, since a signature can't be forged backwards in time. They are also harder: an ML-DSA-65 signature has 3,309 bytes, against about 70 for ECDSA P-256, and a handshake carries several. The web is moving to a more compact kind, Merkle Tree Certificates. In December 2026, Let's Encrypt said that it aims to offer them to everybody in early February 2027.

## In practice

### Ask the server what it negotiated

```bash
openssl s_client -connect pay.example.com:443 \
  -servername pay.example.com -verify_hostname pay.example.com \
  -brief </dev/null
```

```text
Protocol version: TLSv1.3
Ciphersuite: TLS_AES_256_GCM_SHA384
Peer certificate: CN=pay.example.com
...
Verification: OK
Verified peername: pay.example.com
Negotiated TLS1.3 group: X25519MLKEM768
```

Don't leave out `-verify_hostname`. Without it, OpenSSL checks the chain and not the name. Against the web shop from the beginning, the command without that option says `Verify return code: 0 (ok)`. With it, `62 (hostname mismatch)`. The connection opens in both cases, so read that line.

### The lines that switch it off

Search your code, tests included, for these:

| Where | Line |
| --- | --- |
| Python | `verify=False`, `check_hostname = False` |
| Node | `rejectUnauthorized: false`, `NODE_TLS_REJECT_UNAUTHORIZED=0` |
| Go | `InsecureSkipVerify: true` |
| Java, Kotlin | Empty `checkServerTrusted`, `HostnameVerifier { _, _ -> true }` |
| Swift | `.useCredential` for any `serverTrust`, without evaluating it |
| Dart | `badCertificateCallback` that returns `true` |
| Shell | `curl -k` |

Most arrive for a good reason: a test server with a self-made certificate. The right answer is to add **that** CA to the client for that environment. In an Android app this goes in the `debug-overrides` part of the network security configuration, which release builds ignore.

Dart shows how complete the loss is. Same server, with the wrong name, on Android, first without and then with a callback that returns `true`:

```text
refused: HandshakeException: ... CERTIFICATE_VERIFY_FAILED: Hostname mismatch
connected to /CN=shop.example.com
```

### Test that your client says no

Every team tests that the connection works. Hardly anybody tests that it fails when it should. This test starts a small server with a bad certificate and uses the same function as the app:

```python
def client_context():                      # the function your app really uses
    return ssl.create_default_context(cafile="ca.pem")

def call(cert):                            # one server, one connection
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(f"{cert}.pem", f"{cert}.key")
    with socket.create_server(("127.0.0.1", 0)) as listener:
        def serve():
            raw, _ = listener.accept()
            try:
                server.wrap_socket(raw, server_side=True).close()
            except OSError:
                raw.close()
        threading.Thread(target=serve, daemon=True).start()
        raw = socket.create_connection(listener.getsockname(), timeout=5)
        with client_context().wrap_socket(raw, server_hostname="pay.example.com"):
            return "connected"
```

Four certificates from a test CA are enough: a good one, one for another name, one that has expired, one that signed itself.

```python
def test_right_certificate():
    assert call("pay") == "connected"

@pytest.mark.parametrize("cert, reason", [
    ("shop", "Hostname mismatch"),
    ("old", "certificate has expired"),
    ("self", "self-signed certificate"),
])
def test_refuses(cert, reason):
    with pytest.raises(ssl.SSLCertVerificationError, match=reason):
        call(cert)
```

All four pass. Now set `check_hostname = False` in `client_context`, and exactly one turns red: `test_refuses[shop-Hostname mismatch]`, "DID NOT RAISE". That's the bug from the beginning, found in a fraction of a second.

> [!SENIOR]
> Offer this test in an interview when the talk is about pinning or "strict TLS". It shows that you think about what must **not** work. The same idea holds on mobile: point a debug build at a local server with the wrong name, and make the refusal a test that runs before each release.

## Pitfalls and interview traps

> [!TRAP]
> **"HTTPS means the site is honest."** It means that you talk to the owner of that name, privately. Anybody gets a valid certificate for a name they own, free and in a minute. A fake shop has a lock too.

> [!TRAP]
> **A valid chain without a name check.** "Signed by a trusted CA" covers millions of certificates. Only the name makes it yours. HTTP libraries check it. Raw sockets, some database drivers and home-made protocols may not. In PostgreSQL's client, for example, only `sslmode=verify-full` checks both.

> [!TRAP]
> **"We use TLS, so tokens in the URL are fine."** TLS protects the URL on the way. Afterwards it's in access logs, browser history, analytics and the `Referer` header. Secrets belong in a header or the body.

> [!TRAP]
> **mTLS as the whole security of an internal service.** It says "this is the billing service". If any bug in billing can be used to send requests, the caller is still "billing". You need permissions per service and per operation behind it.

> [!TRAP]
> **Pinning as the first idea.** Pinning means that the app accepts only certain keys, on top of the normal checks. For most apps Google, Apple and OWASP advise against it, because CAs are changing their keys and an old app version can't be repaired. Correct default checks come first.

## Interview questions

### Q1. What does TLS guarantee, and what doesn't it?

It guarantees three things between two endpoints: I'm talking to the owner of the name, nobody on the way can read the data, and nobody can change it unnoticed.

It doesn't protect anything after the endpoint. If TLS ends at the CDN, the CDN sees plain text. It doesn't hide that I connected, how much I sent, or usually the host name. It doesn't tell the server who the user is. And it doesn't make the other side trustworthy, since a fraud site has a valid certificate for its own name.

The first promise depends on the client. If the app accepts any certificate, the data is still encrypted, but perhaps to the wrong person. Encryption without identity is worth very little against an active attacker.

### Q2. Walk me through a TLS 1.3 handshake.

The client sends a ClientHello with the versions and ciphers that it knows, the host name, and its half of a key exchange. The server answers with its half. From now on both can compute the same keys, so the rest is encrypted.

Then the server sends its certificate, and a signature over the handshake so far, made with the private key of that certificate. The client checks the chain, the name and the dates, and that signature. Both send a Finished message, which confirms that nobody changed the messages.

It takes one round trip. Then the client sends its first request. TLS 1.2 needs two.

The keys for the data come from the fresh exchange, not from the certificate. The certificate is only used to sign. That separation gives forward secrecy.

### Q3. A certificate is public. Why can't an attacker copy ours and pretend to be us?

They can copy and send it. But then the server must sign the current handshake with the private key that matches the certificate, and that key isn't in the certificate. The client checks the signature against the public key and stops.

They also can't record our signature and use it again. It covers the whole handshake, with random values and key shares from this one connection. In the next one, it's wrong.

So the private key is what I have to protect. If it leaks, somebody who controls the network can play our server until the certificate ends. I'd replace the key, get a new certificate and revoke the old one, knowing that many clients don't check revocation. Short lifetimes are the real limit. Old recorded traffic stays safe, thanks to forward secrecy.

### Q4. What is wrong with this client?

```typescript
const agent = new https.Agent({
  ca: fs.readFileSync("internal-ca.pem"),
  rejectUnauthorized: process.env.NODE_ENV === "production",
});
```

The check depends on a variable. If `NODE_ENV` is missing or says `prod`, the client accepts every certificate, and nobody notices, because all requests succeed. A security setting should fail closed: the unsafe state must be the one that takes effort.

It also means that every environment with another value never tests the real behaviour. A wrong name or a missing intermediate shows up on release day.

The second half of the fix is already there: `ca` loads the internal CA. So I'd delete the `rejectUnauthorized` line and give each environment its own CA file. The default is to verify.

Then I'd add a test with a certificate for another name and expect an error. And I'd search the repository for the same setting in tests and scripts, because it gets copied.

### Q5. Your service calls a partner. It works with curl on your laptop, but in the container you get "unable to get local issuer certificate". Where do you look?

The client can't build the path from the certificate to a root it knows. Two usual causes.

First, the trust store. A slim image may have no CA list at all, or the runtime uses its own: Java its `cacerts`, some Python libraries the `certifi` package. If **every** HTTPS call fails, it's this one. I install the `ca-certificates` package or add the partner's private CA.

Second, the server doesn't send its intermediate certificate, and my laptop knew it from somewhere else. `openssl s_client -showcerts` shows what is really sent. Then the partner has to fix it.

A third possibility in companies: a proxy opens the TLS traffic, and its root is installed on laptops but not in the container. The issuer in the output gives that away.

What I don't do is turn verification off "until it's fixed".

### Q6. What is Certificate Transparency, and what do you do with it?

Public CAs write the certificates they issue into public logs that can only grow. Browsers and phones ask for proof of that, a signed receipt inside the certificate, and refuse a certificate without it.

It doesn't prevent a wrong certificate. It prevents a secret one. So it needs somebody who looks: I'd set up monitoring for all our domains and connect it to our own list of issued certificates. A certificate that we didn't order is an incident: a careless team, a forgotten provider, or somebody who controls our DNS.

It's also useful for an inventory, since the logs list names that we've forgotten.

The downside is that host names become public. Internal services with telling names should use a private CA or a wildcard. Certificates from a private CA aren't in the logs and clients don't expect it.

### Q7. TLS ends at our load balancer, and traffic inside is plain HTTP. Is that acceptable?

It was common, and I'd want to change it. Whoever can see that traffic, on a proxy, a network mirror or a machine on the way, reads tokens and personal data of all users. And the service can't tell the load balancer from any other caller inside.

How urgent it is depends on what flows there. For card data or health data, I'd do it first. In many clouds the traffic between machines is encrypted by the provider, which helps against somebody at the cable. It doesn't prove to a service who is calling.

The cheap step is TLS from the load balancer to the service. Check that the balancer verifies the certificate, because some accept anything on the inner side. The larger step is mTLS between services with short certificates that a platform renews, for example a service mesh. That also gives identity, so rules like "only orders may call payments" become possible.

### Q8. When would you use mutual TLS, and when an API key or a token?

mTLS when both sides are machines that we or a contract partner control, and when the connection itself should be closed to strangers. A stolen request is worthless there, since the private key never travels.

For users' apps I wouldn't. A certificate per installation is possible, but the work of issuing, renewing and withdrawing it is large, and a login with tokens is needed anyway.

A token carries more: who the user is, which rights, for how long. It passes through several services. mTLS ends at each hop. So they often come together: mTLS proves the calling service, the token says for whom.

The cost of mTLS is certificate management on the client side, usually with a private CA: Let's Encrypt, for one, stopped issuing client certificates in 2026. If a partner's certificate ends on a Sunday, their integration stops. So I'd agree on an overlap where the old and the new are both valid, and an alert on both sides.

### Q9. What would you do about post-quantum cryptography this year?

Start with key exchange, because recorded traffic can be opened later. For most apps that means settings, not code: TLS 1.3 at the CDN and load balancer with `X25519MLKEM768`, and current client libraries. I'd check with `openssl s_client` what is negotiated, and measure how many of our connections use it.

Then I'd list where our own code uses RSA or elliptic curves: signed tokens, encrypted files, end-to-end features. NIST's plan deprecates those after 2030 and disallows them after 2035. Data that must stay secret beyond that comes first.

I wouldn't hurry with certificates. The public CAs are changing the format, and signatures can't be attacked in the past.

One practical risk to test: the first handshake message grew to more than one packet, and some old network devices drop it. So I'd roll it out in steps and watch the connection errors by network.

### Q10. A security scan demands that you switch off TLS 1.2. Do you do it?

Not without numbers. TLS 1.2 isn't broken if it uses ECDHE and an AEAD cipher such as AES-GCM. TLS 1.0 and 1.1 are out, and so are the CBC and plain RSA suites. I'd remove those first, which often is what the scan is really about.

Then I'd look at the logs of the load balancer: which clients still use 1.2, by app version and partner. For our own current apps, it's near zero. For partners' old Java services, terminals and embedded devices, it can be a business decision.

I'd write down the plan: 1.3 preferred, 1.2 with four good suites, a date for the end, and who must be told. For a new internal service, 1.3 only.

There's one more argument for 1.3 now: post-quantum key exchange exists only there.

### Q11. Customers in one company report that your app can't connect. At home it works. What's happening, and what do you offer?

Probably their network opens TLS. A proxy ends the connection, reads it, and makes a new one with a certificate from the company's own CA. Managed devices trust that CA. My app may not: an Android app ignores roots that a user installed, and pinning would refuse it on every system.

I'd confirm it. On their network, the issuer of our certificate is the company's proxy instead of our CA. The app's error report should contain the error type and the issuer, so support can see it without a visit.

Then it's a decision, not a bug. For a bank, refusing is right: the customer should exempt our domain from inspection, and most products have a list for it. For a business app that this company bought, a managed configuration may add their CA.

I wouldn't loosen the check for everybody. I'd show a clear message instead of "network error".

## Problem solving

### Problem 1: Six errors, six causes

A support tool collects these messages from different clients. Say what each means and who has to act.

```text
1  Hostname mismatch, certificate is not valid for 'pay.example.com'
2  certificate has expired                 (one phone in a thousand)
3  unable to get local issuer certificate
4  tlsv13 alert certificate required       (after connecting)
5  Missing Authority Key Identifier        (since the Python upgrade)
6  connection reset right after the ClientHello, only in one office
```

#### Solution

| No. | Cause | Who acts |
| --- | --- | --- |
| 1 | Wrong server, wrong SNI, or a name missing in the certificate | Server side |
| 2 | One phone in a thousand: its clock is wrong | The user; show the date |
| 3 | Root unknown or intermediate missing | Client list or server chain |
| 4 | mTLS: the client sent no certificate | Client configuration |
| 5 | Python 3.13 and later check certificates more strictly | Owner of the private CA |
| 6 | A network device that dislikes the larger first message | That office's network team |

Number 2 would be the server's fault if **all** clients reported it. The share of affected clients is the first thing to ask.

Number 5 is typical for certificates that somebody made by hand years ago. Issue new ones with the missing field. Python lets you clear the strict flag, and that's a bridge for a week, not a fix.

For number 6, compare with `openssl s_client -groups X25519`. If the small hello gets through and the normal one doesn't, you have your proof.

### Problem 2: Turn on mTLS without stopping the partners

Forty partners call your API with an API key. From summer on, they must show a client certificate as well. Plan the change so that nobody's integration stops, and name what will break a year later.

#### Solution

1. **Ask, don't demand.** Set the server to request a certificate as an option. Requests without one still work. Log for each partner whether a valid one came.
2. **Bind it to the partner.** The certificate's name must match the owner of the API key. Without that rule, any partner's certificate opens every account.
3. **Give partners a test address** where it's already required, and tell them to send a real request, since the handshake alone looks successful.
4. **Switch partner by partner**, when the log shows a week with 100 percent. The setting lives in your application, so one partner can go back in a minute.
5. **Then require it at the edge**, after the last one.

A year later, certificates end. Accept two certificates per partner at the same time, so the new one can be tested before the old one stops. Send a warning 60 days before the end, to an address that isn't one person's mailbox. Your own CA has an end date too: servers must trust the old and the new CA for a while before the first certificate is issued by the new one.

## Recap

- TLS gives identity, secrecy and integrity between two endpoints, and nothing behind them.
- A certificate is public. The signature over the handshake proves who holds the private key.
- Chain **and** name must be checked. Raw sockets in Java and `openssl s_client` don't check the name by themselves.
- Every platform has its own trust store. Slim containers may have none.
- Certificate Transparency doesn't stop a wrong certificate, it makes it findable. Watch the logs.
- With TLS 1.3 an mTLS client learns about a refusal only at its first read.
- Post-quantum key exchange comes first: `X25519MLKEM768`, TLS 1.3, mostly a server setting.
- Never switch verification off, not even by environment. Add the right CA instead.
- Write a test that expects your client to refuse a wrong name, an expired date and an unknown issuer.
