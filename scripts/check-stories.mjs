/** Checks `content/_stories.yaml`: its texts, that every question it names is on its page, and that every kind and track is used. */
import path from 'node:path';
import { readStoriesFile } from '../plugins/stories.ts';
import { PARTS } from '../src/content/stories.ts';

/** `questionsOf(track, topic)` gives the questions of a page, or nothing when there is no such page. */
export function checkStories(contentDir, questionsOf, report) {
  const file = path.join(contentDir, '_stories.yaml');
  const say = (text) => report(file, text);
  let data;
  try {
    data = readStoriesFile(contentDir);
  } catch (error) {
    say(error.message);
    return 0;
  }
  const text = (value) => typeof value === 'string' && value.trim().length > 0;
  const kinds = new Set();
  for (const kind of data.kinds ?? []) {
    if (!/^[a-z]+$/.test(kind.id ?? '') || kinds.has(kind.id)) say(`the kind "${kind.id}" needs an id of its own in small letters`);
    kinds.add(kind.id);
    for (const field of ['title', 'about']) if (!text(kind[field])) say(`${kind.id}: has no ${field} text`);
    for (const field of ['remember', 'next']) if (!Array.isArray(kind[field]) || kind[field].length !== 3 || !kind[field].every(text)) say(`${kind.id}: "${field}" needs three lines of text`);
  }
  for (const part of ['headline', ...PARTS.map(({ id }) => id)]) if (!text(data.example?.[part])) say(`the example has no ${part}`);
  let count = 0;
  for (const [topic, entries] of Object.entries(data.questions ?? {})) {
    const [track, ...rest] = topic.split('/');
    const known = questionsOf(track, rest.join('/'));
    if (!known) {
      say(`no topic "${topic}"`);
      continue;
    }
    const seen = new Set();
    for (const entry of entries ?? []) {
      const [words, fits] = Object.entries(entry)[0];
      count += 1;
      if (!known.has(words)) say(`${topic}: no question "${words}"`);
      if (seen.has(words)) say(`${topic}: "${words}" is there twice`);
      seen.add(words);
      if (!Array.isArray(fits) || !fits.length) say(`${topic}: "${words}" has no kind of story`);
      else for (const kind of fits) if (!kinds.has(kind)) say(`${topic}: no kind "${kind}"`);
    }
    const missing = [...kinds].filter((kind) => !(entries ?? []).some((entry) => Object.values(entry)[0].includes(kind)));
    if (missing.length) say(`${topic}: no question for ${missing.join(', ')}`);
  }
  return count;
}
