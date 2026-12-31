---
title: Hashing, Encryption and Signatures
summary: "Which cryptographic tool fits which job, what a nonce is and why it must never repeat, how one changed byte gets caught, and the library calls that do it right in Python, Kotlin and Swift."
level: core
tags: [security, cryptography, aes-gcm, hmac, signatures, hashing]
checked: 2026-12-27
---

## Overview

A clinic sends its visit list to a research partner. The note on the export says: "Phone numbers are anonymised with SHA-256." One row looks like this, and then somebody at the partner writes four lines:

```python
exported = "f9cf23df49803e8244bf29f7ddeb0f6010a4bf71e2915fbb4e4b977d5a311787"
for n in range(10_000_000):
    phone = f"+1555{n:07d}"
    if hashlib.sha256(phone.encode()).hexdigest() == exported:
        print(phone)      # -> +15550134627
```

All ten million numbers with that prefix took less than ten seconds on one core of a small server. SHA-256 isn't broken. It was the wrong tool: a hash hides nothing if the possible inputs can be listed.

Most mistakes in cryptography are of this kind. The algorithm is fine, and it was asked to do a different job. You don't need the mathematics to avoid them. You need to know what each tool promises:

- A **hash** is a fingerprint of data. No key.
- An **HMAC** is a fingerprint that only holders of a secret key can make.
- **Encryption** hides data from everybody without the key. The modern kind also detects changes.
- A **signature** is made with a private key and can be checked by anybody.

Interviewers ask you to choose between them, then push on the details: what happens if a nonce repeats, why `==` isn't used to compare tags, and what is wrong with a short piece of code.

## How it works under the hood

### Start from the job

| You want to | Use | Who can do it |
| --- | --- | --- |
| Notice accidental damage | SHA-256 | Everybody |
| Prove "one of us two wrote this" | HMAC-SHA-256 | Both sides hold the key |
| Hide data and notice changes | AES-GCM or ChaCha20-Poly1305 | Holders of the key |
| Prove to anybody who wrote it | Ed25519 or ECDSA P-256 | Signer has the private key |
| Agree on a key with a stranger | X25519, inside TLS or HPKE | Each side has a pair |
| Store a password | Argon2id, slow on purpose | The login server |

Names such as X25519, Ed25519 and P-256 stand for elliptic curves, the modern alternative to RSA. The library does that mathematics.

The third column is the one that decides. Ask who must be able to **make** the thing, and who must be able to **check** it. If those are different parties, a shared key is wrong, because everyone who can check could also forge.

```mermaid
flowchart TD
  A{"Must it stay secret?"} -->|yes| B["AES-GCM"]
  A -->|no| C{"Who checks it?"}
  C -->|holders of my key| D["HMAC"]
  C -->|anybody| E["Signature"]
```

### A hash has no key, so it proves no sender

A hash function turns any input into a fixed number of bytes: 32 for SHA-256. The same input always gives the same output. Nobody has ever found two inputs with the same SHA-256, and from the output alone you can't compute the input.

You **can** guess the input and compare. That works for phone numbers, birth dates, card numbers and most passwords. Adding a public random value (a **salt**) stops tables made in advance, but ten million guesses stay cheap.

A hash also can't prove who made it. If a file and its SHA-256 lie on the same server, whoever replaces the file replaces the hash too. A hash helps when it travels by a safer way than the data: in a lock file, in a signed message, in your own database.

MD5 and SHA-1 are out for this work: people can build two different files with the same value. (HMAC-SHA-1 in six-digit login codes still holds, since that attack doesn't forge an HMAC. For new code, take SHA-256.)

### HMAC: a fingerprint with a key

An HMAC mixes a secret key into the hash. The result is called a **tag**. Without the key you can neither make a valid tag nor test your guesses.

That's the fix for the clinic, if equal numbers must stay recognisable: `HMAC(key, phone)`, with the key kept away from the partner. It's still **pseudonymous** data, since the clinic can connect it to people again. A random id per patient would reveal even less.

Don't build your own version, such as `sha256(secret + message)`. With SHA-256, somebody who sees that value can compute a valid value for the message plus an extra ending, without knowing the secret. HMAC was designed so that this fails.

### AEAD: encryption that notices changes

Old ways of using AES only hide data. An attacker who can't read the text may still change it. Here is AES in counter mode, where flipping a bit in the encrypted bytes flips the same bit in the text:

```python
sealed = bytearray(ctr(b"limit=100", iv))
sealed[6] ^= ord("1") ^ ord("9")     # no key needed
print(ctr(bytes(sealed), iv))        # -> b'limit=900'
```

So modern code uses **AEAD**: authenticated encryption with associated data. It encrypts and adds a tag of 16 bytes in one step. If one bit of the encrypted data, the nonce or the tag changes, decryption gives an error and no text. AES-GCM and ChaCha20-Poly1305 are the two common ones. AES-GCM is very fast where the processor has AES instructions, as nearly every phone and server does.

The **associated data** (AAD) isn't hidden, but it's protected by the same tag. Put the context there: the customer id, the table, the format version. Then an encrypted value copied from one customer's row to another's no longer opens.

AEAD has limits that interviewers like. It doesn't hide the **length** of the text. And it doesn't notice an old, valid message that is sent again. Against that replay you need a counter, a time or an id inside.

### The nonce: public, and never twice

A **nonce** is a number used once. AES-GCM takes 12 bytes with every message. It isn't secret, so you store it in front of the encrypted data.

The rule is strict: **never the same nonce twice with the same key.** Here two salaries were encrypted with one nonce. Combine the two results with XOR, without any key. XOR compares two bytes bit by bit, and equal bytes give zero:

```text
salary=4100  XOR  salary=7300   ->   00 00 00 00 00 00 00 03 02 00 00
```

The equal parts are zero, and the rest is the difference between the two texts. Worse, a repeated nonce lets an attacker work out the value that protects the tags, and then forge messages.

Three ways lead there: a nonce written as a constant, a counter that starts again at zero after a restart, and two servers with the same key and their own counters. Random nonces avoid all three. With 12 random bytes the standard allows about 4 billion messages (2^32) per key. At 1,000 messages a second that's 50 days, so a busy system changes keys or uses a cipher with a longer nonce, such as XChaCha20-Poly1305.

### Two keys: signatures and key exchange

An asymmetric pair has a private key that stays home and a public key for everybody. There are two separate uses:

- **Sign** with the private key, check with the public one. App stores, passkeys, software updates and many JWTs work this way.
- **Agree on a key.** Two sides exchange public keys and both compute the same secret. That secret then encrypts the data with AES-GCM.

Nobody encrypts a large file with RSA. The slow asymmetric step protects a small symmetric key, and the symmetric key protects the data. The ready-made form of this is called **HPKE**.

> [!SENIOR]
> A signature proves which key signed which bytes, and nothing more. It doesn't say that the bytes are new, that they're meant for you, or that this key is allowed to say such things. So the signed bytes need an audience, a time or a counter, and the verifier needs a rule about which key may sign what. Many "broken signature" reports are really a missing rule here.

### Randomness and one key per job

Keys, nonces, session ids and reset tokens come from the operating system's secure generator: `secrets` or `os.urandom` in Python, `SecureRandom` in Kotlin, `SymmetricKey(size:)` in CryptoKit, `Random.secure()` in Dart. Functions like Python's `random` or JavaScript's `Math.random()` are made for games. Their output can be predicted after seeing some of it.

A password isn't a key either. If you must turn one into a key, use Argon2id with a salt. If you have one good random key and need several, derive them with **HKDF** and a label per job:

```python
def subkey(root: bytes, label: bytes) -> bytes:
    return HKDF(hashes.SHA256(), 32, None, label).derive(root)

files_key = subkey(root, b"clinic/files/v1")
links_key = subkey(root, b"clinic/links/v1")
```

Now a leak of one job's key doesn't open the others.

## Code examples

### The same box in Python and Kotlin

This is the whole of "encrypt a text" with Python's `cryptography` package. The result holds nonce, encrypted data and tag:

```python
import base64, os
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

def seal(key: bytes, text: str, context: str) -> str:
    nonce = os.urandom(12)                       # new for every message
    sealed = AESGCM(key).encrypt(nonce, text.encode(), context.encode())
    return base64.b64encode(nonce + sealed).decode()

def open_box(key: bytes, box: str, context: str) -> str:
    raw = base64.b64decode(box)
    return AESGCM(key).decrypt(raw[:12], raw[12:], context.encode()).decode()
```

Kotlin has the same through the Java API (JCA). The layout is identical, so each side can open what the other made:

```kotlin
private fun cipher(mode: Int, key: ByteArray, nonce: ByteArray, context: String) =
    Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        updateAAD(context.toByteArray())
    }

fun seal(key: ByteArray, text: String, context: String): String {
    val nonce = ByteArray(12).also { SecureRandom().nextBytes(it) }
    val sealed = cipher(Cipher.ENCRYPT_MODE, key, nonce, context)
        .doFinal(text.toByteArray())
    return Base64.getEncoder().encodeToString(nonce + sealed)
}

fun openBox(key: ByteArray, box: String, context: String): String {
    val raw = Base64.getDecoder().decode(box)
    val nonce = raw.copyOfRange(0, 12)
    return cipher(Cipher.DECRYPT_MODE, key, nonce, context)
        .doFinal(raw, 12, raw.size - 12).decodeToString()
}
```

Now change one bit, or use the right box for the wrong patient:

```python
box = seal(key, "allergy: penicillin", "patient:42")
raw = bytearray(base64.b64decode(box))
raw[15] ^= 1
changed = base64.b64encode(raw).decode()

for b, ctx in ((changed, "patient:42"), (box, "patient:43")):
    try:
        print(open_box(key, b, ctx))
    except InvalidTag:
        print("refused:", ctx)
# -> refused: patient:42
# -> refused: patient:43
```

Kotlin throws `AEADBadTagException: Tag mismatch` in the same two cases.

In Swift, CryptoKit picks the nonce itself, and `combined` has the same order of nonce, data and tag:

```swift
let box = try AES.GCM.seal(Data(text.utf8), using: key,
                           authenticating: Data(context.utf8))
let stored = box.combined!          // nil only with an unusual nonce size

let sealed = try AES.GCM.SealedBox(combined: stored)
let plain = try AES.GCM.open(sealed, using: key,
                             authenticating: Data(context.utf8))
```

> [!NOTE]
> **Coming from mobile or backend:** on Android a Keystore key makes its own nonce. Let it, and read it from `cipher.iv` after `init`. **Tink** goes one step further: it puts a key id in front of each result, so old data still opens after a key change. That also means a plain AES-GCM reader can't open Tink's default output without knowing those first five bytes.

### A link that can't be edited

A shop mails a link to an invoice that works without login for a week. The link must not be changed to another number:

```python
def tag(message: bytes) -> str:
    return hmac.new(SECRET, message, hashlib.sha256).hexdigest()

def valid(message: bytes, given: str) -> bool:
    return hmac.compare_digest(tag(message), given)

link = b"/invoices/88?expires=1798934400"
good = tag(link)
other = link.replace(b"88", b"89")
print(valid(link, good), valid(other, good))          # -> True False
print(valid(other, hashlib.sha256(other).hexdigest()))  # -> False
```

The last line is a plain hash, which anybody can compute for any link. It isn't accepted here, and it would be worthless as the only protection. After `valid`, the server still has to compare `expires` with the clock.

`compare_digest` takes the same time wherever the first difference is. `==` stops early: on two texts of one megabyte it needed 0.03 microseconds when the first byte differed and 20 to 40 when only the last did. With 64 characters the difference is tiny, but the safe call costs nothing.

### A signature that anybody can check

```python
private = Ed25519PrivateKey.generate()      # stays on the release machine
public = private.public_key()               # built into every app

signature = private.sign(b"version=8.2.0")
public.verify(signature, b"version=8.2.0")  # returns nothing: it's fine
public.verify(signature, b"version=8.2.1")  # raises InvalidSignature
```

The signature has 64 bytes, the public key 32. Notice the shape of the API: success is silent, failure is an exception. Other libraries return `true` or `false`, and there it's easy to forget to look at the answer.

## Pitfalls and interview traps

> [!TRAP]
> **"It's Base64, so nobody can read it."** Base64 is a way of writing bytes as text. No key, no secret. The same holds for the middle part of a normal JWT: it's signed, and everybody can read it.

> [!TRAP]
> **`Cipher.getInstance("AES")`.** In Java and Kotlin this quietly means ECB mode: each block of 16 bytes is encrypted alone. Encrypt `status: positive` twice in one message, and you see the same 16 bytes twice. Always write the full `AES/GCM/NoPadding`.

> [!TRAP]
> **"A signature is encryption with the private key."** That sentence comes from an old way of explaining RSA. A signature hides nothing, Ed25519 can't encrypt at all, and mixing the two ideas leads to systems where "encrypted" data is readable by anyone with the public key.

> [!TRAP]
> **Encrypted, so nobody can change it.** Only true with a tag. AES-CBC or AES-CTR alone can be modified by somebody who can't read them. If you meet CBC without a separate HMAC, treat it as a finding.

> [!TRAP]
> **Using the text before the tag is checked.** Some streaming APIs hand out decrypted pieces early. If the last tag fails, you've already saved or shown false data. Split large files into chunks with a tag each, with a library made for it.

## Interview questions

### Q1. What is the difference between hashing, encryption and signing?

Hashing makes a fixed-size fingerprint. There's no key and no way back, so I use it to compare data, not to hide it. Encryption hides data and is made to be reversed by whoever has the key. Signing proves who produced some bytes: the private key signs, the public key checks, and the data stays readable.

HMAC stands between them. It's a fingerprint with a shared secret, so it proves that one of the key holders made it.

I choose by asking who must make it and who must check it. My own server on both ends: HMAC. Thousands of apps that only check: a signature, because an HMAC key inside the app would let everybody forge. Data that must stay private: authenticated encryption. For passwords, none of these: a slow password hash like Argon2id.

### Q2. A privacy document says that phone numbers are anonymised because we store only their SHA-256. Do you agree?

No. There are few possible phone numbers, so anybody can hash all of them and compare. For ten million numbers that's seconds on a laptop. A salt that's stored beside the hash changes little, since the guessing is still cheap.

If the receiver must recognise equal numbers, I'd use HMAC with a key that the receiver doesn't have. If not, a random id with the mapping kept on our side is better, because it reveals nothing at all.

I'd also correct the word. As long as we can link the value back to a person, it's pseudonymous data for us. In Europe, the GDPR still applies to that. So the legal text changes too, not only the code.

### Q3. Why AES-GCM instead of AES-CBC?

GCM is authenticated: it returns an error if somebody changed the data. CBC only hides. An attacker can modify CBC data and watch how the server reacts, and that has led to real attacks in which the text was recovered from error messages alone, the padding oracles.

You can make CBC safe with an HMAC over the nonce and the encrypted data, checked before decryption. That's two keys and an order to get right. GCM gives it in one call.

GCM has its own sharp edge: a repeated nonce under one key breaks it badly, while CBC suffers less. So I use random 12-byte nonces from the system generator, full 16-byte tags, and I watch how many messages one key encrypts. If there's no AES hardware, ChaCha20-Poly1305 is the usual alternative.

### Q4. What is a nonce, and what happens if you use it twice?

It's a value that must be different for each message under the same key. It isn't secret, and I send it along with the data.

In AES-GCM, the key and nonce together create a stream of bytes that hides the text. The same pair makes the same stream. So two messages with one nonce reveal the difference between the texts, and if I know one of them, I can read the other. A repeat also gives away the value behind the tags, so messages can be forged.

It happens in ordinary ways: a constant copied from an example, a counter reset by a restart, a virtual machine started twice from one snapshot, two servers with the same key. Random nonces are the simple answer up to about four billion messages per key. Beyond that I change the key or use a cipher with a 24-byte nonce.

### Q5. What is wrong with this code?

```kotlin
object TokenCrypto {
    private val key = SecretKeySpec("clinic-2024-key!".toByteArray(), "AES")
    private val iv = ByteArray(12)
    fun encrypt(text: String): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        return c.doFinal(text.toByteArray())
    }
}
```

The mode is right, and the rest undoes it. The key is a readable text in the source. It's in Git and in the app file, and it has far fewer possibilities than 128 random bits.

The nonce is twelve zero bytes for every message, so all messages share one stream, and forging becomes possible. The nonce also isn't stored with the result, which hides the problem: decryption works, tests are green.

There's no associated data, so one user's value can be put in another user's row, and no key id, so nobody can change the key later without losing data.

I'd generate the key in the Android Keystore, let it create the nonce, store `cipher.iv` in front, add the user id as AAD, and treat everything written so far as exposed.

### Q6. Why do we compare tags with a constant-time function?

Because `==` stops at the first difference, so its duration depends on how many leading bytes were right. If somebody can measure that, they can find a valid tag byte by byte instead of guessing all of it.

In practice the difference is nanoseconds, and network noise hides most of it. But the fix is one call: `hmac.compare_digest` in Python, `MessageDigest.isEqual` in Java, `crypto.timingSafeEqual` in Node, `HMAC.isValidAuthenticationCode` in CryptoKit.

I'd use it for tags, API keys and reset tokens. For passwords the library's `verify` takes care of it. Tokens in a database I store only as a hash and look that up, so the raw value is never compared.

### Q7. HMAC or a digital signature: how do you decide?

Who has to verify? If it's the same service, or two services that trust each other, HMAC. It's simple, fast and small, and it stays safe against quantum computers with a 256-bit key.

If the verifier shouldn't be able to create messages, I need a signature. Examples: apps that check an update, partners that check our webhooks, thirty services that check one login service's tokens. With HMAC, one leaked copy among those thirty could mint tokens for everybody.

There's a second reason: proof. With HMAC, both sides could have made the tag, so it can't settle a dispute between them. With a signature, only the holder of the private key could.

The price is key handling: public keys must reach the verifiers in a way they can trust.

### Q8. A colleague wants to encrypt all request bodies in the app with AES, because "TLS can be intercepted". What do you say?

I'd ask who the attacker is. If it's somebody on the network, TLS already does this, with fresh keys for each connection. If it's the phone's owner with a debugging proxy, the AES key has to be in the app, so they can take it out. We'd have made debugging harder for ourselves and little harder for them.

There are real cases. A body may pass through a gateway or a logging product that shouldn't read it. Then I encrypt that one field to the **public** key of the final service, with HPKE from a library. The app holds no secret.

So I'd do it only when I can name the party in the middle that must not see the data.

### Q9. How do you encrypt a 4 GB video on a phone?

Not with one call: `seal` needs the whole file in memory, and nothing may be used until the tag at the end is checked. AES-GCM also has a limit of about 64 GB for one message, which is further away but good to know.

I'd cut the file into chunks, for example 1 MB, each with its own tag. The chunk number and a "last chunk" mark must be part of what the tag protects. Otherwise somebody can reorder chunks or cut the end off, and every remaining chunk still looks valid.

I wouldn't write that myself. On Android, Tink has `StreamingAead`, which can also start in the middle of a file. That matters when the user jumps in the video. Tink for iOS doesn't have it. libsodium's `secretstream` runs on both, but only from the first chunk onwards.

The file gets its own random key, and that key is protected by the user's or the server's key. An interrupted upload continues at a chunk border.

### Q10. Your team shares one crypto helper across iOS, Android and backend. How do you keep it safe over the years?

I'd make it small and boring: `seal` and `open` with a context parameter, no choice of mode, key size or nonce. If a product team can pick an algorithm, one of them will pick a bad one.

The format is the real contract. First a version byte, then a key id, then nonce, data and tag. I'd keep a file of test vectors in the repository: a fixed key, a text and the expected result, plus boxes that must be refused. Every platform runs them in CI, so a change on one side shows up the same day.

Then a lint rule: no direct use of `Cipher`, `CryptoKit` or `crypto` outside this module. And an owner who reads the library's security news.

### Q11. A pentest report says "weak cryptography, critical" about an MD5 in your code. It's Friday. How do you react?

I look at what the MD5 decides. If it names cache files from our own data, I'd lower the severity, explain why, and replace it in the normal work. If it checks a download or a password, the report is right.

For a download check I ask how the hash reaches the client. If it comes from the same server as the file, changing MD5 to SHA-256 fixes the finding and not the problem. The answer is a signature with a key that isn't on that server.

For passwords, the table must be treated as readable if it ever leaks. I'd wrap the existing hashes the same week: Argon2id over the old MD5 value, so that no weak hash remains in the database. Then each user moves to plain Argon2id at the next login.

## Problem solving

### Problem 1: Choose the tool

Six requests arrive in one planning meeting. Name the tool for each, and the detail that goes wrong most often.

1. Delivery drivers scan a code offline; the app must know that the depot issued it.
2. A password-reset link.
3. A column with diagnoses in the clinic's database.
4. An upload service wants to skip files that it already has.
5. A partner sends us order events over HTTPS.
6. Old invoices must be shown later to be unchanged, even by us.

#### Solution

| Case | Tool | Common mistake |
| --- | --- | --- |
| 1 | Signature, public key in the app | HMAC key in the app: any driver can make codes |
| 2 | 32 random bytes, store only the SHA-256 | A signed link with no memory: it works twice |
| 3 | AEAD, patient id as associated data | Key in the same database or its backup |
| 4 | SHA-256 of the file | Telling a user "already there" about someone else's file |
| 5 | HMAC or signature over the raw body, with a time | Checking the parsed JSON, no replay limit |
| 6 | Signature plus a time stamp from outside | Our own hash in our own database, which we could rewrite |

In case 2 a plain fast hash is fine, unlike for passwords. The token has 256 random bits, so there's nothing to guess.

Case 1 needs an expiry inside the code. The app is offline, so it can't ask whether the code was withdrawn.

### Problem 2: The signed file that was still dangerous

An app downloads `rules.json` with fraud limits and checks an Ed25519 signature. A tester makes the app accept a file from last year, with limits that are far too high. The signature is valid. What is missing, and how do you fix it without breaking installed apps?

#### Solution

The signature answers "did we ever write this?" The app needs "is this the current one, for me?"

Put three fields **inside** the signed bytes: a version number that only grows, an expiry date, and what the file is for, such as `fraud-rules/android`. The app stores the highest version that it has seen and refuses a lower one. The expiry covers fresh installs, which have no memory yet.

Sign the exact bytes that are sent. If you parse the JSON and write it again before checking, a different order of fields breaks valid signatures, or a double field is read differently by two parsers.

For the change: publish the new format at a new address. New app versions read only that one. The old address stays for old apps, and its file keeps the safe limits. And since the phone's owner can modify the app, the server must still apply the limits itself.

## Recap

- Choose by asking who makes it and who checks it: hash, HMAC, signature, AEAD.
- A hash hides nothing that can be guessed. Phone numbers, birth dates and passwords can.
- Use AES-GCM or ChaCha20-Poly1305. One changed bit gives an error, not a false text.
- Never repeat a nonce under one key. Use 12 random bytes, stored in front of the data.
- Bind the context (user, table, version) as associated data, so values can't be moved.
- Compare tags in constant time. Take randomness from the system's secure generator.
- One key per job. Derive several from one root with HKDF and a label.
- A signature proves the key and the bytes. Freshness, audience and permission are your rules.
- Never write your own scheme. Use CryptoKit, Tink, libsodium or the platform's AEAD, with the full mode named.
