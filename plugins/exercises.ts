/** Reads `_exercises.yaml` of a track. `npm run check:exercises` runs every exercise and names what is wrong in it. */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readRows, readTable, type Exercise, type ExerciseLevel, type ExerciseSummary, type PythonTest } from '../src/content/exercises.ts';

export interface ExerciseEntry {
  id: string;
  /** Topic without the track. */
  topic: string;
  problem?: string;
  title: string;
  part: string;
  level: ExerciseLevel;
  minutes: number;
  /** The day it was last solved and checked. */
  checked: string;
  ask: string;
  start?: string;
  solution: string;
  why: string;
  hints?: string[];
  // SQL
  tables?: Record<string, { columns: string; rows?: string }>;
  setup?: string;
  result?: string;
  ordered?: boolean;
  look?: string;
  checks?: { name: string; sql: string }[];
  // Python
  tests?: PythonTest[];
  examples?: number;
}

export function readEntries(file: string): ExerciseEntry[] {
  return fs.existsSync(file) ? ((parseYaml(fs.readFileSync(file, 'utf8')) as ExerciseEntry[] | null) ?? []) : [];
}

export function toExercise(track: string, entry: ExerciseEntry): Exercise {
  const base = {
    id: entry.id,
    topic: `${track}/${entry.topic}`,
    title: entry.title,
    part: entry.part,
    level: entry.level,
    minutes: entry.minutes,
    ask: entry.ask.trim(),
    start: (entry.start ?? '').trimEnd(),
    solution: entry.solution.trimEnd(),
    why: entry.why.trim(),
    hints: entry.hints ?? [],
  };
  if (entry.tests) return { ...base, language: 'python', tests: entry.tests, examples: entry.examples ?? 2 };
  return {
    ...base,
    language: 'sql',
    tables: Object.entries(entry.tables ?? {}).map(([name, { columns, rows }]) => readTable(name, columns, rows ?? '')),
    setup: entry.setup,
    result: readRows(entry.result ?? ''),
    ordered: entry.ordered ?? false,
    look: entry.look,
    checks: entry.checks ?? [],
  };
}

/** The exercises of a track, and the short list of them for every page. */
export function readExercises(platformDir: string, track: string): { list: ExerciseSummary[]; exercises: Exercise[] } {
  const entries = readEntries(path.join(platformDir, '_exercises.yaml'));
  return {
    exercises: entries.map((entry) => toExercise(track, entry)),
    list: entries.map(({ id, topic, title, part, level, minutes, problem, checked }) => ({ id, topic: `${track}/${topic}`, title, part, level, minutes, problem, checked })),
  };
}
