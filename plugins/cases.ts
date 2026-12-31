/** Reads `content/_cases`. `npm run check:content` names what is wrong in it. */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readClock, type Case, type CaseLevel, type CaseOption, type CaseSummary } from '../src/content/cases.ts';

export interface CaseFile {
  title: string;
  summary: string;
  level: CaseLevel;
  minutes: number;
  /** Place in the list. */
  order?: number;
  tracks: string[];
  topics: string[];
  /** The day of the last full check. */
  checked: string;
  /** `Thu 19:42`. */
  clock: string;
  harm?: { name: string; rate: number };
  opening: string;
  scenes: Record<string, { say?: string; ask: string; options: Omit<CaseOption, 'id'>[] }>;
  ending: Case['ending'];
}

export const readCaseFile = (file: string) => parseYaml(fs.readFileSync(file, 'utf8')) as CaseFile;

/** A fixed order that looks like chance, so the place of an option gives nothing away, however its author wrote them down. */
function mixed<T extends { do: string }>(key: string, list: T[]): T[] {
  const number = (text: string) => {
    let hash = 2166136261;
    for (const letter of text) hash = Math.imul(hash ^ letter.codePointAt(0)!, 16777619);
    return hash >>> 0;
  };
  return [...list].sort((a, b) => number(key + a.do) - number(key + b.do));
}

export function toCase(id: string, file: CaseFile): Case {
  const { title, summary, level, minutes, tracks, topics, checked, harm, opening, ending } = file;
  return {
    id,
    title,
    summary,
    level,
    minutes,
    tracks,
    topics,
    checked,
    clock: readClock(file.clock),
    harm,
    opening: opening.trim(),
    scenes: Object.entries(file.scenes).map(([name, scene]) => ({
      id: name,
      say: scene.say?.trim(),
      ask: scene.ask,
      options: mixed(
        id + name,
        scene.options.map((option, index) => ({ ...option, id: `${name}.${index + 1}`, see: option.see?.trim(), why: option.why.trim() })),
      ),
    })),
    ending: { ...ending, tell: ending.tell.trim() },
  };
}

export function readCases(contentDir: string): { cases: Map<string, Case>; list: CaseSummary[] } {
  const dir = path.join(contentDir, '_cases');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.yaml')) : [];
  const files = names.map((name) => [name.slice(0, -5), readCaseFile(path.join(dir, name))] as const).sort(([a, x], [b, y]) => (x.order ?? 99) - (y.order ?? 99) || a.localeCompare(b));
  const cases = new Map(files.map(([id, file]) => [id, toCase(id, file)]));
  return { cases, list: [...cases.values()].map(({ id, title, summary, level, minutes, tracks, topics, checked }) => ({ id, title, summary, level, minutes, tracks, topics, checked })) };
}
