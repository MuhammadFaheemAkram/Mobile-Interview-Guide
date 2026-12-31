/**
 * Runs every exercise in `_exercises.yaml`: the solution has to pass, the start must not, and the result on the page has to be the real one.
 *
 *   npm run check:exercises
 *   node scripts/check-exercises.mjs sql-and-data content/sql-and-data/_exercises.yaml     one file while writing it
 *   node scripts/check-exercises.mjs python <file> <answers.yaml>                          marks somebody's answers, a map from id to code
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkDay } from './check-day.mjs';
import { parse as parseYaml } from 'yaml';
import { LEVELS, writeRows } from '../src/content/exercises.ts';
import { readEntries, toExercise } from '../plugins/exercises.ts';
import { runSql } from '../src/run/sql.ts';
import { preparePython, runPython } from '../src/run/python.ts';

const LIMITS = { title: 48, part: 40, ask: 900, why: 700, hint: 220, name: 70, line: 76 };
const [track, file, answersFile] = process.argv.slice(2);
const jobs = track ? [[track, file]] : fs.readdirSync('content').map((name) => [name, path.join('content', name, '_exercises.yaml')]).filter(([, name]) => fs.existsSync(name));
const answers = answersFile && parseYaml(fs.readFileSync(answersFile, 'utf8'));

let db;
let python;
const slow = (promise, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} takes over 20 seconds`)), 20000).unref())]);
async function run(exercise, code) {
  if (exercise.language === 'sql') {
    db ??= new (await import('@electric-sql/pglite')).PGlite();
    return slow(runSql(db, exercise, code), 'the query');
  }
  python ??= preparePython(await (await import('pyodide')).loadPyodide(), fs.readFileSync('src/run/harness.py', 'utf8'));
  return slow(runPython(python, exercise, code), 'the code');
}

const headings = (track, topic) => {
  const plain = (name) => name.replace(/^\d+-/, '').replace(/\.md$/, '');
  const [section, slug] = String(topic).split('/');
  const dir = path.join('content', track);
  const folder = fs.readdirSync(dir).find((name) => plain(name) === section);
  const page = folder && fs.readdirSync(path.join(dir, folder)).find((name) => plain(name) === slug);
  return page && [...fs.readFileSync(path.join(dir, folder, page), 'utf8').matchAll(/^### (.*)$/gm)].map((match) => match[1].trim());
};

const show = (result) =>
  [
    result.error && `error: ${result.error.message}${result.error.line ? ` (line ${result.error.line})` : ''}`,
    result.note,
    result.table && !result.solved && writeRows(result.table),
    ...result.checks.filter((check) => !check.ok).map((check) => `"${check.name}": ${check.error?.message ?? check.got}${check.want ? `, wanted ${check.want}` : ''}${check.wantRows ? `\nwanted\n${writeRows(check.wantRows)}\ngot\n${check.gotRows ? writeRows(check.gotRows) : 'nothing'}` : ''}`),
  ]
    .filter(Boolean)
    .join('\n')
    .replace(/^/gm, '    ');

let bad = 0;
let total = 0;
for (const [track, file] of jobs) {
  const entries = readEntries(file);
  const ids = new Set();
  for (const entry of entries) {
    const problems = [];
    const say = (message) => problems.push(message);
    total += 1;
    if (answers) {
      if (!answers[entry.id]) continue;
      const result = await run(toExercise(track, entry), answers[entry.id]).catch((error) => ({ solved: false, error, checks: [] }));
      console.log(`${result.solved ? 'right' : 'WRONG'} ${entry.id}`);
      if (!result.solved) console.log(show(result));
      continue;
    }
    for (const field of ['id', 'topic', 'title', 'part', 'level', 'minutes', 'ask', 'solution', 'why']) if (!entry[field]) say(`needs "${field}"`);
    checkDay(entry.checked, say);
    const extra = Object.keys(entry).filter((key) => !['id', 'topic', 'problem', 'title', 'part', 'level', 'minutes', 'checked', 'ask', 'start', 'solution', 'why', 'hints', 'tables', 'setup', 'result', 'ordered', 'look', 'checks', 'tests', 'examples'].includes(key));
    if (extra.length) say(`has an unknown field "${extra[0]}"`);
    if (problems.length) {
      bad += problems.length;
      console.error(`${file}, ${entry.id ?? entry.title}: ${problems.join('; ')}`);
      continue;
    }
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.id)) say('the id needs small letters and hyphens');
    if (ids.has(entry.id)) say('the id is there twice');
    ids.add(entry.id);
    if (!(entry.level in LEVELS)) say(`no level "${entry.level}"`);
    const found = headings(track, entry.topic);
    if (!found) say(`no topic "${entry.topic}"`);
    else if (entry.problem && !found.includes(entry.problem)) say(`the page has no heading "${entry.problem}"`);
    for (const field of ['title', 'part', 'ask', 'why']) if (entry[field].length > LIMITS[field]) say(`${field} has ${entry[field].length} characters, at most ${LIMITS[field]}`);
    for (const hint of entry.hints ?? []) if (hint.length > LIMITS.hint) say(`a hint has ${hint.length} characters, at most ${LIMITS.hint}`);
    if (!entry.hints?.length) say('needs a hint');
    for (const text of [entry.title, entry.part, entry.ask, entry.why, ...(entry.hints ?? []), ...(entry.checks ?? entry.tests ?? []).map((check) => check.name)]) if (/[\u2013\u2014]/.test(text)) say('has a long dash');
    for (const line of [entry.solution, entry.start ?? ''].join('\n').split('\n')) if (line.length > LIMITS.line) say(`a line of code has ${line.length} characters, at most ${LIMITS.line}: ${line.trim().slice(0, 30)}`);
    for (const check of entry.checks ?? entry.tests ?? []) if (!check.name || check.name.length > LIMITS.name) say(`a check needs a name of at most ${LIMITS.name} characters: "${check.name}"`);
    const count = (entry.checks ?? entry.tests ?? []).length;
    if (count < (entry.tests ? 4 : 2)) say(`needs at least ${entry.tests ? 'four tests' : 'two checks with other rows'}`);
    try {
      const exercise = toExercise(track, entry);
      const result = await run(exercise, exercise.solution);
      if (!result.solved) say(`the solution doesn't pass\n${show(result)}`);
      if (exercise.language === 'sql' && result.table && writeRows(result.table) !== writeRows(exercise.result)) say(`"result" isn't what the solution returns. It returns\n${writeRows(result.table).replace(/^/gm, '    ')}`);
      const start = await run(exercise, exercise.start || (exercise.language === 'sql' ? 'select 1' : 'pass'));
      if (start.solved) say('the start passes already');
      if (exercise.language === 'python' && start.error) say(`the start doesn't run: ${start.error.message}`);
    } catch (error) {
      say(`can't run: ${error.message}`);
      db = undefined;
      python = undefined;
    }
    bad += problems.length;
    for (const problem of problems) console.error(`${file}, ${entry.id}: ${problem}`);
  }
}
if (!answers) console.log(bad ? `${bad} problems in ${total} exercises` : `OK: ${total} exercises, every solution runs and passes.`);
process.exit(bad ? 1 : 0);
