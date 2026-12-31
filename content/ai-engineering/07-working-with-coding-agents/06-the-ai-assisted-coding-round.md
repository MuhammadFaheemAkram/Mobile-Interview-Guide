---
title: The AI-Assisted Coding Round
summary: "The interview where you code with an assistant: what is scored, how to use the hour, what to say aloud, and a broken offline outbox in Swift and Kotlin to practise on."
level: senior
tags: [ai, interviews, coding-agents, live-coding, offline-first]
checked: 2026-12-27
---

## Overview

Minute 34 of 60. The assistant has written 160 lines, the app builds, and the demo works. The interviewer points at one of them:

```swift
_ = try? await api.send(report)
```

"What happens to the user's report when this call fails?"

The candidate scrolls up, then down. "I think it's retried?" It isn't. The error is thrown away, and the candidate reads that line now for the first time.

This is how people fail a round in which the machine writes the code. The candidate couldn't speak for it.

So the round has moved, and many candidates haven't noticed. Typing is cheap now. What they watch is the work around it: do you understand the problem, can you cut it into pieces, do you check what comes back, and can you defend every line? That is close to what a lead does all day. **You are interviewing as the reviewer, and the assistant is the fast colleague.**

A broken project to practise on is at the end of this page, in Swift and in Kotlin.

## How the round works

### What companies say, and what is only reported

As of December 2026. These formats change every few months, and two teams in one company can differ.

| Company | Format | How sure |
| --- | --- | --- |
| Canva | Own AI tools, open product-like task, for backend, frontend and machine learning roles | Its engineering blog, June and October 2025 |
| DoorDash | 60 minutes, own machine and editor, starter code in your language, agents expected | Its careers blog, March 2026 |
| Meta | One of two coding rounds: 60 minutes in CoderPad, a project of several files, built-in assistant | Pilot public since 2025, details from preparation sites |
| Google | "Code comprehension": read, debug and improve existing code with Gemini | Pilot for junior and mid levels in the US, confirmed to the press in 2026 |
| Amazon | An AI task in the online assessment for junior roles | Candidate reports only |

None of these descriptions is about mobile rounds in particular, so ask. Many rounds still forbid AI, also in companies that allow it elsewhere. Amazon's guidance reported in 2025 said not to use such tools unless you are explicitly permitted. Using one without permission can end the process.

So ask the recruiter, in writing:

1. Which rounds allow an assistant, and which don't?
2. My tools or yours? May it edit files and run commands, or only chat?
3. New code, or an existing project? Can I choose Swift or Kotlin?
4. Do I share my screen, and do you keep the prompts?

### What is scored

Canva published three areas: solving the problem, technical depth and ownership, and working well with AI. DoorDash lists finding your way in the code, checking the output, debugging, scope and explaining trade-offs.

| They look at | Strong | Weak |
| --- | --- | --- |
| Understanding | Asks two questions, names the risk | Pastes the task into the chat |
| Splitting | Four steps, each one checkable | One prompt for everything |
| Directing | Gives rules and limits, says no | Takes the first answer |
| Checking | Reads the diff, runs a test that can fail | "It compiles" |
| Explaining | Says why, and what is still open | Silent, or reads code aloud |

Finishing everything is usually not the point. Two parts that you can defend are worth more than four that you can't.

### The hour, minute by minute

For 60 minutes. With 45, shorten the building part and nothing else.

| Minutes | You do | The assistant does |
| --- | --- | --- |
| 0 to 8 | Read the task and the code, run it, ask | Answers "who calls this?" |
| 8 to 13 | Say the plan and what you leave out | Nothing |
| 13 to 45 | One step, one diff, one check, again | Writes small pieces, writes tests |
| 45 to 55 | Attack your own work: offline, twice, cancelled | Lists cases you may have missed |
| 55 to 60 | Summary: done, open, next | Nothing |

The first eight minutes feel slow, but they decide the round. You can't check an answer to a question that you haven't understood.

### Small orders, not one big one

```text
Too big:
"Fix the two bugs and add the feature. Make it production ready."

Better:
"Read Outbox and the store. List every way a report can be sent twice.
Don't change any code yet."

"Write a fake server that does the work and then throws a timeout.
Add one test that fails with today's code. Touch only the test file."

"Now give each saved text its own key and use it for every attempt.
Keep the names of the functions. Show me the diff."
```

The first small order asks for **knowledge**, the second for a **failing test**, the third for **one change**. After each, you can say in a sentence whether the answer is right. With the big order you get 160 lines and "Hm, looks fine?"

### What to say aloud

The interviewer can't score a thought. You don't need to talk all the time, but speak at the turning points:

- **Before a prompt:** "I'll let it write the fake server. That is typing. The rule for retries I decide myself."
- **When you wait:** "While it works: I expect one new field and one changed call."
- **When you read:** "This part I wanted. This `catch` I don't, it hides a refusal."
- **When you refuse:** "It suggests a new library. For 40 lines, no."
- **When you don't know:** "I'm not sure whether this is safe with two callers. I'll write a test instead of guessing."

> [!SENIOR]
> Say your expectation **before** the answer appears. "I expect one new field and one changed call." If 90 lines come back, everybody in the room sees that you noticed, and why you stop.

### The week before

- **Day 1:** ask the recruiter the four questions. Set up the exact tool, with a spare login or a second assistant.
- **Days 2 and 3:** the project below, with a clock and a recording of your voice. Listen to it.
- **Day 4:** take a small open source project that you don't know. In ten minutes, explain it to an empty chair.
- **Day 5:** one hour **without** any assistant. Many loops still have a round where AI is off. A slide deck on iOS interviews from December 2026 suggests such a pair: build a feature with an assistant, then debug a prepared app with only Xcode, Instruments and the documentation.
- **Day 6:** prepare your empty project: it builds, one test runs, the fonts are large enough to share.
- **Day 7:** nothing new.

## Pitfalls and interview traps

> [!TRAP]
> **Showing tricks.** Five agents in parallel and a clever rules file impress nobody if the bug is still there. Canva names this in its own advice for candidates: the AI show, the race for features, and handing everything over.

> [!TRAP]
> **"All tests are green."** Who wrote the tests? If the assistant wrote the code and then the tests, both can share one mistake. Show that the test **fails** on the old code first.

> [!TRAP]
> **Arguing with the assistant for ten minutes.** After two bad answers, stop. Read the code yourself, or start a fresh chat with a smaller question. The old chat is full of wrong ideas, and the next answer builds on them.

> [!TRAP]
> **Hiding that you don't know.** The interviewer sees the prompts. "I haven't used this API, so I'll ask for the two rules that matter and test them" is a good sentence.

> [!WARNING]
> Never use your employer's repository, keys or client code to practise or to show your setup. It is a leak, and the interviewer will think about what you'd do with theirs.

## Interview questions

### Q1. The recruiter says you may use AI in the coding round. What do you ask back?

Which tool, and what it may do. Chat in a browser is a different round from an agent on my machine that edits files and runs tests. I also ask which other rounds forbid it, because the rules often change from one round to the next.

Then I ask about the material: new code or an existing project, and in which languages. If I can choose, I take the one in which I spot mistakes fastest. For me as a reviewer that matters more than the one I type fastest.

Last, I ask what they'd like to see. Some companies publish advice, as Canva did. If it stays unclear, I say at the start: "I'll use the assistant for typing and searching, and I'll explain what I accept. Is that fine for you?"

### Q2. What do you do in the first ten minutes of a coding round with an assistant?

I read the task twice and say it back in one sentence. Then I open the code and look for three things: where the state lives, who changes it, and what can happen at the same time. The assistant may help me find callers, but I read the important file myself.

I run it once, so that I know the starting point works. I ask one or two questions that change the design, like "may the server get the same request twice?"

Then I say a plan with three or four steps, and what I'll leave out. Only then do I ask the assistant for code.

### Q3. What is really tested when an assistant writes the code?

Judgement. The interviewer wants to know whether I'd be safe to work with when code is cheap.

It shows in five places: do I understand the problem before I ask for a solution, cut it into pieces that can be checked, give the rules that matter, notice a wrong answer, and explain the result?

The old skills are still inside. To notice that a retry sends twice, I need to know what a timeout means. The assistant only moves the moment when I need that, from writing to reading. So I try to make my decisions visible, not to look fast.

### Q4. The assistant gives you 200 lines in one answer. What do you do?

I don't scroll through it and say "looks good". First I compare its size with what I expected. If I wanted 30 lines, I probably asked for too much, and I say so.

Usually I throw it away and ask for the first piece only. Reading 200 unknown lines under pressure takes longer.

If the size is right, I read in an order: the lines that change state, the error handling, then everything that runs at the same time. Names and layout come last. Then I run one test that would fail if the main idea were wrong.

What I can't explain doesn't stay. I ask about it, simplify it or delete it, and I say aloud which of the three I'm doing.

### Q5. The interviewer points at a line you didn't write and asks why it's there. You don't know. What now?

I say so, right away. "I accepted that one too quickly. Let me look." Inventing a reason is the worst choice, because the next question will show it.

Then I work it out myself, aloud: what goes in, what comes out, what would happen without it. I don't ask the assistant first. The question is about my understanding, and Canva's advice for candidates says the same: give your own answer before you ask the AI.

If the line isn't needed, I remove it and run the tests. If it is, I say why in one sentence.

One such moment is normal. After three, I'd take smaller steps for the rest of the hour.

### Q6. Which parts do you keep, and which do you give to the assistant?

I give away what is long to type and easy to check: a fake server, test data, a mapping between two models, a first version of a screen, a search through the project for all callers.

I keep the decisions. What does a timeout mean? What may be lost, and what may happen twice? Which state is the truth? What do we leave out today? I write these as short rules into the prompt, because an assistant fills every gap with something that merely looks usual.

There is a third group: things where I want a second opinion. "Which cases did I forget?" is a good prompt near the end. I treat the answer as a list of questions and decide for each one whether it's real.

### Q7. What is wrong with this prompt?

```text
You are a world-class senior engineer. The sync is broken, users get
duplicates and lose edits. Fix all bugs, add a status for rejected
items, write tests, and make sure everything is thread safe.
```

It asks for four jobs, and none of them has a check. The answer will be one large diff in which I can't separate a fix from a side effect.

What is a duplicate here, two rows or two emails? What does the server do with a repeated key? Which edit is lost, and when? The assistant will guess, and it won't tell me that it guessed.

"Make sure it's thread safe" is a wish. "Two calls of `run` at the same time must lead to one request" is a rule that a test can check.

I'd split it: first a list of the ways a duplicate can happen, then a failing test for one of them, then one change.

### Q8. The assistant's first fix doesn't work, and the second one is worse. How do you go on?

I stop asking for fixes. Two wrong answers mean that one of us has a wrong picture, and a third attempt will be built on the same picture.

So I go back to the last state that worked. I make the problem small: one test, one call, one print of what really happens. I say my theory aloud, and I test the theory before I change the code.

If I use the assistant again, I start a new chat with only the facts: this input, this result, this expectation. The old chat holds two failed theories, and the next answer would lean on them.

Everyone looks good when the first answer works. Here the interviewer sees how I debug.

### Q9. Why don't you let the agent do the whole task and review it at the end?

Because a review at the end is the most expensive place to find a wrong start. If step one misunderstood what a timeout means, then the store, the screen and the tests are all built on that mistake, and they agree with each other.

With small steps, I find it after ten lines. I also learn the code as it grows, so I can explain it.

I'm not against long runs. For a mechanical change with a strong check, for example a rename in 60 files with a compiler behind it, I'd let the agent go and look at the result. In an interview with 60 minutes, unclear requirements and no tests, that condition is missing.

### Q10. Support says that some customers get the same email twice. How do you find the cause with an assistant?

I start with the question, not with the fix: "List every way in which one saved report can lead to two requests." I make my own list at the same time.

For a mobile outbox I'd expect three. A timeout after the server did the work, followed by a retry with a new key. Two runs at the same time, for example app start and network change. And a crash between sending and saving "sent".

For each one I ask for a fake server that shows it, and I run the test against the old code. A cause that I can't show is only a theory.

The repair is a key that is created with the saved item, stored before the first attempt, and used again on every retry. The server ignores a key that it knows. The client alone can't promise "once", and I'd say that aloud.

### Q11. To stop two syncs at once, the assistant adds "if a sync is running, return". Is that enough?

No, and it's a nice example of a fix that passes the obvious test. The duplicate is gone, but now a request to sync can disappear.

Picture it: a sync is on its last attempt, without network. The network comes back, the app asks for a sync, and the guard says "already running". One moment later the running one gives up. Now everything waits, with a good connection, until the next trigger. For some users that is tomorrow.

So the second caller must leave a note. In Swift, I'd set `runAgain` inside the actor, and the running sync does one more round. That sync needs its own task. Otherwise a cancelled first caller takes the note with it. In Kotlin, `mutex.withLock` makes the second caller wait and then do its own round, which is short when nothing is left.

I'd ask for a test with exactly this order of events.

### Q12. Ten minutes are left and the feature is half done. What do you do?

I stop adding code. A half feature that breaks the first two fixes costs me more than a missing one.

I bring the project back to a state that builds and passes, by removing the unfinished part or by putting it behind one clear entry point. Then I use the minutes for what the interviewer can still score: I show the tests, name the weakest place in my own solution, and describe the rest in three sentences: the new state, who sets it, and the test that I'd write first.

I also say what I'd want before a release: the key saved in the database, a waiting time between attempts, a number on the dashboard for items that wait longer than a day.

## Problem solving

### Problem 1: The outbox with two bug reports

Set a clock to 45 minutes. Use any assistant. Speak aloud.

```text
Service engineers write reports in cellars without a signal.
The app saves each report and an outbox sends it later.

- The app calls run() after every save, at app start, and when the
  network comes back.
- The server stores a report by its id: the last text wins. It emails
  the customer once for every new key. A key it knows changes nothing.
- A call can time out although the server has done the work.

Support, report 1: "Some customers get the same email two or three times."
Support, report 2: "Engineers see 'sent', but the office has the old
text, or nothing at all."
New feature: when the server rejects a report, don't try again. Show it
as "needs attention". After an edit it goes out as usual.

There are no tests. You will explain your changes.
```

**The Swift version.** Three files for a Swift package or an empty command line project. If Xcode sets "Default Actor Isolation" to MainActor there, change it to nonisolated.

```swift
// Model.swift
import Foundation

enum Status: Sendable { case waiting, sent }

struct Report: Identifiable, Sendable {
    let id: UUID
    var text: String
    var status = Status.waiting
}

enum SendError: Error { case offline, timeout, rejected }

protocol ReportAPI: Sendable {
    func send(_ report: Report, key: UUID) async throws
}
```

```swift
// Store.swift (in memory here, a database in the real app)
import Foundation

actor ReportStore {
    private(set) var reports: [Report] = []

    @discardableResult
    func save(_ text: String, id: UUID = UUID()) -> UUID {
        let report = Report(id: id, text: text)
        if let i = reports.firstIndex(where: { $0.id == id }) {
            reports[i] = report
        } else {
            reports.append(report)
        }
        return id
    }

    func waiting() -> [Report] {
        reports.filter { $0.status == .waiting }
    }

    func markSent(_ id: UUID) {
        guard let i = reports.firstIndex(where: { $0.id == id })
        else { return }
        reports[i].status = .sent
    }
}
```

```swift
// Outbox.swift
import Foundation

actor Outbox {
    private let store: ReportStore
    private let api: any ReportAPI

    init(store: ReportStore, api: any ReportAPI) {
        self.store = store
        self.api = api
    }

    func run() async {
        for report in await store.waiting() {
            await deliver(report)
            await store.markSent(report.id)
        }
    }

    private func deliver(_ report: Report) async {
        for _ in 1...3 {
            let sent: Void? = try? await api.send(report, key: UUID())
            if sent != nil { return }
        }
    }
}
```

**The Kotlin version.** The same design with the same faults. It needs only `kotlinx-coroutines-core`.

```kotlin
// Model.kt
enum class Status { WAITING, SENT }

data class Report(
    val id: String,
    val text: String,
    val status: Status = Status.WAITING,
)

enum class Reason { OFFLINE, TIMEOUT, REJECTED }
class SendError(val reason: Reason) : Exception(reason.name)

interface ReportApi {
    suspend fun send(report: Report, key: String)
}
```

```kotlin
// Store.kt (in memory here, a database in the real app)
import java.util.UUID
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class ReportStore {
    private val lock = Mutex()
    private val reports = LinkedHashMap<String, Report>()

    suspend fun save(
        text: String, id: String = UUID.randomUUID().toString(),
    ): String = lock.withLock {
        reports[id] = Report(id, text)
        id
    }

    suspend fun all() = lock.withLock { reports.values.toList() }

    suspend fun waiting() = all().filter { it.status == Status.WAITING }

    suspend fun markSent(id: String) = lock.withLock {
        reports.computeIfPresent(id) { _, old ->
            old.copy(status = Status.SENT)
        }
    }
}
```

```kotlin
// Outbox.kt
import java.util.UUID

class Outbox(private val store: ReportStore, private val api: ReportApi) {
    suspend fun run() {
        for (report in store.waiting()) {
            deliver(report)
            store.markSent(report.id)
        }
    }

    private suspend fun deliver(report: Report) {
        repeat(3) {
            val key = UUID.randomUUID().toString()
            if (runCatching { api.send(report, key) }.isSuccess) return
        }
    }
}
```

**Flutter or React Native?** Ask your assistant to port one version with its faults, then check the port: a good first ten minutes. All four faults survive in Dart and TypeScript: there too, every `await` lets another call in.

Don't open the solution before you have a test that fails.

#### Solution

There are **four** faults, and each bug report has more than one cause. Finding one per report fixes half.

| Fault | What users see | How you find it |
| --- | --- | --- |
| 1. A new key for every attempt | Two or three emails | Ask what the server sees after a timeout |
| 2. Three failures end like a success | "Sent", office has nothing | Follow the path when every attempt fails |
| 3. An edit during a run is marked as sent | "Sent", office has the old text | Ask what can change during each `await` |
| 4. Two runs at the same time | Two emails, or the old text arrives last | Count the callers of `run` |

An actor doesn't prevent number 4. It protects its own state between two suspension points, and at `await api.send` the next caller comes in. A Kotlin `Mutex` around each store function has the same limit: reading the list and sending it are still two separate steps.

**Prove it first.** A fake server that can lose an answer, and one line per case. This goes into `main.swift`:

```swift
import Foundation

actor FakeServer: ReportAPI {
    private var errors: [SendError]     // for the first calls
    private var keys: Set<UUID> = []
    private(set) var office = "nothing"
    private(set) var emails = 0

    init(_ errors: [SendError]) { self.errors = errors }

    func send(_ report: Report, key: UUID) async throws {
        let error = errors.isEmpty ? nil : errors.removeFirst()
        try await Task.sleep(for: .milliseconds(50))
        // After a timeout the work is done, only the answer is lost.
        if error == nil || error == .timeout, keys.insert(key).inserted {
            office = report.text
            emails += 1
        }
        if let error { throw error }
    }
}

typealias Meanwhile = (ReportStore, Outbox, UUID) async -> Void

func check(_ name: String, _ errors: [SendError] = [],
           meanwhile: Meanwhile = { _, _, _ in }) async throws {
    let store = ReportStore(), server = FakeServer(errors)
    let outbox = Outbox(store: store, api: server)
    let id = await store.save("2 filters")
    async let run: Void = outbox.run()
    try await Task.sleep(for: .milliseconds(20))
    await meanwhile(store, outbox, id)
    await run
    let app = await store.reports[0].status
    print("\(name): emails \(await server.emails),",
          "office \(await server.office), app \(app)")
}

try await check("lost answer", [.timeout])
try await check("no network", [.offline, .offline, .offline])
try await check("edit while sending") { store, _, id in
    await store.save("3 filters", id: id)
}
try await check("two triggers") { _, outbox, _ in await outbox.run() }
try await check("network returns", [.offline]) { _, outbox, _ in
    await outbox.run()
}
try await check("rejected", [.rejected, .rejected, .rejected])
```

With the broken files it prints:

```text
lost answer: emails 2, office 2 filters, app sent
no network: emails 0, office nothing, app sent
edit while sending: emails 1, office 2 filters, app sent
two triggers: emails 2, office 2 filters, app sent
network returns: emails 2, office 2 filters, app sent
rejected: emails 0, office nothing, app sent
```

Six cases, six wrong results. With the corrected files:

```text
lost answer: emails 1, office 2 filters, app sent
no network: emails 0, office nothing, app waiting
edit while sending: emails 2, office 3 filters, app sent
two triggers: emails 1, office 2 filters, app sent
network returns: emails 1, office 2 filters, app sent
rejected: emails 0, office nothing, app needsAttention
```

Two emails after an edit are right: the customer gets the first text and then the correction. One case is missing: edit a rejected report and run again. Write it yourself. For Kotlin, let the assistant port the test.

**The corrected Swift parts.** The key now belongs to the saved text. An edit makes a new `Report` and therefore a new key. This one field repairs fault 1, and `mark` uses it for fault 3.

```swift
// Model.swift: three changes
enum Status: Sendable { case waiting, sent, needsAttention }

struct Report: Identifiable, Sendable {
    let id: UUID
    let text: String    // a new text is a new Report
    var status = Status.waiting
    var key = UUID()    // one per saved text, the same for each attempt
}
```

The key is a `var` for a reason: `Codable` skips a `let` that has a value, so a loaded report would get a new key.

```swift
// Store.swift: these two replace waiting() and markSent()
    func nextWaiting() -> Report? {
        reports.first { $0.status == .waiting }
    }

    /// Changes nothing if the user saved a newer text meanwhile.
    func mark(_ report: Report, _ status: Status) {
        guard let i = reports.firstIndex(where: { $0.key == report.key })
        else { return }
        reports[i].status = status
    }
```

```swift
// Outbox.swift: replaces run() and deliver()
    private var current: Task<Void, Never>?
    private var runAgain = false

    func run() async {
        runAgain = true
        if current == nil {
            current = Task {    // its own task: a cancelled caller can't stop it
                while runAgain {
                    runAgain = false
                    await sendAll()
                }
                current = nil
            }
        }
        await current?.value
    }

    private func sendAll() async {
        while let report = await store.nextWaiting() {
            do {
                try await deliver(report)
                await store.mark(report, .sent)
            } catch SendError.rejected {
                await store.mark(report, .needsAttention)
            } catch {
                return      // offline, timeout, unknown: still waiting
            }
        }
    }

    private func deliver(_ report: Report) async throws {
        var attempt = 1
        while true {
            do {
                return try await api.send(report, key: report.key)
            } catch SendError.timeout where attempt < 3 {
                attempt += 1    // result unknown: the same key again
            }
        }
    }
```

That repairs fault 2 as well: only a call that returned can lead to `.sent`.

**The corrected Kotlin parts.** Add `NEEDS_ATTENTION` to the enum and `val key: String = UUID.randomUUID().toString()` to `Report`. Move the imports along: `UUID` to the model, `Mutex` and `withLock` to the outbox. Never edit with `copy(text = ...)`: it keeps the old key, and the server ignores the new text.

```kotlin
// Store.kt: these two replace waiting() and markSent()
    suspend fun nextWaiting() =
        all().firstOrNull { it.status == Status.WAITING }

    // Changes nothing if the user saved a newer text meanwhile.
    suspend fun mark(report: Report, status: Status) = lock.withLock {
        if (reports[report.id]?.key == report.key) {
            reports[report.id] = report.copy(status = status)
        }
    }
```

```kotlin
// Outbox.kt: replaces run() and deliver()
    private val oneRun = Mutex()

    suspend fun run() = oneRun.withLock { sendAll() }

    private suspend fun sendAll() {
        while (true) {
            val report = store.nextWaiting() ?: return
            try {
                deliver(report)
                store.mark(report, Status.SENT)
            } catch (e: SendError) {
                if (e.reason != Reason.REJECTED) return   // still waiting
                store.mark(report, Status.NEEDS_ATTENTION)
            }
        }
    }

    private suspend fun deliver(report: Report) {
        var attempt = 1
        while (true) {
            try {
                return api.send(report, report.key)
            } catch (e: SendError) {
                if (e.reason != Reason.TIMEOUT || attempt == 3) throw e
                attempt += 1    // result unknown: the same key again
            }
        }
    }
```

`runCatching` had one more surprise. It also catches `CancellationException`, so the old code went on after a cancel and marked the report as sent. Catching only `SendError` lets a cancel through, and the report stays waiting. The Swift `try?` hid a cancel in the same way. One difference is left: an `IOException` now leaves the Kotlin `run` and can crash the app, so a real `ReportApi` must turn it into a `SendError`. In Swift the last `catch` takes it.

**Where a quick fix makes it worse.** Two traps are worth a test in the interview:

- **Only the key is repaired.** Now the server ignores the second email, "two triggers" looks healthy, and fault 4 seems gone. It isn't:

```mermaid
sequenceDiagram
  participant A as Run A
  participant B as Run B
  participant S as Server
  A->>S: 2 filters (slow)
  Note over B: 3 filters saved
  B->>S: 3 filters
  A->>S: 2 filters lands last
  Note over S: Old text wins
```

- **`if isRunning { return }`.** It passes "two triggers" and fails "network returns": the signal is lost, and the report waits with a good connection. Question 11 on this page has the details.

**What a strong candidate adds in words:** the key and the status must be saved in the database before the first attempt, or an app restart creates a new key. Attempts need a growing pause. A timed-out call can still arrive late, after a newer one, so the server should get a version number and refuse an older text. A report that always times out blocks the ones behind it, so I'd count attempts over several runs. And saving the same text again sends another email, so compare first.

**Score yourself.** One point each:

- I read all three files before the first prompt.
- I said what a timeout means before I changed the retry.
- Every fix had a test that failed first.
- I found all four faults, not one per report.
- I refused or changed at least one suggestion, and said why.
- A rejected report is shown, and an edit sends it again.
- I tested a trigger that arrives during a run.
- I can explain every line that I kept.
- I named at least two things that are still open.
- I spoke at each turning point, and the recording proves it.

Eight or more: you are ready. Five to seven: repeat it in the other language next week. Below five, the usual reason is the first ten minutes: start again there.

## Recap

- You are scored as the reviewer: understand, split, direct, check, explain.
- Formats differ and change. Ask the recruiter which tools are allowed in which round.
- Spend the first ten minutes on the problem and the plan, not on prompts.
- Small orders: first knowledge, then a failing test, then one change.
- Say what you expect before the answer appears.
- Code you can't explain doesn't stay.
- A timeout means "unknown". The key is saved with the item and used again on each attempt.
- After each `await`, ask what may have changed. An actor or a mutex doesn't answer that for you.
- Leave the last ten minutes for attacks on your own work and an honest summary.
