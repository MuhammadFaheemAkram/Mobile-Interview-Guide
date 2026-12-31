/**
 * Checks for `_steps.yaml`, the short steps of a topic with a question after each. Part of `npm run check:content`.
 *
 * To check one file while writing it: node scripts/check-steps.mjs ios content/ios/_steps.yaml
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { checkOptions, checkText, LIMITS } from './check-quiz.mjs';

const NAME = 48;
/** Parts that a reader opens on the full page. The end of the steps brings the critical questions and the recap by itself. */
const ELSEWHERE = /^(Interview questions|Problem solving|Recap|Read next)$/i;
/** A step may take one of these when it fits, but doesn't have to. */
const OPTIONAL = /^(Code examples|In practice)$/i;

/** The `##` and `###` headings of a page, without the question cards. */
export function readHeadings(body) {
  const list = [];
  let fenced = false;
  let part = '';
  for (const line of body.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const match = !fenced && line.match(/^(##|###) (?!Q\d)(.*)$/);
    if (!match) continue;
    const name = match[2].trim().replace(/[`*]/g, '');
    if (match[1] === '##') part = name;
    list.push({ name, part, main: match[1] === '##' });
  }
  return list;
}

/** `page(topic)` gives a page's Markdown or null, `quiz` holds `"topic text"` keys of the quiz and `code` maps a code question's id to its topic. */
export function checkSteps(entries, { page, quiz, code, report }) {
  if (!Array.isArray(entries)) return void report('must be a list');
  const topics = new Set();
  const ids = new Set();
  const lengths = { longest: 0, shortest: 0, between: 0 };
  let steps = 0;
  let own = 0;
  for (const entry of entries) {
    const { topic } = entry ?? {};
    const body = page(topic);
    if (!body) {
      report(`no topic "${topic}"`);
      continue;
    }
    if (topics.has(topic)) report(`"${topic}" is there twice`);
    topics.add(topic);
    const headings = readHeadings(body);
    const used = new Map();
    const asked = new Set();
    let last = -1;
    if (!Array.isArray(entry.steps) || entry.steps.length < 4 || entry.steps.length > 10) report(`"${topic}" needs four to ten steps`);
    for (const step of entry.steps ?? []) {
      steps += 1;
      const say = (message) => report(`${topic}, "${step?.name}": ${message}`);
      checkText(step?.name, NAME, 'the name', say);
      const extra = Object.keys(step ?? {}).filter((key) => !['name', 'read', 'quiz', 'code', 'id', 'ask', 'right', 'wrong'].includes(key));
      if (extra.length) say(`has an unknown field "${extra[0]}"`);
      if (!Array.isArray(step?.read) || !step.read.length) say('needs "read", a list of headings from the page');
      for (const name of step?.read ?? []) {
        const at = headings.findIndex((heading) => heading.name === name);
        if (at < 0) say(`the page has no heading "${name}". Copy it without backticks or stars.`);
        else if (used.has(name)) say(`"${name}" is in an earlier step already`);
        else if (ELSEWHERE.test(headings[at].part)) say(`"${name}" belongs to the full page`);
        else {
          used.set(name, true);
          if (!OPTIONAL.test(headings[at].part)) {
            if (at < last) say(`"${name}" comes earlier on the page than the part before it`);
            last = at;
          }
        }
      }
      const kinds = [step?.quiz, step?.code, step?.ask].filter((value) => value !== undefined);
      if (kinds.length !== 1) say('needs one question: "quiz", "code", or "id" with "ask", "right" and "wrong"');
      const key = step?.quiz ?? step?.code ?? step?.id;
      if (asked.has(key)) say('asks the same question as an earlier step');
      asked.add(key);
      if (step?.quiz !== undefined && !quiz.has(`${topic} ${step.quiz}`)) say(`"${step.quiz}" has no quiz in _quiz.yaml for this topic`);
      if (step?.code !== undefined && code.get(step.code) !== topic) say(`"${step.code}" is no code question of this topic`);
      if (step?.ask === undefined) continue;
      own += 1;
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(step.id ?? '')) say('needs an "id" in small letters, like "what-arc-counts"');
      if (ids.has(step.id)) say(`the id "${step.id}" is taken`);
      ids.add(step.id);
      checkText(step.ask, LIMITS.ask, 'the question', say);
      const length = checkOptions(step, say, false);
      if (length) lengths[length] += 1;
    }
    // A heading is covered by itself, by its part, or by the parts under it.
    for (const { name, part, main } of headings) {
      if (ELSEWHERE.test(part) || OPTIONAL.test(part) || used.has(name) || used.has(part)) continue;
      if (main && headings.some((heading) => heading.part === name && !heading.main && used.has(heading.name))) continue;
      report(`${topic}: no step reads "${name}"`);
    }
  }
  if (own >= 16) for (const end of ['longest', 'shortest']) if (lengths[end] / own > 0.45) report(`the right option is the ${end} in ${lengths[end]} of ${own} questions, so readers can guess by length`);
  return { topics: topics.size, steps, own, lengths };
}

/** Reads what the check needs from a track's folder. */
export function stepSources(dir) {
  const list = (name) => (fs.existsSync(path.join(dir, name)) ? (parseYaml(fs.readFileSync(path.join(dir, name), 'utf8')) ?? []) : []);
  const plain = (name) => name.replace(/^\d+-/, '').replace(/\.md$/, '');
  const page = (topic) => {
    const [section, slug] = String(topic).split('/');
    const folder = fs.readdirSync(dir).find((name) => plain(name) === section);
    const file = folder && fs.readdirSync(path.join(dir, folder)).find((name) => plain(name) === slug);
    return file ? fs.readFileSync(path.join(dir, folder, file), 'utf8') : null;
  };
  return {
    page,
    quiz: new Set(list('_quiz.yaml').filter((entry) => entry.ask).map((entry) => Object.entries(entry)[0].join(' '))),
    code: new Map(list('_code.yaml').map((entry) => [entry.id, entry.topic])),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [track, file] = process.argv.slice(2);
  let bad = 0;
  const report = (message) => {
    bad += 1;
    console.error(`${file}: ${message}`);
  };
  console.log(file, JSON.stringify(checkSteps(parseYaml(fs.readFileSync(file, 'utf8')), { ...stepSources(path.join('content', track)), report })));
  process.exit(bad ? 1 : 0);
}
