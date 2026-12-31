# Content guide

Everything the site shows comes from Markdown files in `content/`. The site finds them at build time, so adding a topic means adding a file. You never touch React code to add content.

## Folder layout

```
content/
  platforms.json                 # the tracks, their order, group, colour and status
  flutter/
    01-dart-language/
      _section.md                # section title and one-line summary
      01-dart-fundamentals.md    # one topic per file
      02-null-safety.md
    02-async-concurrency/
      ...
  ios/
  android/
  react-native/
  mobile-ai/
  python/
  devops/
  app-security/
  cyber-security/
  sql-and-data/
  ai-engineering/
```

Each folder next to `platforms.json` is one **track**: a mobile platform, or another field such as Python. The code calls every track a "platform".

- **Order** comes from the number prefix on folders and files (`01-`, `02-`, ...). The prefix is not shown.
- **URL** comes from the file name without the prefix: `content/flutter/02-async-concurrency/01-event-loop.md` is `/flutter/async-concurrency/event-loop`.
- A file or folder whose name starts with `_` (other than `_section.md`) is ignored, so `_draft-topic.md` stays hidden.

## `_section.md`

```markdown
---
title: Async & Concurrency
summary: Event loop, Futures, Streams and isolates, from the queue level up.
---
```

The body can be empty. If it has text, it shows at the top of the section page.

## Topic file

Every topic starts with frontmatter:

```markdown
---
title: The Event Loop & Microtasks
summary: How Dart schedules work on one thread, and why the order of prints surprises people.
level: core          # core | advanced | senior
tags: [dart, async, event-loop]
checked: 2026-12-23  # the day of the last full check
---
```

Put a title or summary that contains a colon in double quotes, like `title: "Lists: when to use each"`. Without them the site can't read the frontmatter, and `npm run check:content` fails.

### When a page was last checked

`checked` is the day somebody last read the **whole** page against its sources: facts, versions, prices and code. The page shows it, so it has to be true.

- Move it only after such a read. A corrected typo, a new link or one repaired fact doesn't move it.
- Comparisons and cases carry it too, and each exercise in `_exercises.yaml`: there it is the day its answer was last run.
- A track, a section and a career path show between which days their pages were checked. That comes from the pages.
- `npm run check:content` names a page without it, and a day that is still to come.

Under every page stands "Report a mistake". It opens a new issue in the repository on GitHub, with the page's address filled in. `REPORT_URL` in `src/site.ts` says where.

### The order of a page

Then the body follows the same order in every topic, so a reader always knows where they are. Skip a part only when it truly does not apply.

1. `## Overview`: what it is and why interviewers ask about it. Short.
2. `## How it works under the hood`: the mechanism, not just the API.
3. `## Code examples`: real, compiling code with comments.
4. `## Pitfalls and interview traps`: use `> [!TRAP]` callouts.
5. `## Interview questions`: questions as `### Q1. ...` headings, answers under them.
6. `## Problem solving` (optional): `### Problem 1: ...` with a `#### Solution` heading.
7. `## Recap`: 5 to 10 bullets to revise from on the day.

Use `##` for parts and `###` / `####` inside them. Never use a single `#`: the title comes from frontmatter.

## Interview questions

```markdown
## Interview questions

### Q1. What is the difference between a microtask and an event?

A microtask runs before the next event...

### Q2. ...
```

Any `###` heading that starts with `Q` and a number (`Q1.`, `Q12:`) becomes a question card. Everything under it, up to the next `###` or `##`, is the answer. Readers can hide all answers with **Practice mode** and reveal them one by one.

## Problems and solutions

```markdown
### Problem 1: Group words by frequency

Given a list of words, return ...

#### Solution

```dart
...
```
```

A `#### Solution` (or `#### Answer`) heading becomes a block that starts collapsed, so the reader can try first.

## Callouts

```markdown
> [!NOTE]
> Extra context.

> [!TIP]
> A practical tip.

> [!WARNING]
> Something that breaks in production.

> [!TRAP]
> A classic interview trap and the right answer.

> [!SENIOR]
> What a senior answer adds: trade-offs, scale, team impact.
```

## Code

Use fenced blocks with a language: `dart`, `swift`, `kotlin`, `objectivec`, `python`, `tsx`, `typescript`, `javascript`, `yaml`, `json`, `bash`, `groovy`, `xml`, `toml`, `ruby`, `sql`, `dockerfile`, `hcl`, `promql`, `go`, `nginx`, `ini`, `http`, `diff`, `text`. Blocks get syntax colours and a Copy button.

## Diagrams

Use a `mermaid` block for flowcharts and sequence diagrams. The diagram library only loads on pages that use it.

```mermaid
flowchart LR
  A["Widget"] --> B["Element"] --> C["RenderObject"]
```

Keep labels in double quotes and avoid parentheses inside unquoted labels. If a diagram fails to parse, the page shows its source instead.

## Plays: a hard idea, step by step

Some ideas move, and a chart can't show that. A play is a file in `content/_plays`, and a block on the page that teaches the idea names it:

````md
```play
dart-event-loop
```
````

It shows in the short steps, on the full page, and as a numbered list on the ready-made page. Each play stands on one page.

```yaml
title: "The two queues of Dart, step by step"
language: dart                     # only with code
code: |
  void main() { ... }
lanes:                             # two to five, from top to bottom
  micro: { name: "Microtask queue", empty: "empty" }
  out: { name: "Printed", empty: "nothing yet" }
tokens:                            # the things that move
  rest: "rest of load"
states:                            # optional: a word for the state of a thing, and a tone
  waits: { word: "waits for the server", tone: wait }   # plain, on, wait, good, bad or off
facts:                             # optional: numbers under the board
  builds: "Rebuilds"
frames:
  - say: "What happens in this step, in one to three sentences."
    lines: [14]                    # the lines that run now
    board: { micro: [rest] }       # a lane that isn't named stays as it was
    facts: { builds: 0 }
  - say: "The step that the guess is about."
    guess:                         # asked before this step is shown
      ask: "What prints next?"
      options:                     # two to four, exactly one is right
        - { text: "`micro`", right: true, why: "One sentence." }
        - { text: "`timer 1`", why: "Why it isn't." }
    board: { micro: [], out: [rest] }
```

- `rest:waits` puts a thing on the board in a state. `code` and `code@web` are the same thing in two places.
- Eight to twelve steps, and a guess about every third one. Ask only what a reader can work out from the steps before it.
- Run the real thing first and write down what it does, step by step. The board has to be true at every step.
- `npm run check:content` names unknown lanes, things and lines, long texts, and plays that stand on no page.

## Tables

GitHub-style tables work and scroll sideways on small screens.

## Must-know marks

Each track has a `_must-know.yaml` next to its sections. The test for a mark: a senior interviewer is likely to ask it, and a weak answer costs the round.

```yaml
topics:                 # about 25, most important first
  - memory-management/arc-and-reference-counting
questions:              # about 100, most important first; the first 40 make the one-day plan
  - memory-management/arc-and-reference-counting: "Explain strong, weak and unowned. When do you use each?"
cases:                  # the two design cases asked most often, the likelier one first
  - system-design/design-chat-messaging-app
```

- Topics are written as `section/topic` without the number prefixes.
- Copy the question word for word, without its `Q` number. If you reword a question in a topic, change it here too: `npm run check:content` fails and names the line.
- A critical question appears on its own in the drill, so it must make sense without the page around it, and its answer should be something a person can say in 90 seconds.

## What a mock interview asks

`/<track>/mock` builds an interview from what is there, so a new track has one as soon as it has critical questions, follow-ups, checklists and code questions. The rules are in `src/lib/mock.ts`:

- **Warm-up:** a short, basic question from the first 60 critical ones.
- **Big questions:** critical questions from different sections, each with its first two follow-ups. The higher ones come more often, and what was answered in the last week waits.
- **Code:** one of the code questions.
- **Story:** a question from the track's behavioural page (`behavioral-star` or `behavioral-questions-with-star`) that asks for something the reader did, like "Tell me about…". Without its own checklist it gets a general one. System design has no such page and asks a story of another track.

## Follow-up questions

`_follow-ups.yaml`, next to `_must-know.yaml`, says what an interviewer asks after each critical question. The reader opens them under the question on its page, and one after the other in the drill.

```yaml
- memory-management/arc-and-reference-counting: "Explain strong, weak and unowned. When do you use each?"
  then:                 # two or three, in the order an interviewer would ask them
    - memory-management/arc-and-reference-counting: "How does a weak reference become nil in Swift, and how is that different from Objective-C?"
    - memory-management/arc-and-reference-counting: "What is the difference between `unowned` and `unowned(unsafe)`?"
```

- Follow-ups are questions that already exist in the same track, copied word for word. Their answers come from their own pages.
- Each one grows out of the answer just given: first the natural "why", then something deeper, last a trade-off or a failure in production.
- Don't pick a question that needs the code or table of its own page to make sense.
- `npm run check:content` names every line that no longer matches.

## Quiz questions and checklists

`_quiz.yaml`, next to `_must-know.yaml`, has one entry for every critical question. The `points` are the checklist of the spoken drill: the reader answers out loud, then ticks what they said. The rest is the quick quiz.

```yaml
- memory-management/arc-and-reference-counting: "Explain strong, weak and unowned. When do you use each?"
  points:               # three to five, each one thing a strong answer says
    - "`strong` keeps the object alive, and it is the default"
    - "`weak` doesn't keep it alive and becomes `nil` when the object goes away"
    - "`unowned` doesn't either, but reading it after the object is gone crashes"
  ask: "A download closure stored by a long-lived service uses a view controller that the user may close at any time. How should it capture the controller?"
  right:
    text: "`weak`, because the controller can be gone before the download ends"
    why: "The closure doesn't keep the closed screen alive, and `self` is simply `nil` when the result arrives late."
  wrong:                # three
    - text: "`unowned`, because the service doesn't own the controller"
      why: "Not owning it is only half of the rule. The controller can go first here, and reading it then crashes."
```

- `ask` is a question of its own: a small situation with one right answer. An open question or a story has no quiz, so leave out `ask`, `right` and `wrong`.
- Wrong options are mistakes that working engineers make. Each `why` says what is true instead.
- The page shuffles the options, so no text may name another one by its place. The right one must not stand out by its length: the check compares them, for each question and for the whole file.
- A reader's history belongs to the critical question. Changing `ask` or an option keeps it.

## Code questions

`_code.yaml` holds the code questions of a track, in two kinds. An entry with `right` and `wrong` asks what the code prints. An entry with `bug` asks for the line to tap.

```yaml
- id: capture-list-copies            # stays the same for good: the reader's history hangs on it
  topic: swift-language/closures-and-functions
  language: swift
  ask: "What does this print?"
  code: |
    ...
  right:
    text: |-
      1
      2
    why: "`[count]` copies the value when the closure is made."
  wrong: [...]                       # three outputs that a working engineer would expect
- id: last-seat-sold-twice
  topic: concurrency/actors-and-isolation
  language: swift
  ask: "Two people got the same seat. Tap the line that let it happen."
  code: |
    ...
  bug: 7                             # or a list, when more than one line can be defended
  why: "..."
  fix: "..."                         # what the line becomes
  fine:                              # two or three lines that look wrong and are not
    - line: 4
      why: "..."
```

- Run the code. The right output is the real one, and the bug shows with the wrong line and goes with the fix.
- At most 20 lines of 54 characters. On a phone longer lines wrap.
- `npm run check:content` checks both files. To check one while you write it: `node scripts/check-quiz.mjs content/ios/_quiz.yaml`.

## Short steps

`_steps.yaml` cuts a topic into steps: one part of the page, then one question about it. A topic listed there opens with its steps, and the short and full versions stay one tap away.

```yaml
- topic: memory-management/arc-and-reference-counting
  steps:
    - name: "Strong, weak or unowned"        # what the reader gets, at most 48 characters
      read: ["Strong, weak and unowned in memory", "Unowned and optional unowned"]
      quiz: "Explain strong, weak and unowned. When do you use each?"
    - name: "How long an object really lives"
      read: ["Object lifetime is not lexical scope"]
      code: method-reference-holds-object
    - name: "What happens when an object dies"
      read: ["Deinitialisation order"]
      id: deinit-thread
      ask: "..."
      right: { text: "...", why: "..." }
      wrong: [ ... ]                          # three
```

- Every must-know topic has steps. A topic that joins the list in `_must-know.yaml` needs them too.
- `read` names headings of the page, word for word but without backticks. A `##` heading brings everything under it. Text between a `##` heading and its first `###` comes with that `###`. If you reword a heading, change it here too.
- The question is one from `_quiz.yaml` (by its critical question), one from `_code.yaml` (by its id), or a new one with an `id`. A new one follows the rules of the quiz. It comes back when it was missed, but it doesn't count for stars or readiness.
- Four to ten steps, most of them 120 to 400 words. Together they read every teaching part, in the order of the page, from "Overview" to "Pitfalls and interview traps". Code examples are optional.
- The critical questions, closed, and the recap follow the last step by themselves.
- `npm run check:content` checks the file. For one file: `node scripts/check-steps.mjs ios content/ios/_steps.yaml`.

## Exercises

`_exercises.yaml` holds the tasks that a reader solves on the page. A track with this file gets a list under `/<track>/exercises`, and each topic shows its own exercises at the end.

```yaml
- id: books-that-are-late                    # the address, and the key of the saved code: never change it
  topic: problem-solving/sql-problems-warm-up
  problem: "Problem 1: Books that are late"  # optional: this heading of the page gets a link to the exercise
  title: "Books that are late"
  part: "Filters and nulls"                  # groups the list
  level: easy                                # easy, middle or hard
  minutes: 5
  checked: 2026-12-31                        # the day its answer was last run and checked
  ask: |                                     # the task in Markdown, with every rule that a check tests
  start: |                                   # what stands in the editor at first
  solution: |
  hints: ["...", "..."]                      # shown one by one, each a little closer
  why: |                                     # the idea, the trap and the cost
```

SQL runs on Postgres and adds:

```yaml
  tables:
    loans:
      columns: "id int primary key, book text not null, due_on date not null"
      rows: |
        1 | Dune | 2026-12-01
  result: |                                  # what the solution gives for these rows
    book | days_late
    Dune | 9
  ordered: true                              # the order of the rows counts
  look: "select ..."                         # for a task that changes rows: the query that shows the outcome
  checks:                                    # other rows, on which the answer must match the solution too
    - name: "No book is late"
      sql: "delete from loans"
```

Python has tests instead. The first `examples` of them stand under the task:

```yaml
  examples: 2
  tests:
    - name: "One late book"
      before: "books = [...]"                # optional lines before the call
      call: "late_books(books)"
      gives: "['Dune']"                      # or raises: "ValueError"
```

- Each check catches one mistake that people really make, and its name says which case it is. The reader sees that name when it fails.
- An answer that follows the task must pass, whatever way it takes. If two answers are right, change the task.
- `npm run check:exercises` runs every solution. It must pass, and the first lines must fail.

## Cases: what would you do next?

Something is broken, and the reader chooses what to look at, sees the output, and chooses again. Each case is a file in `content/_cases`, and its name is the address: `/cases/checkout-fails`.

```yaml
title: "The checkout is failing"
summary: "One line for the lists."
level: medium                      # easy, medium or hard
minutes: 10                        # for the reader
checked: 2026-12-31                # the day of the last full check
order: 1                           # place in the list
tracks: [devops, python]           # the first is its home, the others show it too
topics:                            # two to five pages to read next; each links back to the case
  - devops/reliability/incidents-and-postmortems
clock: "Thu 19:42"                 # when the story begins
harm: { name: "Orders lost", rate: 130 }   # optional: what is lost each minute
opening: |
  Markdown. Who you are, and what you see.
scenes:                            # four to seven, the first one begins
  look:
    say: "Optional: what is known by now."
    ask: "What do you look at first?"
    options:                       # three or four; the site mixes their order
      - do: "The error text in the log"
        turn: good                 # good, slow or wrong
        minutes: 2                 # moves the clock
        to: pool                   # the next scene, or end. Without it, the reader stays and chooses again
        see: |
          Markdown: what comes back.
        why: "What it tells you."
      - do: "Restart the pods"
        turn: wrong
        minutes: 6
        harm: 0                    # optional: what is lost each minute from now on
        why: "Why it doesn't help."
ending:
  cause: "What happened."
  tell: |
    "How somebody would tell it in an interview."
  keep: ["What makes sure that it doesn't come back."]
  lesson: "One sentence to take away."
```

- Every output is what the real thing prints. Run it, shorten it, change the names.
- Every option is something a competent engineer does on a bad day. `slow` is true and useful, but costly now. `wrong` doesn't help or makes it worse, and says why.
- An option that leads nowhere can be chosen in any order, so its text has to fit before and after the others. The next scene may only build on what the good option showed.
- Stop the damage before you look for the cause: `harm: 0` belongs to the step that does.
- `npm run check:content` names ways that don't end, unknown pages, long texts, and a good option that is always the longest.

## The reader's own stories

`/stories` helps a reader write six true stories from work and shows which question each one answers. `content/_stories.yaml` holds what the page needs:

- `kinds`: the six kinds of story, each with three questions that help to remember one and three that an interviewer asks next. The `id` is the key of the saved story: never change it.
- `example`: one invented story. The page says that it's invented.
- `questions`: by the id of a track's page of behavioural questions, each question about the past, word for word, with the kinds that answer it. The best kind comes first: `"Tell me about a time you failed.": [mistake]`. Leave out questions that need no story, such as "Tell me about yourself".

A reworded or new question on such a page needs its line here. `npm run check:content` names a question that isn't on its page. The hints under a story ("we" more often than "I", no number in the result, too long) only count words. They are in `src/content/stories.ts`.

## One question, four platforms

Each file in `content/_compare/` is one page under `/compare`. It answers one interview question for iOS, Android, Flutter and React Native.

- Frontmatter: `title` (short, for menus), `question` (as an interviewer says it), `summary`, `checked`, and `from`, which names the questions each answer is built from, written like the critical questions above. They become the links under each answer.
- Before the first heading: what to say first, whatever the platform.
- `## Side by side`: a table with one row per aspect and one column per platform. Keep each cell to about 14 words, and don't use a `|` inside one. On a phone each row becomes a card.
- `## iOS`, `## Android`, `## Flutter`, `## React Native`: the answer as you would say it, with one code block. All four do the same small task.
- `## Changing platform` and `## What a lead adds`.

An answer here must agree with the topic it comes from. When one changes, read the other.

## Design cases with a timed round

A topic whose frontmatter has a `question` opens as a 45-minute round at `/<track>/round?case=<topic>`. The round takes everything from the page, so there is nothing else to write:

```yaml
question: "Design a chat app like WhatsApp: ..."   # shown when the clock starts
joins:                                             # optional: the same case in other tracks, linked both ways
  ios: system-design/design-chat-messaging-app
```

- `## Step 1: Requirements`, `## Step 2: Estimates`, `## Step 3: The contract`, `## Step 4: The drawing`, `## Step 5: Deep dives` and `## Step 6: Wrap-up` are the sample answers. The steps, their minutes and hints are in `src/content/rounds.ts`.
- Step 1 starts with a table `| You ask | They answer | What it changes |`. In the round, the reader taps a question and the interviewer answers.
- `## What each level covers` holds `### Mid-level`, `### Senior` and `### Staff`. Each bullet starts with its step, like `- **Contract:** Lets the phone make the message id.` These bullets are the score list, so each one is a single thing a reader can tick, without links.
- Diagrams: at most three boxes side by side. Arrows between the app and the server carry only a number, with a numbered list below that says what they carry. That keeps them readable on a phone.

`npm run check:content` names every missing part.

## Career paths

Each file in `content/_paths/` is one path under `/paths/<name>`. The number prefix sets the order.

```yaml
title: From mobile to AI engineer
goal: Become an AI engineer            # the answer to "Where do you want to go?"
group: Into AI                         # heading on the list of paths
from: [ios, android, flutter, react-native]   # who it is for; the first one is shown until the reader chooses
summary: ...
outcome: [...]                         # what the reader can do at the end
gaps: [...]                            # what the guide doesn't cover
next: [agents-and-mcp]                 # paths that go well after this one
stages:
  - ai-map                             # a stage from _stages.yaml, as it is
  - stage: evals                       # the same, with some fields replaced
    build: ...
  - stage: small-service               # a stage of this path only
    title: A small service of your own
    why: ...                           # why the stage is there
    know:                              # what a reader can skim, by background or group
      mobile: ...
    topics:                            # counted in the hours
      - python/web-apis-and-fastapi/fastapi-fundamentals
      - for: mobile                    # only for some backgrounds
        topic: python/start-here/python-for-swift-kotlin-and-dart-engineers
    more: [python/testing]             # to go deeper; `track/section` means the rest of that section
    build: ...                         # a small project
    ready: ...                         # how a reader knows the stage is finished
```

- Backgrounds are `ios`, `android`, `flutter`, `react-native`, `backend` and `new`. `mobile` stands for the first four.
- A path never copies text from a topic. If it needs something the guide doesn't have, write the topic first or name it under `gaps`.
- Keep the normal topics to what a reader needs to move on, and put the rest under `more`.
- A stage's key is stored with the reader's finished projects, so don't rename it.
- A background needs to be able to finish the path: don't add `new` to a path that starts with a service.
- `npm run check:content` names every topic, section, stage and path that doesn't exist.
- The featured path has its own preview picture, `public/previews/path-<name>.png`.

## Short versions

The short version of a topic is cut from the page itself: Overview, Pitfalls and interview traps, its critical questions, and Recap. System design cases also keep their requirements, their architecture and what each level covers. So keep those headings, and write the overview and recap so they stand alone. Pages with 100 questions or more are revision pages and have no short version.

## Adding a new track

1. Add an entry to `content/platforms.json`. `group` decides its place in the header: two or more tracks with the same group share one menu under that name (`Mobile`, `Security`), and a track alone in its group gets a link of its own. Its short name and the few words under it in the menus are in `src/content/nav.ts`. Set `"status": "ready"` once it has content.
2. Create `content/<track-id>/NN-section/_section.md` and topic files.
3. Add `_must-know.yaml` for the plan, the must-know page and the drill, and `_follow-ups.yaml` for what comes after each critical question.
4. Add a 1200 by 630 preview picture as `public/previews/<track-id>.png`.
5. Add the questions of its behavioural page to `content/_stories.yaml`, see [The reader's own stories](#the-readers-own-stories).
6. Run `npm run dev` and open the track.

## System design and AI in mobile plans

A plan for a track in the `Mobile` group also takes pages from the System Design track. Where a case there lists the platform's own case under `joins`, the plan uses the joined case and leaves the platform's page out, so nobody gets the same case twice. A new mobile case that has a joined twin needs its line under `joins`.

It also takes a few pages from the AI Engineering track, listed under `mobile` in `content/ai-engineering/_must-know.yaml`, most important first. They follow the platform's own page about AI.
