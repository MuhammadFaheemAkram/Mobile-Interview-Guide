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
  python/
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
---
```

Put a title or summary that contains a colon in double quotes, like `title: "Lists: when to use each"`. Without them the site can't read the frontmatter, and `npm run check:content` fails.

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

Use fenced blocks with a language: `dart`, `swift`, `kotlin`, `objectivec`, `python`, `tsx`, `typescript`, `javascript`, `yaml`, `json`, `bash`, `groovy`, `xml`, `toml`, `ruby`, `sql`, `dockerfile`, `nginx`, `ini`, `http`, `diff`, `text`. Blocks get syntax colours and a Copy button.

## Diagrams

Use a `mermaid` block for flowcharts and sequence diagrams. The diagram library only loads on pages that use it.

```mermaid
flowchart LR
  A["Widget"] --> B["Element"] --> C["RenderObject"]
```

Keep labels in double quotes and avoid parentheses inside unquoted labels. If a diagram fails to parse, the page shows its source instead.

## Tables

GitHub-style tables work and scroll sideways on small screens.

## Must-know marks

Each track has a `_must-know.yaml` next to its sections. The test for a mark: a senior interviewer is likely to ask it, and a weak answer costs the round.

```yaml
topics:                 # about 25, most important first
  - memory-management/arc-and-reference-counting
questions:              # 100, most important first; the first 40 make the one-day plan
  - memory-management/arc-and-reference-counting: "Explain strong, weak and unowned. When do you use each?"
cases:                  # the two design cases asked most often, the likelier one first
  - system-design/design-chat-messaging-app
```

- Topics are written as `section/topic` without the number prefixes.
- Copy the question word for word, without its `Q` number. If you reword a question in a topic, change it here too: `npm run check:content` fails and names the line.
- A critical question appears on its own in the drill, so it must make sense without the page around it, and its answer should be something a person can say in 90 seconds.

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

## One question, four platforms

Each file in `content/_compare/` is one page under `/compare`. It answers one interview question for iOS, Android, Flutter and React Native.

- Frontmatter: `title` (short, for menus), `question` (as an interviewer says it), `summary`, and `from`, which names the questions each answer is built from, written like the critical questions above. They become the links under each answer.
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

1. Add an entry to `content/platforms.json`. `group` is the heading it appears under on the home page (`Mobile`, `Backend`, `AI`, or a new one). Set `"status": "ready"` once it has content.
2. Create `content/<track-id>/NN-section/_section.md` and topic files.
3. Add `_must-know.yaml` for the plan, the must-know page and the drill, and `_follow-ups.yaml` for what comes after each critical question.
4. Add a 1200 by 630 preview picture as `public/previews/<track-id>.png`.
5. Run `npm run dev` and open the track.

## System design and AI in mobile plans

A plan for a track in the `Mobile` group also takes pages from the System Design track. Where a case there lists the platform's own case under `joins`, the plan uses the joined case and leaves the platform's page out, so nobody gets the same case twice. A new mobile case that has a joined twin needs its line under `joins`.

It also takes a few pages from the AI Engineering track, listed under `mobile` in `content/ai-engineering/_must-know.yaml`, most important first. They follow the platform's own page about AI.
