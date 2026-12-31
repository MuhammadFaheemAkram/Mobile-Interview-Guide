/** Exercises: the reader writes SQL or Python, and the page runs and checks it. Shared by the build (plugins/), the checks (scripts/) and the site (src/). */

export type Language = 'sql' | 'python';
export type ExerciseLevel = 'easy' | 'medium' | 'hard';

export const LEVELS: Record<ExerciseLevel, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

/** Rows as text, the way they stand in `_exercises.yaml`. */
export interface Rows {
  columns: string[];
  rows: (string | null)[][];
}

export interface Table extends Rows {
  name: string;
  /** The columns with their types, as `create table` wants them. */
  definition: string;
}

interface ExerciseBase {
  /** Unique in its track, and the last part of its address. */
  id: string;
  /** Topic id. */
  topic: string;
  title: string;
  /** Heading it stands under in the list. */
  part: string;
  level: ExerciseLevel;
  minutes: number;
  /** Markdown. */
  ask: string;
  start: string;
  solution: string;
  /** Markdown: what to take from it, shown with the solution. */
  why: string;
  hints: string[];
}

export interface SqlExercise extends ExerciseBase {
  language: 'sql';
  tables: Table[];
  /** Statements after the tables are filled, such as an index or many generated rows. */
  setup?: string;
  /** What the solution returns for the rows on the page. */
  result: Rows;
  /** The order of the rows counts. */
  ordered: boolean;
  /** For exercises that change data: the query that looks at the outcome. */
  look?: string;
  /** Other rows that the same query has to get right. `sql` changes the tables first. */
  checks: { name: string; sql: string }[];
}

export interface PythonTest {
  name: string;
  /** Statements before the call. */
  before?: string;
  /** An expression. */
  call: string;
  /** An expression for the right value. */
  gives?: string;
  /** Name of the exception that has to come. */
  raises?: string;
}

export interface PythonExercise extends ExerciseBase {
  language: 'python';
  tests: PythonTest[];
  /** How many of the tests stand in the task as examples. */
  examples: number;
}

export type Exercise = SqlExercise | PythonExercise;

/** What the lists need to know. The rest loads with the exercise. */
export interface ExerciseSummary {
  id: string;
  /** Topic id. */
  topic: string;
  title: string;
  part: string;
  level: ExerciseLevel;
  minutes: number;
  /** Heading on the topic's page that holds the same problem. */
  problem?: string;
  /** The day it was last solved and checked. */
  checked: string;
}

/** Splits at commas that aren't inside brackets, as in `price numeric(8,2), name text`. */
const splitColumns = (definition: string) => definition.split(/,(?![^(]*\))/).map((part) => part.trim()).filter(Boolean);

/** `Ivy | 980`, one row a line. `null` is a null and `""` an empty text. */
const readRow = (line: string) => line.split('|').map((cell): string | null => (cell.trim() === 'null' ? null : cell.trim() === '""' ? '' : cell.trim()));

const lines = (text: string) => text.split('\n').filter((line) => line.trim());

export function readTable(name: string, definition: string, rows: string): Table {
  return { name, definition, columns: splitColumns(definition).map((column) => column.split(/\s+/)[0]), rows: lines(rows).map(readRow) };
}

/** The first line holds the names of the columns. */
export function readRows(text: string): Rows {
  const [head = '', ...rest] = lines(text);
  return { columns: head.split('|').map((name) => name.trim()), rows: rest.map(readRow) };
}

export function writeRows({ columns, rows }: Rows): string {
  const cells = [columns, ...rows.map((row) => row.map((cell) => (cell === null ? 'null' : cell === '' ? '""' : cell)))];
  const widths = columns.map((_, index) => Math.max(...cells.map((row) => row[index].length)));
  return cells.map((row) => row.map((cell, index) => cell.padEnd(widths[index])).join(' | ').trimEnd()).join('\n');
}
