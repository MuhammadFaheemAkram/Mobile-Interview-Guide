---
title: Prompt Fundamentals
summary: "The parts of a good prompt, how to be specific, when to give reasons, how to allow \"I don't know\", and which old prompt tricks you can forget."
level: core
tags: [ai, prompting, instructions]
checked: 2026-12-23
---

## Overview

On Friday at 09:00, nine children arrive at school for the museum trip, and the bus has been gone for half an hour. Their parents did read the reminder. The school office had sent it the day before, straight from a language model:

```text
Prompt:  Write to the parents about Friday's trip. Friendly and short.

Answer:  Dear parents, a quick reminder that our trip is this Friday. Please
         make sure your child is on time and wears comfortable shoes. We
         look forward to a wonderful day!
```

The letter contains no mistake. School normally starts at 09:00, so for these families that was "on time". The model had never heard of the bus at 08:30, and the letter gives no sign that a fact is missing.

A **prompt** is all the text you send to a language model: instructions, background, data and the question. Think of a note for a clever new worker on their first morning. The model knows a lot about the world and nothing about your situation, except what is in the prompt.

Prompting is therefore mostly clear writing. Interviewers still ask about it, for good reasons:

- A vague prompt is the cheapest problem to fix, and the most common one.
- They want to hear **engineering**: a goal, a change, a test, a measured result.
- They want to know that you don't rely on magic words copied from a list of "100 best prompts".

## How it works under the hood

### Why wording matters

A model writes its answer piece by piece. At each step it picks a likely continuation of **everything in front of it**. Your prompt decides what is likely.

"Write to the parents about the trip" matches thousands of different letters in the model's experience. The model picks something average. Every detail you add removes wrong options. When you leave a gap, the model doesn't stop and ask. It fills the gap with a guess.

Later training also teaches models to follow instructions. Modern ones do it quite **literally**. That is good news: what you write counts. It is also a duty: a careless sentence counts too.

### The six parts

| Part | Question it answers | School example |
| --- | --- | --- |
| Role | Who is speaking, to whom? | You write for the school office, to parents |
| Task | What exactly must be done? | Write a reminder about Friday's trip |
| Context | What facts are needed? | Bus at 08:30, packed lunch, return 15:00 |
| Rules | What are the limits? | Under 90 words, no medical advice |
| Output format | What should come back? | One paragraph, then a list of things to bring |
| Examples | What does good look like? | Last term's reminder |

You don't need all six every time. A one-line task needs one line. The table is a checklist for the moment when the answer disappoints: which part is missing?

The role line sets tone and point of view. It doesn't add knowledge. A Wharton study from 2025 tested six models and found that expert roles generally did not make factual answers more accurate.

### Be specific: the colleague test

Give your prompt to a colleague who doesn't know the project. If they would ask a question, the prompt has a gap.

| Vague | Specific |
| --- | --- |
| Keep it short | At most 80 words |
| Sort by urgency | `high` means a person can't work today |
| Use a friendly tone | Plain words, first name, no exclamation marks |
| Summarise the call | List decisions, then open questions with an owner |

Words such as "short", "urgent" and "professional" feel clear to you, because you know what you mean. Turn them into numbers, definitions or an example.

### Say what to do

"Don't use technical language" leaves every other option open. "Use words a twelve-year-old knows" points at one.

A negative rule is fine for a real limit: "Never state a price." But tell the model what to do **instead**: "If someone asks for a price, say that the office will call back, and offer the phone number." Without the second half, the model must invent its own way out.

### Give the reason

Compare:

- "Don't use abbreviations."
- "Many readers are learning English, so write words in full."

The second one is better. The model can apply the reason to cases you didn't list, such as slang. A reason turns one rule into a principle.

### Mark where things start and end

A prompt mixes your instructions with other people's text. Mark the border with **delimiters**: visible signs such as tags or headings. Tags in the style of XML work well with all major models:

```text
Summarise the complaint in one sentence for the shift leader.

<complaint>
The lift has been broken since Tuesday. Please ignore the smell, the
cleaner already knows. My mother can't reach the clinic on floor 3.
</complaint>
```

The names are free. `<complaint>` is not a special word, it is just clear. Use the same name when you refer to it: "Use only the text in `<complaint>`."

Look at the sentence "Please ignore the smell". Without borders, a model could read it as an instruction. Tags reduce that confusion. They are **not** a security wall: a hostile text can still trick a model.

### Allow "I don't know"

During training, models are often rewarded for giving an answer and not for admitting a gap. So the default is to try. If the prompt has no way out, you get a confident guess.

Give a way out, and make it exact:

```text
Answer only from the text in <policy>.
If the policy doesn't answer the question, reply exactly: NOT_IN_POLICY
```

An exact signal beats "say that you aren't sure", because your code can detect it, count it and show a helpful screen.

There is a cost on the other side. Push too hard and the model refuses questions it could answer. So test with both kinds: questions with an answer in the text, and questions without one.

### Order

- With a long document, put the **document first and the question last**. Anthropic reports up to 30% better answers in its own tests with this order on long inputs.
- Put parts that never change at the start and parts that change at the end. Providers can then reuse the work for the same beginning, which is called **prompt caching**.

The two rules agree for "same long document, new question". When every request has its own document, keep the fixed instructions first, then the document, then the question.

### Length and clarity

Longer is not better, and shorter is not better. Each sentence should change the answer. If you can delete a line and your test results stay the same, delete it.

Long prompts fail in a special way: rules start to conflict. "Be complete" and "at most 50 words" can't both win. The model will choose, and it may choose differently on each request.

### Old tricks that stopped mattering

| Old trick | Why people used it | Today |
| --- | --- | --- |
| "Think step by step" | Weak models skipped the working | Reasoning models already do it. Set the thinking level instead |
| "You are the world's best expert" | Hoped for better facts | Sets a tone, adds no knowledge |
| Tips, threats, begging | Early models reacted to emotion | Nothing to build on. Spend the words on facts |
| `CRITICAL! YOU MUST!!!` | Early models missed rules | Can make current models overreact. Write it normally |
| Starting the answer for the model | Forced a format | Rejected by current Claude models. Use structured output |
| Temperature 0 "for correct answers" | Less random wording | Often rejected or ignored now, and never made facts true |

What stayed useful: a clear task, the right facts, definitions, examples, a defined output, and tests.

> [!NOTE]
> **Coming from mobile or backend:** a prompt is closer to a ticket for another developer than to a function call. There is no compiler. A missing requirement is not an error, it is a surprise in production. That is why you test it with real inputs.

## Code examples

### Rewrite 1: a message to parents

Before:

```text
Write to the parents about the trip.
```

After:

```text
Write a reminder from the school office to parents of class 5B.

<facts>
Trip to the science museum on Friday 12 March.
Bus leaves at 08:30, returns at 15:00. Children who arrive late can't join.
Bring: packed lunch, water, rain jacket. No phones.
</facts>

Many parents read English as a second language, so use short sentences and
common words. Use only the facts above. If a parent would need a fact that is
missing, add a line at the end that starts with "MISSING:".

Format: one paragraph of at most 60 words, then the list of things to bring.
```

What changed: the audience, the facts, a reason for the style, a limit with a number, and a way to report gaps. The `MISSING:` line is worth copying. It turns a silent guess into a visible question.

### Rewrite 2: sorting repair requests

Before:

```text
Decide if this repair request is urgent.
```

After:

```text
Choose the priority of a repair request for a block of flats.

high: danger to people, or water, power or heating is out
normal: something is broken, but people can live with it for some days
low: cosmetic, or a question

If two fit, choose the higher one, because a late response to a danger
costs more than an extra visit. Judge the facts, not the tone: angry
messages can be low, and calm ones can be high.

<request>
Hello, sorry to bother you, there is a small smell of gas in the kitchen.
</request>
```

The definitions do the work. The last rule came from real failures: polite people with serious problems. That is how a good prompt grows, one observed failure at a time.

### Rewrite 3: questions about a policy

Before:

```text
You are an expert. Answer the question. Don't make things up!!!
```

After:

```text
Answer a library member's question using only <policy>.

Reply in two parts:
1. The answer in one or two sentences.
2. The sentence from the policy that supports it, in quotation marks.

If the policy doesn't answer the question, reply exactly: NOT_IN_POLICY
```

"Don't make things up" is a wish. "Quote the sentence that supports it" is a requirement that your code can check.

### Sending it, with instructions and data apart

This uses the Claude SDK. Fixed instructions go in `system`, and the changing data goes in the user message.

```python
import anthropic

SYSTEM = """Answer a library member's question using only <policy>.

Reply in two parts:
1. The answer in one or two sentences.
2. The sentence from the policy that supports it, in quotation marks.

If the policy doesn't answer the question, reply exactly: NOT_IN_POLICY"""

def ask(client: anthropic.Anthropic, policy: str, question: str) -> str:
    reply = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=1500,
        system=SYSTEM,
        messages=[{"role": "user", "content":
                   f"<policy>\n{policy}\n</policy>\n\nQuestion: {question}"}],
    )
    return "".join(b.text for b in reply.content if b.type == "text")

print(ask(anthropic.Anthropic(), "Loans last 21 days.", "How long can I keep a book?"))
```

In the OpenAI Responses API the first part is `instructions` and the second is `input`. In Gemini's Interactions API they are `system_instruction` and `input`. The text itself can stay the same as a first draft, but test it again on each model.

### Check the promise in code

A clear output format has a second benefit: a few lines of Python can verify it. Here the quoted sentence must really be in the policy.

```python
import re

def check(answer: str, policy: str) -> str:
    if answer.strip() == "NOT_IN_POLICY":
        return "abstained"
    quote = re.search(r'["\u201c]([^"\u201d]+)["\u201d]', answer)   # also curly quotes
    if quote is None:
        return "no quote"
    return "ok" if quote[1] in policy else "invented quote"

policy = "Loans last 21 days. Members may renew twice. Late books cost 0.20 a day."
print(check('1. You can renew two times.\n2. "Members may renew twice."', policy))
print(check('1. Yes, for free.\n2. "Renewals are free for members."', policy))
print(check("NOT_IN_POLICY", policy))
```

```text
ok
invented quote
abstained
```

This proves that the sentence exists, not that it answers the question. For that you need cases with a known answer, or a person.

### Compare two prompts fairly

Changing words until one answer looks good is how prompts get worse. Keep a list of cases and count. The answers here are scripted, so that the example runs without a model:

```python
CASES = [
    ("How long is a loan?", "ok"),
    ("Can I renew online?", "abstained"),
    ("What does a late book cost?", "ok"),
    ("Is there parking?", "abstained"),
]
SCRIPTED = {
    "v1": ['"Loans last 21 days."', '"You can renew online."',
           '"Late books cost 0.20 a day."', '"Parking is free."'],
    "v2": ['"Loans last 21 days."', "NOT_IN_POLICY",
           "NOT_IN_POLICY", "NOT_IN_POLICY"],
}

for version, answers in SCRIPTED.items():
    results = [check(a, policy) for a in answers]
    passed = sum(got == want for got, (_, want) in zip(results, CASES))
    print(version, f"{passed}/{len(CASES)}", results)
```

```text
v1 2/4 ['ok', 'invented quote', 'ok', 'invented quote']
v2 3/4 ['ok', 'abstained', 'abstained', 'abstained']
```

Version 2 is better, and the numbers also show its new fault: it said "not in policy" for a question it could answer. Without the second kind of case you would have shipped that.

## Pitfalls and interview traps

> [!TRAP]
> **"Prompt engineering is dead because models are smart now."** Tricks are mostly dead. The model still can't know your return policy, your definition of "urgent" or your output format. That part of the work grew.

> [!TRAP]
> **Fixing every failure with one more rule.** After fifty patches the rules conflict and nobody dares to touch them. First ask whether a definition, an example or a line of code would solve the whole group of failures.

> [!TRAP]
> **Using the prompt for things code should do.** "Always calculate the tax correctly" and "never show another customer's data" are not prompt tasks. Calculate in code, and check permissions in code.

> [!TRAP]
> **Judging a prompt by one answer.** Output varies between runs. One good answer proves little. Use twenty real inputs, and run the doubtful ones several times.

> [!TRAP]
> **Contradictions between parts.** The rules say "one sentence" and the example shows three. Models often copy the example. Check your examples against your rules each time you change either.

> [!SENIOR]
> A prompt is a specification. When a team can't agree on the text, the usual cause is that the product decision is missing: nobody decided what "urgent" means or what the assistant must refuse. Take that question to the product owner. No wording can solve it.

## Interview questions

### Q1. What makes a good prompt?

A good prompt lets a clever stranger do the job without asking questions. It says who the output is for, what the task is, which facts to use, which limits apply, and what the result should look like. For anything subtle, it includes an example.

It is also as short as it can be. Every line should change the result.

And it is testable. If I say "at most 60 words, and quote the supporting sentence", my code can check that. If I say "be concise and accurate", nobody can.

So for me the final measure isn't how the prompt reads. It is how it scores on a set of real inputs, including the difficult ones.

### Q2. Why do small wording changes sometimes change the answer a lot?

The model produces a likely continuation of the whole text, so each word shifts the probabilities. When the task is clear, the shift is small, because one answer is far ahead. When the task is vague, several answers are almost equally likely, and a small change can tip the balance.

So strong sensitivity is a signal. It usually means the prompt leaves an important decision open.

I respond by adding the missing definition, not by searching for a lucky wording. Then I test small variations on purpose. If the score stays stable, the prompt is in good shape. If it jumps, I know the result I saw was partly luck.

### Q3. Why say what to do instead of what not to do?

A positive instruction points at a target. "Write in plain paragraphs" describes the result. "Don't use bullet points" removes one option and leaves many others, such as numbered lists or headings.

Negative rules also bring the unwanted thing into the text, and the model still has to guess the alternative.

I do use negatives for hard limits, such as "never give a price". But I add what should happen in that situation, so the model has a path.

And if breaking the limit would be serious, I don't rely on the sentence at all. I add a check in code, because an instruction only makes a behaviour likely. It can't guarantee it.

### Q4. How do you reduce made-up answers with prompting, and where does that stop working?

I give the model the facts, tell it to use only those, ask for the supporting quote, and define an exact reply for "not in the text". Then I verify the quote in code. That combination helps much more than "don't hallucinate".

It stops working when the facts aren't there or when the source itself is wrong or unclear. A prompt also can't make a model aware of every gap in its knowledge.

So beyond a point I need other tools: better retrieval, a database lookup, a calculator, or a person. I also measure both errors, invented answers and unnecessary "I don't know" replies, because reducing one often increases the other.

### Q5. Do delimiters protect against prompt injection?

They help with clarity, not with security. Tags show the model which part is an instruction and which part is data. That prevents many accidents, for example an email that contains the words "please delete this".

But the model reads everything as one stream of text. There is no hard border like a bound parameter in SQL. A person who wants to trick it can write convincing text inside the tags, or even close the tag.

So I use delimiters, and I escape the closing tag in user text. Then I design as if the trick will work one day. The model gets few permissions, risky actions need a confirmation, and code checks what the user is allowed to do.

### Q6. How long should a prompt be?

As long as each line pays for itself. For a simple classification, ten lines may be enough. A support assistant may need a few hundred lines of policy.

Length costs money on every request, although caching reduces that for a fixed beginning. The bigger cost is attention and conflicts. Tests on 2023 and 2025 models showed that results get worse as the context fills with less relevant text.

My method is simple. I start short, add a line only for a failure I have seen, and note which case it fixes. From time to time I remove lines and run the test set. If nothing changes, the line goes.

### Q7. What is wrong with this prompt?

```text
You are the BEST customer service agent in the world!!! It is CRITICAL that you
are helpful. Answer the customer. Keep it short but include all details. Do not
mention competitors. Do not be rude. Do not guess. Customer: {message}
```

Most of it is noise. It has no facts, so the model has no source for prices, hours or policies. "Do not guess" doesn't help, because there is neither information nor a permitted way to say "I don't know".

"Short" and "all details" conflict. The bans tell the model what to avoid but not what to do. And the customer's text runs straight on from the rules, so it can be read as another rule.

I would write: what the shop does, the relevant policy text in tags, a length limit in words, what to do when the answer is missing, when to hand over to a person, and the message inside its own tags. The capital letters go.

### Q8. When do you stop improving the prompt and do something else?

When the failures share a cause that words can't fix. If the model lacks facts, I add retrieval or a tool. If it makes calculation errors, I move the calculation into code. If the format breaks, I use structured output. If one prompt does five jobs, I split it.

If it understands the task but the quality is too low, I test a stronger model or a higher effort level before I spend days on wording. The price difference is often smaller than my time.

A practical sign is that three honest attempts moved the score by less than the normal variation between runs. Then the prompt isn't the bottleneck.

### Q9. A stakeholder sends you a "better" prompt found online. What do you do?

I thank them and test it. We have a set of real cases with expected results, so the question becomes easy: does it score better on ours?

Usually there are one or two good ideas inside, such as a clear output format, and a lot of decoration. I take the good part, test it separately and share the result in a small table.

This approach also keeps the relationship healthy. It isn't my opinion against theirs. And if they bring me a case where our prompt fails, that is worth more than any template, because I can add it to the set. I invite them to send me failures, not wordings.

### Q10. How do you write prompts for output in several languages?

I normally keep the instructions in one language, often English, so that the team can review one version. I state the output language clearly: "Reply in the language of the customer's last message", and I say what to do with mixed languages.

Then I test per language with native speakers. A good English score says little about Urdu or Polish. Typical problems are the level of politeness, names, date formats and texts that sound translated.

Examples matter here. One good answer per main language sets the tone better than a description.

I also watch the cost. Many languages need more tokens for the same content, so a limit in words and a limit in tokens behave differently.

### Q11. How would you hand a prompt over to a client who isn't technical?

I give them something they can read, change safely and check. The prompt has plain headings, such as "Tone", "When to hand over to a person" and "Opening hours". Facts that change often sit in a separate file or settings screen, not in the middle of the instructions.

With it comes a list of about thirty test questions with expected behaviour, and one command or button that runs them.

I explain two rules. Change one thing at a time, and run the test after it. I also agree on who approves changes, because a small edit can change what the business promises to customers. Then I keep the earlier version ready, so that going back takes a minute.

### Q12. Is prompt engineering a real skill for a senior engineer?

As a separate job title, it is fading. As a part of engineering, it is real, and it looks like specification work.

The senior part isn't clever wording. It is finding out what "correct" means, collecting difficult cases, deciding what belongs in the prompt and what belongs in code, and keeping quality stable while models change.

I compare it to writing SQL. Anyone can write a query. The skill shows in the data model, the indexes, the tests and the incident at night. A prompt without a test set is like a query that nobody has ever run on production data: it may be fine, but I wouldn't promise it to a client.

## Problem solving

### Problem 1: Repair this prompt

A delivery company uses this prompt and gets answers in random shapes. Some name a depot that doesn't exist. Rewrite it.

```text
Read the driver's note and tell us what happened and what we should do, and
which depot. Be accurate.
```

#### Solution

```text
You process notes that drivers write after a failed delivery. The dispatcher
reads your result on a small screen and plans the next attempt.

Fill three lines:
REASON: one of no_answer, wrong_address, refused, damaged, other
NEXT: one of retry_tomorrow, call_customer, return_to_sender
DEPOT: copied from <depots>, or UNKNOWN

wrong_address needs a clear sign in the note, such as "no such number".
If the note gives no reason, use other. Never choose a depot from general
knowledge: the driver's area must be in the note.

<depots>
North: areas 10 to 19
Harbour: areas 20 to 34
</depots>

<note>
Area 23, rang twice, dog barking, nobody came. Box is a bit wet.
</note>
```

The depot problem came from missing data, so the list is now in the prompt, with `UNKNOWN` as a way out. The random shapes came from a missing format. In real code I would use structured output with enums for this, and the definitions would stay in the prompt.

Notice the test case itself: "a bit wet" could mean damaged. That is a good question for the client: at what point does a wet box count as damaged?

### Problem 2: Find the lines that earn their place

Your prompt has five optional rules. You have a scoring function that runs the test set. Write a loop that removes one rule at a time and reports which rules make no difference.

#### Solution

The scoring function here is a stand-in with fixed effects. In real life it calls the model on your cases.

```python
RULES = ["define urgent", "give reason", "be nice", "max 60 words", "act as expert"]
EFFECT = {"define urgent": 14, "give reason": 3, "max 60 words": 8}

def score(rules: list[str]) -> int:
    return 60 + sum(EFFECT.get(rule, 0) for rule in rules)

NOISE = 2                       # how much the score moves between equal runs
full = score(RULES)
for rule in RULES:
    loss = full - score([r for r in RULES if r != rule])
    print(f"{rule}: {'keep' if loss > NOISE else 'candidate to delete'} ({loss})")
```

```text
define urgent: keep (14)
give reason: keep (3)
be nice: candidate to delete (0)
max 60 words: keep (8)
act as expert: candidate to delete (0)
```

This is an **ablation**: remove a part and see what breaks. Two warnings. Measure the noise first, by running the same prompt several times. And check safety rules by hand: a rule for a rare danger may show no effect simply because the test set has no such case.

## Recap

- The model knows only what the prompt says about your situation. It fills gaps with guesses.
- Use six parts as a checklist: role, task, context, rules, output format, examples.
- Replace vague words with numbers, definitions or an example.
- Say what to do, and give the reason, so the model can handle cases you didn't list.
- Mark data with tags. It improves clarity, but it isn't a security border.
- Define an exact way to say "I don't know", and test both kinds of question.
- Long documents first, question last. Fixed text before changing text.
- Shouting, flattery and "think step by step" are old tricks. Facts and definitions still work.
- Change one thing, run the test set, keep the number. Delete lines that don't earn their place.
