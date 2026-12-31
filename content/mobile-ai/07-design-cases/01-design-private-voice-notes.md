---
title: Design Private Voice Notes
summary: "Record, write down, summarise and search, all on the phone: recordings that survive a dead battery, work that continues after every kill, old phones, and sync that keeps the promise."
level: senior
tags: [ai, system-design, on-device, speech, privacy, sync]
checked: 2026-12-31
---

## Overview

> "Design a voice notes app. It writes down what was said, makes a summary and finds old notes. The store page says: your voice never leaves your phone."

A student records an interview with her great-aunt for an oral history project. After 47 minutes the battery is empty. At home, the file is there, 11 MB of it, and nothing opens it:

```text
$ ffprobe interview.m4a
[mov,mp4,m4a,3gp,3g2,mj2] moov atom not found
interview.m4a: Invalid data found when processing input
```

The sound was on the disk. But an `.m4a` file has an index, the `moov` part, and a normal recorder writes it when you press stop. She never pressed stop.

Most candidates begin with the model. This feature is lost much earlier. One sentence decides the design: **the recording is the only thing that can't be made again.** Words, summary and search index are made from it. They may come later, on another day, from a better model, or never on an old phone.

The second half of the question is a promise. "Never leaves your phone" must hold for sync, for crash reports and for the phone that has no model.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| How long is a recording? | Mostly 4 minutes, sometimes 2 hours | Work in pieces, with a saved position |
| Which phones must work? | All that the app supports today | Recording can't depend on a model |
| Is there sync? | Yes, people have a phone and a tablet | The promise needs exact words |
| May the summary wait? | Yes, the recording may not | Two lanes with different care |
| Which languages? | Ten, and people mix them | Two lists to check: speech and summary |
| May we use a server if the phone is too weak? | No | A missing model means a missing button |

**What it does:** record with the screen locked, play, write down, summarise, search, sync between a person's own devices.

**How well:** after a crash or an empty battery, at most the last minute of sound is lost. A note can be played at once, on every phone. No sound, word or summary reaches us in readable form.

**Out of scope:** telling speakers apart, sharing with others, a web version.

I'd also change the sentence on the store page now, before anybody builds: "Your notes are read only on your own devices. If you turn on sync, we store them locked, and only your devices have the key." With sync, the first version is simply false.

> [!SENIOR]
> Ask who owns the promise. If marketing writes "never" and engineering builds a small exception for crash reports, a journalist finds it. One person signs the sentence and every arrow that leaves the phone.

## Step 2: Estimates

My assumptions: speech at 32 kbit/s, about 150 spoken words a minute, 20 minutes of notes a day for a heavy user.

| Number | How | What it decides |
| --- | --- | --- |
| 14 MB an hour | 32 kbit/s, against 115 MB uncompressed | Keep the sound. It's cheap |
| 1.8 GB a year | 20 minutes a day | Offer "keep words, delete sound", per note |
| 12,000 tokens an hour | 9,000 words, a third more tokens | No small model reads an hour at once |
| 10 pieces an hour | Six minutes each, about 1,200 tokens | The unit of work |

The third row rules out the simple design. Apple's model on the phone has 4,000 or 8,000 tokens for everything, depending on device and system version. Gemini Nano has typically 4,000 for input and output together (December 2026).

And the row that's missing on purpose: how many users have a model? Take it from your own device statistics. Suppose 40 percent of active phones can summarise and 85 percent can write down speech. Then 60 percent see an app without a summary, so that app must be good.

## Step 3: The contract

There's no server call for the AI part. The contract is between the parts on the phone, and it's stricter than most APIs because the parts die separately.

| Table or folder | Holds | Can be made again? |
| --- | --- | --- |
| `sound/` | One closed file per minute | **No** |
| `note` | Title, date, language | No |
| `edit` | What a person changed or typed | No |
| `made` | Words and points per piece, with the maker | Yes |
| `index` | Word search and vectors | Yes |

Three rules belong to it:

- **Each made thing names its maker:** engine, version, language. When a system update brings a new model, you know what's old.
- **A person's edit has its own row.** A better transcript next year must not overwrite the corrected name of the great-aunt.
- **Each point of a summary names its place** in the recording. More about this below.

The sync server gets very little:

```http
PUT /v1/items/7c1e-04
{"note": "7c1e", "version": 3, "bytes": 8231, "body": "<encrypted>"}
```

It knows how many items there are, how big they are and when they changed. Say that openly in the privacy text. It isn't nothing.

## Step 4: The drawing

```mermaid
flowchart TD
  subgraph PHONE["Phone"]
    MIC["Microphone"] --> SOUND["Minute files"]
    SOUND --> WORK["Worker"]
    WORK <--> MADE["Words, points"]
    MADE --> UI["Screens, search"]
    SOUND --> LOCK["Encrypt"]
    MADE --> LOCK
  end
  LOCK -->|only if sync is on| SRV["Sync server"]
```

**Trace one note.** She taps record. Every minute, one file is closed and a new one begins. She taps stop, and the note is in the list, playable, called "Tuesday, 14:10". That's a finished product on every phone.

Then the worker starts. It writes down piece 1 and saves it, then piece 2. The words appear on the screen as they come. When all pieces have words, each piece gets its points, and the points become one summary. The title changes to "Aunt Rosa: the bakery in the fifties", unless she has typed one.

If the app dies in between, nothing has to be repaired. The worker asks the database what's missing.

## Step 5: Deep dives

### The recording survives everything

**Close a file every minute.** Keep one stream from the microphone and change the file under it. Don't stop and start the recorder, because that loses a moment each time. The file name holds the note's id and the number, so the folder alone is enough to find a note again after a crash. A format that needs no index at the end also works, such as raw AAC or a fragmented MP4. Test either by killing the app.

**Expect interruptions.** A call comes. On iOS the audio session is interrupted, and at the end you're told whether you should resume. Show "Paused at 12:40" and don't continue secretly. Somebody who believes that they're recording and isn't is your worst support case.

**Know who may record in the background.** On iOS, the app needs the background mode for audio, or recording ends when she locks the phone. On Android, a recorder is a foreground service of the type `microphone`. It must start while the app is in front, and the system refuses it from the background, with few exceptions (December 2026). So "start recording at nine" can't be a silent job.

**Lock the files, and still write.** On iOS, the strictest protection makes files unreadable soon after the phone is locked, also for you. Class `.completeUnlessOpen` lets the recorder create new files behind the lock screen. The worker can't read closed ones until the phone is unlocked. So the words wait for the unlock, and the text says so.

**Check the space** before the start, and stop cleanly at a limit, with a message.

### A worker that may die at any moment

This decides whether two hours of speech ever get finished. A queue in memory is gone after a kill. A job table with "running" marks needs a repair for the jobs that ran when the app died.

A simpler idea: store only pieces and results, and **ask what's missing**.

```python run=worker
import random
import sqlite3

db = sqlite3.connect(":memory:", isolation_level=None)
db.executescript("""
  CREATE TABLE piece (note TEXT, n INT, PRIMARY KEY (note, n));
  CREATE TABLE made (note TEXT, n INT, step TEXT, text TEXT,
    PRIMARY KEY (note, n, step));
""")
NEXT = """
  SELECT p.note, p.n, s.step FROM piece p
  JOIN (SELECT 'words' step, 0 place UNION SELECT 'points', 1) s
  LEFT JOIN made m ON (m.note, m.n, m.step) = (p.note, p.n, s.step)
  WHERE m.text IS NULL AND s.place < ?          -- what this phone can do
  ORDER BY p.note <> ?, s.place, p.note, p.n    -- the open note first
  LIMIT 1"""

def work_once(steps, open_note, model, luck):
    job = db.execute(NEXT, (steps, open_note)).fetchone()
    if job is None:
        return False
    text = model(*job)                  # slow, and outside a transaction
    if luck() < 0.2:
        raise SystemExit("killed")      # after the work, before the save
    db.execute("INSERT OR IGNORE INTO made VALUES (?, ?, ?, ?)", (*job, text))
    return True
```

Now a long talk and a short note, on a phone that kills the app at one job in five, at the worst place:

```python run=worker
for note, pieces in {"talk with Rosa": 8, "shopping": 1}.items():
    db.executemany("INSERT INTO piece VALUES (?, ?)",
                   [(note, n) for n in range(pieces)])

dice = random.Random(2)
calls, kills = [], 0

def fake_model(note, n, step):
    calls.append((note, step))
    return f"{step} of {note} {n}"

while True:                             # each round is a new start of the app
    try:
        while work_once(2, "shopping", fake_model, dice.random):
            pass
        break
    except SystemExit:
        kills += 1

print("first two jobs:", calls[:2])
print("jobs needed: 18, saved:",
      db.execute("SELECT count(*) FROM made").fetchone()[0])
print("app killed:", kills, "model calls:", len(calls))
```

```text output
first two jobs: [('shopping', 'words'), ('shopping', 'points')]
jobs needed: 18, saved: 18
app killed: 5 model calls: 23
```

Each kill cost one piece and never the note. The first number of `work_once` is the whole support for old phones: 2 steps on a phone with both models, 1 with speech only, 0 with none. After a system update brings the model, the same query finds the work.

Real code adds two things. A piece that fails three times gets a mark and is skipped, or it blocks everything behind it. And a note that's being deleted cancels its running job, because otherwise the words of a deleted note are saved a second later.

**When does it run?** Mostly while the app is open. On iOS 26 and later, a job that the user started can go on in the background as a `BGContinuedProcessingTask`, with visible progress and a cancel button. It may still be ended at any time, and the system can limit the model's requests in the background. On Android, plan both words and points for an open app: Google's overview of ML Kit's GenAI functions says that calls from the background can fail, for all except embeddings.

### From two hours to eight lines

Three passes, each with room to spare in 4,000 tokens:

1. **Per piece:** 1,200 tokens of words go in, at most three points come out. Every point carries the time where it was said.
2. **Together:** twenty pieces give up to 60 points, about 1,500 tokens. The model joins and drops, and may only use given times.
3. **Check by code:** each time must exist in this note. A point without a valid time is thrown away.

On the screen, each point has a small play button. That does more for trust than a better prompt. A small model will sometimes write that Rosa **bought** the bakery in 1954 when she lost it that year. One tap plays the sentence. Say in the interview that the time proves where, and doesn't prove that the point is right.

Cut pieces at a pause near the six minutes, not in the middle of a sentence. Give each piece a new session, because the old one still holds the earlier text.

### Three levels of phones

| Level | The user gets | Needs (December 2026) |
| --- | --- | --- |
| Record | Sound, marks, typed text, search in titles | Nothing |
| Words | Text, search in what was said | iOS 26, Android 12 |
| Summary | Points with play buttons, a title | A phone with a system model |

For words, Apple has two engines in the Speech framework. This part follows Apple's documentation of December 2026 and was not compiled:

```swift
import Speech

enum WordEngine { case conversation(Locale), dictation, none }

func wordEngine(for wanted: Locale) async -> WordEngine {
    if SpeechTranscriber.isAvailable,
       let locale = await SpeechTranscriber.supportedLocale(equivalentTo: wanted) {
        return .conversation(locale)
    }
    if await DictationTranscriber.supportedLocale(equivalentTo: wanted) != nil {
        return .dictation          // older devices, the models of dictation
    }
    return .none
}
```

`SpeechTranscriber` is made for normal conversation, `DictationTranscriber` for older devices. Their model files are downloaded once per language, so ask at a good moment and not in the forest.

On Android, ML Kit's speech recognition was in beta in December 2026. Its basic mode runs from Android 12, the advanced one on newer phones with Gemini Nano. Both take a file as input.

Don't offer level three as a download of your own language model at first. That's hundreds of megabytes for a nice extra. Look at the usage of level two before you decide.

### Sync that keeps the promise

The server is a store for locked boxes.

- Each note has its own random key. All its items are encrypted on the phone before they go out.
- The note keys are locked with an account key that only the user's devices have.
- A new device gets the account key from an old one, by scanning a code from its screen.
- Somebody who loses all devices needs a recovery code. Without it, the notes are gone, and we can't help. Say that at the start, not in the support mail.

One thing gets better with it: **a new phone can work for an old tablet.** Words and points are items like any other. The phone makes them once, the tablet receives them and shows a summary that it could never have made.

Two devices can also make the same thing at the same time. That isn't a conflict: keep the one from the newer engine. Only edits by a person can conflict, and there the later one wins per paragraph, while the other stays in the history.

Then walk along every other way out of the phone:

| Way out | Rule |
| --- | --- |
| Crash reports | No text in messages, no database attached |
| Analytics | Length, duration, engine, success. Never content |
| Phone backup | Decide, and write it in the privacy text |
| Lock screen | "Recording 12:40", without a title |
| Apple's server model | Not used. It isn't "on your devices" |

The older `SFSpeechRecognizer` belongs in this list too. It can send sound over the network unless you set `requiresOnDeviceRecognition`. And that setting only counts where `supportsOnDeviceRecognition` is true, so check both.

## Step 6: Wrap-up

| What goes wrong | What the user sees | Why nothing is lost |
| --- | --- | --- |
| Battery empty at minute 47 | A note with 46 minutes | Files are closed every minute |
| App killed at piece 7 of 20 | "Writing down, 6 of 20" | Results are saved per piece |
| No model on this phone | Sound, words, no summary button | The note is complete without it |
| Summary is wrong | A play button beside each point | The recording is still there |

**Ship it** in this order: recording for everybody, then words, then the summary by remote switch, per phone model.

**Watch** without content: recordings without a clean stop, the age of the oldest unfinished piece per phone, and how often a person edits a point.

**What I gave up.** No help for people without a model, and a weaker summary than a cloud model writes. I'd change my mind if users asked for it note by note: "Send this one recording to our server?", with a clear no as the default.

## What each level covers

### Mid-level

- **Requirements:** Asks how long recordings are and which phones must work.
- **Estimates:** Sees that an hour of speech doesn't fit into a small model.
- **Drawing:** Saves the sound first and does everything else later.
- **Deep dives:** Hides the summary on phones without a model.

### Senior

- **Requirements:** Corrects the promise so that it's true with sync.
- **Contract:** Separates what can be made again from what can't.
- **Deep dives:** Closes files while recording, and tests with a killed app.
- **Deep dives:** Finds unfinished work with a query, so that a kill needs no repair.
- **Deep dives:** Links each point of the summary to its place in the recording.
- **Wrap-up:** Watches the oldest unfinished piece, not only errors.

### Staff

- **Requirements:** Gets one owner for the sentence on the store page.
- **Contract:** Stores the maker of each result, so that a new model can improve old notes.
- **Deep dives:** Lets a strong device work for a weak one, still encrypted.
- **Wrap-up:** Names what would change the decision against a server.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with the model.** Ten minutes about prompts, and the recording is lost when a call comes in. Draw the sound path first.

> [!TRAP]
> **"On-device, so it's private."** The text can still leave through crash reports, analytics, backup or a sync that you can read. Name each way out.

> [!TRAP]
> **A helpful server for old phones.** It breaks the promise exactly for the people who can't check it. The honest answer is a missing button.

> [!TRAP]
> **Overwriting edits.** Making all transcripts again with a better model is fine. Replacing a corrected name with it isn't.

## Interview questions

### Q1. How do you make sure that a long audio recording survives a crash or an empty battery?

I don't write one long file. A normal `.m4a` gets its index at the end, so without a clean stop no player opens it, even if all the sound is on the disk.

I keep one stream from the microphone and close a file every minute. At most the last minute is lost. The name of each file holds the recording's id and a number, so the app can put a recording together from the folder at the next start.

At that start I look for recordings without a clean end, join them and tell the user: "Saved up to 46:00". I test it by killing the process at random moments, on a real phone. The alternative is a format that can be read without an index, such as raw AAC. Minute files have a second advantage: upload and transcription can work with small parts.

### Q2. How do you summarise a two-hour recording with a model that reads 4,000 tokens?

In passes. Two hours are about 18,000 words, or 24,000 tokens. I cut at pauses into pieces of about six minutes, some 1,200 tokens each. Each piece goes into a new session and gives up to three points with the time where they were said.

Then the points go in together, about 1,500 tokens, and the model joins them into one summary. Code checks that every time really exists in the recording.

Something gets lost at each step: a remark that only matters together with another one an hour later. I'd say that openly. The play button next to each point lets people check. If the task needs every detail, such as minutes for a court, this isn't the right tool.

### Q3. The app is killed in the middle of transcribing. How does it continue?

By asking the database what's missing. I save each piece's result with the key "recording, piece, step". The next job is the first combination without a result.

So there's no list of running jobs that has to be repaired after a kill. A piece that was half done is simply done again. That costs one piece, perhaps half a minute, and saving it twice changes nothing because of the key.

I put the recording that the user is looking at first. And I count attempts: a piece that failed three times is skipped and shown as "couldn't be written down", or it would block all later work. The same query also finds work after a system update, when a phone suddenly has a model.

### Q4. What do users with older phones get in an app with on-device AI?

A complete app with fewer extras. I define levels: every phone records, plays and lets people type. Phones with a speech engine also write down. Phones with a system model summarise.

The level is asked from the system each time and never saved as a final "no", because a model can arrive later with an update or a download.

What I don't do is send the data of old phones to a server without a word, if the app promises that everything stays on the phone. And I don't show a grey button with "your phone is too old" on every screen. One line in the settings explains it. Before all this, I count how many active users are in each level, because it decides whether the feature is worth building.

### Q5. Can an app have sync and still say "we can't read your notes"?

Yes, with encryption on the device. Each note has its own key, and these keys are locked with an account key that only the user's devices know. The server stores locked items.

There are prices. A new device needs an old one to pass on the key, or a recovery code. Whoever loses both loses the notes, and support can't help. Search and summaries must run on the devices. And the server still sees something: how many notes, how big, when.

So I'd write "only your devices can read your notes" and not "nothing leaves your phone". The second one is wrong as soon as sync is on. I'd also check backups and crash reports, because one readable copy there makes the whole effort pointless.

### Q6. What is wrong with this design?

```text
Private voice diary, "stays on your phone"
- record to diary.m4a, stop button finishes the file
- after stop: transcribe, then summarise, in memory
- if the phone has no model: use our API, delete after 24 h
- log failed transcripts to the crash tool, for debugging
```

Four things. One file until stop: a crash loses the whole recording. The chain in memory: if the system kills the app during the summary, the transcript is gone too, and nobody knows that work is missing.

The API for weak phones breaks the promise, and deleting after a day doesn't repair it. It hits people with old phones, and they're not told.

The log is the worst, because nobody will look for it there. Failed transcripts are private text in a third company's system.

I'd close files every minute, save after each piece, leave out the summary on weak phones, and log only facts: length, language, engine, error code.

### Q7. How do you test a feature that writes down and summarises speech?

In parts. The recorder with a kill test: record, end the process at a random second, start again, and compare the length. I also try a call, a full disk and a locked phone.

The worker with fake engines that are slow, fail or die. At the end, every piece has exactly one result, whatever the order.

For quality I need real recordings with permission: quiet, noisy, two people, an accent, names. For words I count errors per hundred words, and separately the names and numbers, because those hurt most. For the summary, people mark for each point whether the recording supports it.

I run this on one phone per level, and again with every beta of a system version, because the engines belong to the system and change without my release.

### Q8. (Senior) A better speech model arrives with a system update. Do you transcribe all old recordings again?

Not automatically. Someone with 300 hours of recordings would get a warm phone for days, for text that they may never read.

Since each result stores its maker, I know which ones are old. I make a new version when somebody opens an old note, or offers it for a chosen folder, while the phone is charging. The old text stays until the new one is complete.

Corrections by a person are kept in their own layer. If the corrected word is still in the new text, I apply it again. If not, I show both and don't guess.

And I check first whether "better" is true for our users: the same test recordings, old engine against new, per language. For one of ten languages it might be worse, and then that language stays as it is.

### Q9. (Senior) After launch, 3 percent of long recordings never get a transcript. How do you find out why, without seeing any content?

I look at facts that I log without content: length, language, engine, phone model, system version, number of attempts and the last error code. And one number per phone: the age of the oldest unfinished piece.

First I separate "never started" from "stopped at the same piece". If it's always the same piece, a certain input breaks the engine, such as long silence or music. If the work never starts, it's the conditions: the app is opened for ten seconds only, the phone is always locked, or the language file wasn't downloaded.

Then I try to build the case myself, with recordings of silence, music and two hours of talk. For a stubborn case, the user can send us a recording through a separate, clear form. We never fetch it.

### Q10. (Senior) Your app promises that notes stay on the device. Product now wants cloud summaries for people with old phones. What do you say?

I'd say that it's possible, and that it changes the promise, so it needs a decision and not a pull request.

First the number: how many people have no summary, and how many of them ask for one? Then two honest ways. One is a choice for a single note: "Send this recording to our server for a summary?", with what is kept and for how long, and no as the default. The other is to leave it out and say why.

What I'd refuse is the silent way, in which the phone decides. The people who chose this app for its promise would be sent to a server without knowing it.

If we take the first way, the text in the store changes before the release, the store's privacy form too, and a test proves that nothing goes out without the yes. I'd also mark such summaries, so that everybody can see where they were made.

## Recap

- The recording is the only thing that can't be made again. Protect it first, make everything else later.
- Close a sound file every minute. A normal `.m4a` without its end can't be opened.
- Save each result under recording, piece and step. The next job is whatever is missing.
- An hour of speech is about 12,000 tokens. Work in pieces, then join the points.
- Give each point a time and a play button. It shows where, and people judge whether it's right.
- Levels, not errors: record on every phone, words on many, summaries on some.
- With sync, say "only your devices can read it", and check every other way out.
- A strong device can make results for a weak one.
- A person's edits are never overwritten by a newer model.
