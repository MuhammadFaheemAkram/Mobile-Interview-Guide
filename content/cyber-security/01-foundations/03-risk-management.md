---
title: Risk Management
summary: "How a company decides which dangers to spend money on: honest estimates with ranges, a register people use, the four answers to a risk, and a sentence that a finance director can act on."
level: core
tags: [cyber-security, risk, risk-register, governance, budget]
checked: 2026-12-30
---

## Overview

An industrial laundry washes linen for hotels. Its risk register, a list of what could go wrong, has these two rows:

```text
id    what                      likelihood  impact  score  colour  when
R-07  Laptop lost on a train        5         1       5    yellow  Q3
R-19  All servers encrypted         1         5       5    yellow  Q3
```

Same score, same colour, same quarter. The first costs about 900 euros and happens once a month, so roughly 11,000 euros a year. The second may come once in ten years. It would stop the washing lines and cost anything from 150,000 to 1.5 million euros. The company has about half a million in the bank.

The multiplication is correct, and the result is useless. "5 times 1" and "1 times 5" are products of labels. Nobody can see any more that one row is a nuisance and the other could close the company.

**Risk management** is how a company answers one question again and again: what could hurt us, how much, and what do we do about it with limited money? The result is a decision with an owner. The list is only the memory of it.

Interviewers ask for the words, then for a small assessment on the spot. In senior rounds they play a finance director: "Why should I pay 80,000 euros so that nothing happens?"

## From a worry to a decision

### The words, on one example

- **Asset:** something of value. The order and route system of the laundry.
- **Threat:** who or what could harm it. A criminal group that wants a ransom.
- **Vulnerability:** a weakness that helps the threat. Remote support with only a password.
- **Impact:** what it costs when it happens. Days of standstill, lost contracts.
- **Likelihood:** how probable that is in a period, for example a year.
- **Risk:** the combination: what may happen, how likely, how bad.
- **Control:** something that lowers the likelihood or the impact.

A threat without a weakness isn't much of a risk, and neither is a weakness that nobody can reach. The App & API Security track has a topic called Risk and Severity about a single finding in software. Here the view is wider: the whole company, with money, people and contracts.

Write a risk as a sentence with three parts: **because of** a cause, an **event** could happen, **which would lead to** an effect. "Ransomware" is a word. "Because remote support needs only a password, a criminal could encrypt the order system, which would stop deliveries to 210 hotels for days" can be discussed, estimated and changed.

### Why coloured boxes mislead

Most registers use scales from 1 to 5 and multiply. They are quick, and for a first sorting in a workshop they're fine. Know their faults:

- **Labels aren't quantities.** A 4 isn't twice a 2. The step from 4 to 5 may mean "from 200,000 to 2 million".
- **People read them differently.** One person's "unlikely" is once a year, another's is once in a century.
- **The middle fills up.** Nobody wants to defend a 1 or a 5, so everything is a 3 times 3.
- **They hide the rare disaster.** As in the two rows above.

A small repair helps a lot: define each step in words that can be checked. Likelihood 4 is "about once a year". Impact 5 is "more than 500,000 euros, or a person is hurt". Then look at every impact of 5 on its own, whatever its product.

### Estimate with ranges, and say what they rest on

For the five or ten risks that matter, use numbers. You won't have exact ones, and a range is honest about that.

1. **Break the impact into parts** that somebody in the company knows.
2. **Ask for a low and a high value**, so wide that only one case in ten would fall outside.
3. **Write down the source**: own incidents, the accounts, an insurer, a public report, a guess.

For the encrypted servers of the laundry:

| Part | Low | High | Who knows |
| --- | --- | --- | --- |
| Standstill, 3 to 15 days at 20,000 | 60,000 | 300,000 | Head of operations |
| Outside help and rebuilding | 50,000 | 300,000 | IT, insurer |
| Penalties, lost hotels | 40,000 | 900,000 | Sales |
| Sum | 150,000 | 1,500,000 | |

Adding all lows and all highs makes the range a little too wide, since everything rarely goes wrong at once. For a first pass that's fine.

For the likelihood there is no exact answer. Useful questions: how many companies like ours do we know, and how many were hit in the last five years? How often did we come close? What do the insurers say? "Between 5 and 15 percent a year" is a fair result, and it's better than "unlikely".

An old formula puts this in one number, the **annualised loss expectancy**: loss of one event times events per year. With an average loss of about 600,000 and a 10% chance, that is 60,000 euros a year. It is good for comparing. It is bad for picturing, because hardly any year costs 60,000. Nine of ten cost nothing, and one may cost everything.

If an interviewer asks for a named method that works with ranges and money, it is **FAIR** (Factor Analysis of Information Risk). It splits a risk as we just did: how often a loss happens, and how big it is.

> [!TIP]
> Big reports with an average cost per breach, such as IBM's 4.99 million dollars for 2026, describe the companies in that study. Use them to check whether you forgot a kind of cost. For your own number, ask your own accountant.

### Four answers to a risk

```mermaid
flowchart TD
  A["Risk, with numbers"] --> B{"Can we stop doing it?"}
  B -->|yes| C["Avoid"]
  B -->|no| D{"Is reducing worth it?"}
  D -->|yes| E["Reduce"]
  D -->|no| F{"Rest within our limit?"}
  E --> F
  F -->|yes| G["Accept, name and date"]
  F -->|no| H["Share the cost, or rethink"]
```

- **Avoid:** stop the thing. Delete ten-year-old customer data, and it can't be stolen.
- **Reduce** (also "mitigate"): a control. A second factor for remote support, a tested restore.
- **Share** (also "transfer"): insurance or a contract. The money is shared. The standstill, the reputation and the duty to the customers stay with you.
- **Accept:** live with it, knowingly.

Most real decisions are a mix: reduce to a sensible level, insure part of the rest, accept what remains. The risk before controls is called **inherent**, and what is left after them is **residual**. When someone tells you "that's a low risk", ask which of the two they mean.

Accepting needs a person who owns the harm, a reason and an end date. A company can accept a loss of its own money. It can't quietly accept a harm to customers that the law or a contract tells it to prevent.

### Appetite: how much is too much?

**Risk appetite** is what the owners are willing to risk to reach their goals, said in general. **Risk tolerance** is the same made measurable. Without them, every decision is an argument about taste.

For the laundry: "We take risks with new services. We take none with the safety of people. No single cyber event may cost more than 500,000 euros or stop deliveries for more than three days."

That last sentence is worth more than a heat map. It turns "R-19 is yellow" into "R-19 can break our limit", and it gives IT a target: three days for a full restore. Finding such a sentence takes an hour with the management, and asking for it is a senior move.

### Who does what

- **The business owner** of a system owns its risks and decides. Security doesn't.
- **IT and security** explain, estimate, propose and build.
- **A risk or compliance team**, in bigger companies, sets the method and checks that it is followed.
- **Internal audit** looks from outside at both.
- **Management** sets the appetite, gives the money, and answers for the result. In the EU, NIS2 says so in law for many sectors: managers must approve the measures and can be held liable.

> [!SENIOR]
> The trap for a security lead is to become the owner of all risks. It happens politely: "you're the expert, you decide". If you accept on behalf of the business, you hold the blame without the budget. Bring the choice, your recommendation and the consequences, and let the owner sign.

## In practice

### A register entry somebody can use

```yaml
id: R-19
risk: >
  Because remote support needs only a password, a criminal could encrypt
  the order system. Deliveries to 210 hotels would stop for days.
owner: Head of operations
likelihood_per_year: 5% to 15%
loss_if_it_happens: 150,000 to 1,500,000 euros
limit: 500,000 euros, 3 days
today:
  - daily backup, same login as the servers, never fully restored
treatment:
  - {do: separate backup and a full restore test, by: 2027-02-28}
  - {do: hardware keys for admins and remote support, by: 2027-04-30}
after_treatment: 2% to 6%, 60,000 to 400,000 euros
warning_signs: failed restore, remote login outside service hours
look_again: 2027-06-01, or when the order system changes
```

Two fields are often missing in real registers. `warning_signs` says how you'd notice that the risk is growing. `look_again` stops it from ageing in silence.

### Let the computer live 100,000 years

An average hides the bad year. A short simulation shows it. For each year it rolls whether the event happens, and if so, picks a loss from the range. Small losses are more common than huge ones, so it uses a log-normal curve with 90% of the losses between low and high.

```python
import math, random

random.seed(1)
YEARS = 100_000

def cost(low, high):
    mu = (math.log(low) + math.log(high)) / 2
    sigma = (math.log(high) - math.log(low)) / (2 * 1.645)
    return random.lognormvariate(mu, sigma)

def years(chance, low, high):
    return [cost(low, high) if random.random() < chance else 0.0
            for _ in range(YEARS)]

def show(name, losses):
    mean = sum(losses) / YEARS
    over = [sum(x > limit for x in losses) / YEARS
            for limit in (100_000, 500_000, 1_000_000)]
    print(f"{name:22} {mean:9,.0f}  " + "  ".join(f"{p:5.1%}" for p in over))

print(f"{'':22} {'mean/year':>9}  >100k  >500k    >1m")
show("ransomware, today", years(0.10, 150_000, 1_500_000))
show("with tested restore", years(0.10, 60_000, 400_000))
show("and admin MFA", years(0.04, 60_000, 400_000))
```

```text
                       mean/year  >100k  >500k    >1m
ransomware, today         60,456   9.8%   4.7%   1.4%
with tested restore       18,516   7.9%   0.2%   0.0%
and admin MFA              7,316   3.1%   0.1%   0.0%
```

Read the `>500k` column first, because that is the company's limit. Today there is a chance of nearly 1 in 20 each year of a loss that the company can't pay. A tested restore brings that to about 1 in 500.

The digits look exact, and the inputs are guesses. Round when you present: "about 60,000 a year, and a 5% chance of more than we can afford".

### Turn it into a sentence about money

Suppose the restore project costs 25,000 euros a year. It lowers the yearly average from about 60,000 to about 19,000, so it saves around 42,000. That pays.

Suppose the hardware keys cost 9,000 a year. They save about 11,000 more. That is close, and an honest report says so. They also help against mailbox fraud, which isn't in this calculation, and that tips the balance.

Then test your own number. **At which likelihood would the project stop paying?** The restore saves about 420,000 per event, so 25,000 divided by 420,000 gives 6%. The question for the meeting becomes: "Do we believe that the chance is above 6% a year?" That is easier to answer than "is it 8 or 12?". And even below it, the limit of 500,000 may justify the project.

The sentence for the finance director:

> For 25,000 euros a year we bring the chance of a loss above our limit from about 5% to well under 1%. The number rests on our estimate of a one-in-ten chance each year. If you think it's one in twenty, the average no longer pays, and the limit still does.

## Pitfalls and interview traps

> [!TRAP]
> **Multiplying labels and trusting the product.** 1 times 5 and 5 times 1 are both 5 and need opposite treatment. Use scales for a first sorting, with each step defined, and look at every worst-case impact separately.

> [!TRAP]
> **One exact number.** "The risk is 187,430 euros" sounds scientific and invites a fight about the last digit. Give a range, its source, and the point where the decision would change.

> [!TRAP]
> **"We transferred the risk to the insurer."** Insurance pays part of the money, later, if its conditions were met. A retailer hacked in 2025, Marks and Spencer, reported about 131 million pounds of incident costs and received 100 million from insurance. The empty shelves were not insured away.

> [!TRAP]
> **Accepting without a name and a date.** "Accepted, low" from an engineer in a ticket is a wish. The person who would carry the harm signs, with a reason and a day to look again.

> [!TRAP]
> **A register that only grows.** 140 rows, reviewed once a year before the audit, change nothing. Keep the top ten alive, close what is done, and merge what has the same cause.

## Interview questions

### Q1. What is the difference between a threat, a vulnerability and a risk? Use one example.

Take a clinic that lets a supplier maintain its X-ray system through remote access with only a password. The threat is a criminal who wants to extort hospitals. The vulnerability is the weak login. The risk is the combination: how likely it is that somebody uses this login to encrypt the clinic's systems, and what that would mean, for example cancelled operations for a week.

The difference helps when we choose what to do. We can't remove the threat, criminals exist. We can remove the vulnerability with a second factor and access only on request. We can also lower the impact with a separate network for the devices and a plan for working without them.

I'd write the risk as one sentence with cause, event and effect. If a register just says "ransomware" or "old Windows version", it mixes the three, and nobody can estimate or own it.

### Q2. How would you run the first risk assessment in a company of 200 people?

In about three weeks, with conversations and not with a tool. First I ask the management two things: what must never stop, and how big a loss could the company survive? That gives me the most important processes and a limit.

Then I talk to the people who run those processes, five or six short meetings. What do you use, what happens if it's gone for a day, for a week? Who can change payments? Which supplier can log in? IT tells me how it's built and what keeps them awake.

From that I write 10 to 15 risks as sentences with a cause, an event and an effect. We estimate them together with ranges, and mark which numbers are guesses. For the top five I propose what to do, with cost and an owner.

The result is a meeting of one hour where management decides about those five. The remaining ones go into a register with a date. I'd rather have five decisions than a complete list of 200 assets.

### Q3. What are the four ways to treat a risk? Give an example of each.

Avoid, reduce, share and accept. Avoid means we stop the activity: if we delete customer data that we no longer need, nobody can steal it. Reduce means controls: a second factor lowers the likelihood, a tested backup lowers the impact. Share, often called transfer, means that somebody else carries part of the money, through insurance or a contract. Accept means that we live with it on purpose, with an owner, a reason and a date for the next look.

In practice I combine them. For ransomware I'd reduce first, because insurers ask for basics such as multi-factor login anyway. Then insure part of the rest, and accept what remains, if it's inside the limit that the management has set.

The one people forget is avoid. It's often the cheapest: switch off the old system, stop collecting the birth date, close the access of a supplier we no longer use.

### Q4. What is wrong with this risk register?

```text
R-07  Laptop lost      likelihood 5  impact 1  score 5  medium
R-19  Ransomware       likelihood 1  impact 5  score 5  medium
Owner of both: IT security     Review: yearly
```

The scores make two very different things equal. A lost laptop is frequent and costs little. Ransomware is rare and may cost more than the company has. Multiplying labels from 1 to 5 hides that. I'd define the steps in euros and frequency and treat every top impact separately.

The entries are also only words. "Ransomware" has no cause and no effect, so I can't see what would change it. I'd write: because backups use the same login as the servers, an intruder could encrypt both, and deliveries would stop for days.

The owner is wrong. Security can propose measures, but the head of operations carries the harm and should decide. There's no treatment with a date and no sign that tells us if the risk grows. And a yearly review is too slow for the second row: it should also be looked at when the system or the threat changes.

### Q5. How do you estimate how likely a cyber incident is when you have no data?

There's more data than people think, and I don't need a precise answer. I start outside: how many companies of our size and trade do we know, and how many had such an incident in five years? Insurers, trade associations and public reports help, and I note what each number counts.

Then I look inside. How often did we come close: a stolen password that worked, an infected laptop, a wrong payment caught at the last moment? Near misses show the frequency better than disasters.

Then I adjust for our controls, up or down, and ask two or three people separately for a range. If one says 2% and another 20%, I ask why, because one of them knows something.

The result may be "5 to 15 percent a year". I check whether the decision changes inside that range. If the project pays at 5% and at 15%, we can stop estimating. If it flips at 6%, that's the point to discuss.

### Q6. Explain annualised loss expectancy. When does it mislead?

It's the average loss per year: the cost of one event times the number of events per year. If a stolen van costs 40,000 euros and it happens every four years, that's 10,000 a year. It lets me compare risks and put a yearly loss next to the yearly cost of a control.

It misleads in two cases. First, with rare and huge events. A 1% chance of losing 5 million is 50,000 a year, the same as losing 50,000 every year for certain. The second is annoying, the first may end a small company. So I also show the chance of exceeding what we can survive.

Second, when the inputs are guesses and the output looks exact. I give ranges and say what would change the decision.

I also remember what isn't in it: harm to people, legal duties, trust. If patients could be hurt, I don't put that into the average. I say it beside the number.

### Q7. A finance director asks: "Why should I spend 80,000 euros so that nothing happens?" What do you say?

I'd agree that it's a fair question, and answer in their terms. "Today we have roughly a one in ten chance each year of an incident that stops us for one to two weeks. We estimate between 300,000 and 2 million euros. You've told us that a loss over one million would endanger the company. With this project, the likely loss falls to between 100,000 and 400,000, because we could restore in three days."

Then I show where the numbers come from, which one is weakest, and at which value the project stops being worth it. A finance person trusts that more than a perfect figure.

I bring a smaller option as well: for 30,000 we get the separate backup and the restore test, which is most of the effect. And I say what remains in each case.

What I avoid is fear. News about other companies and words like "hackers" work once. If the answer is still no, I ask them to note the decision as an accepted risk with a date.

### Q8. The CEO accepts a risk that you think is far too high. What do you do?

First I make sure that they have accepted the same thing I'm worried about. I put it in one page: what can happen, to whom, how likely, the cost, my recommendation, and what we'd do with half the money. Often the first "no" was to a price and not to the risk.

If they still accept, I check whether it's theirs to accept. Money of the company: yes, that's their job, and they may see things that I don't. A legal duty, or harm to customers or patients: no, not alone. Then I say so plainly and bring in the lawyer or the data protection officer.

If it is theirs, I record it with their name, the reason and a review date, and I do what can be done for free: an alert, a prepared plan, a smaller exception. I don't sabotage the decision or repeat the argument every week.

If something changes, such as an attack on a similar company, I bring it back once with the new fact.

### Q9. Your risk register has 140 open entries and nobody reads it. How do you fix that?

I'd ask what decisions it has caused in the last year. Probably none, and that's the real finding.

Then I'd clean up in a week. Many entries are not risks: "server X needs an update" is a task and goes to the IT backlog. "We don't have a policy for Y" is a gap. Others share one cause: 15 entries may all come from missing multi-factor login. I expect to end with 15 to 25 real risks.

The top ten get a proper sentence, a range, an owner in the business and a date. Once a month I spend half an hour with the owners of the ones that moved. Once a quarter the management sees one page: the top five, what changed, and which decision we need today.

I'd also add a way out. A risk is closed when the treatment is done and tested. A list that only grows teaches everyone that nothing ever gets better.

### Q10. We have cyber insurance. Does that settle the ransomware risk?

No, it settles a part of the money. Insurance can pay for outside experts, restoring systems, and some lost income, up to a limit and after a deductible. That's useful, and the insurer's emergency contacts can be worth a lot on the first day.

It doesn't bring back the orders of ten days, the customers who left, or data that was published. It doesn't take over our duties to authorities and customers. And it depends on conditions. The application form usually asks about multi-factor login, endpoint protection and backups. If we said yes and it isn't true everywhere, the insurer may refuse to pay.

So I'd check three things now: are our answers in the form still true, what is excluded, and what must we do in the first hours, for example call their hotline before we hire someone? Then I'd compare the limit with our own estimate of a bad case. The rest is ours, and we reduce it or accept it knowingly.

### Q11. You have five minutes with the board. They ask: "Are we secure?" What do you say?

I wouldn't answer yes or no. I'd say: "We're well protected against the common attacks, and there are two cases that could still hurt us badly. I need one decision today."

Then the two cases, each in two sentences and in business terms. "An intruder who reaches our servers also reaches the backups next to them, and we could be down for about ten days. In our last test, restoring the order system alone took six." "Two suppliers can log in to production at any time, and we would notice misuse late."

Then what's moving: since last quarter, all administrators use hardware keys. That closed the third case from last time. And the decision: 60,000 euros for a separate backup site, or accepting ten days of standstill until next year, with my recommendation.

I'd leave out the number of blocked attacks and any product names. If they ask how we compare with others, I'd give one comparison with its source, and say that our own test results tell us more.

## Problem solving

### Problem 1: Three risks, 50,000 euros

A cinema chain has 50,000 euros for next year. The averages below were estimated with the people concerned. What do you do?

| Risk | Today | Measure | Effect |
| --- | --- | --- | --- |
| A. Ticket site overloaded by an attack | 2 a year, 14,000 each | Protection, 12,000 a year | Loss falls by 80% |
| B. Invoice fraud | 1 in 5 years, 100,000 | Call back and second approval, 2,000 a year of time | Chance falls by 75% |
| C. Customer data stolen | 2% a year, 900,000 | New customer system, 45,000 | Chance halves |

#### Solution

Put a yearly loss next to each measure.

- **A:** 2 times 14,000 is 28,000 a year. 80% less saves about 22,000 for 12,000. Worth it.
- **B:** 20% of 100,000 is 20,000 a year. 75% less saves 15,000 for 2,000. By far the best, so it goes first.
- **C:** 2% of 900,000 is 18,000 a year. Half of it saves 9,000 for 45,000. On the average alone, no.

Don't stop there for C. 900,000 may be more than the chain can lose, and the harm also hits customers, who have no vote in this. So look for a cheaper way. How much of that data is old? If half of the customers haven't bought a ticket for three years, deleting them costs a few days of work and lowers the impact at once. Add a second factor for the staff who can export the list, and an alert for a large export.

Plan: B and A for 14,000, the small version of C for perhaps 10,000, and the rest stays in reserve for what you learn during the year. Write down why the new system was not bought and what would change that, for example a bigger loyalty programme. Say aloud which input is weakest: the 2% for C.

### Problem 2: Rewrite the entry

This line has been in a housing association's register for two years. The association manages 4,000 flats and its system holds rent payments and bank details. Turn it into something that leads to a decision.

```text
R-31  Phishing   High   Owner: IT   Mitigation: awareness training
```

#### Solution

```yaml
id: R-31
risk: >
  Because staff mail needs only a password and a code, somebody could take
  over a mailbox in accounting and send a changed account number to a
  supplier or to us. One or more large payments would go to a criminal.
owner: Head of finance
likelihood_per_year: 10% to 30%, two attempts stopped in 2026
loss_if_it_happens: 20,000 to 250,000 euros
treatment:
  - {do: call back on a known number for every new account, by: 2027-01-15}
  - {do: two people release payments above 5,000, by: 2027-01-15}
  - {do: passkeys for finance and management, by: 2027-03-31}
warning_signs: new forwarding rule, supplier asks why money is missing
look_again: 2027-04-15
```

What changed: "phishing" is a method, and the entry now names what would really happen and who loses the money. The owner sits where the payments are made. The first two measures cost only time, and they still help when the mailbox is already lost. Training stays useful, but it can't be the only answer, because somebody will click on a busy day.

It also shows that a second risk was hidden in the word: tenants' bank details could be read from the same mailbox. That gets its own entry with another owner, since the harm falls on other people.

## Recap

- Risk management ends in decisions with an owner, a cost and a date. The register is their memory.
- Write a risk as cause, event and effect.
- Labels from 1 to 5 sort roughly. Their product can make a nuisance equal to a disaster.
- Use ranges, name the source, and find the value at which the decision would flip.
- The yearly average is for comparing. Also show the chance of a loss that the company can't survive.
- Avoid, reduce, share, accept. Usually a mix, and avoiding is often the cheapest.
- Insurance shares money. It doesn't share standstill, trust or legal duties.
- Ask management for a limit in money and days.
- The business owns the risk. Security explains, proposes and builds.
