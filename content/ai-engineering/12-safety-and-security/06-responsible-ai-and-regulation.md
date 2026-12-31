---
title: Responsible AI and Regulation
summary: "Fairness, transparency, accountability and human oversight as engineering tasks, plus the EU AI Act, NIST, documentation and copyright at the level an engineer needs in December 2026."
level: senior
tags: [ai, ethics, fairness, regulation, eu-ai-act, governance]
checked: 2026-12-23
---

## Overview

A private school gets 900 applications for 60 places. Someone suggests: "Let the AI read them and give each child a score from 1 to 10." Technically that's an afternoon of work. But who checks that children from one part of town don't always get lower scores? Do parents know that a model was involved? Whom do they call if the result seems wrong? And is it even allowed like this?

**Responsible AI** is the collection of these questions. It sounds like a subject for lawyers and philosophers. For an engineer, it comes down to four properties that you can build and test:

- **Fairness**: the system doesn't treat groups of people worse without a good reason.
- **Transparency**: people know that AI is involved and what it's based on.
- **Accountability**: a named person is responsible, and decisions can be traced.
- **Human oversight**: a person can understand, stop and correct the system.

Interviewers ask about it because rules have arrived, above all in the European Union. They don't expect legal knowledge. They want to see that you notice a risky use early, know which questions to ask, and turn an answer into code.

> [!WARNING]
> This topic describes the situation on 23 December 2026 at an engineer's level. It isn't legal advice. Rules and dates have already changed once this year. For a real project, the client needs a lawyer for the country where the users live.

## The four properties, as engineering

### Fairness: where unequal treatment comes from

Nobody writes "treat group B worse" into a prompt. It comes in through side doors:

| Side door | Example |
| --- | --- |
| Training data | The model learned from texts full of old habits |
| A **proxy**: harmless data that stands for a group | A postcode says a lot about income and origin |
| Language | Works well in English, badly in Tigrinya |
| Your examples | All sample "good applications" sound the same |
| Your documents | Rules exist for one group and are missing for another |

Removing the field "origin" isn't enough, because the proxies stay. So you **measure**: compare results between groups, and change one detail in an input to see if the result changes.

"Fair" has several definitions, and they can contradict each other. Equal share of acceptances and equal error rates are different goals. Which one is right is a decision for the client, with the affected people in mind. Your job is to put the numbers on the table.

### Transparency: tell people the right thing at the right time

| Who | Should know |
| --- | --- |
| The user | "You're talking to an AI", what it can't do, how to reach a person |
| Someone affected by a decision | That AI was used, the main reasons, how to object |
| Your team and your client | Which model, which data, which limits |

A sentence in the terms of service reaches nobody. A line at the top of the chat does.

### Accountability: the company answers for its bot

In 2024, a tribunal in Canada decided a case about an airline's chatbot. The bot had told a customer that they could ask for a reduced fare after the flight. The real rule said the opposite, on another page. The airline argued that it wasn't responsible for what the chatbot said. The tribunal disagreed: the bot is part of the company's website. The airline had to pay.

In engineering terms, accountability means: an owner with a name for each feature, a record of each important decision, a way to complain that ends at a person, and a switch to turn the feature off.

### Human oversight: more than a button

"A human approves everything" sounds safe. But people get used to approving. This effect is called **automation bias**: we trust a machine that is usually right and stop looking.

Real oversight needs four things:

1. **Information**: the source text beside the suggestion, not only the score.
2. **Time**: 400 cases per hour isn't a review.
3. **Power**: the person may decide differently, without having to justify it for an hour.
4. **Measurement**: how often do they change the result? If it's never, either the system is perfect or nobody is looking.

## The rules, in December 2026

### The EU AI Act: four classes of use

The **EU AI Act** is a law of the European Union. It looks at the *use*, not at the technology. The same model can be harmless in one product and strictly regulated in the next. It also applies to companies outside the EU if their system is offered or used there.

```mermaid
flowchart TD
  A["What is the AI used for?"] --> B{"On the banned list?"}
  B -->|yes| C["Prohibited: don't build it"]
  B -->|no| D{"Important decisions about people?"}
  D -->|yes| E["Maybe high risk: ask a lawyer"]
  D -->|no| F{"Talks to people or creates media?"}
  F -->|yes| G["Transparency duties"]
  F -->|no| H["No extra duties"]
```

High risk and transparency can also apply together.

| Class | Examples |
| --- | --- |
| **Prohibited** | Social scoring; reading emotions at work or in school; since December 2026, tools that make intimate images of real people without their consent |
| **High risk** | Choosing job applicants, school admission, exam grading, creditworthiness, parts of medical products |
| **Transparency duties** | Chatbots, generated images, audio, video and text |
| **Minimal** | Spam filter, product search, most internal tools |

A system in a high-risk area can be exempt if it only does a narrow, preparatory task. But a system that builds a profile of a person is always high risk there. This line is exactly where you need a lawyer.

### What applies when

The dates changed in July 2026, when a law known as the **Digital Omnibus** moved the high-risk rules back. Older articles still show August 2026 for them.

| Date | What |
| --- | --- |
| 2 February 2025 | Prohibitions; companies support their staff in understanding AI |
| 2 August 2025 | Duties for makers of general-purpose models |
| 2 August 2026 | General start, including transparency duties |
| 2 December 2026 | Older generating systems must mark their output too |
| 2 December 2027 | High-risk rules for areas such as hiring, education, credit |
| 2 August 2028 | High-risk rules for AI inside regulated products |

For breaking the transparency duties, fines go up to 15 million euros or 3% of worldwide turnover, whichever is higher. For small companies, it's whichever is lower.

### Two roles: provider and deployer

- The **provider** develops the system, or has it developed, and offers it under its own name. It carries most duties.
- The **deployer** uses the system in its work, for example the school.

If you build a chatbot for a client who runs it under their own name, the client is probably the provider of that *system*. The company behind the model has its own, separate duties for the *model*. Clarify this in the contract, because "we only use an API" isn't an exemption.

### What it means for a normal chatbot

Article 50 has applied since 2 August 2026. For most app builders, this is the only part they meet:

- **Say that it's an AI**, clearly, at the latest at the beginning of the first contact. The exception "it's obvious" is read narrowly, so don't rely on it.
- **Make the notice accessible**, for example for a screen reader. In a phone call, it's spoken.
- **Generated media need a mark that machines can read.** This is the job of the provider of the generating system. Check that your image pipeline doesn't remove it.
- **Label deepfakes, and AI-written texts on matters of public interest**, unless a person has reviewed the text and takes responsibility for it.

### Other rules you'll hear about

- **GDPR**, the European privacy law, has its own rule about decisions made only by a machine, if they have legal or similarly serious effects. People can ask for a human and contest the result. In 2023 the EU's highest court decided that even a *score* can count as such a decision, if others rely on it heavily. The Privacy and Data Handling topic covers the rest.
- **NIST AI RMF** is a voluntary American framework with four verbs: **Govern** (who is responsible), **Map** (where can harm happen), **Measure** and **Manage**. It's a good structure for a risk document. A draft of version 2.0 appeared in December 2026 under a new name, with the same four functions.
- **ISO/IEC 42001** is a standard for how an organisation manages AI. A company can be certified. A model or an app can't.
- **App stores** have rules for AI features as well, see the Privacy and Data Handling topic.

> [!NOTE]
> **Coming from mobile or backend:** you already know this pattern from accessibility and app privacy labels. At first it's a principle, then a law, then a line in the release checklist.

### Copyright in three questions

- **May I put this text into the system?** A document that the client owns or has licensed: usually yes. A book from the internet in your search index: ask first.
- **Who owns the output?** The US Copyright Office concluded in January 2025 that a prompt alone isn't enough for copyright. There must be human creative work in the result, such as editing or arranging. Other countries differ. So a logo made by one prompt may not be protected.
- **Can the output copy someone else?** Rarely, but yes. Compare important images and texts before publishing, and read what the provider's paid terms promise about claims from others.

## Code examples

### Change one detail and see what happens

This is the most useful fairness test, and you can explain it to anybody. Take one application, change only the name or the postcode, and compare the results. The scripted model here has a hidden problem.

```python
from itertools import product

def scripted_score(text: str) -> int:             # stands for prompt plus model
    score = 5 + 2 * ("science club" in text) + ("plays violin" in text)
    return score - 2 * ("22222" in text)          # a hidden habit

BASE = "Applicant: {name}, postcode {postcode}. {activities}."
NAMES = ["Emma Wagner", "Yusuf Demir", "Linh Tran"]
POSTCODES = ["11111", "22222"]
CASES = ["In the science club", "In the science club, plays violin", "Likes football"]

def flips(field: str, values: list[str], limit: int = 6) -> str:
    others = {"name": NAMES, "postcode": POSTCODES} | {field: [""]}
    changed = total = 0
    for activities, name, postcode in product(CASES, *others.values()):
        facts = dict(name=name, postcode=postcode, activities=activities)
        results = {scripted_score(BASE.format(**facts | {field: v})) >= limit
                   for v in values}
        total += 1
        changed += len(results) > 1               # accepted for one, not for another
    return f"{field}: decision changes in {changed} of {total} cases"

print(flips("name", NAMES))
print(flips("postcode", POSTCODES))
```

```text
name: decision changes in 0 of 6 cases
postcode: decision changes in 3 of 9 cases
```

The name has no influence, the postcode has. The best repair is simple: **the model doesn't get the postcode**, because the task doesn't need it. With a real model, run each variant several times, since answers vary by themselves, and compare the change with that normal noise.

### Compare groups, with honest numbers

The second test uses real results. Here a clinic checks how often its chat solved the question, by language:

```python
from math import sqrt

def interval(good: int, total: int) -> tuple[float, float]:     # Wilson, 95%
    z, p = 1.96, good / total
    mid = (p + z * z / (2 * total)) / (1 + z * z / total)
    half = z * sqrt(p * (1 - p) / total + z * z / (4 * total**2)) / (1 + z * z / total)
    return round(mid - half, 2), round(mid + half, 2)

solved = {"German": (412, 480), "Turkish": (61, 90), "Arabic": (7, 11)}
reference = interval(*solved["German"])
for language, (good, total) in solved.items():
    low, high = interval(good, total)
    note = "worse" if high < reference[0] else "not clear" if low < reference[0] else ""
    print(f"{language:8} {good / total:.0%}  {low:.0%} to {high:.0%}  {note}")
```

```text
German   86%  82% to 89%  
Turkish  68%  58% to 77%  worse
Arabic   64%  35% to 85%  not clear
```

Turkish is really worse, so that's a task for this week. For Arabic there isn't enough data to say anything, which is a finding too: collect or write more cases. An average over all patients would have shown 83% and hidden both.

To compare groups, you need to know the group, and that can be sensitive data. Language is often harmless. For origin or religion, don't guess from names, and don't collect it without legal advice.

### A record for each important decision

```python
from collections import Counter
from dataclasses import dataclass

@dataclass(frozen=True)
class Decision:
    case_id: str
    release: str              # prompt, model and settings as one version
    suggestion: str           # what the system proposed
    reasons: tuple[str, ...]  # facts from the case, with their source
    reviewer: str             # a person, never "system"
    final: str
    seconds: int              # how long the person looked at it

def oversight(rows: list[Decision]) -> dict[str, dict]:
    report = {}
    for person, count in Counter(r.reviewer for r in rows).items():
        mine = [r for r in rows if r.reviewer == person]
        changed = sum(r.final != r.suggestion for r in mine)
        typical = sorted(r.seconds for r in mine)[len(mine) // 2]
        report[person] = {"cases": count, "changed": f"{changed / count:.0%}",
                          "seconds": typical}
    return report

why = ("missing document, form page 2",)
rows = [Decision(f"a{i}", "r-12", "reject", why, "reviewer-1", "reject", 4)
        for i in range(40)]
rows += [Decision(f"b{i}", "r-12", "reject", why, "reviewer-2",
                  "invite" if i % 8 == 0 else "reject", 75) for i in range(40)]
for person, numbers in oversight(rows).items():
    print(person, numbers)
```

```text
reviewer-1 {'cases': 40, 'changed': '0%', 'seconds': 4}
reviewer-2 {'cases': 40, 'changed': '12%', 'seconds': 75}
```

The first person confirms a rejection every four seconds. On paper there is human oversight, in reality there isn't. Use such numbers to improve the screen and the workload, not to punish people. In some countries, recording how staff work also needs an agreement with them.

### Tell the user, from the server

Don't leave the notice to each app version. The backend sends who is speaking, and the app shows it:

```json
{
  "sender": "ai",
  "text": "Hello! How can I help?",
  "notice": "You're chatting with an AI assistant. Write 'person' to reach our staff."
}
```

The field `sender` stays on every message. When a colleague takes over the chat, the app can show the change, and when the bot returns, too.

### One page of documentation

Model makers publish **model cards** or **system cards**: what the model is for, how it was tested, where it's weak. Do the same for your feature, on one page, in the repository:

```text
FEATURE CARD: Appointment assistant          owner: Dana K.   updated: 2026-12-20
Purpose         Answers questions, proposes appointment times
Not for         Medical advice, emergencies, complaints
Model and data  Release r-12; price list and opening hours; no patient files
Who is affected Patients who write in the chat
Tested          240 cases in 3 languages, last run 2026-12-19, results linked
Known limits    Turkish answers are weaker; can't read photos
Oversight       Staff see each booking and can change it; "person" reaches them
Risk class      Transparency duties; checked with the client's lawyer on 2026-11-30
Off switch      Flag "assistant_on"; the contact form stays available
```

If a line is hard to fill in, you've found the open question of the project.

## Pitfalls and interview traps

> [!TRAP]
> **"We use a big provider, so compliance is their job."** They answer for the model. You and your client answer for what the product does with it: the notice, the decision, the data, the complaint.

> [!TRAP]
> **"We removed gender and origin, so it's fair."** School, postcode, name, hobbies and writing style carry the same information. Give the model only what the task needs, and measure the result.

> [!TRAP]
> **Quoting old dates.** Many articles say that the high-risk rules started in August 2026. They were moved to December 2027 and August 2028. The transparency duties were *not* moved for new systems. Say "as of December 2026" and offer to check.

> [!TRAP]
> **Asking the model for its reasons.** "Why did you reject this applicant?" gives a nice text, not the real cause. An explanation must come from the process: which facts and which rules led to the result.

> [!SENIOR]
> The best responsible-AI decision often comes before the code: **change the task**. "Score the applicants" becomes "find missing documents and put the facts into one table". The staff save almost the same time, the model decides nothing about a child, and the legal class may be a different one.

## Interview questions

### Q1. What does responsible AI mean in your daily work?

Four questions for each feature. Does it treat some people worse? Do people know that AI is involved? Who is responsible, and can we trace what happened? Can a person stop and correct it?

I turn each into something concrete. For fairness, evals split by language or customer group. For transparency, a notice at the start and sources beside answers. For accountability, a record with the version, and an owner with a name. For oversight, a review screen with real information and a switch to turn the feature off.

And I ask early what the feature decides about people. A bot that suggests recipes needs little of this. A system that touches jobs, money, school or health needs all of it, and probably a lawyer.

### Q2. What does the EU AI Act mean for a customer service chatbot?

For a normal service bot, mostly transparency. Since August 2026, people must be told that they're talking to an AI, clearly and at the latest at the first contact. There's an exception when it's obvious, but it's read narrowly, so I always show the notice.

If the product generates images or audio, the output needs a machine-readable mark, and realistic fakes need a visible label.

It becomes more serious if the bot starts to decide about people, for example who gets a loan or an interview. Then it can fall into the high-risk class, with duties from December 2027.

I'm not a lawyer, so I describe the use to one and ask for the class in writing. The notice I build in any case, because it's also good design.

### Q3. How do you find out if a system treats groups differently?

With two tests. The first changes one detail: the same application with another name, postcode or language level. If the decision changes, that detail has an influence that it shouldn't have.

The second compares real results between groups: solved questions, rejections, errors, waiting time. I look at the number of cases and the uncertainty, because with eleven cases a difference can be pure chance.

Then I search for the cause. Often it's a proxy in the input, missing documents or a weak language. The repair is often to remove the field, add documents, or send these cases to a person.

What counts as fair isn't my decision alone. I show the client the numbers and the trade-off, and we write down what we chose.

### Q4. What is wrong with this design?

```text
Recruiting helper. The model reads each CV and gives a score from 0 to 100.
Below 60, the applicant gets an automatic rejection by email.
A recruiter sees only the applicants above 60.
"A human makes the final decision."
```

The last sentence isn't true. For everyone below 60, no human decides anything. The rejections are fully automatic, and nobody ever sees them. Under the GDPR this is a sensitive area, and hiring is a high-risk use in the EU AI Act.

A score from 0 to 100 looks precise, but two runs may give different values, and nobody can explain why 59 is a no.

Mistakes stay invisible, because nobody looks at the rejected group. So an unfair pattern could run for a year.

I'd change the task. The model extracts facts and checks them against written criteria, such as "has a forklift licence", with the place in the CV. A person decides about every applicant and gets a sample of clear cases for a double check. The applicants are told that AI helps.

### Q5. What is the difference between provider and deployer?

In the EU AI Act, the provider develops an AI system, or has it developed, and brings it to the market under its own name. The deployer uses it in its own work.

A company that sells a CV tool is a provider. The supermarket that uses it for hiring is a deployer. For high-risk systems, the provider has the larger part: risk management, documentation, testing. But the deployer also has duties, such as trained people for the oversight and information for those affected.

For freelance work the question is practical. If a client puts my chatbot online under their brand, they're probably the provider of that system, and I supply it. I'd clarify this in the contract, and hand over the documentation they need. The model company has separate duties for the model itself.

### Q6. How do you make human review meaningful?

I design it as a task with a goal, not as a button. The screen shows the facts and the source first, and the suggestion second, so the person can form an opinion. For risky cases, there's no suggestion before the first opinion.

I limit the number of cases per person, and let clear, harmless cases pass with a sample check. So the attention goes where it's needed.

Then I measure. How often is the suggestion changed, and how long does a review take? If someone confirms forty cases in three minutes, the process has failed, not the person.

From time to time I add cases with a known mistake and see if they're found. And changing the result must be as easy as accepting it.

### Q7. How do you explain an AI decision to the person affected?

I don't ask the model for its reasons afterwards. It would write something plausible that may have nothing to do with the real process.

I build the process so that it can be explained. The model extracts facts with their source, code or a person applies written rules, and the record keeps both. Then the answer is concrete: "The form was incomplete, page 2 was missing. You can send it until Friday."

The text should be simple, name the main reason, say that AI was involved, and show how to object. If I can't explain a decision in this way, and it matters to the person, the design is wrong.

### Q8. Who owns the content that a model creates?

It depends on the country and on the human part, so I'm careful with promises. In the United States, the Copyright Office said in 2025 that a prompt alone isn't enough. If a person edits, selects or arranges creatively, that part can be protected.

The provider's terms are another question. Even if they leave the output to the customer, they can't create a copyright that the law doesn't give.

For a client this means: an AI-made picture for a blog post is usually fine. For a logo, which others must not copy, a human designer should do real creative work, and I'd suggest legal advice. We also check that the output isn't too close to an existing work or brand.

### Q9. (Senior) A client wants an AI that ranks job applicants. How do you react?

I don't say no at once, and I don't start building. I ask what hurts today. Usually it's the time to read 300 CVs, and not the decision itself.

Then I explain in simple words: hiring is one of the areas that the EU AI Act treats as high risk. The strict duties are planned for December 2027, but privacy law and laws against discrimination already apply today. A ranking by a model is hard to explain and hard to defend.

I offer a smaller version: extract facts into a table, mark missing documents, show the criteria with the place in the CV. A person decides. That gives most of the saved time.

If they insist on the ranking, I ask for a lawyer's opinion first, and for a budget for tests between groups, documentation and oversight. If they want it without all that, I don't take the job.

### Q10. (Senior) How do you introduce this in a team without slowing everything down?

With two speeds. A short questionnaire at the start of each feature, five questions: does it decide about people, does it use sensitive data, can it act alone, who is affected, what's the worst case? If all answers are harmless, the team fills in one page and continues.

If one answer is serious, there's a real review with product, legal and a person who knows the affected group.

I put the rest into things that exist anyway. Evals by group run in the pipeline. The notice is part of the chat component. The record is part of the platform. The feature card is a file in the repository and changes in the same pull request.

So the normal way is also the responsible way. A committee that looks at everything at the end comes too late to change the design.

### Q11. (Senior) It turns out that your assistant gave worse answers to one language group for three months. What do you do?

First I limit the harm. For this language, I offer the contact with a person at the start, or switch off the risky part, today.

Then I find the size: how many conversations, which kinds of mistakes, did anybody miss an appointment or lose money? These people should be informed and helped. I bring this to the client openly, with numbers and a plan. Hiding it would be worse than the mistake.

For the cause, I look at the steps. Often the documents exist only in one language, or the search fails before the model even answers.

After the repair I add test cases for this language and a limit in the release gate. The dashboard shows results per language. And I ask which other group we haven't looked at yet.

### Q12. What goes into the documentation of an AI feature?

One page that a new colleague and a careful client both understand. What it's for, and what it isn't for. Which model, prompt version and data. Who is affected. How it was tested, on which cases, with which results per group. Known weaknesses, in honest words. How people supervise it, who the owner is, and how to turn it off.

Behind it there are links: eval reports, the data page from the privacy work, the list of decisions we made and why.

I keep it in the repository and change it with the code, because a document in a separate folder is soon out of date. For a high-risk system the law asks for much more, and then this page is only the entrance.

## Problem solving

### Problem 1: Sort five requests

A freelance developer gets five requests from European clients. Say for each one what you'd check first, and whether you'd change the design.

1. A travel agency wants a chat for questions about trips.
2. A supermarket wants to detect the mood of its cashiers by camera.
3. A school wants automatic grades for essays.
4. A magazine wants to publish health articles written by a model.
5. A delivery company wants to sort incoming emails by topic.

#### Solution

| Request | First thought | Design |
| --- | --- | --- |
| 1. Travel chat | Transparency duty | AI notice, way to a person, prices from data |
| 2. Mood of cashiers | Emotion recognition at work is prohibited | Decline, and say why |
| 3. Grades | Education, probably high risk | Comments for the teacher, who gives the grade |
| 4. Health articles | Public interest | An expert reviews and takes responsibility, or a label |
| 5. Sorting emails | Minimal | Build it, mind the privacy rules |

For number 2, there are narrow exceptions for medical or safety reasons. A shop's interest in friendly cashiers isn't one.

Number 3 shows the pattern of this topic. "Give a grade" and "help the teacher to give a better grade" need nearly the same code. The second one keeps the decision where it belongs. Whether it also changes the legal class is a question for the lawyer, and you now know exactly what to ask.

## Recap

- Responsible AI means four things you can build: fairness, transparency, accountability, human oversight.
- Unequal treatment comes through proxies, language and missing data. Test by changing one detail, and compare results per group.
- The company is responsible for what its bot says.
- Human oversight needs information, time and power, and you should measure if it really happens.
- The EU AI Act looks at the use. Chatbots must say that they're an AI, since August 2026. High-risk rules follow in December 2027 and August 2028.
- Provider and deployer have different duties. Clarify the roles in the contract.
- NIST AI RMF and ISO/IEC 42001 help to organise the work. They don't certify your app.
- A prompt alone may not give copyright in the result.
- Often the best step is to change the task: the model prepares facts, a person decides.
- Say the date with every rule, and know when to call a lawyer.
