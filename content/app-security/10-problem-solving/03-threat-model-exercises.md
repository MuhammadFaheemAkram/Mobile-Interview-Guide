---
title: Threat Model Exercises
summary: "Six small systems to threat model in ten minutes each: a parcel locker, a class code, a lab result by SMS, a support console, gift cards and invoices by e-mail, with sample answers."
level: senior
tags: [threat-modelling, security, design, interview-practice, abuse-cases]
checked: 2026-12-27
---

## Overview

A candidate gets a whiteboard and one sentence: "Here's an app for a public library, find the threats." Nine minutes later there are 23 of them on the board. SQL injection, cross-site scripting, denial of service, a stolen phone, a hacked server, and so on.

The interviewer reads the list and asks: "Which one would you fix on Monday?"

Silence. The list would fit any system in the world. Nothing on it is about this library: that the card number is printed on the card, that the first password is the birthday, that the staff computer at the desk is never locked.

A **threat model** answers four questions. What are we building? What can go wrong? What will we do about it? Did we do it well? The skill that interviewers test is the second question for **this** system, and then the courage to choose.

This page is for practice. It has six small systems, each described the way an interviewer would describe it. Take ten minutes for each, with paper. Then compare your answer with mine. You'll have found things that I left out, and that's fine. What counts is whether your first fix would stop the most likely harm.

The method itself, with STRIDE and a complete worked example, is in the threat modelling topic of this track.

## Ten minutes on paper

### Four moves

```mermaid
flowchart TD
  A["2 min: draw who, what, where"] --> B["2 min: mark where trust changes"]
  B --> C["4 min: write threats as full sentences"]
  C --> D["2 min: choose one fix and say why"]
```

**Trust changes** wherever something passes from one owner to another: from a stranger to our server, from our server to a partner, from the app to the hand of a courier. Most threats sit on those lines, so that's where to look first.

### A threat is a sentence with four parts

"Spoofing" is a word. A threat says **who** does **what**, through **which weakness**, and what it **costs** somebody:

> A former parent uses last year's class code to read the chat and see photos of children.

You can rank such a sentence, you can test it, and a product owner understands it.

### When you're stuck

| Ask | It often finds |
| --- | --- |
| What does this look like to a bored teenager with a script? | Short codes, numbers in a row |
| What can an honest employee see that they shouldn't? | Consoles, exports, logs |
| What if the message really comes from the right account, but a thief sits there? | Partners, mailboxes |
| What if two happen at once, or the network is gone? | Money, doors, offline lists |
| How does somebody get in after losing everything? | Recovery, the support desk |

### Do the sum

Short secrets are the most common weakness in these exercises, and the arithmetic is simple:

`chance per guess = valid codes / possible codes`

Many people check only the second number. "Six digits, that's a million" sounds safe. With 120 valid codes at the same door, it's one in 8,333.

## Problem solving

### Problem 1: The parcel locker

A courier puts a parcel into a locker at the station. The server creates a **6-digit code** and sends it to the customer's app. The customer types it on the locker's screen, and the right door opens.

- A station holds up to 120 parcels.
- The mobile network at stations fails for hours, and the lockers must still work. So each locker keeps the list of its valid codes.
- Couriers have their own app, which opens empty doors.
- Customers may forward the code to a neighbour.

Find the main threats, and choose the first fix.

#### Solution

```mermaid
flowchart TD
  S["Server"] -->|code| P["Customer app"]
  S -->|valid codes| L["Locker"]
  P -->|typed by hand| L
  K["Courier app"] -->|open a door| L
```

Trust changes in two places that people forget: at the locker's screen, where anyone can stand, and inside the locker, which is a computer in a public place.

| Threat | Why it works here | Defence |
| --- | --- | --- |
| A stranger types random codes until a door opens | 120 of 1,000,000 codes are valid, and the screen names no parcel | Limit tries, longer codes |
| A thief opens the locker's case and copies the code list | It has to work offline | List only for this station, encrypted with a key in a hardware chip |
| A courier marks a parcel as delivered and keeps it | The app trusts the courier's word | Weight or camera at the door, log per person |
| Someone reads a forwarded code later | Codes travel in chats | The code dies when the door opens |

**The sum:** one in 8,333 per guess. At one try every five seconds, that's a parcel after about 11.6 hours on average. A quiet station at night, a few evenings.

**First fix:** the limit on tries, on the locker itself, since it must also work offline. After five wrong codes the screen waits a minute, then longer, and the locker reports it. Then eight digits instead of six, which makes each guess 100 times worse. Both are software. Cap the wait at a few minutes, or anyone who types nonsense can keep the real customers from their parcels.

**Often missed:** the phone line. "I lost my code, my parcel is in Main Street" is easier than guessing. The support desk should send a new code to the app of the account, and never read one out.

### Problem 2: The class code

A school app has a group for each class, with a chat, photos and a list of the parents. The teacher gets a **4-character code** of letters and digits, prints it on a sheet, and the parents type it in with their name. Then they're in.

- 3,000 classes use the app. The code is valid for the whole school year.
- Parents don't need an account at the school, which is why everybody likes it.

Find the main threats, and choose the first fix.

#### Solution

The worst case here is a stranger who sees children, names, places and times. So a small chance is already too much.

| Threat | Why it works here | Defence |
| --- | --- | --- |
| A stranger tries codes until a class opens | 3,000 valid codes among about 1.7 million | The code only asks for entry |
| The sheet hangs on a wall, or lands in a group chat | The code is the only proof | Short life, teacher approves |
| Someone joins as "Ben's father" | Names are typed freely | Teacher compares with the class list |
| A parent who may not have contact reads the pick-up plan | All parents see everything | Private messages, removal that works at once |

**The sum:** 36 characters on 4 places give 1,679,616 codes. With 3,000 classes, one guess in 560 is a hit. A script with one try a second needs about nine minutes.

**First fix:** the code no longer opens the door, it rings the bell. Whoever enters it lands in a waiting list, and the teacher taps "yes" next to a name. A guessed code then gives nothing. It costs a teacher two minutes in September, so make it one screen with the class list beside it.

Then let the code end after two weeks, and limit the tries for each device and for the whole service.

**Often missed:** the teacher's account, which opens everything. It needs a second factor and a list of active devices. And the lock screen: "Mia has a fever, please collect her" shouldn't appear in full on a phone on the table.

> [!SENIOR]
> The product owner will say that approval kills the easy start. Offer a choice instead of a no: approval by default, and for a printed sheet handed over in person, a code for each family that works once. Both are easy. Only one shared code for a year isn't acceptable.

### Problem 3: The lab result by SMS

A lab sends this text when a blood test is ready:

```text
Your result is ready: https://lab.example.com/r/58213
Please enter your date of birth to open it.
```

- The number counts up by one for each result, about 40,000 a year.
- Many patients are old. The lab doesn't want accounts or passwords.
- The page shows a PDF. Links work for ever.

Find the main threats, and choose the first fix.

#### Solution

| Threat | Why it works here | Defence |
| --- | --- | --- |
| Someone changes the number in the link and guesses birth dates | About 36,500 dates in 100 years, no limit | Random link, limited tries |
| A relative or an employer opens a forwarded link | They know the birthday | Short life, notice when it's opened |
| The text goes to an old phone number | Numbers are given to new people | Confirm the number at the desk |
| A false lab text sends people to a copy of the page | Our text also has a link and asks for personal data | Say at the desk what we send |

**The sum:** at 50 requests a second, all dates for one result take about 12 minutes. And there's always a result at the next number.

**First fix:** replace the number by a long random value of at least 128 bits, so that a link can't be guessed at all. Then allow five wrong birthdays for each link, and after that the patient calls. Links end after 14 days, and the old numbered links stop working on the day of the release. None of this asks an 80-year-old to do anything new.

A second code by SMS adds little here. It arrives on the same phone as the link.

**Often missed:** the address itself is now a secret. It appears in access logs, in the browser history, and in each analytics script on the page. So mask it in the logs, and load nothing foreign on this page. Send `Referrer-Policy: no-referrer` too. Current browsers pass only the site name to others by default, but older ones send the whole address.

The text can also say too much. A sender called "HIV Clinic" tells the family everything before any link is opened.

And somebody at the desk will type a wrong phone number. The lab needs a button "withdraw this link", and a log that says whether it was opened.

### Problem 4: The support console

A food delivery company has 200 support agents, half of them at an outside firm. In the console, an agent finds any customer by e-mail, sees orders and addresses, and can press **"log in as customer"** to see the app through their eyes.

- 5 million customers.
- The button creates a normal session for that customer.
- Agents log in with a password and an SMS code.

Find the main threats, and choose the first fix.

#### Solution

Here the attacker is often inside, or sits in an agent's browser. One account opens five million others.

| Threat | Why it works here | Defence |
| --- | --- | --- |
| An agent looks up an ex-partner's address | No reason is asked, nobody looks | Access only with an open ticket, visible log |
| A thief phishes one agent and copies all customers | Search has no limit, SMS codes can be phished | Passkeys, limit per shift, alerts |
| An agent orders or changes an address as the customer | The session is a normal one | Read-only session with both names |
| A customer writes a script into the delivery note | The console shows it with an agent's rights | Encode output, strict content policy |

**First fix:** the button. Its session should say "agent 17, looking at customer 9041", with a short life, read-only, and refused by every endpoint that changes something. Tokens have a standard place for this, the `act` claim for the acting person. Today the log says that the **customer** did it, so after an incident nobody can tell what happened. Everything else depends on that log.

Next comes the ticket. The agent opens the customer **from** a ticket, and the address stays hidden until they click "show" and that click is recorded.

**Often missed:** the direction of the last row. We think about agents harming customers. But customers write the texts that agents read, so the console needs more care against scripts than the public site, and not less.

A limit such as 60 customers a shift sounds unfriendly. Take it from real numbers: look at what a busy agent needs on a bad day, double it, and alert above that instead of blocking at first.

### Problem 5: The gift card

A shop sells plastic gift cards. Each has a **16-digit number**. The first eight digits are the same on all cards, and the last one is a check digit. A page on the website shows the balance for a number, without login. At the checkout, the number is enough to pay.

- 40,000 cards with money on them.
- The cards hang on a rack in the shop and are activated at the till.

Find the main threats, and choose the first fix.

#### Solution

| Threat | Why it works here | Defence |
| --- | --- | --- |
| A script asks the balance page for all numbers, then spends what it finds | Only seven digits are free | A PIN, limits, alerts on wrong numbers |
| Someone photographs cards on the rack and waits until they're sold | The number is visible before the sale | PIN under a scratch layer |
| Two orders spend the same balance at once | Read, check, then write | One statement that checks and subtracts |
| Stolen credit cards buy gift cards | They turn into goods quickly | Limits and a delay for large sums |

**The sum:** 16 digits sound like a bank card. But eight are fixed and one is calculated, so 7 remain: 10 million numbers. With 40,000 active cards, one in 250 is a hit. At ten tries a second, that's a card every 25 seconds.

**First fix:** the balance page, today. It turns guessing into a list of cards that are worth stealing. Ask for a login, allow a few cards for each account, and slow everybody down when the share of wrong numbers rises. A limit for each IP address alone isn't enough, because such scripts use thousands of addresses.

**New cards** get a PIN under a scratch layer and random digits. The PIN needs its own limit: five wrong tries lock the card, not the visitor.

**Often missed:** the 40,000 cards that already exist have no PIN, and nobody can print one on them. A plan that covers only new cards leaves the hole open for years. For old cards, let customers move the balance into their account, and check unusual spending by hand.

Refunds are the other door. If an order paid by card number is returned, the money goes back to the same gift card, never to another one.

### Problem 6: Invoices by e-mail

Suppliers send PDF invoices to `invoices@example.com`. A service opens each PDF, reads the amount and the bank account, and prepares a payment. Every Friday, an accountant sees a list of about 80 payments and approves them together.

- The supplier is found by the sender's address.
- The PDF library runs inside the main application.

Find the main threats, and choose the first fix.

#### Solution

A mailbox is an API that the whole world can call, without any login. This one leads to the bank.

| Threat | Why it works here | Defence |
| --- | --- | --- |
| A false invoice with a real supplier's name and the thief's account | The account comes from the PDF | Accounts only from the supplier record |
| The accountant approves 80 lines and misses one | The list shows nothing unusual | Mark new accounts, high amounts, first payments |
| A prepared PDF crashes the parser or runs code | It shares a process with everything | Separate sandbox, no network, limits |
| The same invoice is paid twice | It's sent again as a reminder | Unique supplier and invoice number |

**First fix:** never take the bank account from the document. The invoice says **who** and **how much**. The account comes from the supplier record. If the two differ, the payment stops. A change of the record is a step of its own: a call to a number that we already had, and a second person who confirms.

**Often missed:** "we check SPF, DKIM and DMARC, so the sender is real". These checks prove that the mail came through the right domain. When a thief sits in the supplier's real mailbox, everything passes. So the protection must not depend on the mail being genuine.

If a language model reads the PDF, the document may contain text that's written for the model. The rule stays the same, and it helps there too: what's read from the file is a suggestion, and it never decides where money goes. The AI Engineering track covers the rest.

> [!SENIOR]
> The parser is the more technical threat, and many candidates put it first. I'd fix the bank account first. That fraud needs no skill, it happens to ordinary companies, and one Friday can cost more than a year of the developer who fixes it.

## Pitfalls and interview traps

> [!TRAP]
> **A list that fits every system.** "SQL injection, XSS, DDoS" shows that you know words. Each threat should contain a noun from this system: the locker, the class sheet, the Friday list.

> [!TRAP]
> **Only outsiders.** In most of these systems, someone with a legitimate login can do serious harm. Ask what an employee, a partner and a former member can still see.

> [!TRAP]
> **More factors as the answer to everything.** A code by SMS doesn't help when the link came by SMS. Say what the new factor proves that the old one didn't.

> [!TRAP]
> **No choice at the end.** Twenty threats without an order is half an answer. Name one fix, why it's first, and what you accept for now.

> [!TRAP]
> **A fix that nobody can live with.** If the teacher, the patient or the courier can't work any more, they'll find a way round it. Say what your fix costs them.

## Interview questions

### Q1. You have ten minutes to threat model a system you've never seen. How do you use them?

I spend the first two minutes on a drawing: people, apps, servers, stores and partners, with arrows for the data. I ask what would hurt the business most, for example money, children's data or a stopped service.

Then I mark where trust changes, such as phone to server, server to partner, or staff to customer data. Threats gather there.

For four minutes I write threats as full sentences: who does what, through which weakness, with which damage. I use STRIDE only to see what I forgot.

I keep the last two minutes for a decision. I name the one or two that are both likely and expensive, the first fix, and how we'd test it. I also say what I'd look at next with more time. An interviewer learns more from that choice than from ten more threats.

### Q2. How do you judge whether a short code, such as six digits, is strong enough?

I look at three numbers: how many codes are valid at the same time, how many are possible, and how many tries somebody gets.

Take a login code of six digits with five tries. For one account, the chance is 5 in a million, which is fine. But an attacker can try 100,000 accounts with five guesses each. That's 500,000 guesses, so on average half an account falls. A limit for each account doesn't see that. I need one for the whole service too, and an alert when the share of wrong codes rises.

If the code isn't tied to an account at all, like a voucher or a class code, every valid code is a target at once. Then I make it long and random, or it only starts a request that somebody approves.

Time matters as well. A code that lives five minutes gives less room than one for a year.

### Q3. A colleague's threat model says: "SQL injection, XSS, DDoS, stolen laptop. Mitigation: WAF and training." What is wrong with it?

It could belong to any company. It has no actor, no path through this system, and no damage. So nobody can rank it, and nobody can check later if it's done.

The mitigations are general too. A web application firewall doesn't help against a support agent who reads addresses, or against two requests that spend one voucher.

I wouldn't throw it away. I'd sit down with the author and take one line: "Stolen laptop. Whose? What's on it? What can that person's session still do tomorrow?" After five minutes, this becomes "A thief with an agent's laptop has an open console session for 12 hours and can search all customers". Now the fix is clear, shorter sessions and a way to end them, and it gets a ticket and an owner.

I'd aim for five such sentences instead of twenty words.

### Q4. You found eight threats and can fix two before the launch. How do you choose, and what happens with the others?

I rank by how likely it is and how bad it would be, with facts where I have them. Can a script do it, or does it need a visit to the building? How many people does it affect? Can we undo it? Money can be paid back, but a leaked health record can't be taken back.

I also look at what's cheap now and expensive later. An id format in links or a missing audit log is hard to add after the launch. So such a fix may go before a slightly worse threat that we can close any day.

For the other six, I look for something smaller: a limit, an alert, a feature switch, a manual check each morning. Then I write them down with an owner and a date, and the person who's responsible for the product accepts that risk by name.

If one of the eight would seriously harm people and can't be reduced, I say that we shouldn't launch that part.

### Q5. A museum's staff let visitors in when their phone shows a green screen with "Ticket valid". What do you see?

The visitor's phone makes the decision. A screenshot, a copied page or a friend's phone shows the same green screen, and the staff check a colour.

The decision has to be on our side. The app shows a code with a random ticket id, a staff device scans it, and the server answers "valid" once and marks the ticket as used in the same step. A second scan says when and where it was used.

If the door has bad reception, I'd sign the tickets, so that the scanner can check them offline. It collects the ids and compares later. Two doors that are both offline can then accept one ticket twice. For a museum that's a fair risk. For a concert with 10,000 people, I'd want a local network between the scanners.

I'd also ask how much is lost today. If it's three visitors a week, a moving picture on the screen may be enough until the scanners arrive.

### Q6. The team says it has no time for threat modelling. What do you do?

I make it small and put it where the work already is. Not every ticket needs it. I'd ask three questions in planning: does this change who can see something, does it take input from someone new, does it move money or personal data? With one yes, we take 30 minutes with a drawing before the design is fixed.

The result is two or three tickets and some tests, not a document. Developers accept it when it saves them work. A missing owner check costs an hour in the design, and a week with customer mails after the release.

I'd start with one feature and one finding that everybody understands, for example a guessable link, and let the team discover it themselves.

After a quarter I look at the bugs we had. If security problems still come from features that nobody discussed, the three questions are wrong, and I change them.

### Q7. Your service was threat modelled a year ago. How do you know if that model is still worth anything?

I compare it with what exists now. New integrations, new roles, a new login, a second app or a move to another cloud all create places where trust changes. If the old drawing doesn't show them, the model is out of date there.

Then I check the promises. Each defence in it should have proof: a test, an alert that has fired once in an exercise, a setting I can show. A line such as "exports are logged" gets a simple question: show me yesterday's.

The best source is reality. I take the incidents, the pentest findings and the strange support cases of the year, and look each one up in the model. If most were in it, but not fixed, we have a problem with follow-up. If they weren't in it, our way of looking has a gap, and I'd rather change the questions than add a line.

I'd update it at each larger change, and once a year on a fixed date.

### Q8. During a threat model, an engineer says: "That can only happen if someone inside is malicious." How do you answer?

I'd say that "inside" is a place, not a person. An attacker who has phished one employee, or stolen one laptop, is inside. So the threat stays, even if every colleague is honest.

Then I'd keep it practical and not a matter of trust. What does this role need for its work? Everything beyond that is risk without benefit. Fewer rights also protect the employee, because nobody can suspect a person who had no access.

For the rest, I'd ask for a record that the person can't change, and a second person for steps such as a payment to a new account or an export of all customers. That catches honest mistakes too, and they're far more common than bad intentions.

I'd avoid heavy control for small things. If agents need a manager's approval for each look, they'll share accounts, and we know less than before.

## Recap

- A threat is a sentence: who, does what, through which weakness, with which damage.
- Draw first, then look where trust changes hands.
- Each threat should contain a noun from this system. Lists that fit everything help nobody.
- Do the sum: valid codes divided by possible codes, times the number of tries, over all accounts.
- A code can ring the bell instead of opening the door.
- A secret in a link also lives in logs, in the history and in page scripts.
- Staff access needs a reason, a limit and a log with both names.
- Documents and mails may suggest. They never decide where money goes.
- Think of what already exists: printed cards, old links, last year's members.
- End with one fix, its price for the people who use the system, and the risk you accept for now.
