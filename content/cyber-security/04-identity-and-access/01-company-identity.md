---
title: Company Identity
summary: "One directory, one login and a few rules that decide who gets in from where: how a company runs them, how to test a rule before it locks everybody out, and who holds the emergency key."
level: core
tags: [identity, single-sign-on, conditional-access, passkeys, zero-trust]
checked: 2026-12-30
---

## Overview

The rule sounds reasonable: every person, every application, only from a laptop that the company manages. It's switched on at the end of a video call. Twenty minutes later the administrator who saved it wants to change one word, and the page doesn't open any more:

```text
17:41:08  admin-ines   Admin portal   0      success
17:44:52  policy "Managed devices only" changed: off -> on
18:05:10  admin-ines   Admin portal   53000  DeviceNotCompliant
18:07:33  admin-karl   Admin portal   53000  DeviceNotCompliant
```

The administrators work from separate laptops that were never enrolled in device management. So nobody can open the page where the rule is switched off again. Microsoft's own troubleshooting page warns about exactly this combination: all users, all resources, compliant device.

**Company identity** means one list of people (the **directory**), one place where they log in (the **identity provider**, IdP), and rules that decide at each login. Mail, payroll, source code and the cloud all trust its answer.

You can check a login well in one place and close an account once. It's also a large target, and one wrong setting reaches everybody.

Interviewers ask how you'd set this up for a few hundred people, what the rules look like, how you'd avoid the lockout above, and what happens to the accounts that belong to no person.

## How it works under the hood

### From the staff list to the application

```mermaid
flowchart TD
  A["HR system: who works here"] --> B["Directory: people, groups"]
  B --> C["Identity provider: login and rules"]
  C -->|signed statement| D["Mail, payroll, code, cloud"]
  C -->|create, disable| D
```

Four jobs, often done by two or three products:

- **The HR system** knows who works here, since when and for whom. It's the source for staff, because their salary depends on it.
- **The directory** turns that into accounts and groups. Microsoft Entra ID, Okta and Google Workspace are common examples. Many older companies also run Active Directory on their own servers and copy accounts from there to the cloud.
- **The identity provider** checks the login and hands each application a signed statement. The Single Sign-On topic in the App & API Security track shows that exchange from the application's side.
- **Provisioning** creates and disables accounts inside the applications, usually through the SCIM protocol.

People should get rights through **groups**, not one by one. "Works in accounting" puts Amira into a group, and the group opens the accounting tool. When she changes team, one line changes. A right given directly to a person is a right that nobody will find later.

### A login that can't be passed on

A password plus a code stops a stolen password list. It doesn't stop a fake login page that passes both on to the real one within seconds. The Multi-Factor topic in the App & API Security track explains why.

For a company, the target is therefore **phishing-resistant** login: a passkey, a security key, Windows Hello for Business, or a certificate on a smart card. The browser or the card signs for one exact address, so a fake page gets nothing useful.

Two kinds of passkey matter here:

| Kind | Where the key lives | Good for |
| --- | --- | --- |
| Synced | In the person's password manager, on all their devices | Most staff |
| Device-bound | In one security key or one phone app | Administrators |

A company can demand **attestation**: proof of which model of key was registered. In Entra that works only for device-bound passkeys, so turning it on shuts out synced ones.

Codes by text message are on their way out here. Microsoft ends its own SMS and voice codes for Entra on 1 February 2027, and on 1 July 2027 for global administrators and guests.

### Rules at the door

The better products let you write rules that look at more than the proof. Microsoft calls this **Conditional Access**, others say sign-on policies or context-aware access. Each login answers the same questions:

- **Who** is it? A member of staff, an administrator, a guest?
- **What** do they want to open?
- **From which device**, and does the company manage it?
- **How** did they prove who they are?
- **What is odd?** A new country, an address known from attacks, a token that behaves strangely.

The answer is allow, ask for more, or block. In Entra, every rule that matches a login must be satisfied, and a block wins over everything. There is no order from top to bottom as in a firewall, so a "softer" second rule never cancels a strict one.

This costs money: in Entra, Conditional Access needs at least the P1 licence. Without it a company has Microsoft's **security defaults**, a free fixed set that is either on or off, with no exceptions.

A sensible first set for almost any company has five rules:

1. Phishing-resistant login for administrators at once, and for everybody by a date.
2. Block old mail protocols that know only a password.
3. Block the **device code flow**, a login meant for screens without a keyboard, except for named meeting rooms.
4. A managed device for finance, source code, production and administration.
5. Registering a new login method only from a managed device, or with a short-lived pass from the help desk.

The fifth is often forgotten. If a stolen password is enough to add a new phone, the attacker brings their own second factor.

### What "managed device" proves

A **managed** device is enrolled in a system that sets its rules: screen lock, disk encryption, updates, protection software. **Compliant** means that it met those rules at its last check.

This is the strongest addition to a good login, because an attacker with a perfect copy of the credentials still sits at the wrong computer. It also keeps company data off private machines.

It doesn't prove that the laptop is clean. Malware running as Amira on Amira's compliant laptop passes every check. And "last check" can be hours old.

> [!NOTE]
> **Coming from mobile or backend:** the closest thing you know is app attestation. It tells the server which kind of client is asking, not that its user is honest. You combine it with a login and with limits on the server, and never use it alone.

### Zero trust, in one paragraph

NIST describes **zero trust** in SP 800-207: no device or network is trusted because of where it is, access is given for one session and with the least rights, and the decision uses identity, device state and behaviour. The rules above are that idea applied to login. The office network stops being a reason to let somebody in.

### The emergency key

**Break-glass accounts** exist for the day when the normal way in is broken: a wrong rule, a failed identity provider, an administrator who left with the only key. Microsoft's guidance for Entra is a good checklist anywhere:

- At least **two**, in the cloud only, with no link to the company's own servers.
- The highest role, permanently active, so that no approval stands in the way.
- A security key or certificate, of another kind than the administrators use every day.
- Excluded from the rules that could lock you out.
- The keys kept in separate safe places, such as two safes in two buildings.
- An alarm on **every** use, and a test every 90 days and after each change of staff.

"Excluded from the rules" doesn't mean "password only". Microsoft enforces MFA for its admin portals without exception, and these are your most powerful accounts. Give them a key.

### Accounts that belong to no person

Scanners send mail. A nightly job copies invoices. Each has a **service account**: a login for a program. They tend to have a password from years ago, wide rights, no second factor and no owner.

The better forms, from best to worst:

| Form | Secret | Use it when |
| --- | --- | --- |
| Workload identity | None: the platform vouches for the job | It runs in a cloud, cluster or CI system |
| Managed service account | Windows changes it by itself, every 30 days by default | A service on Windows servers |
| Certificate or key in a vault | One, with an owner and an end date | An outside product needs it |
| User account with a password | One, known to several people | Only until you have replaced it |

A normal user account in a script also breaks, sooner or later: rules for people apply to it. Since October 2025 Microsoft has been demanding MFA for changes through the Azure command line and APIs. Managed identities and service principals (accounts for programs) aren't affected. People's accounts in scripts are.

## In practice

### Try the rule on yesterday's logins

Never learn from the first morning what a rule does. Entra has a **report-only** mode, which records what would have happened. The idea is simple enough to write down, and the code shows how rules combine:

```python
POLICIES = [
    {"name": "P1 strong login", "groups": {"all"}, "apps": {"*"},
     "need": {"phishing_resistant"}},
    {"name": "P2 managed device", "groups": {"all"}, "apps": {"*"},
     "need": {"managed_device"}},
    {"name": "P3 no device code", "groups": {"all"}, "apps": {"*"},
     "flow": "device_code", "need": None},        # None: block
]
EXCLUDED = {"breakglass-1", "breakglass-2"}


def applies(policy, login):
    return (policy["groups"] & login["groups"]
            and ("*" in policy["apps"] or login["app"] in policy["apps"])
            and policy.get("flow", login["flow"]) == login["flow"])


def failures(login):
    """Every policy that matches must be satisfied. An empty list lets it in."""
    if login["user"] in EXCLUDED:
        return []
    return [p["name"] for p in POLICIES if applies(p, login)
            and (p["need"] is None or not p["need"] <= login["has"])]
```

One made-up working day of a company with about 450 people, run through it:

```text
467 sign-ins, 54 would be blocked
  34 P2 managed device
  21 P1 strong login
   2 P3 no device code
admins:
  admin-ines -> P2 managed device
  admin-karl -> P2 managed device
```

The three lines add up to 57, because the scanner and two meeting rooms fail two rules each. This list is the real project plan. Thirty-one people read mail on phones that nobody manages. Eighteen still use a code from an app for payroll. One scanner logs in like a person. And the last two lines are the lockout, found on paper.

One day isn't enough. Month end, quarter end and the people on leave are missing, so watch for several weeks.

### The same rule in Entra's own format

Rules belong in Git, with a review, like any other change that can stop the company:

```json
{
  "displayName": "Strong login for administrators",
  "state": "enabledForReportingButNotEnforced",
  "conditions": {
    "clientAppTypes": ["all"],
    "applications": { "includeApplications": ["All"] },
    "users": {
      "includeRoles": ["<role ids>"],
      "excludeGroups": ["<break-glass group id>"]
    }
  },
  "grantControls": {
    "operator": "OR",
    "authenticationStrength": { "id": "<phishing-resistant strength>" }
  }
}
```

Look at two fields first in every review. `state` is report-only here and becomes `enabled` later. `excludeGroups` is a hole by design, so ask who can add members to that group. If the help desk can, the help desk can switch off your strongest rule for anybody. Send an alert on each change of its members.

### A rollout that survives Monday

1. Write down the break-glass accounts, and log in with one **today**.
2. Report-only for a few weeks. Fix what the list shows.
3. Switch on for the security team, then one friendly department, then the rest in groups.
4. Keep a second administrator logged in, on another device, while you switch.
5. Tell the help desk a day before, with the exact error text that people will see.

## Pitfalls and interview traps

> [!TRAP]
> **"We have MFA everywhere."** Ask what "everywhere" means. Old mail protocols, service accounts, the VPN with its own user list and the local administrator of a purchased tool are often outside. Count logins without a second factor in the log instead of trusting the settings page.

> [!TRAP]
> **Excluding the office network from the rules.** "They're in the building, so skip the second factor" gives an attacker with one infected laptop, or one guest at a wall socket, a free pass. Use a location to ask for more, not for less.

> [!TRAP]
> **A break-glass account that nobody has tried.** The safe's code left with a colleague, or a clean-up job for inactive users disabled the account. A test every 90 days finds both.

> [!TRAP]
> **Single sign-on on, old password door still open.** The application accepts the company login **and** the local password from before. Switch the local one off for everybody except one emergency account with an alarm.

> [!WARNING]
> The identity provider's administrators, and any server that copies accounts into it, can become anybody in the company. Protect them as you protect the domain controllers.

## Interview questions

### Q1. Why does a company want one identity provider, and what risk does that create?

One place to log in means one place to do it well. I can demand a passkey and a managed device once, and forty applications get it. When somebody leaves, one switch closes the door to new logins. And all logins are in one log, which is what I need during an incident.

The price is concentration. Whoever controls the identity provider can become anyone, and an outage stops the company. A wrong rule reaches everybody within minutes.

So I treat it as the most critical system we have: few administrators with hardware keys and separate accounts, rule changes reviewed like code, two tested emergency accounts, and its log exported somewhere that those administrators can't delete.

I still clearly prefer it to forty separate passwords, where the weakest of forty systems decides.

### Q2. What is conditional access? Name the first rules you would write.

It's a set of rules that the identity provider checks at each login: who, to what, from which device, proved how, and is something odd. The result is allow, ask for more, or block.

My first rules: phishing-resistant login for administrators now and for all staff by a date. Block old protocols that accept only a password. Block the device code flow, with named exceptions. Demand a managed device for finance, code and production. And protect the registration of new login methods, because otherwise a stolen password can add its own second factor.

I'd exclude two emergency accounts from the rules that could lock us out, and start each rule in report-only mode.

I'd keep the number small. With forty rules and nested groups nobody can predict a result, and exceptions hide. If I can't explain on one page who gets in from where, I'd clean up before adding anything.

### Q3. How would you bring phishing-resistant login to 500 employees?

I start with the people who can do most damage: administrators, finance, the help desk, executives. They get two security keys each, one as a spare. That's a few dozen people and a few weeks.

For the rest I'd use synced passkeys or the login built into their laptop, such as Windows Hello. No hardware to ship, and people already know the gesture.

The hard parts are around it. Somebody without a phone or on a shared terminal needs a key on a lanyard. A new starter has no credential yet, so HR and IT hand over a short-lived pass after checking an ID. And the lost-key process must be as strong as the login, or the attacker simply calls the help desk.

Then I switch the old methods off, group by group, with a date. As long as a code is still accepted, a fake page asks for the code. I'd report one number: the share of logins that used a phishing-resistant method.

### Q4. What is a break-glass account, and how do you set one up?

It's an emergency login for the day when the normal way is broken, for example after a rule that locks out all administrators.

I'd create two. They exist only in the identity provider itself and have the highest role permanently, without an approval step. Each has a security key, of a different kind from what the administrators use daily, and the keys lie in two separate places. They're excluded from the access rules that could lock us out.

Because they're so strong, every use triggers an alarm to several people, also when it's a test. I test every 90 days and whenever someone who knows about them leaves.

I'd also write one page on paper: where the keys are, who may take them, what to do first. In a real lockout the wiki may sit behind the same login.

### Q5. What is wrong with this access rule for administrators?

```json
{
  "state": "enabled",
  "conditions": {
    "users": { "includeUsers": ["All"], "excludeUsers": [] },
    "applications": { "includeApplications": ["All"] }
  },
  "grantControls": {
    "operator": "OR",
    "builtInControls": ["mfa", "compliantDevice"]
  }
}
```

The ticket said "administrators need MFA **and** a managed device". Three things are wrong.

`OR` means that one of the two is enough. Someone with a relayed code gets in from any computer, and a compliant laptop needs no second factor at all. It has to be `AND`.

It applies to all users, not to the administrator roles, so it hits far more people than planned. Once I correct only the operator, everybody without a managed device is locked out.

And nothing is excluded, while the state is already `enabled`. If the rule is wrong, the people who could repair it are inside it.

I'd limit it to the roles, set `AND`, replace plain `mfa` by a phishing-resistant strength, exclude the emergency accounts and start in report-only. Fixing just one of these leaves a rule that is either weak or dangerous.

### Q6. What does requiring a managed device add to a strong login, and what doesn't it prove?

It adds a second question that a stolen credential can't answer: is this one of our machines? If somebody phishes a code, or buys a password, they still sit at the wrong computer. It also keeps company files off private laptops that nobody updates.

It doesn't prove that the machine is clean. "Compliant" means that it met our settings at the last check: encryption on, updates recent, protection running. Malware in the user's session passes. So I still want endpoint protection and limits inside the applications.

There are costs. Contractors and private phones don't fit, and enrolling a private phone raises privacy questions. For phones I'd often manage only the work apps, not the whole device.

I'd demand it first where the data is worth it, such as finance, code and production, and allow a browser without download for the rest.

### Q7. You find 80 service accounts, most with old passwords and no owner. What do you do?

First I make the list true: from the log, which of the 80 logged in during the last 90 days, from which machines, to what. Usually a good part never did.

I disable the unused ones, in batches, with a way back. Disable, not delete, because the yearly job runs in January. I tell the teams before.

For each one in use I look for an owner: the team that runs the machine it logs in from. No owner means that I set an end date and say so loudly.

Then I replace by risk. Accounts with administrator rights first. Jobs in the cloud or CI get a workload identity and no password. Services on Windows servers get a managed account whose password Windows changes. What remains goes into a vault, with rotation, few rights and a limit on where it may log in from.

And I close the tap: a new one needs an owner and an end date, or it isn't created.

### Q8. A tool that marketing needs supports single sign-on only in its expensive plan. What do you say?

I'd put a number on both sides. The upgrade costs, say, 6,000 a year. Without it we have a separate password for 30 people, no managed device check, and somebody must remember to remove leavers by hand.

Then I look at the data. If the tool holds customer addresses or can post in our name, I recommend paying or choosing another product, and I tell purchasing to ask for single sign-on before the next contract, when we still have a choice.

If it holds nothing sensitive, I accept it with conditions: a password manager with generated passwords, the tool's own second factor on, two named administrators, and the tool on the list for leavers and the yearly review.

I'd avoid a silent "no": marketing would pay by credit card, and I'd lose sight of the tool.

### Q9. Your identity provider is down for three hours on a Tuesday. What still works, and what should you have prepared?

People who are already logged in mostly continue, because applications keep their own sessions. New logins fail everywhere, including the VPN and probably the ticket system. As sessions end during the morning, more and more people stop.

What must be prepared: emergency access to production and to the cloud accounts that doesn't pass through this provider. A chat or phone tree outside it, so that the team can talk. And the runbook printed or stored somewhere else.

I wouldn't switch on local passwords in every application as a backup. That leaves forty weak doors open all year for three hours of trouble.

For critical places, such as a hospital ward, I'd plan further: some systems with their own emergency accounts, sealed and counted. Afterwards I'd check which of these accounts were used and change them.

> [!SENIOR]
> Name the difference between "down" and "taken over". In a takeover I may cut the trust to the identity provider myself, on purpose. That needs the same preparation, and somebody who is allowed to decide it.

### Q10. Your company buys another one with 200 people and its own directory. How do you join the two?

Slowly, and with the assumption that the other side may already have an intruder. I wouldn't connect the directories in the first week, although the business wants shared calendars at once.

First week: get them collaborating as guests in our environment, with our login rules applied to guests. That gives people chat and documents without trusting their network.

First months: look at their side. Administrators, service accounts, old servers, MFA coverage, a compromise check by someone who does this for a living. Fix the worst.

Then move people into our directory, department by department, with new accounts and freshly enrolled laptops. Copying accounts with their old passwords and rights would import their problems.

At the end switch the old directory off, with a date and an owner. Many companies run two for ten years, and the forgotten one becomes the way in. Two networks with full trust between them behave like one network with the weaker rules.

### Q11. The chief executive wants an exception from the managed laptop rule for a private tablet. How do you handle it?

I ask what they want to do. Usually it's reading mail and documents on a sofa. That can work without an exception: a managed work profile on the tablet, or browser access without download. Or a company tablet, delivered tomorrow.

If they still want a real exception, I say plainly what it means: this is the account that attackers want most, and one lost tablet could hold board papers. I don't dramatise it. I write one page: the risk, the alternative, my recommendation.

Then somebody with the authority decides, and it goes into the exception list with a name and an end date. It isn't my risk to accept, and it isn't mine to hide either.

> [!SENIOR]
> Executives are often the people who break rules first and the people attacked first. I'd offer them better service than others, such as a person who sets up their devices, so that the safe way is also the comfortable one.

### Q12. How would you show the board that identity security is getting better?

With four or five numbers that come from logs, not from settings:

- Share of logins with a phishing-resistant method, staff and administrators separately.
- Number of applications that still accept their own password.
- Number of people with permanent administrator rights.
- Hours from a person's last day until the last account is closed, with the worst case and not only the average.
- Accounts for programs without an owner.

I'd show the trend over a year and one sentence of meaning: "A stolen password alone opened 60 applications in January and opens 9 today."

I'd leave out "blocked login attempts: 4 million". It depends on the attackers, and no decision follows from it. And I'd say what got worse as well.

## Problem solving

### Problem 1: Rules for a company of 120

A design office has 120 people, 15 of them freelancers with their own laptops. They use Microsoft 365 for mail, a cloud drive with customer plans, an accounting tool, and a cloud account for their website. Six people have administrator rights "because it was practical". Write the login rules on one page.

#### Solution

**Groups first:** staff, freelancers, finance, administrators (two people plus one deputy, with separate accounts), and two emergency accounts.

| Who | Opens | Needs |
| --- | --- | --- |
| Staff | Everything of their group | Passkey, company laptop. Phone: work apps only, managed |
| Freelancers | Their project folders | Passkey, browser only, no download, end date |
| Finance | Accounting, bank | As staff, and a fresh login each day |
| Administrators | Admin pages, cloud | Security key, company laptop, separate account |

For everybody: old protocols and device code flow blocked, new login methods only from a company laptop or with a pass from IT.

**Order of work:** emergency accounts first. Then administrators from six to three. Then report-only for all rules, two weeks. Then finance, staff, freelancers.

**What I'd say openly:** "no download" slows a freelancer who needs large plan files. The honest alternatives are a lent laptop or an accepted risk with a short list of folders. The owner of the office decides that, with the price of ten laptops on the table.

### Problem 2: Everybody is locked out

It's 18:10. A new rule has locked out both administrators and, one by one, the staff. The rule asks for a compliant device from all users for all applications. What do you do, in order?

#### Solution

1. **Look for a session that still lives.** Is any administrator still logged in, on another computer or browser? Don't close or reload anything there. Entra's page may still accept the change.
2. **Is a compliant device within reach?** An administrator account on a compliant company laptop may satisfy the rule.
3. **Use the emergency account.** Two people go to the safe. They log in, set this one rule back to report-only, and log out. They change nothing else.
4. **Check** with a normal user, then with an administrator. A change can take a while to arrive everywhere, so don't pile a second change on top.
5. **No emergency account?** Open a case with the provider's support by phone. Microsoft can change such a rule after its own checks. Plan for a long wait, and tell the management that now.

While it lasts, people with open sessions should save their work and not log out.

**Afterwards:** the alarm for the emergency account must have fired. If it didn't, that's a finding of its own. Put the key back, note the use, and write down why the rule went from "off" to "on" without report-only.

The repair isn't "be more careful". Rule changes come from a repository, and the pipeline refuses any enabled rule that doesn't exclude the emergency group.

## Recap

- One directory, one login, rights through groups, and HR data as the source.
- Aim for login that can't be relayed: passkeys for staff, device-bound keys for administrators.
- Every matching rule must be satisfied, and a block wins. Keep the set small.
- A managed device proves the machine is yours, not that it's clean.
- Try each rule in report-only mode and read who would be blocked, administrators first.
- Two break-glass accounts, with keys, alarms and a test every 90 days.
- Programs get workload identities. A password for a service account is a temporary state with an owner and a date.
- An exclusion group is a hole by design, so watch who can change it.
