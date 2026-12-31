---
title: Keys and Envelope Encryption
summary: "Where encryption keys live, why data keys and master keys are separate, what rotation does and doesn't fix, how to search encrypted fields, and how to change an algorithm or lose a key without losing the data."
level: senior
tags: [security, kms, envelope-encryption, key-rotation, end-to-end-encryption]
checked: 2026-12-27
---

## Overview

A crash report from a clinic's API contains a local variable: 32 bytes, the key that encrypted one patient's note. Someone opens the console of the key service, presses "Rotate now" on the master key, and closes the ticket as solved. The next morning, a colleague tries the logged key on the database row:

```text
master key version now: 2
row was wrapped by: 1
leaked key opens it: allergy: penicillin
```

Nothing had changed for that row. The rotation made a new master key for **future** work. The note was still encrypted with the same data key, and that key was in the log.

You can only see this if you know that two different keys are at work. That's **envelope encryption**: a small **data key** encrypts the data, and a **master key** inside a key service encrypts the data key.

Encrypting is one function call. It turns a large secret into a small one, and the hard questions are about the small one: who may use it, where it's stored, what happens when it leaks, gets lost or gets old.

Interviewers rarely ask for mathematics here. They ask why there are two layers, what rotation really does, how to search an encrypted column, and what end-to-end encryption leaves visible.

## How it works under the hood

### First, name the thief

"The data is encrypted" means nothing without "against whom".

| Layer | Stops | Doesn't stop |
| --- | --- | --- |
| Disk or database storage | A stolen disk, a copied raw file | Anyone with a database login, SQL injection |
| Fields, by your application | A leaked dump or backup, a curious admin | Somebody who controls the application |
| End to end, on the phones | Your own servers | A thief with an unlocked phone |

Storage encryption is one setting, and many cloud services have it on by default. But the database decrypts for every query, so an injected query gets plain text. If a customer asks for "encryption at rest", clarify which row of this table they mean.

Field encryption is worth its trouble for a few columns: diagnoses, identity numbers, tokens of connected accounts. It breaks sorting, searching and joins on them, so don't start with everything.

### Two layers, and why

```mermaid
flowchart TD
  M["Master key, stays in the KMS"] -->|encrypts| D["Data key, 32 bytes"]
  D -->|encrypts| R["The note"]
  D --> W["Encrypted copy, stored beside the note"]
```

To write, the application asks the key service for a new data key. It receives the key twice: once in plain, once encrypted. It encrypts the note with the plain one, forgets it, and saves the encrypted copy in the same row. To read, it sends the encrypted copy to the service, gets the plain key back, and decrypts the note.

Why not send the note to the service directly?

- **Size.** AWS KMS encrypts at most 4,096 bytes per call. A photo or a PDF doesn't fit.
- **Privacy.** The service never sees your data, only keys.
- **Speed and cost.** One call per file, whatever its size.
- **Damage.** One leaked data key opens one note, not the table.

### What a key service gives you

A **KMS** (key management service) holds master keys in hardware or behind strict isolation. You can't download them. You can only ask it to encrypt or decrypt with them. That changes the kind of secret you have: a stolen key works for ever and in silence, while a permission to use a key can be withdrawn, and every use is in a log.

So the access rule is the real protection. Separate three roles: services that only **encrypt** (a form that receives data), services that may **decrypt**, and people who **administer** keys without using them. The public form of a clinic has no reason to read notes.

Send a **context** with each call, such as the table and an internal record id. It's bound to the encrypted data key, like associated data in AES-GCM. Decryption fails unless exactly the same context comes back. It also appears in the log, which then shows whose record was opened. Don't put a name or an e-mail address in it, because the log is readable text.

In December 2026, AWS asks $1 a month per key and $0.03 per 10,000 calls. Thirty million reads a month with one call each are about $90. Applications that read more keep data keys in memory for some minutes. That saves money and time, and it means that a withdrawn permission works only after those minutes.

### How many data keys

| One data key per | Good | Bad |
| --- | --- | --- |
| Record or file | Smallest damage, no nonce worries | One call for each read |
| Customer | Few calls, and one customer can be switched off | A leak opens all their data |
| Service, for years | Simple | A leak opens everything |

One key per customer is a good middle for business software, with one per file for uploads. The third row often exists without a decision: somebody put a key in an environment variable three years ago.

### Rotation means three different things

This is where the ticket from the beginning went wrong.

| Action | What changes | Helps against |
| --- | --- | --- |
| New master version | Only new data keys use it | Too much under one key, audit rules |
| Re-wrap | Data keys are encrypted again by the new version | Retiring the old master version |
| Re-encrypt | New data key, new encrypted data | A leaked **data** key |

AWS says it plainly in its documentation: rotation of a KMS key doesn't re-encrypt anything and doesn't help after a data key leaked. Old versions stay in the service, so old data still opens. Automatic rotation is off for your own keys until you enable it. Then it happens every year unless you set 90 to 2,560 days.

Re-wrapping is cheap, because only the small wrapped key in each row changes. Re-encrypting reads and writes everything. Both need the same preparation: each row must say **which key** encrypted it. Without that note you can't measure progress, and you can never switch the old key off. AWS keeps all versions made by KMS until you delete the whole key, so to retire one there, re-wrap to a **new** key.

And if the attacker already copied the encrypted data, no rotation takes it back. Then the plan is the one for leaked data, not the one for keys.

### Searching a column that you can't read

`WHERE email = 'mira@example.com'` finds nothing once the column is encrypted. With random nonces, the same text looks different in each row, which is what you wanted.

For exact matches, store a second column with an HMAC of the value, called a **blind index**. The query computes the same HMAC and looks for that. The key for it is separate from the encryption key.

It has a price: equal values have equal tags. For e-mail addresses that's fine, since each is unique. For a blood group it's a disaster. Here are the tags of 82 patients, counted without any key:

```text
49f7aed2  38
6a144cbe  34
ee1943fc   9
f6e282df   1
```

Anybody who knows how common blood groups are can name them, and the single one at the end is the rarest. So never index a column with few values. Cutting the tag short, so that different values share one, hides more, and your code filters the wrong matches after decryption.

For ranges, sorting and "contains", there's no cheap answer. Often a coarse plain column is enough, such as the year of birth instead of the date. Products for encrypted queries exist too. Each reveals something, so ask what before you buy.

### End-to-end encryption in outline

Here the keys live only on users' devices, and the server passes on messages that it can't read. Each device makes a key pair and uploads the public half. A sender fetches the recipient's public keys and encrypts once per device.

The cipher is the easy part. The product questions are these:

- **Is it the right public key?** The server hands them out, so it could hand out its own. Users compare a safety number, or the app checks a public log of keys (**key transparency**).
- **What about a new phone?** History comes from another device, or from a backup whose key only the user has. If the user loses everything, support can't help.
- **What can the server still see?** Who writes to whom, when, how often, from where, and how much.
- **What stops working?** Search on the server, previews in notifications, spam filters, web access without a phone.

Use a finished protocol: the Signal protocol for chats, MLS for large groups. Don't design one.

### Losing a key is losing the data

Deleting the master key deletes everything under it, including all backups. AWS therefore waits 7 to 30 days, 30 if you say nothing. The key stops working at once when deletion is scheduled, and it can be brought back until the last day.

The same effect can be useful. Delete a customer's key on purpose, and all copies of their data become noise, even on old backup tapes. This is **crypto-shredding**. It only works if no copy of the key survives. If the wrapped data key lies in the same backup as the data, and the master key is still there, you've deleted nothing.

### Being able to change: crypto agility

Every algorithm gets old. Elliptic curves and RSA are to be phased out between 2030 and 2035 in NIST's plan, because of quantum computers. AES may stay. **Crypto agility** means that a change is a task for one team, not a search through ten years of code.

- Every stored value starts with a **format version** and a **key id**.
- One module does all encryption. Nobody else calls the library.
- Reading supports old and new formats, writing only the newest.
- A list says which data uses which algorithm, and how long it must stay secret.

The version must not be a choice for attackers. The program decides which versions it accepts for which data. If it simply believes what the value says about itself, somebody picks the weakest one.

## Code examples

### A stand-in for the key service

You can learn the whole mechanism without a cloud account. This class behaves like a KMS with versions. It's for tests only, since the master keys lie in the memory of your process.

```python
class LocalKms:
    def __init__(self):
        self._versions = {}
        self.rotate()

    def rotate(self):
        self.current = len(self._versions) + 1
        self._versions[self.current] = AESGCM.generate_key(bit_length=256)

    def _wrap(self, data_key, context):
        nonce, aad = os.urandom(12), json.dumps(context, sort_keys=True).encode()
        box = AESGCM(self._versions[self.current]).encrypt(nonce, data_key, aad)
        return bytes([self.current]) + nonce + box

    def generate_data_key(self, context):
        data_key = AESGCM.generate_key(bit_length=256)
        return data_key, self._wrap(data_key, context)

    def decrypt(self, wrapped, context):
        master = self._versions[wrapped[0]]       # KeyError: that version is gone
        aad = json.dumps(context, sort_keys=True).encode()
        return AESGCM(master).decrypt(wrapped[1:13], wrapped[13:], aad)

    def re_encrypt(self, wrapped, context):
        return self._wrap(self.decrypt(wrapped, context), context)
```

The first byte of the wrapped key is the version of the master key. A real KMS does the same inside its longer, opaque value.

### Writing and reading one note

```python
def context_for(patient_id):
    return {"table": "notes", "patient": patient_id}

def encrypt_note(kms, patient_id, text):
    data_key, wrapped = kms.generate_data_key(context_for(patient_id))
    nonce = os.urandom(12)
    body = AESGCM(data_key).encrypt(nonce, text.encode(), b"notes.v1")
    return {"patient": patient_id, "key": wrapped, "body": nonce + body}

def decrypt_note(kms, row):
    data_key = kms.decrypt(row["key"], context_for(row["patient"]))
    nonce, body = row["body"][:12], row["body"][12:]
    return AESGCM(data_key).decrypt(nonce, body, b"notes.v1").decode()
```

AWS has calls with the same names, plus an `EncryptionContext`. In a product I'd use its Encryption SDK, or Tink with a KMS key. They do all of this and take care of the format.

### The three rotations, tried out

Take the data key from the log and try it after each step:

```python
def opens(data_key, row):
    try:
        AESGCM(data_key).decrypt(row["body"][:12], row["body"][12:], b"notes.v1")
        return "opens"
    except InvalidTag:
        return "refused"
```

```text
rotate:       row wrapped by 1, leaked key opens
re-wrap:      row wrapped by 2, leaked key opens
re-encrypt:   row wrapped by 2, leaked key refused
```

Only the last one closes the hole. Two more cases belong in your tests. If the master version is deleted, `decrypt_note` ends with `KeyError: 2`. And if the row's values are copied to patient `p-43`, it ends with `InvalidTag`.

That second one is the context at work. Somebody with write access to the database can move encrypted values around, and without the context, the application would show one patient's note under another's name.

### A blind index

```python
def blind_index(index_key: bytes, value: str) -> str:
    clean = value.strip().lower()
    return hmac.new(index_key, clean.encode(), hashlib.sha256).hexdigest()[:32]

blind_index(k, "Mira@example.com") == blind_index(k, " mira@example.com ")  # True
```

Clean the value the same way for writing and for searching. If one place forgets `lower()`, the user exists and can't be found.

> [!SENIOR]
> A plain SHA-256 instead of the HMAC would work in every test and protect nobody. Whoever gets the dump could hash a list of known addresses and compare. The same goes for an index key stored in the same database. When you review such a design, ask for the table of keys: name, where it lives, who may use it, what opens if it leaks, how it's replaced.

## Pitfalls and interview traps

> [!TRAP]
> **"We rotate yearly, so a leaked key is harmless after a year."** Old versions stay available for old data, and a leaked data key opens its data for ever. Rotation limits how much **new** data one key covers.

> [!TRAP]
> **The key beside the lock.** An encrypted column with its key in the same database, the same backup or the same repository. Whoever takes one takes both. Draw where the backup goes and what else is in it.

> [!TRAP]
> **Encrypted, but everybody may decrypt.** The key policy allows `kms:Decrypt` for all services, "to keep it simple". Then encryption adds a log entry and nothing more. Check who can use the key, not whether there is one.

> [!TRAP]
> **Plain text in the side doors.** The column is encrypted, and the same value is in the search index, the log, the analytics event, the cache and an e-mail. Follow the value, not the column.

> [!TRAP]
> **"End-to-end encrypted", and support can restore the messages.** Then you hold a key and can read them. That may be the right product, but call it encrypted storage.

## Interview questions

### Q1. What is envelope encryption, and why would you use it?

I encrypt the data with a random data key, and I encrypt that data key with a master key in a key service. The encrypted data key is stored next to the data. To read, I ask the service to decrypt the data key and then decrypt the data myself.

It solves several problems together. Key services accept only small inputs, so large files have to be encrypted locally anyway. The service never sees my data. A leaked data key opens one record or one file, not everything. And the master key never leaves the service, so access is a permission with a log instead of a file that someone can copy.

It also makes changes cheap: to retire a master key, I re-wrap small keys instead of rewriting terabytes. The cost is an extra call per read and a dependency on the service, so busy systems cache data keys for a short time.

### Q2. The database is already encrypted at rest. Why encrypt single fields as well?

They protect against different people. Encryption at rest helps when a disk or a raw storage file is stolen. The running database decrypts for every connection, so SQL injection, a leaked database password or a dump by an administrator all give plain text.

With field encryption, those three get encrypted values. They'd also need the right to use the key.

I do it only for fields where a leak would really hurt, because it costs: no sorting, no `LIKE`, joins and reports get harder, and each value grows. Before that, I'd check cheaper steps: do we need this field at all, can we store less of it, can fewer services read it?

It doesn't help if the application itself is taken over, since that one is allowed to decrypt. There I'd rely on limits and on alerts for unusual numbers of decryptions.

### Q3. What does rotating a KMS key do, and what doesn't it do?

It creates a new version of the key material. New encryptions use it, old data still opens with the old version, and the application doesn't notice. The benefit is that less data depends on one version.

It doesn't re-encrypt anything. It doesn't change the data keys. It doesn't help if a data key leaked or if the attacker has permission to call the service, since the same permission works for the new version too.

For a leaked data key, I create new data keys and encrypt the data again. For a stolen permission, I withdraw the credentials and read the log for what was decrypted.

I'd still turn yearly rotation on. It costs little, and auditors stop asking.

### Q4. A data key was printed in a log. What do you do on the first day?

First I find out what it opens: one record, one customer, or everything. Our rows carry a key id, so that's a query.

Then I limit access to the log and find out who could read it, where it was copied, and for how long. I delete the entry where I can, but I assume it was read.

Next I re-encrypt the affected data with a new data key. Rotating the master key alone does nothing here. After that I check with the old key that it really opens nothing.

The important question is whether somebody could have had both the key and the encrypted data. If a backup or dump was reachable for the same people, I treat the content as exposed, and legal and privacy colleagues join.

Afterwards I fix the cause: no local variables in crash reports, a type for keys that prints as `***`, and a test for it.

### Q5. What is wrong with this design?

```python
KEY = kms.decrypt(CiphertextBlob=WRAPPED_KEY)["Plaintext"]   # at start

def save_iban(db, user_id, iban):
    nonce = os.urandom(12)
    box = AESGCM(KEY).encrypt(nonce, iban.encode(), None)
    db.execute("UPDATE users SET iban = %s WHERE id = %s", (nonce + box, user_id))
```

It looks like envelope encryption, but there's one data key for all users and for the life of the system. If it leaks from memory or a crash report, all IBANs are open. And the KMS log shows one decryption per start, so it can't tell me who read what.

Nothing in the row says which key or format was used. On the day we need a new key, old and new values can't be told apart.

There's no associated data. Someone with write access can copy the IBAN of one user into another's row, and it decrypts without an error. For a payout account, that's a way to redirect money.

I'd use a data key per customer or record with a context, add a version and key id in front, and bind the user id as associated data. The nonces are fine.

### Q6. How do you look up a user by e-mail if the column is encrypted?

I add a second column with an HMAC of the cleaned address, with its own key. The query computes the HMAC of the input and searches for it, with a normal index. The address itself stays encrypted with random nonces.

A plain hash isn't enough, since anybody with the dump could hash known addresses and compare.

It reveals equality. That's fine for unique values. I wouldn't do it for gender, blood group or a yes/no diagnosis: the counts alone give the answer. Two related columns, such as city and postcode, also help an attacker together.

For partial search I'd ask what users really need. Often the exact address or the last four digits are enough, as a separate decision. For a small set, I can decrypt in the application and search there.

### Q7. The key service is slow or down for ten minutes. What happens to your system?

Without preparation, every read of an encrypted field fails, and the threads that wait for it can take the rest down. So I set a short timeout, retry only a little, and use a circuit breaker.

Data keys that are cached for five minutes, say, carry the busy records through a short failure. The cache has limits in time and in number of uses, because it weakens two things: withdrawing access and the log.

Then I decide per feature. The appointment list doesn't need the diagnosis, so it should work without it. The page with the diagnosis shows an honest error. Writing can continue if I already hold a fresh data key.

What I never do is store plain text "until the service is back". For a system that must survive the loss of a region, I'd use a key that exists in two regions.

### Q8. How do you prevent someone from deleting a key by mistake or on purpose?

I start with permissions: nobody has the right in daily work. It belongs to a separate role, used with a second person's approval, and a rule for the whole organisation can forbid it for production keys.

Then the waiting time. AWS lets me choose 7 to 30 days, and I'd enforce 30. In that time deletion can be cancelled, so the event "deletion scheduled" goes to the on-call phone.

If I want to remove a key that I believe is unused, I first disable it and wait through at least one month-end and one restore test. Disabling is reversible. The error messages show me who still needed it.

And I test the backup together with the key. A restore exercise in another account often shows that the data is there and the right to decrypt isn't.

### Q9. A customer asks: "Is your chat end-to-end encrypted? What can you still see?" How do you explain it?

End-to-end means that only the devices in the conversation have the keys. We transport and store messages that we can't read, and so does anybody who breaks into our servers.

We still see metadata: who talks to whom, when, how much, from which address, on which device. We also deliver the public keys. If we were forced to deliver a false one, somebody could sit in the middle. So the app should let users compare a safety number or check a public log of keys.

And there are consequences for the customer. We can't restore messages if all devices and the recovery key are lost. We can't search or moderate on the server, only act on what a user reports.

A company with a duty to archive may be better served by encrypted storage with strict access. Then I'd say so instead of stretching the word.

### Q10. You have 200 million values encrypted with an old scheme, AES-CBC without a tag. How do you move to AES-GCM without downtime?

First I make values recognisable: old ones have no prefix, new ones start with a version and key id. If that isn't unambiguous, I use a new column.

Release one can **read** both and still writes the old format. That matters, because several versions of the app run at once, and an old one must not meet values it can't read. When it's everywhere, release two writes the new format.

Then a job converts the rest in small batches, with a condition so that it doesn't overwrite a newer value. Each value is decrypted, encrypted, decrypted again and compared before it's saved. A metric counts the rows per version.

When the old count is zero, and old backups have passed their retention time, I remove the old reader. As long as it exists, somebody could insert an unprotected old value, so the reader accepts the old format only during the change.

### Q11. Can you delete a user's data by deleting their key?

Yes, if the design was made for it. Each user has their own data key, everything of theirs is encrypted with it, and destroying the key makes every copy unreadable, including backups that I can't edit.

The weak point is the word "every". The wrapped data key is often in the same database, so it's also in every backup. While the master key exists, a restored backup opens again. So those keys must live in a separate store with a short backup time, or I keep a list of deleted users and apply it after each restore.

Then the copies in plain: logs, search index, analytics, exports. The key doesn't touch those.

Whether a regulator accepts it as erasure is a question for our lawyers, not something I'd promise. As an engineer, I'd use it as an addition to normal deletion, and mainly for backups.

## Problem solving

### Problem 1: Plan a re-encryption

A data key per customer leaked for one large customer: 40 million rows. A test shows that the job can handle 2,000 rows a second without hurting users. The design moves to one data key per record. How long does it take, what do the KMS calls cost at $0.03 per 10,000, and how do you know that you're finished?

#### Solution

40,000,000 / 2,000 = 20,000 seconds, about **5.6 hours**. Plan a night and a rest, not an hour.

Reading needs only one KMS call, since the old key is the same for all rows. Writing needs one new data key per row: 40,000,000 / 10,000 x $0.03 = **$120**. Check the request limit of the account as well: 2,000 calls a second on top of the normal traffic may be more than it allows, and then the live application gets errors.

The order:

1. First every instance learns to read both schemes. Then new writes use the new one.
2. The job goes by primary key, in batches, and stores its position, so that it can continue after a stop.
3. It updates a row only if the key id is still the old one.
4. A query counts rows with the old key id. The end is zero, twice, one day apart.
5. Exports, replicas and backups still hold old rows. Shorten their retention or list them with a date.

Then take the leaked key and try it on a sample of rows. Every try must fail.

### Problem 2: "We want to hold our own key"

A hospital group wants to buy your software, on one condition: the master key for its data must be in **its** cloud account. What do you gain, what do you promise, and what must the contract say?

#### Solution

Technically it's one more layer of choice: the customer's record says which master key is used for their data keys. Their key policy allows your service to generate and decrypt data keys, with a context that names the customer.

What the hospital gains: its own log of each use, and a switch. If it withdraws the permission, your service can't open new data keys. Data keys in your cache still work for some minutes, so state that number.

What it doesn't gain: while you work for them, your application sees plain text. This isn't end-to-end encryption, and sales must not call it that.

What you need in the contract and in the product:

- If they disable or delete the key, the service stops for them, and the data may be lost for good. That's their responsibility, in writing.
- Your support needs a clear error, "customer key not available", so that it doesn't look like your outage.
- Search indexes, exports and backups must follow the same rule, and nightly jobs must skip this customer without failing for the others.

Offer it only for large contracts, since each such key is a dependency on somebody else's operations.

## Recap

- Encryption makes a large secret small. Then ask where the small one lives and who may use it.
- A data key encrypts the data. A master key in the KMS encrypts the data key and never leaves.
- Name the thief: disk encryption, field encryption and end-to-end encryption stop different people.
- Rotation helps new data. Only re-encryption with a new data key helps after a data key leaked.
- Store a format version and a key id with every value, and bind the context.
- A blind index (HMAC) finds exact matches and reveals equality. Never use it on columns with few values.
- End-to-end encryption moves the hard questions to key checks, new phones and recovery. Metadata stays visible.
- A deleted master key is deleted data, backups included. Disable first, wait, and alert on deletion.
- Read old and new formats, write only the new one, and count what is left.
