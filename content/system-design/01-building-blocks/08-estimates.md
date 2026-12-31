---
title: Estimates
summary: "Three minutes of arithmetic that decide the design. The server counts everybody in one second, the phone counts one person for a whole day."
level: senior
tags: [system-design, estimates, capacity, battery, interview]
checked: 2026-12-23
---

## Overview

The candidate is quick: "30,000 phones ask once a minute if there is news. That's 500 small requests a second, so one small service is enough." The number is right, and the interviewer nods. "And what does it cost the phone?"

```text
server  30,000 phones / 60 s         = 500 requests a second
phone   1,440 pings a day x 5 s      = 2 hours of awake radio
```

The ping is nothing for the server. But after each one, the radio of the phone stays awake for some seconds, here five.

Nobody hires you for multiplication. The interviewer wants to hear the sentence **after** the number: "so one database is enough", or "so photos can't come from our servers".

An estimate that doesn't end with "so" is wasted time. One that ends with it can remove half of the boxes from your drawing.

Joined designs need two kinds of arithmetic, and most people only do the first:

- **The server** asks: what do all people together do in **one second**?
- **The phone** asks: what does one person's app do in **one whole day**?

You need about three minutes, a few round numbers, and the courage to say "I assume".

## The numbers to carry in your head

| Number | Use it as | For |
| --- | --- | --- |
| Seconds in a day | 86,400, say 100,000 | Per day to per second |
| 1 million a day | About 12 a second | Every request count |
| Peak | 2 to 5 times the average | What you build for |
| 1 KB x 1 million | 1 GB | Storage |
| 1 MB a second | 8 megabits a second | Bandwidth |
| A page of a list | 20 rows, 5 to 10 KB compressed | Data for each open |
| A photo in a list | 50 to 200 KB | The real traffic |
| A photo in memory | Width x height x 4 bytes | Crashes on cheap phones |

The sizes are typical assumptions, and the cases of this section use similar ones. Say them as such, and let the interviewer correct you.

**Round hard.** 86,400 becomes 100,000, and 2.3 million becomes 2 million. The answer you want is "tens", "thousands" or "hundreds of thousands". A factor of two never changes a design. A factor of a hundred does.

**Start from active people.** "50 million downloads" isn't a load. Ask how many open the app on one day, and what they do there.

## The server: everybody in one second

Take a marketplace app for second-hand things. The interviewer gives you 3 million people a day. You assume the rest aloud: 8 opens each, 15 photos seen for each open, 100,000 new adverts a day with 5 photos.

**Requests.** 3 million x 8 = 24 million opens a day, about 280 a second. In the evening four times that, about 1,100. *So the list is one small service, not a big project. A cache is a comfort, not a need.*

**Writes.** 100,000 adverts a day is about one a second. *So one Postgres, and no talk about splitting it.*

**Bandwidth.** 24 million x 15 photos x 60 KB = 21.6 TB a day. That's 250 MB a second on average, and 1 GB a second at the peak. *So photos come from a CDN, which is a network of caches close to the users. Our servers never touch them.*

**Storage.** 100,000 x 5 photos x 300 KB = 150 GB a day, 55 TB a year. *So photos go to file storage, and only their addresses into the database. And I ask the product team if photos can go when the advert ends.*

**Connections.** Say a tenth of the 3 million have a chat open at the peak. That is 300,000 open sockets. With 20,000 on each process, it's 15 processes. *So sockets get their own small service, because they need memory and not much else.*

Look at what happened. Requests, writes and connections were harmless. The photos, in traffic and in storage, decided the design. **Finding the one that hurts is the point of the exercise.**

There is one more formula that few candidates use, and it sounds very good. **Work in progress = requests a second x seconds for each one.** It's called Little's law. 1,100 requests a second at 100 ms each means 110 at the same moment. If the database gets slow and each one takes 2 seconds, it's 2,200, with the same traffic. That is how a slow dependency kills a healthy server.

## The phone: one person, all day

Now turn it around. One person, one phone, 24 hours.

**Data.** 8 opens x (10 KB of list + 15 photos x 60 KB) is about 7.3 MB a day, or 220 MB a month. *So a disk cache for photos isn't a nice extra. If half of the photos come from it, a month is about 110 MB.*

**Battery.** The radio costs more than the bytes. After each transfer, the mobile radio stays awake for some seconds. Say 5. A tiny ping each minute is 1,440 wake-ups a day. 1,440 x 5 seconds = **2 hours of awake radio**, for a few kilobytes. *So count wake-ups, not bytes. Send small things together with something that goes out anyway, and let push wake the app.*

**Storage.** 500 saved adverts x 2 KB = 1 MB. *So text can stay for ever.* A photo is 60 KB, so a cache of 200 MB holds about 3,300. *So photos need a limit, and the oldest go first.*

**Memory.** A photo of 1080 x 1350 pixels is about 5.8 MB in memory, whatever its file size is. Ten of them are 58 MB. *So decode them at the size they have on the screen, not at the size of the file.*

| Question on the phone | Unit that matters | Common mistake |
| --- | --- | --- |
| Does it cost battery? | Wake-ups a day, GPS time | Counting bytes |
| Does it cost money? | MB a month on mobile data | Forgetting photos and video |
| Does it fill the phone? | MB after one year | Forgetting to delete media |
| Will it crash? | MB in memory at once | Using the file size |

> [!TIP]
> Always give the phone at least one row in your estimates. Backend candidates never do it, and mobile candidates often forget it when they try to sound like backend people. It costs 20 seconds.

## A small calculator

You won't run code in the round. But writing the formulas once is the best way to stop fearing them. These are the numbers from above, checked:

```python
DAY = 86_400
KB, MB, GB, TB = 10**3, 10**6, 10**9, 10**12


def per_second(per_day, peak=1):
    return per_day / DAY * peak


def in_progress(per_second, seconds):  # Little's law
    return per_second * seconds


people, opens, photos, peak = 3_000_000, 8, 15, 4
requests = people * opens
average, top = per_second(requests), per_second(requests, peak)
print(f"opens: {average:.0f}/s, peak {top:.0f}/s")
# -> opens: 278/s, peak 1111/s

photo_bytes = requests * photos * 60 * KB
print(f"photos: {photo_bytes / TB:.1f} TB a day")
# -> photos: 21.6 TB a day
print(f"        {per_second(photo_bytes, peak) / GB:.1f} GB/s at the peak")
# ->         1.0 GB/s at the peak
print(f"storage: {100_000 * 5 * 300 * KB * 365 / TB:.0f} TB a year")
# -> storage: 55 TB a year
healthy, slow = in_progress(1_100, 0.1), in_progress(1_100, 2)
print("at once:", round(healthy), round(slow))
# -> at once: 110 2200
```

And the phone's side, in the language of the app:

```typescript
const KB = 1_000;
const MB = 1_000_000;

const dayBytes = 8 * (10 * KB + 15 * 60 * KB);
console.log(`data: ${(dayBytes / MB).toFixed(1)} MB a day,`,
  `${Math.round((dayBytes * 30) / MB)} MB a month`);
// -> data: 7.3 MB a day, 218 MB a month

function radioHours(wakeUpsPerDay: number, tailSeconds = 5) {
  return (wakeUpsPerDay * tailSeconds) / 3_600;
}
console.log("a ping each minute:", radioHours(24 * 60), "hours");
// -> a ping each minute: 2 hours
console.log("30 pushes and opens:", radioHours(30).toFixed(2), "hours");
// -> 30 pushes and opens: 0.04 hours

const decodedMb = (width: number, height: number) =>
  (width * height * 4) / MB;
console.log("one photo in memory:", decodedMb(1080, 1350).toFixed(1), "MB");
// -> one photo in memory: 5.8 MB
```

The battery line is a model, not a measurement. The real tail depends on the network and the phone. It is good enough to choose between two designs, and that is all you need it for.

## From a number to a decision

These limits are rules of thumb for the round. A real system gets measured. They are careful on purpose, so you won't be wrong when you say them.

| If the number is | Say | Because |
| --- | --- | --- |
| Under 1,000 requests a second | One service, one database, two copies for safety | Any normal server takes that |
| Mostly reads, many the same | A cache first, then read copies | Most people ask for the same things |
| Thousands of writes a second | Batch them, or choose a key to split by | Every write has to reach a disk |
| Hundreds of GB of files | File storage and a CDN | A database is the wrong place |
| Over 100,000 open connections | A separate gateway layer | A deploy must not cut everybody |
| More than a few wake-ups an hour | Push, or batch them | The radio, not the bytes |

Then ask the question that averages hide: **what is the biggest one?** Your average seller has 3 adverts, and one shop has 200,000. Your average post has 40 likes, and one gets 2 million in an hour. Designs don't break at the average. They break at the biggest one, because all of its load goes to one row or one partition.

> [!SENIOR]
> Say which assumption the result depends on. "If people open the app 30 times a day instead of 8, reads go to 4,000 a second at the peak, and the cache becomes a must. Photo traffic grows as much, but the CDN takes that. The drawing stays the same." Now the interviewer knows that you can answer the next question before it is asked.

## In a design round

> "I'll do three numbers. I assume 3 million people a day and 8 opens each: that's 24 million, about 280 a second, and roughly 1,100 in the evening. One small service is enough. New adverts are about one a second, so one Postgres. The photos are the big one: 15 for each open at 60 kilobytes, that's over 20 terabytes a day, so they come from a CDN and never from our servers. On the phone, the same photos are about 220 megabytes a month, so I want a disk cache from day one. I won't poll, because waking the radio each minute costs more battery than the rest of the app. So the hard part here is images. Shall I go on with the contract?"

**Where it comes back**

- [Video Streaming](/system-design/app-and-server-cases/video-streaming): bandwidth decides nearly everything, on both sides.
- [Ride Hailing](/system-design/app-and-server-cases/ride-hailing): the bytes of a location are nothing. GPS, the radio and the number of writes are the cost.
- [Live Prices](/system-design/more-cases/live-prices): far more updates arrive than a screen can show, and the number says how many to drop.
- [Analytics SDK](/system-design/more-cases/analytics-sdk): a day of events for one phone is small, and all phones together are not.

## Pitfalls and interview traps

> [!TRAP]
> **"100 million users, so 100 million requests a second."** Downloaded isn't active, active isn't online, and nobody taps every second. Go people a day, times actions, divided by 100,000, times the peak.

> [!TRAP]
> **Five minutes of exact division.** "It's 277.7 repeating" shows that you miss the point. Round, say the size, say the decision, move on.

> [!TRAP]
> **Bits and bytes.** Networks are sold in megabits, files are measured in megabytes, and there is a factor of 8 between them. Say the unit aloud each time.

> [!TRAP]
> **Only counting text.** "2 KB for each advert, so it's tiny." Then come 5 photos of 300 KB, and the total is 750 times bigger. Look for media first.

## Interview questions

### Q1. How do you estimate requests per second when you only get a number of users?

I turn users into people a day first. If I hear "50 million downloads", I assume that about a tenth is active on a day, so 5 million. I say that it's an assumption.

Then actions: perhaps 10 requests for each person, so 50 million a day. A day has about 100,000 seconds, so that's 500 a second. At the peak I take three to four times that, around 2,000.

The last part is the decision: 2,000 reads a second is fine for a few servers and a cache. If the interviewer changes a number, I only change one step, because I wrote the steps down.

### Q2. Which estimates matter for a mobile app, besides the server's numbers?

Four, all for one person. Wake-ups a day, because the radio costs battery long after the bytes are sent. Megabytes a month, because many people pay for data. Megabytes on the disk after a year, because users delete apps that are too big. And memory for the photos on the screen, because that's what crashes cheap phones.

Each one ends in a decision too. Many wake-ups mean push and batching. Many megabytes mean smaller images and a disk cache. A growing disk means a limit for media, while text can usually stay for ever.

### Q3. Why is a small request each minute worse than one big request each hour?

Because of the radio. After a transfer, it stays in a high power state for some seconds, in case more comes. So the phone pays for each wake-up, almost whatever the size.

60 small requests can mean 60 wake-ups and several minutes of awake radio. One request with the same data is one wake-up. So the app collects things that aren't urgent and sends them with something else, or when it goes to the background.

The server prefers it too: one call with 60 events is one login check, one connection and one write in a batch. The price is delay, so I'd never do it for a message or a payment.

### Q4. How do you choose the peak factor?

I ask what kind of day the product has. A general app has a soft evening peak, so two to three times the average. Food delivery has lunch and dinner, so perhaps five times. A ticket sale has almost no average at all, and everybody comes in one minute.

For the last kind, a factor is the wrong tool. I ask how many people wait when the sale opens, and design for that moment, usually with a waiting room.

I also remember that we make peaks ourselves. A push to 3 million people opens the app for a tenth of them within minutes. So I'd send it in waves.

### Q5. Your estimate says one database is enough. The interviewer looks disappointed. What now?

I stay with it, because it's right for these numbers. Then I show where it ends. "Writes are at one a second. One Postgres takes hundreds of times more. What grows first here is photos, and those aren't in the database."

If they want to see me scale, I ask for the number: "Shall we look at a hundred times more users?" Then I find the first part that breaks and fix that one.

Adding ten boxes to please somebody is a trap. Many interviewers wait for exactly this moment, to see if I can defend a simple design with a number.

### Q6. How do you estimate storage for five years?

Size of one thing, times how many a day, times 365, times five. Then I add for copies and indexes, and I say what I added. 100,000 adverts at 2 KB are 200 MB a day, 73 GB a year, so under 400 GB in five years. With indexes and two copies perhaps 2 TB. That's still a normal database.

Then I ask whether the data has to stay. Old adverts can go to cheap storage after a year. In some cases they must be deleted by law.

And I look at files on their own. In this example, they are 750 times bigger than the text, so they decide the cost.

### Q7. What does Little's law tell you about a slow dependency?

That the same traffic suddenly needs much more room. Requests in progress are the rate times the duration. At 1,000 a second and 50 ms, I have 50 at once. If the payment provider gets slow and each one takes 5 seconds, I have 5,000, although no single user more has come.

A server has a limited number of workers or connections. They are all busy waiting, and requests that don't even need the provider get nothing.

So the number leads me to two decisions: a short time limit for each call to somebody else, and a limit on how many of my workers one provider can hold.

### Q8. How do you find out if your assumptions were right after the launch?

I write them down in the design, next to the decision that depends on them. "We assume 8 opens a day. If it's over 25, we need the cache."

Then I measure exactly those: opens for each person, photos for each open, the hit rate of the cache, megabytes a day by app version. On the phones I watch the battery and network reports of the platforms, because users complain about those late and in the store reviews.

After two weeks, I compare. Usually one number is wrong by a factor of five, and it's nearly always the one that nobody questioned. That is why I want them on paper.

### Q9. Is it better to load 100 items at once, to save requests?

I compare it for one screen. 100 rows at 1.5 KB are 150 KB, about 40 KB compressed. That's not much data. But the server has to build 100 rows, the phone has to read them, and the first screen comes later. Most people look at 10 or 15.

So I take 20, and load the next 20 while the user is still reading. The first screen is fast, and most people never ask for the second page.

I'd choose a large page in a background sync. Nobody is waiting, and fewer trips mean fewer wake-ups. The same number has two right answers, and it depends on who is waiting.

### Q10. A gateway process holds 20,000 connections. Where does the limit come from?

Mostly from memory and from what happens when it stops. Each open connection costs some kilobytes for buffers and some state of ours. If I assume 50 KB, 20,000 of them are 1 GB. One machine could hold more.

But when that process restarts, all its phones come back at once, check their login and catch up. With 20,000, that is a small wave. With 500,000, it's an outage. So I choose the size by how much trouble I accept when one dies.

I'd say aloud that 20,000 is my starting point and that a load test decides. The method matters more than the number.

### Q11. How do estimates change a decision that the team has already made?

They make it a discussion about one number instead of about taste. In a team that wants to split the service into six, I'd ask for requests a second and data a year. If it's 50 a second and 30 GB, the split needs another reason, such as separate teams.

It works in the other direction too. Somebody says "polling is fine for now", and I calculate: 2 million phones, each asking every 30 seconds, is about 67,000 requests a second to hear "nothing new". Then nobody defends it.

I bring the arithmetic with its assumptions, not only the result. People argue with a result, but they correct an assumption, and that's more useful.

## Recap

- A number without "so" is wasted time. Find the one that hurts.
- The server counts everybody in one second. The phone counts one person in one day.
- People a day, times actions, divided by 100,000, times the peak.
- 1 million a day is about 12 a second. 1 KB a million times is 1 GB.
- Round hard. A factor of two changes nothing, a factor of a hundred changes the design.
- Media beats text by hundreds of times. Look for photos and video first.
- On the phone, count wake-ups, not bytes.
- A decoded photo is width x height x 4 bytes, whatever the file size is.
- In progress = rate x duration. A slow dependency fills a healthy server.
- Ask for the biggest one. Designs break there, not at the average.
