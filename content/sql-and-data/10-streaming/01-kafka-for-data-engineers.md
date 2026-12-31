---
title: Kafka for Data Engineers
summary: "A log cut into partitions: what keys, offsets, groups, lag, rebalances, retention and compaction really do, shown on a running broker, with the settings that lose data quietly."
level: core
tags: [kafka, streaming, partitions, consumer-groups, schema-registry]
checked: 2026-12-30
---

## Overview

Since the last release of the shop Tarn, no new parcel leaves the warehouse. The checkout service is calm. Every event is confirmed by the broker:

```text
sent order-events partition 0 offset 0 ok
sent order-events partition 0 offset 1 ok
sent order-events partition 0 offset 2 ok
```

The warehouse service is calm too. It has read everything there is: its lag is 0. No error on either side, and all dashboards are green.

The warehouse reads `orders-events`. The release writes to `order-events`. By default, Kafka creates a topic when somebody first writes to an unknown name, so a typing mistake gets its own topic and a friendly "ok".

**Kafka** is a log that many programs share. Producers append messages to the end. Consumers read from any point and remember how far they got. Reading deletes nothing, so ten teams can read the same events, each at its own speed, and read them again after a bug.

The Messaging topic in the Python track introduces queues, logs and the outbox. This page goes further into what a data engineer has to answer for: why order holds only per key, what lag tells and hides, what happens when a consumer joins or dies, how long data stays, and how message formats change without breaking readers.

## How it works under the hood

### A log, cut into partitions

A **topic** has a name and a number of **partitions**. Each partition is a list that only grows, kept in files on one broker, with copies on others. A message has a key, a value, a timestamp, and gets the next number in its partition: its **offset**.

```mermaid
flowchart TD
  P["Checkout"] -->|"key 101"| P2["Partition 2"]
  P -->|"key 102"| P0["Partition 0"]
  P0 --> W["Warehouse group"]
  P2 --> W
  P0 --> A["Analytics group"]
  P2 --> A
```

That simple shape is the reason for its speed: writing to the end and reading in a row is the easiest work for a disk. There's no index per message and no "done" flag per reader.

The brokers keep their own metadata, such as which broker leads which partition, in a log of the same kind. That's called **KRaft**. ZooKeeper, which older articles describe, is gone since Kafka 4.0.

### Keys decide order, and which client computes them

The producer hashes the key and takes the result modulo the number of partitions. Same key, same partition, so the events of one order stay in order. Between partitions there's no order.

I sent three events for four orders to a topic with 3 partitions, twice: once with the default of the Python client, once with the hash that Kafka's Java client uses.

| Order | Python client's default | Java's hash |
| --- | --- | --- |
| 101 | Partition 2 | Partition 2 |
| 102 | Partition 0 | Partition 0 |
| 103 | Partition 0 | **Partition 2** |
| 104 | Partition 0 | **Partition 2** |

If a Java service writes "placed" and a Python job writes "refunded" for order 103, they land in different partitions, and the order is lost. Clients built on `librdkafka` (the usual ones for Python, Go and .NET) use another hash by default. Set `partitioner=murmur2_random` there to agree with Java.

Also look at partition 1: it got nothing. Four keys can't fill three partitions evenly. You need many more keys than partitions.

**Adding partitions moves keys.** I went from 3 to 6 with twelve orders: 8 of 12 changed their partition. Old events stay where they were. For a time, "placed" is in partition 0 and "paid" in partition 3, read by two different consumers. So start with more partitions than you need today, or move to a new topic.

### Groups, offsets and lag

A **consumer group** is one application with several processes. Each partition is given to exactly one member. The group stores the offset that it will read next, per partition, in a topic inside Kafka. Saving it is called **commit**.

**Lag** is the end of the log minus the committed offset. The tool shows it, here shortened:

```bash
kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --describe --group search-index
```

```text
PARTITION  CURRENT-OFFSET  LOG-END-OFFSET  LAG
2          60              160             100
3          100             100             0
4          80              80              0
5          110             110             0
```

This says "100 behind", and it's wrong. The topic has six partitions. Partitions 0 and 1 are missing from the list, because this group has never committed anything there and isn't running now. 150 more messages are waiting. While the group runs, such partitions are listed, with `-` in place of a lag. Compare the number of lines with the number of partitions, and treat `-` as unknown, not as 0.

Lag in messages also doesn't tell how bad it is. 10,000 messages are two seconds of work for one consumer and an hour for another. Alert on **time**: how old is the oldest message that isn't processed?

What does a new group read first? That's `auto.offset.reset`, and the default is `latest`: only messages that arrive from now on. A new service that should know the past needs `earliest`. The same setting decides what happens if a group was away for so long that its offset has been deleted.

### Rebalance: who reads what now

When a member joins, leaves or dies, the partitions are given out again. In the classic way, all members stop, give everything back, and get a new share. This is the log of consumer B joining A, on six partitions:

```text
 9s A gives [0, 1, 2, 3, 4, 5]
 9s B gets  [3, 4, 5]
 9s A gets  [0, 1, 2]
```

A had to let go of 0, 1 and 2 only to receive them again. With 50 consumers and a deploy that restarts one after another, the group spends minutes doing nothing.

Kafka 4.0 brought a new protocol in which the broker plans and only the moving partitions stop:

```text
10s A gives [3, 4, 5]
13s B gets  [3, 4, 5]
```

It's ready for production, but a client has to ask for it: `group.protocol=consumer`. The default is still `classic`. For classic groups, the assignment strategy `cooperative-sticky` gives most of the same benefit.

A dead consumer is noticed when its heartbeats stop, after 45 seconds by default. A consumer that's alive but slow is thrown out too: if it doesn't ask for new messages for 5 minutes (`max.poll.interval.ms`), its partitions go to somebody else. Then the work is done again, is slow again, and the group turns in circles.

### Copies, and what "ok" means

Each partition has a leader and followers. The followers that have kept up are the **in-sync replicas**. With `acks=all`, now the producer's default, the leader answers when all in-sync replicas have the message.

"All" can be one. If the followers are down, the leader is the only one in sync. `min.insync.replicas` sets how many are needed, and its default is 1. So is the default number of copies.

```text
replication factor   3
min.insync.replicas  2
acks                 all
```

This is the usual set for data that matters. One broker can fail without loss and without a stop. If two fail, Kafka refuses these writes. The producer tries again for a while (two minutes in Java's client, five in `librdkafka`) and then reports an error. That's what you want: an error in place of a message with a single copy.

### How long data stays: retention and compaction

**Retention** deletes by age or size: 7 days by default. Kafka removes whole files, so some messages live longer. A consumer that's off for 8 days loses data, and no error tells you which.

**Compaction** keeps the last message per key instead. It turns a topic into the current state of each thing. I sent six messages to a compacted topic, the fifth one with an empty value, and some more later. For the test I had set very short times:

```text
before                 after
0  1  Porto
1  2  Berlin
2  1  Lisbon
3  3  Lyon             3  3  Lyon
4  2  (null)
5  1  Braga            5  1  Braga
```

Customer 1 has only the last city left. Offsets don't change: numbers 0, 1, 2 and 4 are simply missing. A message with a null value is a **tombstone**. It deletes the key, and is itself removed after a day.

A new service can read such a topic from the start and has each customer once, or a few times: compaction runs in the background, so readers must accept older values too.

## In practice

### Create topics on purpose

Turn off `auto.create.topics.enable` on the brokers, and make topics with a script that's reviewed like code:

```bash
kafka-topics.sh --bootstrap-server localhost:9092 --create \
  --topic orders-events --partitions 12 --replication-factor 3 \
  --config min.insync.replicas=2 \
  --config retention.ms=1209600000
```

14 days of retention cover a long weekend, a slow repair and one more try.

How many partitions? Take the peak and what one consumer can do. Suppose 6,000 messages a second at peak, and a consumer handles 1,000. You need 6, and you want to clear a backlog at double speed: 12. Think of next year, not of ten years. Each partition costs memory, open files and time when a broker fails.

### A producer that hears the answer

```python
from confluent_kafka import Producer

producer = Producer({
    "bootstrap.servers": "localhost:9092",
    "acks": "all",
    "enable.idempotence": True,
    "partitioner": "murmur2_random",
})

def delivered(err, msg):
    if err is not None:
        log.error("not stored: %s %s", msg.key(), err)

producer.produce("orders-events", key=str(order_id),
                 value=payload, on_delivery=delivered)
producer.poll(0)      # runs waiting callbacks
...
producer.flush(10)    # at shutdown
```

`produce` only puts the message into a buffer. If the process ends before `flush`, the buffer is gone. `enable.idempotence` stops the client's own retries from storing a message twice. It's on by default in the Java client and **off** in this one. It doesn't recognise your code calling `produce` twice.

Create one producer and keep it. PagerDuty published a report about an outage in August 2025, in which a new feature created a producer per request: about 4.2 million extra an hour at the peak, until the brokers ran out of memory.

### A consumer that sees deletes

```python
while running:
    msg = consumer.poll(1.0)
    if msg is None:          # nothing new: not "if not msg"
        continue
    if msg.error():
        log.error(msg.error())
        continue
    if msg.value() is None:
        delete_customer(msg.key())
    else:
        save_customer(msg.key(), msg.value())
    consumer.commit(msg, asynchronous=False)
```

The comment is there for a reason. In `confluent-kafka` for Python, the length of a message is the length of its value, so a tombstone counts as false. With `if not msg: continue`, every delete is skipped, and nothing is logged.

A commit after each message is safe and slow. The usual way is to work on a batch, then commit once. Both ways need `enable.auto.commit` set to false. By default it's on, and a timer commits for you every 5 seconds. In the Python client, that timer also confirms the message you're still working on: I slept for 7 seconds in the handler, and the message was already committed. Java's client commits inside `poll`, so a plain loop confirms only what it has finished, but work handed to other threads has the same problem. What happens when the process dies between the work and the commit is the subject of the topic about delivery guarantees.

### Read again

A bug wrote wrong numbers since Monday. Stop the group, repair the code, and move the offsets back:

```bash
kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --group search-index --topic orders-events \
  --reset-offsets --to-datetime 2026-12-28T00:00:00.000 \
  --dry-run
```

`--dry-run` prints the new offsets and changes nothing. With `--execute` it's done, but only while the group has no active members. The time is UTC. Before you do it, ask what the consumer writes to. If it sends emails, they'll be sent again.

### Schemas: old and new messages side by side

A topic holds messages of several versions at the same time. With Avro, a reader uses two schemas: the one the message was written with, and its own. I wrote an event with fields `order_id` and `cents`, and read it with two newer schemas:

```text
currency, default "EUR"   {'order_id': 101, 'cents': 15900,
                           'currency': 'EUR'}
currency, no default      SchemaResolutionError: No default
                          value for field currency ...
```

The message is 5 bytes long: no field names, only values. That's why the reader must know the writer's schema.

A **schema registry** is a server that stores the versions. The message carries a small number that says which one. Before a producer may register a new version, the registry checks it against the old ones:

| Mode | Promise | Deploy first |
| --- | --- | --- |
| Backward (the default) | New readers understand old data | Consumers |
| Forward | Old readers understand new data | Producers |
| Full | Both | Any order |

Each mode compares with the latest version only. If you replay a year of data, you meet all versions, so use the **transitive** form, which compares with all of them.

> [!SENIOR]
> The registry checks form, not meaning. If somebody changes `cents` from "with tax" to "without tax", each check is green and all reports are wrong. New meaning needs a new field name. Say who owns the topic, too: a schema without an owner is a file.

## Pitfalls and interview traps

> [!TRAP]
> **"Lag is 0, so all is well."** The group may read the wrong topic, or a partition may be missing from the list or show `-`. Add a check from end to end: an event that goes in must come out within a minute.

> [!TRAP]
> **"Kafka keeps the order."** Within a partition. If you need it per order, use the order id as the key, with the same hash in each client, and don't add partitions casually.

> [!TRAP]
> **"`acks=all`, so three brokers have it."** Only with `min.insync.replicas=2` or more, and three copies. Both defaults are 1.

> [!TRAP]
> **"More consumers will clear the backlog."** Not beyond the number of partitions. And if the database behind them is slow, more consumers make it slower.

> [!TRAP]
> **"Kafka is our archive."** The default is 7 days. Keep raw events in object storage as well, or set the retention on purpose and pay for the disks.

## Interview questions

### Q1. How is a Kafka topic different from a queue?

A queue hands out work: a worker takes a message, confirms it, and it's deleted. A topic is a log. Messages stay for a set time, and each consumer group keeps its own position.

So several teams can read the same events without knowing each other, and I can go back and read again after a bug. That's what makes it useful for data work.

The price is that a message can't be handled alone. The position is one number per partition: if message 50 fails, I either stop there or note it somewhere else and go on. Since Kafka 4.2 there are share groups, in which messages are confirmed one by one and many consumers can share a partition. They give up order. For plain background jobs, a simple queue is still less to run.

### Q2. How does Kafka keep messages in order, and when does it not?

It keeps the order inside a partition. The producer hashes the key and always sends the same key to the same partition. One consumer reads that partition, so the events of one order arrive as they were written.

It breaks in a few ways. Messages without a key are spread over all partitions. Adding partitions moves keys, so new events of an order can overtake old ones. Two clients with different hash functions put the same key in different places: Java and the librdkafka clients do that by default. And my own consumer can break it, when it hands messages to a pool of threads.

To be safe, each event also carries a version or a time from the source, and the writer ignores anything older than what it has.

### Q3. What is a consumer group in Kafka, and what happens with more consumers than partitions?

It's a set of processes that share the work of one application. Each partition belongs to exactly one member. So with 12 partitions, up to 12 members work, and number 13 waits. It's useful only as a spare.

Another application uses another group name and gets all messages too, with its own offsets.

So the number of partitions limits how fast one application can read. I plan it from the peak load and the speed of one consumer, with room to clear a backlog. If the work per message is slow, for example a call to another service, I can also batch or work in parallel inside one consumer, as long as I keep the order per key. A share group is the other way, if order doesn't matter.

### Q4. What is consumer lag in Kafka, and how do you alert on it?

It's the distance between the end of the partition and the offset that the group has committed: how many messages are still to do.

I don't alert on the count alone. 50,000 can be normal at noon. I alert on time: the age of the oldest message that isn't done, against what we promised. "Data in the dashboard is at most 5 minutes old" gives me the limit.

I look per partition, because one stuck partition disappears in a sum. I check that every partition is in the list with a number: one without a commit shows a dash, or isn't shown at all when the group is stopped. And I watch if the lag grows while the group has members: then it's too slow, or it's stuck on one bad message.

### Q5. What is a rebalance in Kafka, and why can it hurt?

It's the moment when partitions are given out again, because a member joined, left or died. In the classic protocol all members stop and give back everything, and then get a new share. With many consumers and a rolling deploy, it happens again and again.

A second harm is repeated work. Whatever was processed and not yet committed is read again by the new owner.

I reduce it with the newer protocol, `group.protocol=consumer`, where only the moved partitions stop. It's in all 4.x brokers, but the client must ask for it. In classic groups I use the cooperative assignment and fixed member ids, so that a quick restart doesn't count as leaving.

If a group rebalances all the time, I look for a handler that takes longer than the poll interval of 5 minutes.

### Q6. Which Kafka settings do you check to make sure no message is lost?

Three places. On the topic: three copies and `min.insync.replicas=2`. The defaults are 1 and 1.

On the producer: `acks=all` and idempotence, a callback that looks at errors, and a `flush` at shutdown. Java's client has the first two by default, but Python's leaves idempotence off. A producer that ignores the callback loses messages in silence when the broker refuses them.

On the consumer: commit after the work and not before. Auto-commit on a timer can confirm a message that's still being processed: in Python's client even in a plain loop, in Java's when other threads do the work.

Then two limits outside those settings. Retention must be longer than our worst outage plus the time to repair. And the step before Kafka: if a service saves to its database and then publishes, it can die in between. That needs an outbox.

### Q7. When would you use log compaction in Kafka?

When the topic describes the current state of things and not a history: customer addresses, product prices, settings. Kafka then keeps at least the last message for each key, and removes older ones in the background. A new service reads the topic from the start and has the full current state, without asking my database.

Three details. Every message needs a key. A delete is a message with a null value, and it stays for a day by default: a reader that's more than a day behind can miss it. And compaction isn't immediate, so a reader still sees some old values and must take the last one.

For payments or clicks it's wrong, because there each event counts. There I use time-based retention and a copy in object storage.

### Q8. What is wrong with this Kafka consumer?

```python
consumer = Consumer({"bootstrap.servers": BROKERS,
                     "group.id": "invoices"})
consumer.subscribe(["orders-events"])
while True:
    msg = consumer.poll(1.0)
    if not msg:
        continue
    create_invoice(json.loads(msg.value()))
```

Four things. Auto-commit is on by default, and in this Python client a timer commits every five seconds whatever was handed out, also a message whose invoice isn't finished. If the process dies then, that invoice is never made.

`auto.offset.reset` isn't set, so a new group starts at the end of the topic, and orders from before the first start are skipped.

`msg.error()` isn't checked, and an error has no valid JSON.

And `if not msg` also skips messages with an empty value, since their length is zero. In a topic with deletes, that hides them.

I'd turn auto-commit off, commit after the invoice is saved, set `earliest`, check errors, compare with `None`, and make `create_invoice` safe to run twice for one order.

### Q9. What do backward and forward compatible mean for event schemas?

Backward: the new schema can read old messages. I may add a field with a default or remove a field. Consumers are updated first, because they can read both.

Forward: the old schema can read new messages. I may add a field, or remove one that had a default. Then producers can go first.

For events in Kafka I like full compatibility: only optional fields with a default are added or removed. Then no team has to wait for another. And I use the transitive form, which checks against all versions, since a replay from last year meets all of them.

For a real break, such as a new unit, I don't fight with the rules. I make a new field or a new topic, run both for a while, and remove the old one when the last reader has moved.

### Q10. A Kafka consumer is stuck on one message that always fails. What do you do at 3 am, and what do you build afterwards?

At night: I look at the message and the error. If it's one broken message, I save a copy with its partition and offset, move past it, and watch that the lag falls. If every message fails, skipping is wrong. Then it's our code or the database, so I roll back or repair that.

Before skipping I ask what comes after it for the same key. If "order placed" is skipped, "order paid" will fail as well.

Afterwards I build the normal way: a few tries with waiting time for errors that may pass, then the message goes to a dead-letter topic with the error text, the source partition and the offset. It has an owner and an alert, and a small tool that sends messages back after the repair. Kafka's share groups have a dead-letter option since 4.4, but for ordinary groups we write it ourselves.

### Q11. How many partitions do you give a new Kafka topic?

I calculate from the peak, then round up. If the peak is 6,000 messages a second and one consumer handles 1,000, I need 6. To clear a backlog at double speed, 12.

I also look at the keys. If one customer makes a third of the traffic and the key is the customer, one partition gets a third of the load, and more partitions don't change that. A finer key, such as the order id, may be right.

Too few is hard to repair, because adding partitions moves keys and breaks the order for a while. Too many cost memory, more small batches, and a longer recovery when a broker fails. For a normal topic I'd say 6 to 24, and I'd write the calculation next to the script that makes the topic.

### Q12. Would you introduce Kafka for a company with one Postgres database and three services?

Probably not yet. Three services can use an outbox table with a small worker, or a managed queue. That handles far more than most companies of that size send, and nobody has to learn how to run a cluster.

I'd look for three signs that Kafka is worth it. Several teams need the same events at different speeds. We need to read old events again. Or the volume is too high for the database.

If two of them are true, I'd take a managed service and start with one topic that matters. The brokers are the smaller part of the cost. The larger one is agreement: names, keys, schemas, owners, retention. Without that, we'd have a fast way to spread data that nobody can explain.

## Problem solving

### Problem 1: Plan a topic

A bike rental company sends the position of 40,000 bikes, each every 10 seconds while it's rented. At peak, 15,000 are rented. A message has 200 bytes. Two readers: a live map, and a job that writes to a warehouse. Choose key, partitions, retention and copies, and say how much disk it needs.

#### Solution

**Load:** 15,000 / 10 = 1,500 messages a second at peak, 300 KB/s. Small for Kafka.

**Key:** the bike id. The map needs positions of one bike in order. There are many bikes, so the load is even.

**Partitions:** if one consumer can write 1,000 positions a second to the map's database, 2 are enough. Take 6, so that a backlog can be cleared and there's room to grow.

**Retention:** suppose the average is a third of the peak: 500 a second, 100 KB/s, about 8.6 GB a day. With 7 days and 3 copies that's about 180 GB before compression. The warehouse job may fail over a weekend, so 7 days is right.

**Copies:** 3, with `min.insync.replicas=2`. A lost position isn't a tragedy, but the setting costs little here.

**Two groups:** `live-map` starts at `latest`. After an outage, it doesn't need old positions. The warehouse job uses `earliest`, because it needs all of them.

### Problem 2: The topic nobody reads

How would you have found the typing mistake `order-events` from the start of this page in minutes, and how do you make it impossible?

#### Solution

**Find it:** the warehouse's lag was 0, so lag can't show it. The missing sign is volume: `orders-events` had no new messages at noon on a weekday. Alert when a topic with steady traffic is quiet for longer than normal. A second check compares both ends: orders in the shop's database against orders seen by the warehouse, every ten minutes.

**Repair it:** the events aren't lost. They're in the wrong topic for as long as retention lasts. Correct the name, then copy the messages from the wrong topic to the right one with a small consumer and producer, with the same keys. The warehouse must accept an order twice.

**Make it impossible:** switch off automatic creation on the brokers, so that an unknown name is an error for the producer. Give each service write access only to its own topics. And keep the name in one place that both services use.

## Recap

- A topic is a log cut into partitions. Reading deletes nothing, and each group keeps its own offsets.
- Order holds inside a partition. Same key, same hash function, same number of partitions.
- One partition has one reader per group. Partitions limit the speed.
- Lag 0 says that a group has read its topic, not that it's the right topic. Alert on age, per partition.
- The classic rebalance stops everybody. `group.protocol=consumer` moves only what must move.
- Safe storage is 3 copies, `min.insync.replicas=2`, `acks=all`, and a callback that somebody looks at.
- Retention deletes by age. Compaction keeps the last value per key, and a null value deletes.
- Commit after the work. Compare with `None`, or deletes disappear.
- Schemas: add fields with defaults, check against all old versions, and never change a meaning under the same name.
