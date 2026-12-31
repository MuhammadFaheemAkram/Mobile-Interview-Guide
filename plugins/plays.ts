/** Reads `content/_plays`. `npm run check:content` names what is wrong in it. */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Play, PlayOption, PlayThing, PlayTone } from '../src/content/plays.ts';

export interface PlayFile {
  title: string;
  language?: string;
  code?: string;
  lanes: Record<string, { name: string; empty: string }>;
  tokens: Record<string, string>;
  states?: Record<string, { word: string; tone?: PlayTone }>;
  facts?: Record<string, string>;
  /** A lane or a fact that a frame doesn't name stays as it was. */
  frames: { say: string; lines?: number[]; board?: Record<string, string[]>; facts?: Record<string, string | number>; guess?: { ask: string; options: PlayOption[] } }[];
}

export const readPlayFile = (file: string) => parseYaml(fs.readFileSync(file, 'utf8')) as PlayFile;

export function toPlay(id: string, file: PlayFile): Play {
  const lanes = Object.keys(file.lanes);
  const facts = Object.keys(file.facts ?? {});
  const thing = (entry: string): PlayThing => {
    const [key, state] = entry.split(':');
    const { word, tone = 'plain' } = (state && file.states?.[state]) || {};
    return { key, text: file.tokens[key.split('@')[0]], word, tone };
  };
  let board: Record<string, string[]> = {};
  let numbers: Record<string, string | number> = {};
  return {
    id,
    title: file.title,
    language: file.language,
    code: file.code?.trimEnd(),
    lanes: Object.values(file.lanes),
    facts: Object.values(file.facts ?? {}),
    steps: file.frames.map((frame) => {
      board = { ...board, ...frame.board };
      numbers = { ...numbers, ...frame.facts };
      return { say: frame.say, lines: frame.lines ?? [], board: lanes.map((lane) => (board[lane] ?? []).map(thing)), facts: facts.map((fact) => numbers[fact]), guess: frame.guess };
    }),
  };
}

export function readPlays(contentDir: string): Map<string, Play> {
  const dir = path.join(contentDir, '_plays');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.yaml')) : [];
  return new Map(names.sort().map((name) => [name.slice(0, -5), toPlay(name.slice(0, -5), readPlayFile(path.join(dir, name)))]));
}
