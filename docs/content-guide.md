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

## Short versions

The short version of a topic is cut from the page itself: Overview, Pitfalls and interview traps, its critical questions, and Recap. System design cases also keep their requirements and architecture. So keep those headings, and write the overview and recap so they stand alone. Pages with 100 questions or more are revision pages and have no short version.

## Adding a new track

1. Add an entry to `content/platforms.json`. `group` is the heading it appears under on the home page (`Mobile`, `Backend`, `AI`, or a new one). Set `"status": "ready"` once it has content.
2. Create `content/<track-id>/NN-section/_section.md` and topic files.
3. Add `_must-know.yaml` for the plan, the must-know page and the drill.
4. Add a 1200 by 630 preview picture as `public/previews/<track-id>.png`.
5. Run `npm run dev` and open the track.
