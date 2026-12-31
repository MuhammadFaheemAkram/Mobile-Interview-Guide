---
title: Controls and Defence in Depth
summary: "What a control really promises, why five layers can be one, how least privilege and zero trust look across a whole company, and what changes once you assume that somebody is already inside."
level: core
tags: [cyber-security, controls, defence-in-depth, zero-trust, least-privilege]
checked: 2026-12-30
---

## Overview

The slide for the management meeting shows five shields, one behind the other: firewall, mail filter, endpoint protection, log server, backup. "Defence in depth", says the title. A new colleague asks one question: who can switch each of them off? A day later there is a small table.

```text
control               who can switch it off
firewall              it-admin
endpoint protection   it-admin
mail filter           cloud-admin
log server            it-admin
backup server         it-admin
```

Whoever has the password of `it-admin` can open the firewall, stop the protection on every laptop, clear the logs and delete the backups. Four of the five shields depend on one password.

A **control** is anything that makes a bad event less likely, visible, or less harmful. It can be a product, a setting, a rule for people, or a locked door. **Defence in depth** means that when one control fails, another one, which fails for a different reason, still stands.

Interviewers ask for the vocabulary first: confidentiality, integrity, availability, preventive and detective. Then they give you a company and some money and ask what you would put where. They listen for whether you know how each control breaks.

## How controls work together

### What you protect: three words and one more

Security people describe harm with three words, the **CIA triad**.

| Property | Broken when | Example in a company |
| --- | --- | --- |
| Confidentiality | The wrong person reads it | Salary list copied |
| Integrity | It is changed and nobody knows | Supplier's account number replaced |
| Availability | It isn't there when needed | Warehouse system encrypted |

They pull against each other. Encrypting a disk helps confidentiality, and a lost key ends availability.

Companies tend to protect confidentiality and forget the other two. Ask a bakery chain which hurts more: a stolen recipe, or four days without orders? In a hospital or a factory there is a fourth word, **safety**. A control must never stop a ventilator or a machine's emergency switch.

### Three kinds by time, three by form

By **time**, seen from the bad event:

- **Preventive:** stops it. A second factor at login, a closed port.
- **Detective:** shows it. An alert for a new administrator, a daily count of the till.
- **Corrective:** limits and repairs. Cutting off a laptop, restoring a backup. Some lists add recovery, or deterrent: a sign that puts people off.

By **form**: technical (a setting), organisational (a rule, a training, a second signature) and physical (a door, a camera).

A **compensating control** is a replacement when the right one isn't possible. An old laboratory machine can't be patched, so it sits alone in a network segment where only two computers may talk to it. A good one reduces the same risk, and has an end date.

Many companies buy prevention and stop there. Then the first failure is silent. For each important risk, try to have at least one control of each kind.

### Three questions for every control

"We have multi-factor login" is a sentence about buying. Ask three things:

1. **Design:** would it stop this attack if it worked? A code by text message doesn't stop someone who talks the code out of the user.
2. **Coverage:** where is it missing? 96% of laptops with protection means that an attacker needs one of the other 4%.
3. **Operation:** does it work today, and how would we notice if it stopped?

Controls decay. An exception for one supplier stays for years. An agent stops after an update. A log source goes quiet and nobody misses it. So every control needs an owner and a small regular test: restore one server, try one blocked login, delete one test account and see whether anyone calls.

> [!SENIOR]
> Watch the control with the same care as the service. "Number of machines that reported to the endpoint console in the last 24 hours, divided by the machines in the inventory" is a graph with an alert. Without it, a silent agent looks like a quiet day.

### Layers must fail for different reasons

If three layers each let 10% of attacks through, and they fail independently, one attack in a thousand passes all of them. The condition in the middle of that sentence is easily forgotten. A simulation with a shared cause, one stolen admin login that turns off everything:

```text
shared cause   0%: 0.10% get through
shared cause   1%: 1.11% get through
shared cause   5%: 5.16% get through
```

With only a 1% chance of a shared failure, the result is eleven times worse, and the quality of the three layers hardly matters any more. So separate what you have before you buy a fourth layer.

Common shared causes in companies:

- one administrator account, or one directory, that rules all tools,
- one network where the backup server stands next to the desktops,
- one supplier for mail, login and files, plus security from the same console,
- one person who knows how it works.

```mermaid
flowchart TD
  A["Stolen password"] --> B{"Passkey needed?"}
  B -->|no| C["One laptop"]
  B -->|yes| S["Stopped"]
  C --> D{"Admin rights here?"}
  D -->|yes| E["More machines"]
  D -->|no| T["Stays small, alert"]
  E --> F{"Backups separate?"}
  F -->|no| G["Company stands still"]
  F -->|yes| H["Bad week, restore"]
```

The last question decides between a bad week and a company that stands still, and it is often the cheapest one to fix.

### Least privilege across a whole company

In code, **least privilege** means that a service may do only what it needs. In a company the same idea has five places, and each has another owner.

| Place | Usual state | Better |
| --- | --- | --- |
| Laptops | Everybody is local admin | Admin rights on request, for an hour |
| Admins | One account for mail and servers | A second account, only for admin work |
| Network | Every desk reaches every server | Only the few paths that are used |
| Data | "Everyone" may read the shared drive | Folders by team, reviewed yearly |
| Suppliers | VPN into everything, always on | One system, opened when needed |

Why is it rare? Because rights are given on a busy day and nobody has a reason to take them back. The person who changes teams keeps the old ones. The old ERP system, the software that runs orders and accounts, "needs" administrator rights because its installer said so in 2014. And taking a right away creates a complaint today, while leaving it creates a risk some day.

So begin where one stolen account does the most harm: domain and cloud administrators first, then help desk, then finance, then the rest. A help desk that can reset any password can become any person, the director included.

### Zero trust in plain words

For years, companies protected the edge. Outside was bad, inside was good, and being on the office network counted as a kind of pass. Then work moved home, applications moved to the cloud, and intruders learned to get inside.

**Zero trust** drops one assumption: being on the network proves nothing. Each access to an application is decided on its own, by three facts: who is this, on which device, and what do they want to reach? The answer is yes for this application and this session, and it can be taken back.

NIST describes it in SP 800-207, from 2020 and still the reference. Three parts do the work:

```mermaid
flowchart LR
  U["Person and device"] --> P["Gate"]
  P -->|yes| A["Application"]
  P -->|asks| E["Decision"]
```

- The **policy engine** decides, from identity, device state, the application's needs and signals such as an unusual place.
- The **policy administrator** carries the decision out, for example by issuing a short session. Together they are the "Decision" box.
- The **policy enforcement point**, the "Gate", opens or closes the connection.

It isn't a product, and nobody is ever "done". It also doesn't mean that the firewall goes. A sensible start: strong login everywhere, device state for sensitive applications, then the old VPN replaced one application at a time. CISA's maturity model gives a map for this, with five areas: identity, devices, networks, applications, data.

What makes it hard is old systems. A machine controller from 2009 can't ask who you are. It goes behind a gate, in a small network of its own.

> [!NOTE]
> **Coming from mobile or backend:** you already do this in an API. You check the token on each request and don't trust a call because it comes from your own cluster. Zero trust asks the same of the printer, the wiki and the payroll system.

### What "assume breach" changes

**Assume breach** is a habit of planning: act as if somebody is already inside, on an ordinary laptop, with an ordinary account. In Mandiant's cases of 2025, intruders were inside for a median of 14 days before anyone noticed.

It changes the questions. "How do we keep them out?" becomes:

- What can they reach from that laptop in one hour?
- Which of their steps would we see, and who would be told at night?
- What could we cut off within 15 minutes, and does that person have the right to do it?
- What still works when the login system is down?

And it moves money: some from the edge to the middle, to separate admin accounts, logs, and tested restores. Prevention still pays best against the mass of simple attacks.

## In practice

### Count what one login can destroy

The table from the start, with the kind of each control added, as `controls.csv`:

```text
control,kind,admin_login
firewall,prevent,it-admin
endpoint protection,prevent,it-admin
mail filter,prevent,cloud-admin
log server,detect,it-admin
backup server,recover,it-admin
```

```python
import csv
from collections import defaultdict

with open("controls.csv", newline="") as f:
    controls = list(csv.DictReader(f))
by_login = defaultdict(list)
for c in controls:
    by_login[c["admin_login"]].append(c)

for login, group in by_login.items():
    left = [c for c in controls if c["admin_login"] != login]
    print(f"lose {login}: {len(group)} of {len(controls)} controls go")
    for kind in ("prevent", "detect", "recover"):
        names = [c["control"] for c in left if c["kind"] == kind]
        print(f"  {kind:8} left: {', '.join(names) or 'NOTHING'}")
```

```text
lose it-admin: 4 of 5 controls go
  prevent  left: mail filter
  detect   left: NOTHING
  recover  left: NOTHING
lose cloud-admin: 1 of 5 controls go
  prevent  left: firewall, endpoint protection
  detect   left: log server
  recover  left: backup server
```

The two lines with `NOTHING` are the plan for next month. Give backup and logs logins of their own that aren't in the company directory, protected with a hardware key. Send a copy of the logs to a place where even its administrator can't delete them early.

### One risk, three kinds of control

A matrix for "somebody takes over an employee's mailbox".

| Kind | Control | How we know it works |
| --- | --- | --- |
| Preventive | Passkey for all staff | Share of logins without one, weekly |
| Preventive | No automatic forwarding outside | Test rule, monthly |
| Detective | Alert: new inbox rule after odd login | Test mailbox, monthly |
| Corrective | End sessions, remove rules, in 15 minutes | Drill, twice a year |
| Preventive, for the money | Call back before an account number changes | Sample of ten payments |

The last row is organisational and costs a phone call. It stops the fraud even when the mailbox is already lost, which is what makes it a real layer.

### An access decision you can read

Zero trust sounds abstract until you write the decision down. This is a teaching model of what a policy engine does; real products have the same questions in their settings pages.

```python
def decide(r) -> str:
    if not r.person_in_group:
        return "deny: not your application"
    if r.login not in ("code", "passkey"):
        return "deny: a second factor is needed"
    if r.sensitive and r.login != "passkey":
        return "step up: sign in with a passkey"
    if r.sensitive and not (r.device_managed and r.device_patched):
        return "deny: needs a managed, patched device"
    return "allow for 60 minutes"
```

Three requests by the same person, who belongs to both groups:

```text
payroll, office PC, code:      step up: sign in with a passkey
payroll, office PC, passkey:   deny: needs a managed, patched device
lunch menu, own phone, passkey: allow for 60 minutes
```

The office PC sits in the office, on the office network, and is refused, because it misses updates. The network isn't in the function at all. Location may still be a warning sign, but not the reason for a yes.

Two questions remain for the design review. What happens if the device service gives no answer? For payroll: no access, plus an emergency path. And how fast does a "yes" end when the person is dismissed? Here, up to 60 minutes, unless sessions can be cut.

## Pitfalls and interview traps

> [!TRAP]
> **Counting products as layers.** Five tools with one administrator, one console or one network can fail together. Before you say "in depth", ask what single event takes out more than one of them.

> [!TRAP]
> **"Zero trust means we trust nobody."** It is about not trusting the network location. People and devices are trusted after they have shown who they are, for one application and a limited time. Staff who hear "we don't trust you" will work against it.

> [!TRAP]
> **Selling zero trust as something to buy.** It is an architecture and takes years. Without good identity data and an inventory of devices, a vendor's gateway has nothing to decide with.

> [!TRAP]
> **Forgetting availability and people.** A control that locks nurses out or adds ten minutes to each delivery will be bypassed with a shared password. Then you have the cost and not the protection.

## Interview questions

### Q1. What is the CIA triad? Give an example of each from an ordinary company.

CIA stands for three properties we protect. Confidentiality: only the right people can read something, for example the salary list. Integrity: data isn't changed without permission, or at least we notice it. A classic case is a supplier's bank account number that somebody replaced, so the next payment goes to a criminal. Availability: systems are there when needed, such as the warehouse software at six in the morning.

I use it as a checklist, because people think of secrecy first. For many companies, the most expensive case is availability, when everything is encrypted for two weeks. For a finance team it's integrity.

The three can disagree. Strong encryption protects secrecy, and losing the key destroys availability. So I ask the owner which one matters most for this system, and I choose controls from that. In hospitals and factories I add safety, because a security measure must not put a person in danger.

### Q2. Explain preventive, detective and corrective controls, using ransomware as the example.

A preventive control stops the event. Against ransomware: fast patching of machines that face the internet, login that can't be phished, and no administrator rights on normal laptops.

A detective control shows that something is happening. An alert when one server logs in to thirty others within minutes, when endpoint protection is switched off, or when backup jobs are deleted. All of these usually come before the encryption.

A corrective control limits and repairs the damage. We can isolate a machine with one click, and we have backups that the attacker can't delete, with a restore that we have practised.

I want all three, because each has a weak side. Prevention fails silently. Detection is worth nothing if nobody is told at night. And a backup brings back the systems, but it doesn't bring back data that was already copied and may be published.

### Q3. What is wrong with this design?

```text
Layer 1: firewall            admin: CORP\it-admin
Layer 2: endpoint protection admin: CORP\it-admin
Layer 3: log server          admin: CORP\it-admin
Layer 4: nightly backup      admin: CORP\it-admin
```

All four layers depend on one account, so one stolen password removes all of them. An intruder with it can open the firewall, stop the protection, clear the logs and delete the backups, in that order. These look like four layers and are really one.

I'd fix it from the bottom. First the backup: its own login, outside the company directory, with a hardware key, and at least one copy that can't be changed for some weeks. That decides whether we survive. Second the logs: a copy to a separate system that `it-admin` can't delete from, so we can still see what happened. Third, split the account by task and person, and use it only from an admin workstation.

Then I'd test it. I take the rights of `it-admin` on paper, or in an exercise, and ask what still stands. I'd also add an alert for each change to these systems, because honest changes there are rare.

### Q4. What does zero trust mean, and what is it not?

It means that being on the company network gives nobody access. Every access to an application is decided separately: who is the person, how did they log in, is the device ours and healthy, and may this person use this application? The yes counts for one session and can end early.

NIST describes a policy engine that decides, a policy administrator that sets up or ends the session, and an enforcement point in front of the application. In practice, that's the identity provider with its access rules, device management, and a gateway or the application's own login.

It isn't a product, and it isn't "no more firewalls". Segments still help, above all for old systems that can't check a login. It also isn't finished on a certain day. I'd describe progress in applications: these twelve now check person and device, these thirty still trust the network, and here's the order in which we move them.

### Q5. How would you start with zero trust in a company of 400 people with an old VPN?

With facts and one pilot. I'd list the applications, who uses them, and how each one checks the login. Some will already use single sign-on, and a few old ones will trust everybody on the network.

Step one is identity: one directory, passkeys or another phishing-resistant login for all, starting with administrators and finance. That helps even if the project stops there. Step two is devices: we can only ask for a healthy device if we know our devices, so device management comes before device rules.

Step three is a pilot. I take one web application with patient users and put it behind an access gateway that checks person and device, and remove its VPN rule. We learn what breaks. Then we go on application by application. Old systems get a small network segment and a gate in front.

I'd run new rules in report mode first. And I'd tell management that it takes years, with a benefit after each step.

### Q6. How do you apply least privilege in a company where everybody has been a local administrator for ten years?

Not on one Monday for everyone. First I find out why they need it. Usually it's a handful of reasons: installing printers, updating one old program, developers with their tools. I record for a month which actions really used admin rights.

Then I remove the reasons. Common software goes into a self-service catalogue. The old program gets a fixed folder permission in place of full rights. For the rest, people can ask for admin rights for an hour with a reason, and it's logged.

I start with a friendly team, then offices, then the difficult groups such as developers, who may get a separate machine or a separate account. The help desk must know the plan.

Domain and cloud administrators come before all of this. There are few of them, and their accounts do the most harm. And I'd measure tickets and time lost, so that I can show management it's bearable, or fix it if it isn't.

### Q7. Three controls each stop 90% of attacks. Is it right that together they stop 99.9%?

Only if they fail independently, and that's rarely true. Then the chance that an attack passes all three is 0.1 times 0.1 times 0.1, one in a thousand.

In reality they share causes. The same administrator account may control all three. They may come from one supplier with one update. Or the attack comes from a direction where none of them looks: a valid login passes the mail filter, the virus scanner and the firewall together. Even a 1% chance of a shared failure makes the result more than ten times worse than that.

So I don't multiply. I take three or four realistic attack paths and check, for each, which control would act and what would switch it off. If one event removes two controls, I separate them before I buy another.

### Q8. What does "assume breach" change in practice for a security team?

It changes where we look and what we practise. We plan as if someone already sits on one normal laptop with one normal account.

First, we limit what that laptop can reach: no direct path to servers it doesn't need, no shared local admin password, no administrators logging in there. Second, we look inside and not only at the border: logins between machines, new admin rights, stopped agents, large uploads. Third, we prepare the reaction. The person on duty can isolate a machine and end all sessions of an account without asking for permission at 3 am, and knows whom to call.

And we test it. Once or twice a year somebody starts from a normal laptop, with permission, and tries to reach a named target, and we compare what they did with what we saw.

It doesn't mean giving up on prevention. Patching and strong login stop most attacks cheaply, so that the team has time for the few that get through.

### Q9. A machine in production can't be patched any more. What do you do?

First I ask why and for how long. Sometimes "can't" means that the supplier wants money for the update. If it's true, for example a laboratory device with a fixed system, I look for compensating controls that reduce the same risk.

The main risk is that somebody reaches it over the network. So it goes into its own segment, and only the two computers that need it may connect, on the needed ports. It gets no internet access and no use as a normal PC. If possible, a gateway in front does the login. I record all connections and alert on any new partner, which is easy because the traffic is so regular.

Then I write it down: the risk, the owner in the business, the measures, and an end date with a replacement in the budget. Without the date, this exception will outlive all of us.

### Q10. How do you prove to a sceptical director that your controls work?

By showing tests and not a list of products. I'd pick five controls that matter most to the business and show for each: when we last tested it, what happened, and where it's missing.

For example: "We restored the order system in May. It took 11 hours, the target is 8." "In March a tester started from a normal laptop. We noticed on day two, and that was too late, so we changed these two things." "Endpoint protection reports from 388 of 402 machines. These 14 are missing, and this is the plan."

The bad numbers are important. A director who only sees green stops believing it. I'd also bring one independent view, such as an external test.

And I'd say what the controls don't cover. "If a supplier with access is hacked, we'd probably see it late." That makes the rest credible, and it often opens the talk about the next budget.

### Q11. During an incident, the endpoint protection console shows all machines green, but a server is being encrypted. What are possible explanations?

The console shows what reported in, and that isn't the same as what's true. I can think of four explanations.

The server isn't in the console at all. It was never enrolled, and a missing machine doesn't turn red. So I compare the console with the inventory. Second, the agent was stopped or removed, and the console shows the last state for hours before it notices. I look at the last contact time. Third, there's an exclusion: someone excluded a folder or a program for performance reasons. Fourth, the encryption runs on another machine that writes to this server over a file share, so the server itself does nothing suspicious.

At that moment I act before I explain. I cut the network of the server and of any machine that writes to it, and don't switch them off, because the memory is evidence. Only if I can't cut the network, I power them off.

Later we add an alert for machines that stop reporting.

## Problem solving

### Problem 1: Spend 20,000 euros at a driving school chain

A chain with 45 staff in nine branches has a cloud office suite with passwords only, laptops where everybody is local admin, a file server with a nightly copy to a disk in the same room, and one part-time IT person who uses one account for everything. There is a firewall in each branch. What do you do with 20,000 euros and ten days of that person's time? Say what you leave out.

#### Solution

Think of two likely cases: a stolen office login, and extortion through the file server.

1. **A second account for the IT person, used only for administration.** No money, half a day.
2. **Two hardware keys per person for the office suite, and old login methods switched off.** At about 30 euros a key, that is under 3,000 euros and three days of work.
3. **A backup outside the room and outside the normal login**, with copies that can't be deleted for 30 days, and one full restore test. Suppose 3,000 euros a year. Two days.
4. **Endpoint protection with a service that watches it day and night.** Suppose 60 euros a machine a year, about 3,000 euros. One day.
5. **Remove local admin rights** with the remaining days, branch by branch.

About 9,000 euros in the first year. Keep part of the rest for an outside check after six months and for help on the day something happens.

Left out on purpose: new firewalls, a log platform, a certificate. Now there is something preventive, detective and corrective for both cases, and no single account removes all of it, provided that the backup and the protection service have their own logins.

### Problem 2: Find the layers that aren't there

A clinic writes: "Patient records are protected by the building's access cards, the clinic network, a VPN for home work, and the password of the record system." A temporary doctor's laptop is stolen from a train, unlocked. Which layers still stand, and what would you change with little effort?

#### Solution

Walk through the four. The access cards protect the building, and the laptop isn't there. The network and the VPN are one layer, and if the VPN connects by itself with a saved password, it is already open. The password of the record system may be saved in the browser. So possibly nothing stands.

Little effort, in this order:

- **Today:** a phone number for lost devices that works at night, and a person who can end sessions, block the device and disable the account in minutes.
- **This week:** screens lock after a few minutes, disks are encrypted, and saved passwords for the record system are switched off.
- **This month:** the record system asks for a passkey, with a fresh check for exports. That is a layer the laptop alone can't pass, if the key needs a finger or a PIN.
- **Later:** the record system checks the device, so a machine reported as lost is refused.

Would anybody notice 400 records opened at night by a doctor who works days? If not, that alert is the next job. And the loss itself has to be assessed as a possible data breach, so call the data protection officer the same day.

## Recap

- A control makes a bad event less likely, visible, or less harmful. Name which.
- Confidentiality, integrity, availability, and safety where machines touch people.
- For each important risk: something that prevents, something that shows, something that repairs.
- Ask about design, coverage and operation. Controls decay without an owner and a test.
- Layers count only if they fail for different reasons. One admin login can remove several.
- Give backups and logs a separate login first.
- Least privilege starts with the few accounts that can do the most harm.
- Zero trust: the network location proves nothing. Decide per application by person, device and need.
- Assume breach: ask what one normal laptop can reach, who would see it, and who may cut it off.
