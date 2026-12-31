---
title: "Queues, Events and Workflows"
summary: "SQS, SNS, EventBridge, Kinesis and Step Functions: which one for which sentence, what the visibility timeout really promises, and what to do with a message that never works."
level: advanced
tags: [aws, sqs, sns, eventbridge, kinesis, step-functions]
checked: 2026-12-27
---

## Overview

A bad release breaks the worker that books couriers. By Thursday evening, 312 messages sit in the dead-letter queue, the place for messages that failed too often. The bug is fixed on Friday, and somebody writes a ticket: "send the 312 again". On Tuesday morning an engineer opens the queue:

```text
ApproximateNumberOfMessages   0
```

Nobody read them and nobody deleted them. Both queues had the default retention of 4 days. In a standard queue, the clock starts when a message is **first sent**. Moving it to the dead-letter queue doesn't restart it. On Monday evening, AWS threw all 312 away.

AWS has five services for passing work and news between programs. **SQS** is a queue: work waits until somebody does it. **SNS** and **EventBridge** copy one message to many receivers. **Kinesis** is a stream that many readers read at their own speed. **Step Functions** runs a process with several steps and remembers where it is.

The general ideas (at least once, the outbox, idempotent consumers) are in the Messaging, Events and the Outbox topic in the Python track. This page is about how AWS does them, and where the defaults hurt.

Interviewers want a choice with a reason. Then they ask about the second delivery, the poison message, and the order.

## How it works under the hood

### Pick by the sentence you want to say

| You want to say | Service | Who gets it |
| --- | --- | --- |
| "Somebody, do this" | SQS | One worker |
| "This happened", to a few known readers | SNS | A copy for each |
| "This happened", to readers with rules | EventBridge | Each one whose filter matches |
| "Here is a flood of records, in order" | Kinesis | All readers, each at its speed |
| "Do A, then B, and undo A if B fails" | Step Functions | One step at a time |

They're often combined. The most common pair is one SNS topic or event bus with **one SQS queue for each reader**. The topic makes the copies. The queue lets each reader be slow, down or broken without hurting the others.

### The visibility timeout

SQS doesn't push. A worker asks for messages, and a message isn't removed when it's handed out. It's only **hidden**, for the **visibility timeout**: 30 seconds by default, 12 hours at most. The worker must delete it when the work is done.

```mermaid
sequenceDiagram
  participant A as Worker A
  participant Q as SQS
  participant B as Worker B
  A->>Q: receive
  Q-->>A: 81, hidden 30 s
  Note over A: works for 45 s
  Note over Q: 30 s are over
  B->>Q: receive
  Q-->>B: 81 again
  A->>Q: delete
```

This is how a crashed worker loses nothing. It's also how a slow worker does everything twice. SQS can't see the difference between slow and dead. I shortened the timeout to 2 seconds to watch it:

```text
worker A got {"parcel": 81} receive count 1
worker B got nothing
worker B got {"parcel": 81} receive count 2
```

Two ways out:

- **Set it longer than the slowest normal job.** Simple. The price: after a real crash, the message waits that long too.
- **Extend it while you work.** The worker sends `ChangeMessageVisibility` every few seconds, a heartbeat. A crash stops the heartbeat, and the message is back soon.

Even with a perfect timeout, a standard queue may deliver a message twice now and then. So the consumer must be **idempotent**: the second time changes nothing.

### Messages that never work

A message that fails for ever is a **poison message**. A queue counts how often each message was received. With a **redrive policy** you say: after `maxReceiveCount` receives, move it to a **dead-letter queue** (DLQ), an ordinary second queue.

A test with a limit of 3 and one bad message in the middle:

```text
ok   81
fail eighty-two attempt 1
ok   83
fail eighty-two attempt 2
fail eighty-two attempt 3
```

The good messages passed. The bad one is out of the way, and a person can look at it.

Three settings decide if this helps you:

- **The limit.** With 1, a single restart of a worker condemns good messages. With 100, a broken one costs you 100 runs. 3 to 5 is usual.
- **The retention of the DLQ.** Set it to 14 days, the maximum. That's the fix for the opening.
- **An alarm.** Watch `ApproximateNumberOfMessagesVisible` on the DLQ, above 0. Don't use `NumberOfMessagesSent`: it doesn't count messages that SQS moved there itself.

### FIFO queues: order for each group

A standard queue mixes the order. A **FIFO queue** keeps it, but only inside a **message group**, which you name with each message. Use the smallest thing that needs order, such as the order id.

I sent "A1 placed", "A1 paid" and "B2 placed" and received without deleting anything:

```text
['A1 placed']
['B2 placed']
[]
['A1 paid']       <- only after "A1 placed" was deleted
```

A1 is locked while its first message is in work. B2 isn't affected. So the number of groups limits how many workers can be busy. One group for everything means one worker, however many you start.

A FIFO queue also drops a second **send** with the same deduplication id for 5 minutes. That protects you from a sender that retries. It doesn't make your worker run exactly once: if the worker is slower than the visibility timeout, the message comes back there too.

> [!NOTE]
> A noisy customer doesn't need FIFO. If one tenant fills a standard queue with 200,000 jobs, set a `MessageGroupId` with the tenant's id. On a standard queue this turns on **fair queues**: other tenants' messages get served first, and nothing is ordered or locked. It costs $0.10 more for a million requests.

### Copies for many: SNS and EventBridge

**SNS** is a topic with subscribers. It's fast and cheap, and delivery to SQS and Lambda costs nothing extra. A **filter policy** on a subscription keeps only certain messages, by a label or by a field in the body.

**EventBridge** is an event bus. AWS services put their own events on it ("an image was pushed", "a task stopped"), and you can add yours. It can send to many kinds of AWS services, to other accounts and to HTTP addresses.

Since September 2026 there are two kinds of bus, and most articles describe only the first:

| | Classic bus | New custom bus |
| --- | --- | --- |
| Filter and target | Rule, up to 5 targets | Subscriber, 1 target |
| Order | None | Within an event group |
| Keeps events | No, only in an archive | 1 to 365 days, with replay |
| Retries by default | 24 hours, 185 tries | 5 minutes, 5 tries |

Look at the last line. If you move a design to the new bus, an outage of ten minutes at the target can now lose events, unless you raise the limits or give the subscriber a DLQ.

### Kinesis: a log that you rent

A Kinesis stream keeps records for 24 hours (up to 365 days), and reading removes nothing. It's split into **shards**. One shard takes 1 MB or 1,000 records a second. The **partition key** chooses the shard, and order holds inside a shard.

It's right for click data, meter readings and logs: many small records and several readers. For ordinary jobs it's the harder choice. There's no "delete this one": a record that fails blocks everything behind it in the shard until you skip it. Watch the **iterator age**: how old the record is that you're reading now.

### Step Functions: a process with a memory

"Reserve the slot, take the payment, send the mail" can be a chain of queues. But then nobody can say where booking 7 is, and the undo logic is spread over three services.

A **state machine** in Step Functions holds the steps, retries and error paths in one JSON file, and keeps the state of each run. **Standard** runs last up to a year and cost $25 for a million steps (Virginia, December 2026). **Express** runs last 5 minutes at most and are priced by requests and time. If you start one without waiting for the answer, it may be executed more than once, so its steps must be idempotent.

## In practice

### A queue with its safety net

```hcl
resource "aws_sqs_queue" "labels_dead" {
  name                      = "labels-dead"
  message_retention_seconds = 1209600 # 14 days, the maximum
}

resource "aws_sqs_queue" "labels" {
  name                       = "labels"
  visibility_timeout_seconds = 180    # six times the function's 30 s
  message_retention_seconds  = 345600 # 4 days
  receive_wait_time_seconds  = 20     # long polling

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.labels_dead.arn
    maxReceiveCount     = 5
  })
}
```

`receive_wait_time_seconds = 20` is **long polling**: an empty call waits up to 20 seconds for a message. Without it, twenty idle workers that each ask ten times a second make 518 million requests a month. At $0.40 a million, that's $207 for nothing. With long polling it's 2.6 million requests, about $1.

### A worker with a heartbeat

```python
import json, threading, boto3

sqs = boto3.client("sqs")

def keep_hidden(url, handle, done, seconds=60):
    while not done.wait(seconds / 2):
        sqs.change_message_visibility(
            QueueUrl=url, ReceiptHandle=handle, VisibilityTimeout=seconds)

def work_one(url, handler):
    got = sqs.receive_message(QueueUrl=url, WaitTimeSeconds=20)
    for message in got.get("Messages", []):
        handle, done = message["ReceiptHandle"], threading.Event()
        beat = threading.Thread(target=keep_hidden, args=(url, handle, done))
        beat.start()
        try:
            handler(json.loads(message["Body"]))
        finally:
            done.set()
            beat.join()
        sqs.delete_message(QueueUrl=url, ReceiptHandle=handle)
```

With a 2-second timeout and a job of 5 seconds, a second worker asked every second and got nothing.

If `handler` raises, there's no delete, and the message returns by itself. Put a limit on the handler too: a job that hangs with a healthy heartbeat stays hidden for hours.

### Handle the second delivery

When the effect is in DynamoDB, one transaction writes the effect and the event's id:

```python
def add_points(event):
    try:
        db.transact_write_items(TransactItems=[
            {"Put": {
                "TableName": "loyalty",
                "Item": {"pk": {"S": f"EVENT#{event['id']}"}},
                "ConditionExpression": "attribute_not_exists(pk)"}},
            {"Update": {
                "TableName": "loyalty",
                "Key": {"pk": {"S": f"CUSTOMER#{event['customer']}"}},
                "UpdateExpression": "ADD points :p",
                "ExpressionAttributeValues": {":p": {"N": "10"}}}},
        ])
        return "added"
    except db.exceptions.TransactionCanceledException as error:
        reasons = [r["Code"] for r in error.response["CancellationReasons"]]
        if reasons[0] == "ConditionalCheckFailed":
            return "seen before"
        raise
```

The same event twice gave `added`, then `seen before`, and 10 points. Use an id from the **sender**. The SQS message id is new for each send, so it can't recognise a sender that sent twice.

### Lambda behind a queue

Lambda reads the queue for you, up to 10 messages in one call by default. If the function raises, the **whole batch** comes back, the nine good ones included. So report only the failures:

```python
def handler(event, context):
    failed = []
    for record in event["Records"]:
        try:
            print_label(json.loads(record["body"]))
        except Exception as error:
            print(json.dumps({
                "message_id": record["messageId"], "error": repr(error)}))
            failed.append({"itemIdentifier": record["messageId"]})
    return {"batchItemFailures": failed}
```

```text
{'batchItemFailures': [{'itemIdentifier': 'm2'}]}
```

This needs `ReportBatchItemFailures` in the event source mapping, the setting that connects queue and function. Without it, Lambda ignores your list, thinks all went well, and deletes the failed message.

Set `MaximumConcurrency` there as well. Lambda adds up to 300 more parallel runs a minute, up to 1,250. Your Postgres accepts 100 connections.

### A filter that says no in silence

```json
{
  "source": ["shop.orders"],
  "detail-type": ["OrderPaid"],
  "detail": { "total": [{ "numeric": [">", 500] }] }
}
```

I sent three paid orders: a total of `740`, of `90`, and of `"740"` as text. Only the first arrived. `PutEvents` reported no failure for any of them, because "no rule wants this" isn't an error.

Test each filter with real events in CI. And keep one rule that sends everything to a log for a few days, so you can see what was offered.

## Pitfalls and interview traps

> [!TRAP]
> **"FIFO means exactly once."** It means that a second send with the same id is dropped for 5 minutes. A worker that finishes and dies before the delete gets the message again. You still need an idempotent consumer.

> [!TRAP]
> **A dead-letter queue without an alarm and an owner.** It turns loud errors into quiet ones. With the default retention, it's also a bin that empties itself.

> [!TRAP]
> **More workers for a slow queue.** If each message waits for the same database, more workers make every message slower. Find the narrow place first, and use the queue to protect it.

> [!TRAP]
> **Delete first, then work.** It stops the duplicates and loses a message with each crash. Work, then delete.

> [!TRAP]
> **SNS straight to a Lambda or a web address for important work.** A web address gets 3 more tries by default, within about a minute. A Lambda that raises an error gets 2 more. With a queue in between, the message waits, you can count it, and you can send it again.

## Interview questions

### Q1. When do you use SQS, SNS, EventBridge or Kinesis?

I start with who needs the message. If one worker must do a job, SQS. If several services should know that something happened, SNS or EventBridge.

SNS is simple and cheap for high volume to a few subscribers. EventBridge is better when the events come from AWS services, or when many other accounts and teams subscribe with their own rules.

Kinesis is for a large flow of small records where the order matters and several readers read the same data, such as clicks or measurements.

In practice I combine them: an SNS topic or a bus makes the copies, and each reader has its own SQS queue with its own dead-letter queue. Then one broken reader doesn't disturb the others. I'd choose Kinesis or Kafka only if we need replay or that volume, because a queue is much easier to run.

### Q2. What is the visibility timeout, and what if it's wrong?

When a worker receives a message from SQS, the message stays in the queue but is hidden for that time. If the worker deletes it in time, it's gone. If not, it appears again for somebody else.

Too short, and a slow job is done twice, by two workers at once. Under load it gets worse: jobs get slower, more of them pass the limit, and the repeated work makes everything slower still. Too long, and a message from a crashed worker waits for that whole time.

I set it above the slowest normal run. For Lambda, AWS advises six times the function's timeout. For jobs of very different length, I use a short timeout with a heartbeat that extends it. And the handler is idempotent anyway, because the setting reduces duplicates and doesn't remove them.

### Q3. A customer was charged twice through a queue worker. How do you make it safe?

First I find out how: two sends, or one message delivered twice. The receive count and the sender's event id tell me.

Then I make the second time harmless. For the payment provider, I pass an **idempotency key** that comes from the business event, such as the order id plus "charge". The provider recognises the repeat. The key must be the same in every attempt, so I never create it inside the worker with a random id.

For my own database, I store the event id in the same transaction as the change.

I'd also look at why it was delivered twice. Often the visibility timeout is shorter than the provider's slowest answer. Fixing that reduces the repeats, but the key is the real protection.

### Q4. How do you set up and run a dead-letter queue?

The main queue gets a redrive policy with a receive limit, usually 3 to 5. The DLQ keeps messages for 14 days. In a standard queue the age counts from the first send, so a DLQ with the same retention as the source can lose messages before anyone looks.

An alarm fires when there is one visible message, and a named team gets it. Each message needs enough context to find the reason: an id that also appears in the worker's log with the error.

After a fix, we send them back with the built-in redrive, at a limited speed. Before that I ask whether it's still right to do the work. A courier booking from last week may be wrong today.

If the DLQ fills because a dependency was down, the limit was too eager. Then I'd rather pause the consumer than condemn good messages.

### Q5. What is wrong with this setup?

```text
Queue "invoices"
  visibility timeout   30 s
  redrive policy       none
Lambda "send-invoice"
  timeout              120 s
  batch size           10
  on error             raise
```

Three things. The function may run for 120 seconds, but the message is hidden for only 30. So a slow batch is processed again while the first run is still going. Customers get two invoices. The visibility timeout should be about 720 seconds, six times 120. Lambda refuses to connect such a pair, but it doesn't check when somebody raises the function's timeout later.

Second, one bad invoice raises, and all ten messages return, so nine good ones are sent again. I'd turn on partial batch responses and return only the failed ids.

Third, there's no dead-letter queue. The bad message comes back for four days and pulls its batch with it each time.

I'd also make the sending idempotent with the invoice number, because none of this gives a guarantee against a second delivery.

### Q6. How do you keep messages in order without losing speed?

I ask which order matters. It's nearly never the order of everything. It's the order of events for one account or one parcel.

With SQS FIFO, I use that id as the message group. Messages of one group come one after another, and different groups run in parallel. In Kinesis the partition key does the same with a shard.

The cost is that a group is blocked by its first message. If that one fails, the later ones wait until it succeeds or moves to the DLQ. And after it moves, the next event runs without it. For "account created" and then "account charged", that may be wrong. So the consumer checks a version number, or stops that one group.

Often I avoid the need: each event carries the full new state and a version, and the consumer ignores older versions. Then a standard queue is enough.

### Q7. A queue grows by thousands of messages an hour. What do you do?

I look at the age of the oldest message first, `ApproximateAgeOfOldestMessage`. It says how late the users' work is. The number of messages alone doesn't.

Then I compare: did more arrive, or did we get slower? If the work got slower, I look at what each message waits for, usually a database or another API. More workers would then add load to something that is already the problem.

If the dependency is fine, I add workers up to what it can take. I check that messages aren't simply failing and returning: a high receive count means repeated work, not new work.

I also ask what may be dropped or done later. Password mails should not wait behind a newsletter, so they get their own queue. Afterwards we'd add an alarm on age, with a value that comes from a promise to users.

### Q8. Step Functions, or a few queues with Lambdas?

If the process has two steps and no undo, queues are simpler and cheaper. Each service reacts to an event and doesn't know the others.

When there are several steps, waits, a human approval or money, I want one place that knows the state. In Step Functions I can open booking 7 and see that step three failed twice. Retries, timeouts and the undo path are in one file and not in five services.

The cost is real at volume. A run with 8 steps, a million times a month, is 8 million steps, about $200. For very frequent short flows I'd use Express, or do the steps inside one function.

There's also a middle way now: durable functions in Lambda keep checkpoints in ordinary code. I'd consider them when the flow stays inside one team's code.

### Q9. What happens to a bad record in a Kinesis stream that Lambda reads?

Lambda reads a shard in order. If the batch fails, it tries the same batch again, and nothing behind it moves. By default it goes on until the record expires, which is at least a day. So one bad record can stop a whole shard, while other shards look healthy.

The symptom is a growing iterator age on one shard, and the same error again and again.

I set a maximum number of retries, let Lambda split a failing batch in two to isolate the record, and send what still fails to a queue or a bucket. Or I catch the error in the code, store the bad record and go on.

It's a good argument for SQS when order isn't needed. There, a single message can fail alone.

### Q10. How do you test and watch an event-driven system?

The producers' events have a schema in a repository, and CI rejects a change that breaks readers. Filters are tested with stored real events, because an event that matches nothing disappears without an error.

For running it, every event carries a correlation id, which goes into each log line and each new event. Then I can follow one order through five services.

The alarms are few: age of the oldest message for each queue, anything in a DLQ, failed deliveries of the topic or bus. And one check from outside: a test order every few minutes, with an alarm if its last step doesn't happen in time. That finds the case where all parts are healthy and a rule was deleted.

### Q11. An outage at your payment partner lasts three hours. What happens to your queue design?

The messages stay, which is the point of the queue. What happens to them depends on the retry design. If each message fails after a 10-second timeout and has 5 tries, all of them are in the dead-letter queue long before the partner is back.

So I separate "this message is bad" from "nobody can be served now". When most calls fail, a circuit breaker stops the consumer: I switch off the event source mapping or scale the workers to zero. The messages wait and lose no attempts.

When the partner returns, I start slowly. Three hours of work at full speed could take them down again, so the concurrency has a limit.

Two more checks: the retention must be longer than the longest outage we plan for, and some work is worthless after three hours and should be dropped by a rule.

> [!SENIOR]
> Say what the user sees during those three hours. "Payment received, confirmation follows" is a product decision that somebody must take before the outage. A queue without that decision only moves the problem to support.

### Q12. Your company has 40 teams. Would you give them one central event bus?

I'd share the bus and split the responsibility. One bus gives a single place to discover events. But if a central team must approve each rule, it becomes the slowest team in the company.

So the platform team owns the bus, its limits and its costs. A producing team owns its event types and their schemas, and promises not to break them. A consuming team owns its subscription, its queue and its DLQ, in its own account.

I'd write down a few rules: events are facts in the past tense, no personal data that the readers don't need, a version in each event, an owner for each type.

The risk is hidden coupling: a team changes a field and six others fail. Schema checks in CI find that before the release. And for a request that needs an answer now, I'd still recommend an ordinary API call.

## Problem solving

### Problem 1: How many workers, and how late?

Ticket sales open. For 30 minutes, 120 bookings a second arrive, then 20 a second. One booking takes a worker 1.5 seconds, nearly all of it in the database. The database allows 100 bookings at the same time.

How many workers would keep up? How long does the last customer of the rush wait? When is the queue empty again?

#### Solution

To keep up: 120 a second x 1.5 seconds = **180 at the same time**. The database allows 100, so more than 100 workers don't help.

With 100 workers, the output is 100 / 1.5 = **66.7 a second**.

1. The queue grows by 120 - 66.7 = 53.3 a second. After 1,800 seconds, **96,000** bookings wait.
2. The last one in the rush waits 96,000 / 66.7 = 1,440 seconds: **24 minutes**.
3. Then 20 a second arrive and 66.7 leave, so 46.7 a second are left for the backlog. 96,000 / 46.7 = 2,057 seconds: **34 minutes** more.

Now the choice is clear. If 24 minutes are fine, tell the customers "confirmation within 30 minutes". If not, make a booking cheaper for the database. At 0.8 seconds each, the output is 125 a second, and no queue builds up at all.

Set the retention and the alarm with these numbers. An alarm at 5 minutes would fire during every sale.

### Problem 2: 312 messages in the dead-letter queue

It's Friday, the fix is live. Write the steps to bring the 312 courier bookings from the opening back safely.

#### Solution

1. **Save time.** Raise the retention of the DLQ to 14 days now. It's one call, it also applies to messages that are already there, and it can take 15 minutes to work.
2. **Look at a few.** Is it one error or three? Messages can be there for different reasons. Read them without deleting.
3. **Ask if the work is still right.** Some parcels were booked by hand on Thursday night. Compare the parcel ids with the courier system. The consumer should skip a parcel that has a booking.
4. **Try one.** Send one message back and follow it to the end.
5. **Redrive the rest slowly**, for example 5 a second:

```bash
aws sqs start-message-move-task \
  --source-arn arn:aws:sqs:eu-west-1:123456789012:labels-dead \
  --max-number-of-messages-per-second 5
```

6. **Watch both queues.** If messages return to the DLQ, stop with `cancel-message-move-task`. The fix wasn't complete.
7. **Close the gap.** Retention of 14 days in the module that all teams use, and an alarm with an owner. Then the next 312 don't depend on somebody reading a ticket.

## Recap

- One worker does it: SQS. Many should know: SNS or EventBridge, with a queue for each reader.
- A received message is hidden, not gone. Too short a timeout means double work.
- Every consumer must accept a second delivery. Use an id from the sender, saved with the effect.
- DLQ: limit of 3 to 5, retention of 14 days, an alarm on the first message, an owner.
- In a standard queue, retention counts from the first send, also in the DLQ.
- FIFO keeps order for each group and blocks that group on a failure.
- With Lambda, return the failed ids and set a maximum concurrency.
- A filter that matches nothing gives no error. Test filters with real events.
- When a partner is down, pause the consumer. Don't burn the attempts.
