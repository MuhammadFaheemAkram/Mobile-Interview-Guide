---
title: Autocomplete Search
summary: "Suggestions while you type, in about 100 ms, and never an answer to a question that the user has already changed. The phone guards the order, the server prepares the answers ahead."
level: senior
tags: [system-design, search, caching, latency, privacy]
question: "Design the search box of a shopping app: suggestions should appear while people type."
checked: 2026-12-23
---

## Overview

> "Design the search box of a shopping app: suggestions should appear while people type."

A search box asks a new question with every letter, and the old questions are still travelling. The answer for "mi" can arrive after the answer for "milk". If the app shows whatever came last, the user reads suggestions for a word that is no longer there.

So the case has one hard idea in two halves. **The phone** only shows an answer that belongs to the text on the screen. **The server** has about 10 of the 100 milliseconds, so it can't search. It can only look up something that it prepared before.

The interviewer tests whether you treat this as a timing problem. Many candidates talk about the search engine. That comes after the user presses Enter.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| What do we suggest? | Popular searches and categories | Short texts that can be prepared ahead |
| How fast? | It should feel instant | A budget of 100 ms, split between network and server |
| Must it forgive typing errors? | Yes, one wrong letter | A second index, used only when the first finds little |
| Personal suggestions? | The user's own recent searches | They stay on the phone. The server's answer is the same for everybody |
| How fresh? | A trend within an hour | A big daily index and a small hourly one |

**What it does:** suggests up to 8 texts from the first letter, shows recent searches in an empty box, forgives one typing error.

**How well:** something useful on the screen in the next frame, from the phone itself. The server's answer within 100 ms of asking, on a good mobile network. Never a list for another text. Never an error message.

**Out of scope:** the results page, ranking per person, voice and picture search.

## Step 2: Estimates

| Number | How | What it decides |
| --- | --- | --- |
| 10,000 questions a second at the peak | 10 million people x 4 searches x 5 questions a day, peak x 4 | Answers come from memory, not from a query on the product table |
| 10 ms for the server | 100 ms, minus about 80 for the network and 10 to draw | No search at request time. Servers stand in the user's region |
| 18,278 texts of 1 to 3 letters | 26 + 676 + 17,576 | Prepare them all. At 1 KB each, 18 MB fits in an edge cache |
| 400 MB for the whole index | 5 million prefixes x 80 bytes. Each points to 8 texts, stored once | It fits in the memory of every server. No split needed |
| 500 KB on the phone | 500 answers x 1 KB | Keep a session's answers in memory. Deleting a letter costs no request |

The network and index numbers are assumptions, and I'd say so. The conclusion survives if they are wrong by half: the server's share is small.

## Step 3: The contract

| Call | What it is for |
| --- | --- |
| `GET /suggest?q=mil&lang=en&region=pk` | Up to 8 suggestions for this text |
| `GET /search?q=milk+chocolate` | The real search, after Enter or a tap |
| `POST /search-events` | Later, in a batch: what was typed, what was chosen |

```http
GET /v1/suggest?q=zuc&lang=en&region=pk

200 OK
Cache-Control: public, max-age=300
{"q": "zuc", "complete": true,
 "items": [{"text": "zucchini", "kind": "query"},
           {"text": "zucchini noodles", "kind": "query"}]}
```

Two small fields do most of the work:

- **`q`** is the question, returned exactly as it was sent. It is the label that tells the phone where the answer belongs.
- **`complete`** says "this is everything that starts with this text". Then the phone can answer "zucc" and "zucch" alone.

Nobody makes an id here, and that is a design choice. The call changes nothing, carries no user, and the text itself is the key, with its language and region. So any cache on the way may keep it.

**Errors.** The app never repeats an old question. If an answer fails, the next letter is the retry. If no letter follows, it asks once more after a second, and only if the text is still the same. On 429 it waits longer between questions. The user sees no error, because Enter still works.

**Change over time.** New kinds of suggestion will come, such as a brand page. An old app treats a `kind` that it doesn't know as plain text and searches for it.

## Step 4: The drawing

```mermaid
flowchart TB
  subgraph APP["App"]
    BOX["Search box"] --> SUG["Suggest logic"]
    REC["Recents"] <--> SUG
    MEM["Answers"] <--> SUG
  end
  subgraph SRV["Server"]
    EDGE["Edge cache"] --> API["Suggest service"]
    API --> IDX["Prefix index"]
    LOG["Search log"] --> BUILD["Index builder"]
    BUILD --> IDX
  end
  SUG -->|1| EDGE
  SUG -->|2| LOG
```

1. **The question**, as plain text without a user. The answer carries the same text.
2. **What was typed and chosen**, sent later in batches. This feeds tomorrow's index.

**Trace one search.** Sara types "m", "i", "l". After each letter the phone redraws the list at once: her recent "milk powder", and the old list, cut down to what still fits. She pauses for 120 ms, so the app asks for "mil". The edge has it and answers in 40 ms. The app checks that the box still says "mil", and draws.

She taps "milk chocolate". The app cancels everything that is open, starts the real search and saves the text to her recent searches. The event goes to the log later, and tonight the builder counts it.

## Step 5: Deep dives

### An answer that comes too late

Four things protect the list, and only the last one is a guarantee.

1. **Wait a little.** Ask only when the user pauses for about 120 ms. This is called a debounce, and it removes most questions of a fast typist.
2. **Look at home first.** The same text again, or a longer text after a `complete` answer, needs no network. If nothing of the complete list fits the longer text, ask anyway. It may be a typing error.
3. **Cancel** the question that is on its way. It saves work, but the answer may already be in the phone.
4. **Compare the label.** Show an answer only if its `q` equals the text in the box now.

```typescript
type Answer = { q: string; items: string[]; complete: boolean };
type Ask = (q: string, signal: AbortSignal) => Promise<Answer>;

class Suggestions {
  shown: string[] = [];
  private text = "";
  private cache = new Map<string, Answer>();
  private open = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ask: Ask;
  constructor(ask: Ask) { this.ask = ask; }
  type(text: string) {
    this.text = text.trimStart().toLowerCase();
    clearTimeout(this.timer);
    this.open.abort(); // saves work, but guarantees nothing
    const known = this.fromCache(this.text);
    this.shown = known ?? this.shown.filter((s) => s.startsWith(this.text));
    if (!known) this.timer = setTimeout(() => this.load(this.text), 20);
  }

  private async load(q: string) {
    this.open = new AbortController();
    const answer = await this.ask(q, this.open.signal).catch(() => null);
    if (!answer) return; // no error on the screen, the list stays
    this.cache.set(answer.q, answer);
    if (answer.q === this.text) this.shown = answer.items; // the guarantee
  }

  private fromCache(text: string) {
    if (text === "") return []; // empty box: recent searches, no question
    const same = this.cache.get(text);
    if (same) return same.items; // uncut: "mlik" may have found "milk"
    for (let n = text.length - 1; n > 0; n--) {
      const hit = this.cache.get(text.slice(0, n));
      const fits = hit?.items.filter((s) => s.startsWith(text)) ?? [];
      if (hit?.complete && fits.length > 0) return fits;
    }
  }
}
```

The test uses a wait of 20 ms to be quick. The answer for "mi" is slow and ignores the cancel:

```typescript
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const asked: string[] = [];
const box = new Suggestions(async (q) => {
  asked.push(q);
  await pause(q === "mi" ? 90 : 10);
  if (q === "mi") return { q, items: ["mint", "milk"], complete: false };
  const items = ["milk", "milk powder", "milk chocolate"];
  return { q, items, complete: true };
});

box.type("mi");
await pause(40); // the question for "mi" is on its way
box.type("milk");
await pause(100); // both answers are here, "mi" came last
console.log(box.shown.join(", "));
// -> milk, milk powder, milk chocolate
box.type("milk p"); // the answer for "milk" was complete
console.log(box.shown.join(", "), "| asked:", asked.join(", "));
// -> milk powder | asked: mi, milk
```

The late answer isn't shown, but it is kept. If the user deletes two letters, "mi" is there already.

> [!SENIOR]
> Compare texts, not request numbers. With "newest request wins", a user who types "mil", adds "k" and deletes it again throws away an answer that fits. The text is a better label, because it says what the answer is about.

### Answers that were ready before the question

For every prefix, the builder stores its best texts. A request is then one lookup. The work moves from 10,000 times a second to once a day.

"Best" needs two things: many people, and recently. So each search loses half of its weight every 7 days. And I count **people, not searches**, or one script could make its own shop popular.

```python
from collections import defaultdict

def build(log, today, keep=3, min_people=2):
    """log: (text, person, day). Returns prefix -> best texts."""
    last_day = {}
    for text, person, day in log:
        key = (text, person)
        last_day[key] = max(day, last_day.get(key, day))
    score, people = defaultdict(float), defaultdict(int)
    for (text, _), day in last_day.items():
        score[text] += 0.5 ** ((today - day) / 7)
        people[text] += 1
    index = defaultdict(list)
    for text in sorted(score, key=lambda t: (-score[t], t)):
        if people[text] < min_people:
            continue  # rare texts can be private
        for n in range(1, len(text) + 1):
            if len(index[text[:n]]) < keep:
                index[text[:n]].append(text)
    return index

log = [("mint", p, 72) for p in "abc"]     # 3 people, 4 weeks ago
log += [("milk", p, 100) for p in "ab"]    # 2 people, today
log += [("mia khan 0300 555", "z", 100)] * 50  # 1 person, 50 times
index = build(log, today=100)
print(index["mi"], index["mia"])
# -> ['milk', 'mint'] []
```

The builder writes a new file with a version, and the servers load it and switch over. If the new one looks wrong, they switch back. For trends, a second small index is built every few minutes from the last hours, and the service merges the two short lists.

**Typing errors** come second. If the exact lookup finds fewer than 3 texts and the user typed at least 4 letters, look in a second table. It holds every known word as it is, and with one letter left out. "milk" is stored under "milk", "ilk", "mlk", "mik" and "mil". The typed "mlik" loses a letter in the same way, and both meet at "mlk". For words that are only half typed, the beginnings of the most popular words go into the table too. Check the real distance, where two swapped letters count as one error. Then show these below the exact ones, with `complete` set to false.

### What people type is private

People type names, illnesses and phone numbers into search boxes. Three rules keep that under control:

- **A text becomes a suggestion only after enough different people typed it**, for example 50. Otherwise one user's private text appears in a stranger's list. That is the `min_people` line above.
- **Recent searches stay on the phone.** The phone mixes them into the list itself. They go away at logout, and the user can delete one or all.
- **The question carries no user.** It also travels in the address, so I keep it out of long-term logs. What we learn from comes through the event call, which can respect the user's consent.

There is a bonus. Because no answer is personal, one cached answer serves everybody.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why it is still fine |
| --- | --- | --- |
| Answers arrive in the wrong order | The right list | The label is compared with the box |
| No network | Recent searches and known answers | The phone draws first, the server only adds |
| The suggest service is down | Fewer suggestions, no error | Enter goes to another service |
| A bad index is loaded | Strange suggestions for minutes | Versions, and one switch back |
| Everybody types the same trend | Nothing | The edge answers for the servers |

**Ship it** in this order: recent searches on the phone, then the server's list, then typing errors, each behind a flag. **Watch** the time from letter to list for the slowest 5%, how often a suggestion is tapped, and how many questions one search costs. If that last number grows, somebody broke the wait or the cache.

**What I gave up.** Everybody in a region sees the same list. That makes it fast, cheap and private. I'd change my mind if tests showed that personal lists sell clearly more. Then I'd send a small profile to the phone and re-order there, and keep the shared answer.

## On the phone

- **Don't move rows under a finger.** If a new list arrives while the user is touching the old one, wait until the touch ends. Otherwise they tap the wrong thing.
- **Enter wins.** It cancels the timer and open questions, and searches for exactly the text in the box. It also closes the list with a flag. A late answer still has the right label here, so the comparison alone would open the list over the results.
- **Clean the text the same way on both sides:** case, accents, double spaces. If the phone and the server disagree, the phone cuts good texts out of its list, and the caches keep the same answer several times.
- **Half-written words.** Keyboards for Japanese or Chinese hold a word that isn't final yet. Test with them, because each step looks like a new text.
- **Every platform has the tool ready:** `switchToLatest` on [iOS](/ios/reactive-programming/combine-fundamentals), `flatMapLatest` on [Android](/android/jetpack-libraries/viewmodel-and-savedstatehandle). They cancel the old question for you. The cache and the empty states are still your work.

## What each level covers

### Mid-level

- **Requirements:** Asks what is suggested and how fast it must appear.
- **Estimates:** Counts questions per letter, not per search.
- **Contract:** Has a separate, small call for suggestions beside the real search.
- **Drawing:** Waits for a short pause before asking the server.
- **Drawing:** Keeps answers in a cache on the phone.
- **Deep dives:** Cancels the old question when the text changes.
- **Wrap-up:** Still lets people search when suggestions fail.

### Senior

- **Requirements:** Keeps recent searches on the phone and the server's answer the same for everybody.
- **Estimates:** Splits the 100 ms and sees that the server gets only a small part.
- **Contract:** Returns the question with the answer, so that the phone can check it.
- **Contract:** Tells the phone when an answer is complete, so longer texts need no request.
- **Deep dives:** Shows an answer only if it belongs to the text on the screen now.
- **Deep dives:** Prepares the best texts per prefix ahead, with popularity that fades.
- **Deep dives:** Looks for typing errors only when the exact lookup finds too little.
- **Wrap-up:** Never shows an error for a suggestion that didn't come.

### Staff

- **Estimates:** Prepares and caches all short prefixes near the user, because they are few.
- **Deep dives:** Swaps index versions and can switch back in minutes.
- **Deep dives:** Suggests only texts that many different people typed, for privacy and against cheating.
- **Wrap-up:** Watches how many questions one search costs, and knows what a rise means.

## Pitfalls and interview traps

> [!TRAP]
> **"I debounce, so the order is fine."** The debounce makes fewer questions. It doesn't stop two of them from overlapping on a slow network. You still need the comparison with the text in the box.

> [!TRAP]
> **"I cancel the old request, so its answer can't arrive."** It may already be decoded and waiting for its turn on the main thread. Cancelling is for saving battery and server work, not for being right.

> [!TRAP]
> **`LIKE '%mil%'` on the product table for each letter.** It works in the demo with 1,000 products. With millions of rows and 10,000 questions a second, it takes the shop down with it.

> [!TRAP]
> **A spinner or an error in the list.** Suggestions are a help, not a result. If they are late, the user is already typing the next letter. Keep the old list, cut to what still fits.

## Interview questions

### Q1. The user types quickly and sees suggestions for an old text. What went wrong, and how do you fix it?

Two questions were on their way at the same time, and the older one was answered last. The app showed the last arrival.

The fix is a label on every answer: the text that it belongs to. At the moment of drawing, I compare it with the text in the box. If they differ, I keep the answer in the cache but don't show it. Waiting for a pause and cancelling old requests make this rarer. They don't remove it, because an answer can already be inside the phone when I cancel.

### Q2. How long should the app wait after a letter before it asks the server?

I start at about 120 ms and then measure. Too short, and a fast typist sends a question for every letter. Too long, and the list feels slow even if the server is quick, because the wait is added to every answer.

The better trick is to need the wait less. Known texts and recent searches are drawn at once, with no wait at all. Only the question to the server waits. I'd also let the server's 429 or a slow connection make the wait longer, so the app becomes quieter when things are bad.

### Q3. You have 100 ms from question to list. Where does the time go?

Most of it goes to the network. On a good mobile connection I assume about 80 ms for the round trip, so the server has around 10 and drawing has the rest.

That split decides the design. With 10 ms I can't run a search over millions of products, so I prepare answers ahead and look them up. I can't cross an ocean either, so the short prefixes live in a cache close to the user. And I keep the connection open while the search screen is visible, because setting up a new one costs extra round trips.

### Q4. Why keep recent searches on the phone and not in the account?

They are private, and the phone needs them first. When the box opens, they must be there in the first frame, also offline.

It also keeps the server's answer the same for everybody, so one cached answer serves a whole country. If I mixed personal texts in on the server, no cache could help me. The price is that a new phone starts empty. If the product team wants them on all devices, I'd sync them as a small separate list and ask the user first. The mixing stays on the phone.

### Q5. How does a new trend get into the suggestions within an hour?

The big index is built once a day from weeks of searches. That is too slow for a trend, and building it every few minutes is a waste.

So I add a small second index from the last few hours. It has few texts, so it's built in seconds. The service looks in both and merges two short lists. A text gets in only if its count is unusual for it and it comes from enough different people. That second rule stops a group of bots from writing the shop's front page. The edge cache keeps answers for 5 minutes, so that is the last bit of delay.

### Q6. How do you suggest "milk" when someone types "mlik"?

I store every known word as it is and in all versions with one letter missing, and do the same with the typed text. "milk" and "mlik" both become "mlk", so they meet with one lookup and no scan.

Then I check the real distance, because some pairs that meet are still too far apart. Two swapped letters count as one error. I use this only when the exact lookup finds little and there are at least four letters. With two letters, everything is one error away from everything. In Postgres, a trigram index is less work, and I'd start there if most words are long. For short ones it's weak: "milk" and "mlik" share only one group of three letters out of nine.

### Q7. When may the phone answer a longer text without asking?

When the server said that the shorter answer was complete. If "zuc" has only three suggestions and I got all three, then the list for "zucc" can only be a part of them. I filter on the phone. If nothing is left, I do ask, because it may be a typing error.

If the answer was cut to the best 8, I must ask. The 9th best text for "mi" may be the best one for "mint". A common bug is to filter the cut list and show "nothing found". Meanwhile I do show the filtered list, because it is right as far as it goes. It just isn't finished.

### Q8. A person's name and phone number appeared as a suggestion. How could that happen, and what do you change?

The builder took texts from the search log and counted searches. Somebody searched for that text many times, perhaps from a script, and it became popular.

First I remove it: a block list that the service checks at request time works in minutes, without a new index. Then I fix the rule. A text needs a minimum number of different people before it may be suggested. I add a filter for things that look like phone numbers and email addresses, and a review for texts that rise very fast. I'd also shorten how long raw searches are kept.

### Q9. What would you change for a places app, like a search for an address?

The answer now depends on where the user is. "Main street" is a different list in every town. So the key becomes prefix plus area, for example a map tile of about 5 km. A tile is coarse enough to cache and says less about the person than an exact position.

The best texts are ranked by distance as well as popularity. The number of possible answers grows a lot, so the edge cache helps less, and I'd split the index by region. The phone part stays exactly the same: wait, cancel, compare the label, draw from home first.

### Q10. How would you know that the suggestions are any good?

I look at what people do. How often do they tap a suggestion, at which position, and how many letters did they save? If people ignore the list and finish typing the same text, the ranking is wrong. If they finish typing something we never suggest, the index has a hole.

I'd test a new ranking on a small share of users, and compare how often a search ends in a product being opened. Taps alone can mislead. A strange suggestion gets taps because people are curious.

## Recap

- The hard part is timing: many questions are open, and answers come in any order.
- Show an answer only if its text equals the text in the box now.
- Debounce and cancel save work. The comparison is what makes it right.
- Draw from the phone first: recent searches, known answers, the old list cut down.
- `complete` lets the phone answer longer texts alone.
- The server looks up what was prepared ahead. It never searches in 10 ms.
- Popularity fades with time and counts people, not searches.
- Typing errors are a second step, for texts with four letters or more.
- A text needs many different people before strangers may see it.
- No personal data in the question means one cached answer for everybody.
