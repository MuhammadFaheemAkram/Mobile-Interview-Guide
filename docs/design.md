# Design

How the site looks and why, so a new page or component fits in. The values live in `tailwind.config.ts` (colours, fonts, weights, corners) and at the top of `src/styles.css` (tokens for text, lines and surfaces). Use those names. Don't write a hex colour in a component.

## The idea

A quiet place to study. Flat paper, dark ink, one deep blue, and enough white space that a long page never feels like a rush.

- **Text a person reads is set in the serif** (Source Serif 4): titles, the sentence under them, and articles.
- **Everything they press or look up is set in the sans** (Public Sans): menus, buttons, tables, lists, notes in the margin.
- **Code** is JetBrains Mono.

## Rules

- **Weights:** 400 to read, 500 for labels, 600 for headings and buttons. Nothing heavier.
- **Blue means you can press it.** One solid blue button a screen, for the main thing to do. Others have an outline.
- **Green** is done or right, **red** is wrong, **amber** is must know and stars. Each always comes with a word or a mark, never colour alone.
- **Track colours** (`accent` in `content/platforms.json`) appear only as the tint of a track's tile.
- **Lines before boxes.** Lists are rows with thin lines. A card is for something you fill in or tick.
- **No gradients, and shadows only on what floats:** menus and search.
- **Movement** is short (about 180 ms) and only answers something the reader did. Readers who ask for less motion get none.
- **Contrast** is at least 4.5 to 1 for text, in light and dark. Anything to tap is at least 44 pixels high, apart from links inside text.

## Reading pages

- A line holds about 70 characters at every text size (`--measure`). Code, tables and diagrams may run wider.
- Line height is 1.7. A new part starts after a clear pause: white space, a thin line, then its title.
- Questions are a list with thin lines, not a stack of boxes. Callouts are one tinted panel with their kind written on top.

## Short steps

A step is one part of a page, a thin line, and one question. Marks on top show how each question went, and a ring marks the open step. The button to go on appears with the answer, within reach of a thumb. Answers at the end stay closed until the reader opens them.

## Exercises

The task stands on the left and the work on the right. On a phone the work follows the task. The editor is quiet: the colours of the code blocks, line numbers, one blue button. The answer to a run starts with a verdict in words, then shows the reader's own result, then each case by name. Only the first failed case is open. Hints come one by one, and the full answer stays closed until it is asked for or the exercise is solved.

## Plays

A play shows a hard idea that moves: a board of named lanes, and small things that go from one to the next. The reader presses Next, and before the interesting steps a guess comes first. The board stays where it is, each lane as high as its fullest moment, so nothing jumps and Next is always in the same place. What changed in a step gets a blue tint, and what state a thing is in stands beside it in words. So the play also works without any movement.

Things take about 320 ms to move, longer than anything else on the site, because the eye has to follow them. Readers who ask for less motion see them in the new place at once. All steps can be opened as plain text below. Next has an outline and not the solid blue, which belongs to the page's own button.

## Cases

A case is a story that grows down the page, like the log of a real evening. The reader chooses, and below the choice stands what came back, then a verdict in words with its mark: green for a good step, grey for one that costs time, red for a wrong turn. A thin bar under the header holds the clock of the story and what is being lost, because time is the price of a wrong turn. It's the only thing that stays in sight.

Nothing is taken back and nobody fails. A choice that didn't help stays in the list, marked as tried. The end says how long it took beside the direct way, what happened, and how to tell it in an interview.

## Mock interview

The question is the largest thing on the page, with the clock and one button. Nothing says whether an answer was right until the talk is over. The bar on top has one piece for each question, as wide as its minutes. When the time is short, the page says so in words and never cuts anybody off. Then each answer is checked on its own screen: the recording and the notes stand beside the points of a strong answer, on a phone above them. The score sheet says in a sentence what its number means.

The microphone is an offer. The browser asks for it only when the reader switches it on, a green bar shows that it hears them, and without it every screen works the same.

## Home and progress

A first visit sees what the site is for. After that the same place holds today: what is due, one button for a five-minute mix, the days practised this week, and where the reader stopped. It counts what was done and never what was missed: no streak to lose.

## What the reader writes

Notes and stories belong to the reader, so they look like paper to write on: a plain field, and the finished note on a grey panel in their own line breaks. Everything is kept while they type. There is no save button and no message about it, only a quiet line that says where it stays.

"Save for later" is a small action beside the text, never a solid button. It turns blue with a filled mark when the page is kept. What is removed can be brought back in the same place. The page of stories gives hints and no marks: it counts words, and the reader judges the story.

## The last line of a page

Every page ends with when it was last checked and "Report a mistake", in the small text of the footer. A topic also shows the day beside its level. A page that leads to others says between which days they were checked. Pages that hold only the reader's own things have no day.

## Header

The header follows the groups in `content/platforms.json`. A group with two or more tracks is one menu (Mobile, Security). A track alone in its group is a link. From 1280 pixels every field stands in the bar. Below that, one button names the open track and lists all of them by group. Short names and the few words under each track are in `src/content/nav.ts`. Light and dark have their own sun and moon button, next to the text size.
