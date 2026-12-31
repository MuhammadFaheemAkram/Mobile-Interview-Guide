/**
 * Checks for `_quiz.yaml` and `_code.yaml`, the files behind the quick quiz, the code questions and
 * the checklists of the spoken drill. Part of `npm run check:content`.
 *
 * To check one file while writing it: node scripts/check-quiz.mjs content/ios/_quiz.yaml
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';

/** Longest text of each kind, in characters. A phone shows a question and its four options without scrolling far. */
export const LIMITS = { ask: 240, option: 130, why: 240, point: 130, line: 54, lines: 20, output: 5 };

const isText = (value) => typeof value === 'string' && value.trim().length > 0;
/** Backticks don't show, so they don't count. */
const lengthOf = (text) => text.replace(/`/g, '').length;
const same = (text) => text.replace(/[`\s]+/g, ' ').trim().toLowerCase();

export function checkText(text, limit, name, say) {
  if (!isText(text)) return say(`${name} has no text. Put a text that contains a colon in double quotes.`);
  if (lengthOf(text) > limit) say(`${name} has ${lengthOf(text)} characters, the limit is ${limit}: "${text.slice(0, 50)}"`);
  if (/[\u2013\u2014]/.test(text)) say(`${name} has a long dash: "${text.slice(0, 50)}"`);
  if ((text.match(/`/g) ?? []).length % 2) say(`${name} has a backtick that is never closed: "${text.slice(0, 50)}"`);
}

/** One right answer, three wrong ones, each with a reason. Returns how the right one compares in length, or nothing if it can't tell. */
export function checkOptions(entry, say, output) {
  const options = [entry.right, ...(Array.isArray(entry.wrong) ? entry.wrong : [])];
  if (options.length !== 4) say(`has ${options.length} options, use one under "right" and three under "wrong"`);
  if (options.some((option) => !option || typeof option !== 'object')) return void say('each option needs a "text" and a "why"');
  options.forEach((option, index) => {
    const name = index ? `wrong option ${index}` : 'the right option';
    if (output) {
      if (!isText(option.text)) say(`${name} has no text. Put output in quotes, or after "|".`);
      else if (option.text.trimEnd().split('\n').length > LIMITS.output) say(`${name} is longer than ${LIMITS.output} lines`);
    } else checkText(option.text, LIMITS.option, name, say);
    checkText(option.why, LIMITS.why, `the reason of ${name}`, say);
    if (/\b(option|answer) [A-D1-4]\b|\b(all|none|both) of (the above|these)\b/i.test(`${option.text} ${option.why}`)) say(`${name} names another option by its place, but the page shuffles them`);
  });
  if (options.some((option) => !isText(option.text))) return;
  const texts = options.map(({ text }) => (output ? text.trimEnd() : same(text)));
  if (new Set(texts).size !== texts.length) say('has the same option twice');
  if (output) return;
  const [right, ...wrong] = options.map(({ text }) => lengthOf(text));
  if (right > Math.max(...wrong) * 1.2 + 4) say('the right option is clearly the longest, which gives it away');
  if (right < Math.min(...wrong) * 0.8 - 4) say('the right option is clearly the shortest, which gives it away');
  return right > Math.max(...wrong) ? 'longest' : right < Math.min(...wrong) ? 'shortest' : 'between';
}

/** `known(topic)` gives the questions of a topic, or null. `critical` is the list of `"topic text"` keys that need an entry. */
export function checkQuiz(entries, { known, critical, report }) {
  if (!Array.isArray(entries)) return void report('must be a list');
  const seen = new Set();
  const lengths = { longest: 0, shortest: 0, between: 0 };
  let quizzes = 0;
  for (const entry of entries) {
    const [topic, text] = Object.entries(entry ?? {})[0] ?? [];
    const key = `${topic} ${text}`;
    const say = (message) => report(`"${String(text).slice(0, 60)}": ${message}`);
    if (known && !known(topic)?.has(text)) say(`"${topic}" has no such question. Copy its current wording from the topic file.`);
    else if (critical && !critical.includes(key)) say('is not a critical question in _must-know.yaml');
    if (seen.has(key)) say('is listed twice');
    seen.add(key);
    const extra = Object.keys(entry).slice(1).filter((name) => !['points', 'ask', 'right', 'wrong'].includes(name));
    if (extra.length) say(`has an unknown field "${extra[0]}"`);
    if (!Array.isArray(entry.points) || entry.points.length < 3 || entry.points.length > 5) say('needs three to five points');
    else {
      entry.points.forEach((point, index) => checkText(point, LIMITS.point, `point ${index + 1}`, say));
      if (new Set(entry.points.map((point) => same(String(point)))).size !== entry.points.length) say('has the same point twice');
    }
    if (entry.ask === undefined && entry.right === undefined && entry.wrong === undefined) continue;
    quizzes += 1;
    checkText(entry.ask, LIMITS.ask, 'the quiz question', say);
    const length = checkOptions(entry, say, false);
    if (length) lengths[length] += 1;
  }
  for (const key of critical ?? []) if (!seen.has(key)) report(`no entry for the critical question "${key}"`);
  // With four options, chance alone puts the right one at each end a quarter of the time.
  if (quizzes >= 20) for (const end of ['longest', 'shortest']) if (lengths[end] / quizzes > 0.4) report(`the right option is the ${end} in ${lengths[end]} of ${quizzes} questions, so readers can guess by length`);
  return { quizzes, lengths };
}

export function checkCode(entries, { known, report }) {
  if (!Array.isArray(entries)) return void report('must be a list');
  const ids = new Set();
  const kinds = { print: 0, bug: 0 };
  for (const entry of entries) {
    const say = (message) => report(`"${entry?.id}": ${message}`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry?.id ?? '')) say('needs an "id" in small letters, like "capture-list-copies"');
    if (ids.has(entry.id)) say('is there twice');
    ids.add(entry.id);
    if (known && !known(entry.topic)) say(`no topic "${entry.topic}"`);
    if (!isText(entry.language)) say('needs a "language"');
    checkText(entry.ask, LIMITS.ask, 'the question', say);
    if (!isText(entry.code)) {
      say('has no code');
      continue;
    }
    const lines = entry.code.trimEnd().split('\n');
    if (lines.length > LIMITS.lines) say(`has ${lines.length} lines of code, the limit is ${LIMITS.lines}`);
    lines.forEach((line, index) => {
      if (line.length > LIMITS.line) say(`line ${index + 1} has ${line.length} characters, the limit is ${LIMITS.line}`);
      if (line.includes('\t')) say(`line ${index + 1} has a tab`);
    });
    if (entry.bug === undefined) {
      kinds.print += 1;
      checkOptions(entry, say, true);
      continue;
    }
    kinds.bug += 1;
    const usable = (line) => Number.isInteger(line) && /\w/.test(lines[line - 1] ?? '');
    const bugs = [entry.bug].flat();
    if (!bugs.length || !bugs.every(usable)) say(`"bug" must name a line with code on it, from 1 to ${lines.length}`);
    checkText(entry.why, LIMITS.why * 1.5, '"why"', say);
    if (!isText(entry.fix)) say('needs a "fix": the code that takes the place of the wrong line');
    if (!Array.isArray(entry.fine) || entry.fine.length < 2) say('needs two or more lines under "fine", which look wrong and are not');
    for (const item of entry.fine ?? []) {
      if (!usable(item?.line) || bugs.includes(item.line)) say(`"fine" can't name line ${item?.line}`);
      checkText(item?.why, LIMITS.why, `the reason of line ${item?.line}`, say);
    }
  }
  return kinds;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let bad = 0;
  for (const file of process.argv.slice(2)) {
    const report = (message) => {
      bad += 1;
      console.error(`${file}: ${message}`);
    };
    const entries = parseYaml(fs.readFileSync(file, 'utf8'));
    const result = (Array.isArray(entries) && entries[0]?.code ? checkCode : checkQuiz)(entries, { report });
    console.log(file, entries?.length, 'entries', JSON.stringify(result));
  }
  process.exit(bad ? 1 : 0);
}
