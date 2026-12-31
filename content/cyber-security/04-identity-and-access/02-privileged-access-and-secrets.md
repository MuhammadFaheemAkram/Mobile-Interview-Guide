---
title: Privileged Access and Secrets
summary: "How to count everyone who can become an administrator, give strong rights for an hour instead of for ever, replace shared SSH keys with certificates that end by themselves, and keep the secrets of machines under control."
level: advanced
tags: [privileged-access, just-in-time, pam, ssh, secrets]
checked: 2026-12-30
---

## Overview

The insurer's form asks: "How many people have full administrator rights?" Someone opens the role page, counts and writes **3**. The answer is correct and useless. A second look asks another question: who could **make** themselves an administrator by this evening?

```text
3   people with the role
2   owners of an application that may change roles
4   people who can run scripts on the administrators' laptops
1   build job that deploys the identity settings
--
10
```

The owners can add a password to their application and act as it. The device team can start a program on any managed laptop, including those of the three. And everybody who can change the build job's configuration can use its rights. None of these seven is on the role page.

**Privileged access** is any right that can change who has rights, stop a system for everybody, or read everything. **Secrets** are the passwords, keys and tokens behind it. Attackers rarely need a new hole once they hold one of these.

The work has four parts: count the real paths, give the rights only for the time they're needed, make every use visible with a name, and make old secrets worthless.

Interviewers ask what just-in-time access is, what it does **not** stop, how you'd replace a shared key on 200 servers, and what you'd rotate first after a break-in.

## How it works under the hood

### Follow the arrows, not the list

An administrator is everyone who can reach the right through others. Draw it as arrows, where each arrow means "can take over":

```mermaid
flowchart TD
  A["Repository writer"] --> B["Build job"]
  B --> C["App with role rights"]
  C --> D["Full administrator"]
  E["Device team"] --> F["Admin's laptop"]
  F --> D
```

Then ask for each arrow whether it has to exist. The usual surprises:

- **Password resets.** Who can reset an administrator's password or second factor? For the highest roles, that shouldn't be the normal help desk.
- **Owners of applications** with strong rights, often a developer from years ago.
- **Management tools** that run commands everywhere: device management, monitoring agents, backup, virtualisation. The administrator of the backup server can read every system that it copies.
- **Pipelines.** Whoever can edit the workflow file has the pipeline's rights.
- **Copies.** A backup or a disk image of a domain controller holds everybody's password data.

The Windows and Active Directory topic in this track shows how the arrows look in a Windows network, and the Cloud Identity topic does it for cloud roles.

### Separate accounts, separate machines

Amira reads mail as `amira` and administers as `adm-amira`. The second account has no mailbox, no web browsing, a hardware key, and works only on systems that need it. A malicious attachment then runs as the weak account.

That helps only if both accounts don't meet on one infected laptop. Malware there waits for the administrator login and uses it. For the strongest roles, companies therefore use a separate, locked-down computer, called a **privileged access workstation**.

For five people with the keys to everything that's cheap. For fifty developers it's the wrong tool, and time-limited rights do more.

### Rights for an hour

**Just-in-time** access turns "is an administrator" into "may become one". The account is **eligible**. When needed, the person activates the role, gives a reason, proves themselves again, maybe waits for an approval, and the right ends by itself.

In Entra this is Privileged Identity Management, where a role's maximum time can be set from 1 to 24 hours. Google Cloud has a similar service, and independent products cover AWS and the rest.

What you gain:

- A stolen session at 3 am holds an ordinary user, not an administrator.
- Each activation is an event. You can alert on it and ask "was that you?".
- The list of permanent administrators becomes short enough to know by heart.

What you don't gain: an attacker who controls the person's session can press "activate" too. So the activation must ask for something that the session doesn't contain. That means a **fresh** login with a phishing-resistant key, not "MFA was done this morning". Microsoft's documentation says that users might not be asked again if they already used MFA in the session, and that a sign-in frequency of "every time" enforces it.

> [!SENIOR]
> An approval by a tired colleague adds little. I'd ask for approval only for a few roles that can destroy the company, with approvers who are awake and know the change. For the rest I'd let people activate at once and send the event to a channel that the team reads.

### The road to the servers

A **bastion** (jump host) is the only machine from which administrators reach the servers. One door to watch, one place to patch. If everyone logs in there with a shared account, it's one door without a camera.

**Privileged access management** products (PAM) go further: they hold the target passwords, connect the person without showing them, record the session and change the password afterwards. CyberArk, Delinea and BeyondTrust are examples. Newer products such as Teleport and Boundary issue short-lived access per person instead of managing passwords.

**Session recording** has honest uses: finding out what happened, training, proof for an auditor. Know the limits:

- It shows what was typed, not what a script did in the background.
- It can contain secrets and customer data, so it needs its own access rules and an end date.
- People must know about it. In many countries the staff representatives have a say.

And the PAM system itself becomes the best target in the house. It needs strong login, few administrators, its own backups and an emergency way around it.

### Shared passwords that can't be avoided

Some things know only one account: the root login of a cloud account, an old switch, the domain registrar. Put those in a team password manager or vault, with these rules:

1. The password is random and nobody knows it by heart.
2. Taking it out is logged with a name.
3. It's changed after each use, or at least when somebody with access leaves.
4. The second factor is a key in the safe, not one person's phone.

The Secrets and Configuration topic in the DevOps & Cloud track covers how applications get their secrets, and rotation without downtime. The point here is the company's view: who can read them all?

### Identities of machines

Machines and programs usually outnumber the staff many times over: certificates, API tokens, deploy keys, integrations, and now AI agents with access to mail and code. Each is a login without a person who would notice something odd.

Treat them like staff. Each has an owner, a purpose, the least rights and an end date. Prefer a login that the platform vouches for, without a stored secret. Where a token must exist, limit the addresses from which it works. A token that only works from one server is nearly worthless to a thief elsewhere.

Forgetting one is enough. After Okta's support system was broken into in October 2023, Cloudflare changed the thousands of credentials it thought were exposed. **One service token and three service accounts** were left out, because people believed they weren't in use. An intruder used them in November to enter the wiki, ticket and source code systems. Cloudflare then rotated more than 5,000 production credentials.

## In practice

### The key that six people share

This is a normal line from a server's SSH log:

```text
Accepted publickey for deploy from 172.21.0.2 port 54278 ssh2:
  ED25519 SHA256:Ex/sylMd...
```

The fingerprint names a key. If six people and a build server have a copy, the line names nobody. The public half sits in `authorized_keys` on every server, so removing one person means changing all of them. Usually nobody does.

**SSH certificates** solve this without a product. You make one signing key, the **certificate authority** (CA). Servers trust the CA instead of single keys. People get a signed note that says who they are, which accounts they may use, and until when.

### Signing for one hour

```bash
ssh-keygen -t ed25519 -f user_ca -C user-ca        # once, then guard it

ssh-keygen -s user_ca -I priya -z 4711 \
  -n deploy-shop -V -1m:+1h id_ed25519.pub
```

`-I` is the name for the log, `-z` a serial number, `-n` the **principal**, a label for what this person may do. `-V` starts one minute in the past, for clocks that differ a little. `ssh-keygen -L` prints, among other lines:

```text
Type: ssh-ed25519-cert-v01@openssh.com user certificate
Key ID: "priya"
Serial: 4711
Valid: from 2026-12-30T15:30:37 to 2026-12-30T16:31:37
Principals:
        deploy-shop
```

The signature is made from her **public** key. Her private key never leaves her laptop.

### What the server needs

```text
TrustedUserCAKeys /etc/ssh/user_ca.pub
AuthorizedPrincipalsFile /etc/ssh/principals/%u
AuthorizedKeysFile none
PasswordAuthentication no
KbdInteractiveAuthentication no
```

The file `/etc/ssh/principals/deploy` has one line, `deploy-shop`. So everybody with this label may log in as `deploy`, and no server has to know a list of people. A new colleague changes nothing on 200 machines. The file must not be writable for the group. Otherwise SSH ignores it and logs `bad ownership or modes`.

`AuthorizedKeysFile none` is the line that people leave out. In the test, an old plain key still logged in while that line was missing, right next to the shiny certificates. Set it last, when everybody has moved and the emergency way is tested.

Now the log answers the question. These are three logins in a test with OpenSSH 10.3 (lines wrapped, fingerprints shortened, times not shown):

```text
Accepted publickey for deploy from 172.21.0.2 port 41440 ssh2:
  ED25519-CERT SHA256:Ex/sylMd... ID priya (serial 4711) CA ED25519 SHA256:oP1yAY9z...

Refusing certificate ID "priya" serial=4711 signed by ED25519 CA
  SHA256:oP1yAY9z...: Certificate does not contain an authorized principal

Refusing certificate ID "priya" serial=4712 signed by ED25519 CA
  SHA256:oP1yAY9z...: Certificate invalid: expired
```

The second line was her try to log in as `root`. The third came after the end time.

One detail matters for leavers and for incidents: a session that was already open **stayed open** after the certificate had expired. The end date closes the door, not the room. To throw somebody out, end their sessions on the server as well.

### Taking a certificate back early

With one hour of life you rarely have to. For a real emergency there's a revocation list. Here it names the serial number of a later certificate, 4713:

```text
$ echo "serial: 4713" > revoked.txt
$ ssh-keygen -k -f revoked.krl -s user_ca.pub revoked.txt
Revoking from revoked.txt
$ ssh-keygen -Q -f revoked.krl id_ed25519-cert.pub   # serial 4713
id_ed25519-cert.pub (priya@laptop): REVOKED
```

Copy the file to the servers and point `RevokedKeys` at it. Restart or reload the server, and check with a real login that the revoked certificate is refused.

> [!WARNING]
> If `RevokedKeys` names a file that is missing or unreadable, SSH refuses **every** key. In the test, `sshd -t` reported no error for that configuration, and then nobody could log in. Copy the list first, change the configuration second, and keep one session open while you try.

### Who may sign

The CA's private key can now create an administrator for every server. Never keep it on somebody's laptop. In production a small service holds it. The person logs in there with the company login, and the service decides from their groups which labels they get, and signs for a few hours. Vault, OpenBao, step-ca and Teleport can do this.

So the chain ends where it should. Disable Priya in the directory, and she gets no new certificate. The last one runs out within hours, and sessions that are still open have to be ended by hand.

## Pitfalls and interview traps

> [!TRAP]
> **Approvals with nobody to approve.** Every administrator is only eligible, activation needs an approval, no approver is named, and by default the **active** administrators would approve. There are none. Microsoft warns that this locks you out of the whole tenant. Name at least two approvers, and keep the two emergency accounts permanently active.

> [!TRAP]
> **Counting role members.** The list shows who has the right today. Owners of strong applications, device management, backup and pipelines can take it. Count those too.

> [!TRAP]
> **Rotating a password and calling it done.** Sessions, tokens and certificates made with the old one live on until they end or are revoked. And if the intruder still has a way in, they read the new password as well.

> [!TRAP]
> **A vault that everybody can read.** Moving 400 secrets into one product is a gain only if each team sees its own. Otherwise you have built the best single place to steal from.

> [!TRAP]
> **Just-in-time without a fresh proof.** If one click in an open session activates the role, it stops honest accidents and leaves a session thief with one more click to make.

## Interview questions

### Q1. What is privileged access? Give examples that people forget.

Any right that can change other people's rights, stop a system for everybody, or read all data. The obvious ones are domain administrators, cloud administrators and root.

The forgotten ones matter more. The backup administrator can restore a copy of a system and read it. The device management team can run a script on every laptop, the chief executive's included. The owner of an application with strong rights can add a credential and act as it. A build pipeline can deploy to production, so anyone who can edit its file has that right too. And the help desk can reset passwords.

So I don't count role members. I ask who could become an administrator by this evening, and draw the paths. Then I remove arrows, starting with those that nobody can give a reason for.

### Q2. What is just-in-time access, and what does it not stop?

People don't hold strong rights all the time. They're allowed to activate them for an hour or a few, with a reason, a fresh proof and sometimes an approval. Then the right ends by itself.

It shortens the time in which a stolen account is dangerous, and it makes each use visible. If someone activates a role at 3 am, that's one clear event and not one more line among thousands.

It doesn't stop an attacker who sits in the person's session and activates the role as them. That's why I'd demand a new login with a security key at activation, from a managed device. It also doesn't stop damage during the active hour, and it doesn't cover paths around it, such as a pipeline with permanent rights.

So I'd start with the few roles that can do everything, and give each activation a visible message. Approval only where someone can really judge it.

### Q3. Six people and a build server share one SSH key for the user `deploy` on 200 servers. How do you get out of that?

Without locking anyone out, so in steps.

First I make it visible: log fingerprints and source addresses, to learn who really uses the key. Then the build server gets its own identity, because machines and people need different lives.

For the people I'd introduce SSH certificates. The servers trust one signing key, and each person gets a certificate for a few hours after the company login. The log then says "priya" and not only "deploy". When a leaver's directory account is disabled, there's no new certificate and the last one ends the same day. I still end open sessions, but I don't edit 200 machines.

I roll it out next to the old key. When a week passes without a login by the old key, I remove it everywhere and switch off `authorized_keys`, or the old way stays open.

If certificates are too much for a small team, separate keys per person, managed by a configuration tool, are a fair middle step. The unacceptable state is the shared key.

### Q4. How does an SSH certificate differ from a normal SSH key?

With normal keys, each server has a list of public keys that may log in. The list has no end dates and grows on every machine.

A certificate is the person's public key plus a statement: this is Priya, she may use these labels, valid until 16:31. A certificate authority signs it. The server only needs the authority's public key and a small file that says which labels fit which account.

So access is decided in one place at signing time, it ends by itself, and the name lands in the server's log. It also works the other way: the authority can sign the servers' host keys, and people stop clicking "yes" to unknown fingerprints.

The price is the signing key. Whoever has it can log in everywhere, so it belongs in a service or hardware, never on a laptop. You also need a way in for the day when that service is down.

### Q5. What is wrong with this offboarding step?

> "When an administrator leaves, we remove their public key from the bastion. All servers are reachable only from there."

It removes one way of several.

An open session on the bastion continues after the key is gone. Somebody has to end it. On the servers behind it, the person may have left their own key, or know the password of a shared account, and both still work from any other foothold inside.

They may hold other secrets too: a cloud access key, a token for the pipeline, a copy of the vault's emergency password. None of these passes through the bastion.

And "reachable only from there" is a claim I'd test. A forgotten VPN rule or a management tool usually offers another road.

A better step has a list: disable the central account, end sessions everywhere, remove personal keys on all servers with a tool, change the shared secrets this person could read, and check the log a week later for any use of the old names.

### Q6. After a break-in you must rotate secrets. In which order?

First I make sure that the intruder can't read the new ones. If they still sit on an administrator's laptop or in the vault, rotation just gives them fresh keys.

Then by what each secret opens:

1. The identity provider and its administrators, including emergency accounts and application credentials with strong rights.
2. The systems that hold other secrets: vault, pipeline, password manager.
3. Cloud keys and roles, with their live sessions ended.
4. Everything those systems could read, service by service.

I need a list of what the attacker **could** have read, not only what we saw. "We believe this one is unused" isn't a reason to skip it. Cloudflare left out one token and three service accounts after the Okta break-in of 2023, and an intruder used exactly those a month later.

I'd track it as a table with owner, time and proof: the old value was tried and refused. Without that last column people report "done" for a changed password and forget the token.

### Q7. Do you want to record the sessions of administrators? What speaks for it, what against?

For systems with money, health data or outside suppliers, yes. A recording settles what happened, and people work more carefully when they know. For a supplier who fixes the billing server at night it's nearly the only control I have.

Against it: recordings contain customer data and sometimes passwords, so they're a new sensitive store with its own access and deletion rules. Nobody watches 400 hours of video. And an experienced person can start a script that shows nothing.

So I'd limit it to a few systems and make it searchable by command, not only as a film. I'd review a small sample, and everything from suppliers. Staff must be told, and where there's a works council it takes part before we start.

And I'd never use it to measure how hard people work, because then they find ways around the recorded path.

### Q8. How do you protect the vault that holds all your secrets?

I assume that it will be the first target, and plan for three cases.

Theft from outside: login only through the company's identity provider with a hardware key, no access from the internet, each team sees only its own path, and applications log in as themselves, not with a master token.

A dishonest or tricked insider: reading many secrets in a short time raises an alert. The administrators of the vault manage it but can't read every path without leaving a trace. The log goes to a system that they don't control.

Loss: encrypted backups whose key isn't in the same place, and a restore that we've done. I'd test what happens to our services when the vault is down for an hour.

I'd also place a decoy secret in it, for example a cloud key without rights that nobody should ever use. When it's used, somebody has been reading. It costs almost nothing, and it has few false alarms.

### Q9. A developer needs production database access to fix customer problems, several times a week. How do you give it?

I ask what they do there. If most cases are "look up the state of an order", a small internal page with a log solves it better than any database login. That removes most of the need.

For the rest: read access on request, active at once, for two hours, with the ticket number as the reason. It goes to a copy of the data where that's enough, and personal columns are masked. The database sees a user with their name, made for this session.

Writing is another level. I'd want a second person, and the statement reviewed before it runs, because the usual accident is a missing `WHERE`, not a crime.

If access takes a day to get, people will keep a secret shortcut, so speed is part of the security. The most common reasons each month are the next features of the internal page.

### Q10. How would you handle AI agents that act with an employee's rights?

As a new kind of service account, with one extra problem: the agent reads text from outside, and that text can try to steer it.

I'd give each agent its own identity, never a copy of the person's session. So the log shows "agent for Amira" and not "Amira", and I can switch it off without touching her. It gets a short list of rights for its task. "Read this calendar" is fine, "everything Amira can do" isn't.

Actions that hurt need a person: sending outside the company, paying, deleting, changing rights. The person approves the concrete action, not a general permission.

Tokens are short-lived and can be revoked in one place. There's an owner and an end date, as for every machine identity.

Honestly, many companies find these agents only later, connected by staff with one click. So the first step is a list of which applications already have consent to read mail and files.

### Q11. You join a company with 60 people in the cloud's administrator group. You have three months. What's your plan?

Month one, I look without taking anything away. For each of the 60 I check what they really used in the last 90 days. Most need far less: reading, restarting one service, looking at logs. I create two emergency accounts and test them, since I'm about to change who can do what.

Month two, I offer something better before I remove something. Roles for the usual work of each team, and strong rights on request that arrive within a minute.

Month three, I remove people in groups, on a Tuesday, with a colleague ready to help. At the end four or five are left who can activate full rights.

I'd expect two kinds of resistance: fear of being blocked at night, and status. The first I solve with a fast emergency path and by showing numbers. The second needs their manager, and it helps if the most senior engineer gives up the right first.

> [!SENIOR]
> Say what you'd measure: permanent administrators from 60 to near zero, the median time to activate, and how often the emergency path was needed. If that last number rises, the roles are wrong, not the people.

### Q12. Your privileged access product fails at 2 am during an outage, and nobody can reach the servers. What should exist already?

An emergency path that doesn't depend on that product, and that we've used in an exercise.

For cloud servers: an emergency role in the cloud account, whose login doesn't pass through the same system, and the provider's console access to the machines. For our own servers: a local account per machine with a random password in a sealed place that works offline, or a pre-signed certificate in the safe.

Using it raises an alarm to several people, and the passwords or keys are changed the next day.

That night I'd use it without a long debate, tell the incident lead, and write down each command, because the recording is missing.

Afterwards I'd ask why one failure took both the service and the way to repair it. It should stand apart from what it's meant to rescue.

## Problem solving

### Problem 1: The printed list

A water supplier has 40 network devices and 25 servers. The administrator password of all of them is the same. It's on a printed list in two offices, and three former employees knew it. Budget: small. Two people run everything. What do you do in the first month?

#### Solution

**Week 1.** Check from where the devices' login pages can be reached. Limit them to a small management network or one jump host. That lowers the risk for all 65 at once, before a single password has changed. Look in the logs, where there are any, for logins from odd places.

**Week 2.** A team password manager with two owners and a printed emergency sheet in a safe. Change the passwords, a different random one per device, starting with firewalls, VPN and whatever controls the pumps. Test each new password **before** closing the old session. A device you can't reach any more is a night drive.

**Week 3.** Servers: Windows machines in a domain have a built-in way (LAPS) to get their own local administrator password, changed by itself. On Linux, one key per person and `sudo`.

**Week 4.** Central login for the devices that support it, with the local password as the emergency way. A rule: when somebody leaves, the passwords that they could read are changed the same day.

**What I'd leave for later:** a large PAM product. Two people would spend their year running it. Different passwords, a limited network and a short leaver list remove most of the risk.

### Problem 2: Who is in this file?

A pipeline deploys everything with one cloud key that has full rights. The company asks you who could use this key today. List the people and systems, and say what you'd change first.

#### Solution

**Who can use it:**

- Everybody who can change the workflow file and start it, often every developer with write access.
- Everybody who can change a script that the workflow calls, or a third-party action it loads.
- Administrators of the code platform and of the build machines.
- Whoever saw the key when it was created, and the laptop it was created on.
- Old logs, if a step ever printed it.

**First change:** remove the key's reason to exist. The pipeline proves its identity to the cloud with a short-lived token (OIDC), and the role accepts only this repository and the protected main branch. Then the key is switched off, not only deleted from the settings page.

**Second:** split the role. Deploying the shop doesn't need the right to create administrators. Identity and network changes get their own pipeline with a reviewer.

**Third:** protect the branch and the workflow files, so that one person alone can't change both the code and what is done with it.

**Proof:** try from another branch and from a laptop with the old key. Both must fail, and both tries must be visible in the cloud's log.

## Recap

- Count everybody who can **become** an administrator: app owners, device management, backup, pipelines, help desk.
- Separate accounts for administration, and a separate machine for the few strongest.
- Just-in-time rights shorten the danger. The activation needs a fresh, strong proof.
- SSH certificates put a name and an end into server access. Open sessions outlive them.
- Switch `authorized_keys` off at the end, and never point `RevokedKeys` at a file that isn't there.
- Recording is for a few systems, announced, with an end date.
- Machines and agents need an owner, few rights and an end date, like staff.
- After a break-in, rotate what could have been read, and prove that each old value is refused.
- An access product needs an emergency path that doesn't depend on it.
