---
title: Behavioural Questions with STAR
summary: "How app and backend engineers find true stories about numbers, migrations and slow reports, how to tell them so that somebody's decision is in them, and 14 behavioural questions for data roles with invented samples to adapt."
level: senior
tags: [data-engineering, behavioural, star, communication, career]
checked: 2026-12-30
---

## Overview

> "Our pipeline loaded 40 million rows a night, from six sources, with Airflow and Spark."
>
> "And if it hadn't run one night, who would have noticed?"

The candidate thinks about it and says: "The monitoring." It's a true answer, and it says that no person came to mind.

The interviewer isn't against large numbers. They want to know if the candidate knows what the data was for. Forty million rows are work. That the buyers ordered fewer coats in March because of a table is a result. A better answer would have been: "The two people who order fresh food at seven. One morning they had no numbers and ordered by feeling."

**Behavioural questions** ask what you did in a real situation. In data roles they circle around a few themes: a number was wrong, two people meant different things by the same word, somebody wanted an answer that the data didn't give, something ran twice, a change upstream broke you. They look for care, honesty about errors, and the ability to talk with people who don't write code.

You don't need a data title for this. Whoever has run a migration, explained a strange statistic to a customer, or repaired records after a bug has material. This page shows how to find it and tell it, and then goes through 14 questions.

> [!WARNING]
> **Every sample answer on this page is invented.** The people, companies and numbers don't exist. They show tone and structure. Tell only your own true stories. In a data interview, "how did you check that?" comes early, and a borrowed story has no answer to it.

## How it works: STAR, with a person who used the number

**STAR** means Situation, Task, Action, Result, plus a **lesson**. The topic with the same title in the Python track explains the method. For data stories, add one thing to each part:

| Part | Add this |
| --- | --- |
| Situation | Who used the number, and for which decision |
| Task | What you were responsible for, and who defined the meaning |
| Action | How you checked it, not only how you built it |
| Result | What somebody did differently, and what stayed wrong |
| Lesson | The check that exists today because of it |

### Weak and strong

Weak:

> "I optimised our reporting. Queries became ten times faster, and the stakeholders were very satisfied."

Strong (invented):

> "Our bakery software had a report about unsold bread. Forty branch managers used it to order for the next day, before six in the evening. It took four minutes to open, so most ordered by feeling.
>
> I was responsible for the API, and the report was a part of it. I looked at what it sent: one query for each product and day. I wrote one query for all, and stored the result for past days, because they don't change.
>
> Then I compared both versions for three branches and two weeks. They differed for one branch. The old one was wrong: it left out returns after eight in the evening. I told the head of sales before I switched over.
>
> It opens in two seconds now. In the second month, 31 of 40 managers opened it daily, up from nine. Whether less bread is thrown away, I can't prove. The numbers went down, but it was also summer."

The strong one has users, a decision, a check, an error that came to light, and a limit to what the data shows.

### What they listen for

- **"I compared it with":** a second source, a sum by hand, the old system.
- **A person with a job:** "the buyer for dairy" and not "the business".
- **Honest cause:** "sales rose after it" isn't "sales rose because of it".
- **Repair and notice:** you corrected the number, and you told those who had used it.
- **Respect for sources:** the team that made the mess had its reasons.

## Find your own stories

### Where they are

| Where to look | What you find there |
| --- | --- |
| Migrations with a script to fill old rows | Volume, risk, a way back |
| Tickets with "the number is wrong" | A definition that nobody had written down |
| The slowest endpoint you've repaired | Measuring before changing |
| An import that ran twice | Repair, and what you built against it |
| A message to a colleague: "what does this field mean?" | Working across teams |
| An analytics event that you added to an app | Whether anybody ever used it |

### The same work under another name

| You called it | In a data interview it is |
| --- | --- |
| Script for old records after a release | Backfill, with checks |
| "The app and the web show different totals" | Reconciliation, metric definition |
| Tracking events in the app | Event design, data contract |
| Nightly export for the tax adviser | Batch pipeline with a deadline |
| Admin page with counts | Reporting, aggregation, cost |
| Deleting test users before a demo | Data quality |

### Write it in five lines

```text
For whom    40 branch managers, order for tomorrow before 18:00
Wrong/slow  4 minutes, most ordered by feeling
Did         one query, past days stored
Checked     old against new, 3 branches, 2 weeks, 1 difference
Not proven  less waste: went down, but it was summer
```

If "for whom" stays empty, ask a former colleague. If nobody knows, take another story.

### Six stories for this field

| Story | Fits questions about |
| --- | --- |
| A number of yours was wrong | Honesty, repair |
| Two people meant different things | Listening, agreement |
| Something ran twice or was lost | Calm, method |
| You made it smaller or simpler | Judgement, cost |
| The data said something unwelcome | Courage |
| Your change broke somebody else | Responsibility |

> [!NOTE]
> **Coming from mobile or backend:** you've been the source for years. A story about how the analytics team suffered from your event names, and what you agreed on, is worth more here than a course certificate.

## Pitfalls and interview traps

> [!TRAP]
> **Volume as the result.** Rows, terabytes and tools describe the work. Say who decided what with it.

> [!TRAP]
> **"Because of my dashboard, sales rose by 12%."** They work with data. They'll ask what else changed in that month.

> [!TRAP]
> **No check in the story.** "Then I deployed it" is the point where a data person asks "and how did you know it was right?".

> [!TRAP]
> **Stupid users.** "They didn't understand the report." Perhaps the report was hard to understand. Say what you changed in it.

> [!TRAP]
> **Real customer data in the example.** A name, a salary or a diagnosis that you mention "only to explain" shows what you'd do with theirs.

> [!SENIOR]
> Prepare one story in which the honest result was "we can't tell". Say what was missing in the data and what you proposed instead. It's rare, and it's exactly the sentence that a team needs from its senior people.

## Interview questions

Each answer says first what they want to find out. Then comes an invented sample, and at the end how to adapt it.

### Q1. Why do you want to move from app or backend work to data?

**They want:** a reason that comes from something you did, and a realistic picture of the job.

**Sample (invented):** "In a booking app for sports courts, I'd built the endpoint for bookings. One day the operator asked me why Tuesdays were empty. I looked into the data for an afternoon and found out that the courts were blocked by regular bookings that nobody showed up for.

That afternoon had more effect than my last three features. They changed the rule for regular bookings.

Since then I've taken every task of this kind. I've noticed that I like the unglamorous part too: finding out what a field really means, comparing two totals until the difference is explained.

I know that much of the job is repairing loads and talking about definitions. I've been on the other side and have renamed fields without telling anybody. I think that helps."

**Adapt it:** name one question that you answered with data, and what somebody did because of it.

### Q2. Tell me about a number you delivered that turned out to be wrong.

**They want:** how quickly you said it, how you found the cause, and what stops it now.

**Sample (invented):** "For a language school I sent a monthly list: how many students renew their course. In April it said 71%, and the head of the school planned teachers with it.

In May I saw that a student with two courses counted twice. I'd joined students with courses and had counted rows. The right number was 64%.

I called her within the hour, before I'd repaired it. She'd hired one teacher on the basis of my number. It wasn't a disaster, but it was a contract.

I sent a corrected list for all past months, with old and new next to each other. Then I wrote two checks that run before each list: students in the result can't be more than students in the school, and the total has to match the course system.

What I took from it: I now say what one row is before I count. It sounds simple. I hadn't done it."

**Adapt it:** say who had already used the number. Without that, the story has no weight.

### Q3. Tell me about a time when two people meant different things by the same word.

**They want:** patience, precise questions, and an agreement that holds.

**Sample (invented):** "In a company that rents out tools, 'active customer' was in two reports, with 5,200 and 3,900. Each department thought that the other one couldn't count.

I was asked to 'repair' it. I didn't look for the mistake. I asked both what they use the number for. Sales wanted to know whom they can call: everybody with a contract. Service wanted to know how many machines are out there: everybody who's renting now.

So both were right. I suggested two names, 'customers with a contract' and 'customers with a rental today', and wrote each rule in two sentences. The discussion about the names took longer than the SQL.

Then both reports got both numbers, one below the other. After that nobody asked again, except a new colleague, and the text answered her.

If I'd changed one query to match the other, I'd have broken somebody's work and would have been praised for it."

**Adapt it:** quote the two meanings in the words of the people. Say who had the last word.

### Q4. Tell me about a time when data was lost or doubled, and you had to repair it.

**They want:** first stop, then understand, then repair with a way back.

**Sample (invented):** "Our import of meter readings for a water company stopped halfway on a Sunday. The colleague on duty started it again. On Monday, about 18,000 households had their reading twice, and the invoices were to go out on Tuesday.

First I asked accounting to hold the invoices. That was the only thing in a hurry.

Then I looked for a rule for the double ones: same meter, same day, same value. I copied the extra rows into a separate table, removed them in one transaction, and compared the number of readings with the supplier's file. It matched.

212 households still had two readings. Those were real: the old meter and the new one, after an exchange. My first idea had been 'keep one per household', and that would have removed them.

Since then, the import carries the file's name and line number as a key, so a second start changes nothing. We tried that together, on purpose, with the colleague from Sunday. The invoices went out on Wednesday."

**Adapt it:** say what you stopped first, and how you proved that the repair was complete.

### Q5. Tell me about a time when you talked somebody out of a report or dashboard.

**They want:** that you find the need behind the wish, without sounding superior.

**Sample (invented):** "The head of logistics of a garden centre asked for a dashboard with 24 charts. I asked if I could sit next to him for one morning.

He opened four systems, copied numbers into a sheet, and looked at one line in the end: which deliveries arrive today without anybody to unload them.

I showed him that evening what I could do in three days: a mail at half past six with exactly these deliveries. He was sceptical. He'd told his boss about the dashboard.

So I suggested we try the mail for two weeks and then talk about the charts. After two weeks he wanted a second column in the mail, with the phone number of the driver. Of the 24 charts, we built one, for the monthly meeting.

I'd nearly made the mistake of saying 'you don't need that' at the start. What helped was the morning in his office."

**Adapt it:** describe what the person really did with the numbers. Say what you built in the end.

### Q6. Tell me about a slow query or report that you made fast.

**They want:** measuring first, one change at a time, and an eye for the people who wait.

**Sample (invented):** "A museum's ticket system had a page for the evening count of the cash desk. It took 50 seconds. The staff opened it and went to get their coats.

My first idea was an index. I'd already written it when I thought that I should look at the plan. The database read the tickets of eight years to show today. The filter compared the date as text, after a conversion, so no index could have helped.

I changed the condition to a range from this morning to tomorrow morning. Then the index that already existed was used. The page took a second.

I checked the totals of ten evenings against the printed receipts, because with a changed date filter it's easy to lose the last hour. One evening differed: a late event until half past midnight. We agreed that it belongs to the day before.

I didn't need my index at all. Since then I read the plan before I have an idea."

**Adapt it:** tell the first wrong idea. It's what makes the measuring believable.

### Q7. Tell me about an error in the data that nobody else had noticed.

**They want:** curiosity, and that you follow it up instead of only mentioning it.

**Sample (invented):** "I was testing a new screen for a bike-sharing service and saw a ride of 0 metres that lasted 40 minutes. I could have ignored it. I counted: about 3% of all rides looked like that, and all of them started at five stations.

I went to one of them after work. The dock let you take a bike out and put it back, and the lock didn't click. People had tried another bike, and the first ride ran on until the system closed it.

They'd been charged for it. Not much, about two euros each.

I wrote down what I knew and what I assumed, and gave it to the head of operations and to customer service at the same time. The docks were repaired within a week. The refund took longer, because first nobody felt responsible. I asked every Friday until it was done.

Finding it was luck. The Fridays were work."

**Adapt it:** say what made you stop and look, and what you did after the first message went unanswered.

### Q8. Tell me about a change of yours that broke somebody else's work.

**They want:** responsibility for the people who read your data without your knowledge.

**Sample (invented):** "I maintained the orders service of a flower delivery. In a clean-up I split the status 'done' into 'delivered' and 'collected'. All our tests were green, and the app had been adapted.

Nine days later, somebody from controlling asked why sales had fallen by a third. Their report counted 'done'. Nobody in my team knew that this report existed.

I put the old value back into a view for them within an hour, so that they could work. Then I sat down with the analyst and we looked at which of our tables were read, and by whom. It was four people. I'd known one of them.

We agreed on something small: changes to these three tables are announced a week before in one channel, and the list of the readers is in our repository. A test fails if one of the agreed columns disappears.

What stayed with me is the nine days. My monitoring was green the whole time."

**Adapt it:** say how long it took and who noticed. Don't put it on the others, even if they'd never told you.

### Q9. Tell me about a time when you chose the simpler solution.

**They want:** that you know the bigger tool and can still leave it out.

**Sample (invented):** "A chain of petrol stations wanted the sales of 60 shops together in one place. Two of us had prepared a design with a message queue and a streaming job. It was a good design. I'd enjoyed drawing it.

Then I asked the shops when they send their data. The tills write a file at closing time, once a day. There was nothing to stream.

I proposed a job at night that collects the files, checks them, and loads them into Postgres. My colleague was disappointed, and to be honest I was too. We wrote into the document what would make us change: tills that send each sale by themselves.

It took two weeks instead of an estimated three months. It has run for two years. Last spring, the first 15 shops got new tills, and now we're really talking about the queue.

I still like the first design. It was the answer to a question that nobody had asked yet."

**Adapt it:** say what fact decided it, and under which condition you'd have gone the other way.

### Q10. Tell me about a time when the data contradicted an opinion of somebody important.

**They want:** courage with manners, and an open mind for the case that they're right.

**Sample (invented):** "The founder of a cooking-box company was sure that people leave because of the price. He was planning a discount for everybody.

I'd looked at 6,000 cancellations for something else. Those who left had had two late deliveries in the month before, three times as often as those who stayed. Price changes made hardly any difference.

I didn't bring it up in the big meeting. I asked him for twenty minutes, and began with a question: 'What would we have to see in the data if it's the price?' He said that people would leave after a price rise. We looked together. They hadn't.

He then asked something good: maybe late deliveries only happen in areas where we're new, and new customers leave anyway. I checked that. A part of the effect went away, but most of it stayed.

They tested the discount in one city and better delivery times in another. I wasn't there for the end of the test, so I can't say who was right."

**Adapt it:** show the objection that improved your analysis. Don't tell it as a victory.

### Q11. Tell me about a time when you were asked to make a number look better.

**They want:** where your limit is, and how you hold it without a fight.

**Sample (invented):** "For a report to a public sponsor, an association for sports courses needed the number of participants. We had 1,840 people and 4,100 bookings. A colleague from the office asked if I could write '4,100 participants'.

I don't think that she wanted to cheat. She'd seen both numbers and took the nicer one.

I said that I couldn't write that, because it would be wrong, and that I'd like to help with what's true. We wrote: 1,840 people with 4,100 course bookings, so more than two courses each. She liked that better, because it said that people come back.

I also put the definition below the table, so that next year nobody has to have this conversation again.

If she'd insisted, I'd have gone to the board with her, not behind her back. It didn't come to that. Most of the time, somebody who wants a better number needs a better sentence."

**Adapt it:** quote your answer word for word. If it ended badly for you, that can still be a good story.

### Q12. Tell me about explaining something technical to people who don't work in tech.

**They want:** an example from their world, and that you noticed whether it arrived.

**Sample (invented):** "The nurses of a care service asked why their hours in the app were right and wrong in the payroll file. The reason was that corrections came in after the file had been made.

My first explanation had the words 'cut-off' and 'asynchronous' in it. I saw it in their faces.

Then I took a letter box. 'The postman comes on the 25th at noon. Whatever you put in at one o'clock is still in there, it only goes with the next round.' One of them said at once: 'So then why don't you tell us when he's been?'

That was the better idea. We put a line into the app: 'Counted in this month's pay until 25 March, 12:00.' And corrections after that got a mark, 'April'.

The calls to the office went from about 30 a month to 4. I've kept the habit of asking people to tell me back what they've understood. Often the solution is in what they say then."

**Adapt it:** give the first attempt that failed. Say what the listener added.

### Q13. Tell me about something in SQL or data that you had to learn quickly.

**They want:** how you learn, and that you know where you still stand.

**Sample (invented):** "I'd written models with an ORM for years. Then our analyst left, and I got her folder with 60 SQL files. The first one had 200 lines and functions I'd never seen.

I had two weeks until the monthly reports. I didn't start with a course. I took the shortest report and copied ten rows of each table into a small database. Then I ran the query from the inside to the outside, step by step, and wrote down after each step what one row was.

On the third day I understood what `partition by` does. On the fifth I found a mistake in one of the files, or so I thought. I called her. It was on purpose: test shops had to be left out. She told me about two other things of that kind that weren't written anywhere.

The reports were ready in time, and a comment now stands above each file.

I'm still slow with complicated window functions. I write them in small steps and check each one."

**Adapt it:** name the method, one thing you got wrong, and what you can't do yet.

### Q14. Tell me about a time when you delivered something although you knew it wasn't complete.

**They want:** judgement about "good enough", and that you said it openly.

**Sample (invented):** "A town wanted to publish how full its car parks are, in time for a festival. Seven of nine car parks had sensors that we trusted. Two reported nonsense: 130% full, then empty.

I had four days. I could hold everything back, or show seven. What I didn't want was nine with two wrong ones, because after the first wrong sign nobody believes the others.

I proposed to the person in charge: seven with numbers, two with 'no information', and a phone number for complaints. She was worried about how that would look. I said that 'no information' looks better than a queue in front of a full car park.

That's how it went online. During the festival there were eleven calls, and none was about a wrong number. The two sensors were replaced in autumn. That took longer than I'd promised, because I'd only asked the supplier once.

Today I'd put a date for the missing part into the first message, and a name next to it."

**Adapt it:** say what you left out, whom you told, and what was finished later than planned.

## Problem solving

### Problem 1: Give the forty million rows a person

A candidate's line in the CV: "Built and maintained an Airflow pipeline processing 40M rows daily from 6 sources into Snowflake, 99.9% success rate." How do you turn it into a story that survives the question "who would have noticed?"

#### Solution

**First find the user.** Ask, or remember: which table at the end was opened most? By whom? At what time did somebody complain when it was late? If there were six sources, take the one that mattered.

**Then the decision.** "The buyers for fresh food order between seven and half past eight."

**Then a day on which it failed.** 99.9% invites the question about the other 0.1%. It's also unclear what was counted: single tasks, or days with complete data? With one load a day, 99.9% would mean one bad day in almost three years. Decide that before they ask.

**Told in one minute (invented):**

> "The part that people waited for was one table: sales of yesterday by shop and product, ready at half past six. Three buyers used it to order fresh food.
>
> One morning it was there, but without 40 shops. All steps were green. A buyer noticed it, because Bremen was missing, and I didn't like that it was her and not me.
>
> I added a check: the number of shops that reported, against the list of open shops. If more than two are missing, the table says so at the top, and I get a message. In the next half year it happened six times. Each time they knew it before they ordered.
>
> We processed about 40 million rows for that. The check needs 220."

The volume is still in it, in the last line, where it does some work.

### Problem 2: Is this a success?

You want to tell this: "We built a churn dashboard. In the six months after, cancellations fell from 5% to 4% a month." Which three questions will they ask, and what can you honestly claim?

#### Solution

**The questions:** What else changed in these six months? What did somebody do because of the dashboard? And are the two percentages counted in the same way, before and after?

**What you can check today, even from memory:** was there a price change, a new product, a season? Did somebody call customers from a list? How many of them?

**What you can claim** depends on it. If a team called people from the list, and you know how they did compared with similar people who weren't called, tell exactly that. It's a strong story.

If nobody did anything with it, the dashboard didn't lower the cancellations, whatever the curve says. Then the honest version is: "Cancellations fell in that time. I don't think it was us. The dashboard was opened by two people. What I learned is to agree on who acts on it before I build it."

That's a better answer than the first one. It shows that you'd judge the company's own numbers in the same way.

## Recap

- "Who would have noticed?" stands behind every data story. Have a person and a decision ready.
- STAR, plus: for whom, how you checked, what stayed wrong.
- Material is in backfills, "the number is wrong" tickets, double imports, slow reports and event names.
- After it isn't because of it. Say what else changed.
- A wrong number: call first, repair second, show old and new.
- Copy before you delete, and count against the source afterwards.
- When you broke somebody's report, name how long it took and who noticed.
- "We can't tell from this data" is a senior sentence if a proposal follows.
- All samples here are invented. Only your own true story survives "how did you check that?".
