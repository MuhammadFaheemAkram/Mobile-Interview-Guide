/** Reads `content/_stories.yaml`. `npm run check:content` names what is wrong in it. */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { StoryBook, StoryKind, StoryQuestion } from '../src/content/stories.ts';

export interface StoriesFile {
  kinds: StoryKind[];
  example: StoryBook['example'];
  /** By topic id: the question's words and the kinds that answer it. */
  questions: Record<string, Record<string, string[]>[]>;
}

export const readStoriesFile = (contentDir: string) => parseYaml(fs.readFileSync(path.join(contentDir, '_stories.yaml'), 'utf8')) as StoriesFile;

/** `find` turns a question into its id, topic without the track, number and words. */
export function readStories(contentDir: string, find: (track: string, topic: string, text: string) => [string, string, number, string] | undefined): StoryBook {
  const { kinds, example, questions } = readStoriesFile(contentDir);
  const list = Object.entries(questions).map(([topic, entries]): [string, StoryQuestion[]] => {
    const track = topic.split('/')[0];
    return [
      track,
      entries.flatMap((entry): StoryQuestion[] => {
        const [text, fits] = Object.entries(entry)[0];
        const row = find(track, topic.slice(track.length + 1), text);
        return row ? [{ id: row[0], topic, number: row[2], text: row[3], fits }] : [];
      }),
    ];
  });
  return { kinds, example, questions: Object.fromEntries(list) };
}
