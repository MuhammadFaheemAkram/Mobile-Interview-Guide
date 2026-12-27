/** Reads `_quiz.yaml` and `_code.yaml` of a track. `npm run check:content` names what is wrong in them; the build leaves out what it can't use. */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { codeId, type ChoiceQuestion, type CodeQuestion, type QuizOption } from '../src/content/quiz';

interface QuizEntry {
  points?: string[];
  ask?: string;
  right?: QuizOption;
  wrong?: QuizOption[];
  [topic: string]: unknown;
}

interface CodeEntry {
  id: string;
  topic: string;
  language: string;
  ask: string;
  code: string;
  right?: QuizOption;
  wrong?: QuizOption[];
  bug?: number | number[];
  why?: string;
  fix?: string;
  fine?: { line: number; why: string }[];
}

export interface TrackQuiz {
  quiz: ChoiceQuestion[];
  /** The points of a strong spoken answer, by the id of its critical question. */
  points: Record<string, string[]>;
  code: CodeQuestion[];
}

function load<T>(file: string): T[] {
  return fs.existsSync(file) ? ((parseYaml(fs.readFileSync(file, 'utf8')) as T[] | null) ?? []) : [];
}

const trimmed = (option: QuizOption): QuizOption => ({ text: option.text.trimEnd(), why: option.why });

/** `find` gives a question's id, topic and number, by its topic without the track and its words. */
export function readQuiz(platformDir: string, track: string, find: (topic: string, text: string) => [id: string, topic: string, number: number, text: string] | undefined): TrackQuiz {
  const quiz: ChoiceQuestion[] = [];
  const points: TrackQuiz['points'] = {};
  for (const entry of load<QuizEntry>(path.join(platformDir, '_quiz.yaml'))) {
    const found = find(...(Object.entries(entry)[0] as [string, string]));
    if (!found) continue;
    const [id, topic, number] = found;
    if (entry.points?.length) points[id] = entry.points;
    if (entry.ask && entry.right && entry.wrong) quiz.push({ kind: 'choice', id, topic: `${track}/${topic}`, number, ask: entry.ask, right: entry.right, wrong: entry.wrong });
  }
  const code = load<CodeEntry>(path.join(platformDir, '_code.yaml')).flatMap((entry): CodeQuestion[] => {
    const base = { id: codeId(track, entry.id), topic: `${track}/${entry.topic}`, ask: entry.ask, language: entry.language, code: entry.code.trimEnd() };
    if (entry.right && entry.wrong) return [{ kind: 'print', ...base, right: trimmed(entry.right), wrong: entry.wrong.map(trimmed) }];
    if (entry.bug !== undefined) return [{ kind: 'bug', ...base, bug: [entry.bug].flat(), why: entry.why ?? '', fix: (entry.fix ?? '').trimEnd(), fine: entry.fine ?? [] }];
    return [];
  });
  return { quiz, points, code };
}
