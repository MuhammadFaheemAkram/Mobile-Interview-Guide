/** Runs and checks an SQL exercise. The browser and `npm run check:exercises` use the same code, so an exercise can't pass in one and fail in the other. */
import type { PGlite, Results } from '@electric-sql/pglite';
import type { Rows, SqlExercise, Table } from '../content/exercises.ts';
import type { CheckResult, RunError, RunResult } from './result.ts';

const SHOWN = 100;

/** Values stay the text that Postgres sends, so a date can't move with the reader's time zone. */
const asText = new Proxy({}, { get: () => (value: string) => value, has: () => true }) as Record<number, (value: string) => string>;

interface Answer extends Rows {
  types: number[];
}

const NUMBERS = new Set([20, 21, 23, 26, 700, 701, 1700]);
const TIMES = new Set([1082, 1114, 1184]);
const JSONS = new Set([114, 3802]);

const literal = (value: string | null) => (value === null ? 'null' : `'${value.replace(/'/g, "''")}'`);

export function createTable({ name, definition, rows }: Table): string {
  const values = rows.map((row) => `(${row.map(literal).join(', ')})`).join(',\n');
  return `create table ${name} (${definition});\n${rows.length ? `insert into ${name} values\n${values};\n` : ''}`;
}

/** An empty database with the tables of the exercise. */
async function prepare(db: PGlite, exercise: SqlExercise, extra = '') {
  await db.exec(`rollback; reset all; set client_min_messages = error; drop schema if exists public cascade; create schema public; set timezone = 'UTC'; set client_min_messages = notice;`);
  await db.exec(exercise.tables.map(createTable).join('\n') + (exercise.setup ?? ''));
  if (extra) await db.exec(extra);
}

const answerOf = (result: Results<unknown>): Answer => ({ columns: result.fields.map((field) => field.name), types: result.fields.map((field) => field.dataTypeID), rows: result.rows as (string | null)[][] });

async function ask(db: PGlite, code: string, look?: string): Promise<{ answer?: Answer; changed: number }> {
  const options = { rowMode: 'array', parsers: asText } as const;
  const results = await db.exec(code, options);
  const changed = results.reduce((sum, result) => sum + (result.affectedRows ?? 0), 0);
  // A transaction left open would hide the change from nobody here, but it has to end before the next exercise.
  if (look) return { answer: answerOf((await db.exec(look, options)).at(-1)!), changed };
  const last = results.filter((result) => result.fields.length > 0).at(-1);
  return { answer: last && answerOf(last), changed };
}

/** Two values count as the same when they mean the same: 2 and 2.00, or a day and its midnight. */
function key(value: string | null, type: number): string {
  if (value === null) return 'null';
  if (NUMBERS.has(type)) return `n${Number(Number(value).toPrecision(12))}`;
  if (TIMES.has(type)) return `t${value.replace(/[+-]00(:00)?$/, '').replace(/ 00:00:00$/, '')}`;
  if (type === 16) return value === 't' || value === 'true' ? 'btrue' : 'bfalse';
  if (JSONS.has(type)) return `j${sorted(JSON.parse(value))}`;
  return `s${value}`;
}

const sorted = (value: unknown): string =>
  JSON.stringify(value, (_, entry: unknown) => (entry && typeof entry === 'object' && !Array.isArray(entry) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1))) : entry));

const rowKeys = ({ rows, types }: Answer, order = types.map((_, index) => index)) => rows.map((row) => order.map((index) => key(row[index], types[index])).join('\u0001'));
const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\u0002') === [...b].sort().join('\u0002');
const count = (number: number, one: string) => `${number} ${one}${number === 1 ? '' : 's'}`;

/** Null when the answer is right, and otherwise the first thing that doesn't fit. */
function difference(got: Answer, want: Answer, ordered: boolean): string | null {
  if (got.columns.length !== want.columns.length) return `Your result has ${count(got.columns.length, 'column')}. The answer has ${want.columns.length}: ${want.columns.join(', ')}.`;
  const [mine, right] = [rowKeys(got), rowKeys(want)];
  if (mine.join('\u0002') === right.join('\u0002')) return null;
  if (sameSet(mine, right)) return ordered ? 'The rows are right, but they come in another order.' : null;
  const byName = want.columns.map((name) => got.columns.indexOf(name));
  if (!byName.includes(-1) && new Set(byName).size === byName.length && sameSet(rowKeys(got, byName), right)) return `The columns are right, but in another order. The answer has ${want.columns.join(', ')}.`;
  if (mine.length !== right.length) return `Your result has ${count(mine.length, 'row')}. The answer has ${right.length}.`;
  const left = [...right];
  const hits = mine.filter((row) => left.includes(row) && left.splice(left.indexOf(row), 1)).length;
  return hits ? `The number of rows is right, and ${hits} of ${right.length} fit. Compare the others.` : 'The number of rows is right, but the values differ.';
}

const shown = ({ columns, rows }: Rows): Rows => ({ columns, rows: rows.slice(0, SHOWN) });

function errorOf(error: unknown, code: string): RunError {
  const { message, position, hint, detail } = error as { message?: string; position?: string; hint?: string; detail?: string };
  const at = Number(position);
  const text = message ?? String(error);
  return { message: detail ? `${text}. ${detail}` : text, line: at > 0 ? code.slice(0, at - 1).split('\n').length : undefined, hint };
}

export async function runSql(db: PGlite, exercise: SqlExercise, code: string): Promise<RunResult> {
  let mine: Awaited<ReturnType<typeof ask>>;
  await prepare(db, exercise);
  try {
    mine = await ask(db, code);
  } catch (error) {
    return { solved: false, error: errorOf(error, code), checks: [] };
  }
  const { look, ordered } = exercise;
  const outcome = look ? answerOf((await db.exec(look, { rowMode: 'array', parsers: asText })).at(-1)!) : mine.answer;
  if (!outcome) return { solved: false, note: 'It ran, but it returned no rows to look at. End with a select.', changed: mine.changed, checks: [] };
  await prepare(db, exercise);
  const want = (await ask(db, exercise.solution, look)).answer!;
  const base = { table: shown(outcome), more: Math.max(0, outcome.rows.length - SHOWN) || undefined, changed: look ? mine.changed : undefined };
  const note = difference(outcome, want, ordered);
  if (note) return { ...base, solved: false, note, checks: [] };

  const checks: CheckResult[] = [];
  for (const { name, sql } of exercise.checks) {
    await prepare(db, exercise, sql);
    const right = (await ask(db, exercise.solution, look)).answer!;
    await prepare(db, exercise, sql);
    try {
      const { answer } = await ask(db, code, look);
      const problem = answer ? difference(answer, right, ordered) : 'It returned no rows to look at.';
      checks.push({ name, ok: !problem, got: problem ?? undefined, gotRows: answer && shown(answer), wantRows: shown(right) });
    } catch (error) {
      checks.push({ name, ok: false, error: errorOf(error, code), wantRows: shown(right) });
    }
  }
  return { ...base, solved: checks.every((check) => check.ok), checks };
}
