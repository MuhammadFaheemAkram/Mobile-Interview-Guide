/**
 * Quick structural check for content files. Run with `npm run check:content`.
 *
 * Checks every topic and `_section.md` for frontmatter the site can read, with a title and a summary.
 * Checks every topic for: closed code fences with a language, question numbering without gaps,
 * and no level-1 headings.
 * Checks every `_must-know.yaml` and `_follow-ups.yaml`: each topic and question they name must exist, word for word.
 * Checks every `_quiz.yaml` and `_code.yaml`, see scripts/check-quiz.mjs, and every `_steps.yaml`, see scripts/check-steps.mjs.
 * Checks every page in `_compare`: its parts, its table and the questions it is built from.
 * Checks every play in `_plays`, see scripts/check-plays.mjs.
 * Checks every case in `_cases`, see scripts/check-cases.mjs.
 * Checks the kinds and questions of `_stories.yaml`, see scripts/check-stories.mjs.
 * Checks that every topic, comparison and case says when it was last checked.
 * Checks every career path in `_paths`: its texts, and that each topic, section, stage and path it names exists.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { checkCases } from './check-cases.mjs';
import { checkCode, checkQuiz } from './check-quiz.mjs';
import { checkPlays } from './check-plays.mjs';
import { checkStories } from './check-stories.mjs';
import { checkDay } from './check-day.mjs';
import { checkSteps, stepSources } from './check-steps.mjs';

const root = path.resolve('content');
const problems = [];
let topics = 0;
let questions = 0;
/** Which pages hold which play. */
const playPages = new Map();

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('_')) walk(full);
    }
    else if (entry.name === '_section.md') checkFrontmatter(full);
    else if (entry.name.endsWith('.md') && !entry.name.startsWith('_')) check(full);
  }
}

/** The site shows the file name when it can't read the frontmatter, so catch that here. */
function checkFrontmatter(file) {
  const report = (message) => problems.push(`${path.relative(root, file)}: ${message}`);
  const front = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!front) {
    report('missing frontmatter');
    return;
  }
  let data;
  try {
    data = parseYaml(front[1]) ?? {};
  } catch (error) {
    const line = (error.linePos?.[0].line ?? 0) + 1;
    report(`line ${line}: frontmatter can't be read. Put a title or summary that contains a colon in double quotes.`);
    return;
  }
  for (const field of ['title', 'summary']) {
    if (typeof data[field] !== 'string' || !data[field].trim()) report(`frontmatter has no ${field} text`);
  }
  if (!file.endsWith('_section.md')) checkDay(data.checked, report);
}

function check(file) {
  topics += 1;
  const rel = path.relative(root, file);
  const text = fs.readFileSync(file, 'utf8');
  const report = (message) => problems.push(`${rel}: ${message}`);

  checkFrontmatter(file);
  checkRound(file);

  let inFence = false;
  let fenceLine = 0;
  const numbers = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const fence = line.match(/^\s*(`{3,})(.*)$/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceLine = index + 1;
        if (!fence[2].trim()) report(`line ${index + 1}: code fence without a language`);
        if (fence[2].trim() === 'play') {
          const name = (lines[index + 1] ?? '').trim();
          playPages.set(name, [...(playPages.get(name) ?? []), file]);
        }
      } else if (!fence[2].trim()) {
        inFence = false;
      }
      return;
    }
    if (inFence) return;
    if (/^#\s/.test(line)) report(`line ${index + 1}: use ## or deeper, the title comes from frontmatter`);
    const question = line.match(/^###\s+Q(\d+)[.:)]/);
    if (question) numbers.push(Number(question[1]));
  });
  if (inFence) report(`code fence opened on line ${fenceLine} is never closed`);

  questions += numbers.length;
  numbers.forEach((value, index) => {
    if (index > 0 && value !== numbers[index - 1] + 1) report(`question Q${value} follows Q${numbers[index - 1]}`);
  });
}

/** A reworded question or renamed topic would silently lose its mark, so name it here. */
function checkMustKnow(track) {
  const file = path.join(root, track, '_must-know.yaml');
  if (!fs.existsSync(file)) return;
  const report = (message) => problems.push(`${track}/_must-know.yaml: ${message}`);
  const plain = (name) => name.replace(/^\d+-/, '').replace(/\.md$/, '');
  const files = new Map();
  for (const folder of fs.readdirSync(path.join(root, track), { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    if (['drill', 'must-know', 'shared', 'mock', 'round'].includes(plain(folder.name))) problems.push(`${track}/${folder.name}: this address belongs to a page of the site, rename the folder`);
    for (const name of fs.readdirSync(path.join(root, track, folder.name))) {
      files.set(`${plain(folder.name)}/${plain(name)}`, path.join(root, track, folder.name, name));
    }
  }
  const marks = parseYaml(fs.readFileSync(file, 'utf8')) ?? {};
  for (const id of [...(marks.topics ?? []), ...(marks.cases ?? []), ...(marks.mobile ?? [])]) if (!files.has(id)) report(`no topic "${id}"`);
  const seen = new Set();
  for (const entry of marks.questions ?? []) {
    const [id, text] = Object.entries(entry)[0];
    if (!files.has(id)) report(`no topic "${id}"`);
    else if (!new RegExp(`^### Q\\d+[.:)]\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(fs.readFileSync(files.get(id), 'utf8'))) {
      report(`"${id}" has no question "${text}". Copy its current wording from the topic file.`);
    }
    if (seen.has(`${id} ${text}`)) report(`"${text}" is listed twice`);
    seen.add(`${id} ${text}`);
  }
}

/** Questions of a track by topic, and the words of each. */
const wordings = new Map();
function questionsOf(track, id) {
  const key = `${track}/${id}`;
  if (!wordings.has(key)) {
    const [section, topic] = id.split('/');
    const inside = (dir, name) => (fs.existsSync(dir) ? fs.readdirSync(dir).find((entry) => entry.replace(/^\d+-/, '').replace(/\.md$/, '') === name) : undefined);
    const folder = inside(path.join(root, track), section);
    const file = folder && inside(path.join(root, track, folder), topic);
    const text = file ? fs.readFileSync(path.join(root, track, folder, file), 'utf8') : null;
    wordings.set(key, text === null ? null : new Set([...text.matchAll(/^### Q\d+[.:)]\s*(.*?)\s*$/gm)].map((match) => match[1])));
  }
  return wordings.get(key);
}

/** Reports a `section/topic: "Question"` entry that names nothing. Returns a key for finding repeats. */
function checkQuestion(track, entry, report) {
  const [id, text] = Object.entries(entry ?? {})[0] ?? [];
  const known = id && questionsOf(track, id);
  if (!known) report(`no topic "${id}" in ${track}`);
  else if (!known.has(text)) report(`"${id}" has no question "${text}". Copy its current wording from the topic file.`);
  return `${id} ${text}`;
}

function checkFollowUps(track) {
  const file = path.join(root, track, '_follow-ups.yaml');
  if (!fs.existsSync(file)) return;
  const report = (message) => problems.push(`${track}/_follow-ups.yaml: ${message}`);
  const marks = parseYaml(fs.readFileSync(path.join(root, track, '_must-know.yaml'), 'utf8')) ?? {};
  const critical = new Set((marks.questions ?? []).map((entry) => Object.entries(entry)[0].join(' ')));
  const asked = new Set();
  for (const entry of parseYaml(fs.readFileSync(file, 'utf8')) ?? []) {
    const key = checkQuestion(track, entry, report);
    if (!critical.has(key)) report(`"${key}" is not a critical question in _must-know.yaml, so its follow-ups never show`);
    if (asked.has(key)) report(`"${key}" is listed twice`);
    asked.add(key);
    const next = (entry.then ?? []).map((item) => checkQuestion(track, item, report));
    if (next.length < 1 || next.length > 3) report(`"${key}" has ${next.length} follow-ups, use two or three`);
    if (new Set([key, ...next]).size !== next.length + 1) report(`"${key}" repeats a question in its follow-ups`);
  }
}

let quizzes = 0;
let snippets = 0;
let stepped = 0;
/** The quick quiz with its checklists, and the code questions. A track without the files has neither. */
function checkQuick(track) {
  const load = (name) => (fs.existsSync(path.join(root, track, name)) ? parseYaml(fs.readFileSync(path.join(root, track, name), 'utf8')) : null);
  const known = (topic) => (typeof topic === 'string' && topic.includes('/') ? questionsOf(track, topic) : null);
  const say = (name) => (message) => problems.push(`${track}/${name}: ${message}`);
  const quiz = load('_quiz.yaml');
  if (quiz) {
    const critical = (load('_must-know.yaml')?.questions ?? []).map((entry) => Object.entries(entry)[0].join(' '));
    quizzes += checkQuiz(quiz, { known, critical, report: say('_quiz.yaml') })?.quizzes ?? 0;
  }
  const code = load('_code.yaml');
  if (code) {
    checkCode(code, { known, report: say('_code.yaml') });
    snippets += code.length;
  }
  const steps = load('_steps.yaml');
  if (steps) stepped += checkSteps(steps, { ...stepSources(path.join(root, track)), report: say('_steps.yaml') })?.topics ?? 0;
}

const COMPARED = { ios: 'iOS', android: 'Android', flutter: 'Flutter', 'react-native': 'React Native' };

function checkComparison(file) {
  const report = (message) => problems.push(`${path.relative(root, file)}: ${message}`);
  checkFrontmatter(file);
  const [, front, body] = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/) ?? [];
  if (!front) return;
  let data;
  try {
    data = parseYaml(front) ?? {};
  } catch {
    return; // named by checkFrontmatter
  }
  if (!data.question) report('frontmatter has no question text');
  const names = Object.values(COMPARED);
  const expected = ['Side by side', ...names, 'Changing platform', 'What a lead adds'];
  const headings = [...body.replace(/^```[\s\S]*?^```/gm, '').matchAll(/^## (.+?)\s*$/gm)].map((match) => match[1]);
  if (headings.join() !== expected.join()) report(`the parts must be: ${expected.join(', ')}`);
  const rows = (body.split(/^## /m).find((part) => part.startsWith('Side by side')) ?? '').split('\n').filter((line) => line.startsWith('|'));
  const cells = rows.map((line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
  if (cells[0]?.slice(1).join() !== names.join()) report(`the table's columns must be: ${names.join(', ')}`);
  cells.forEach((row) => {
    if (row.length !== 5 || row.slice(1).some((cell) => !cell)) report(`the table row "${row[0]}" needs a text for each platform`);
  });
  for (const track of Object.keys(COMPARED)) {
    if (!data.from?.[track]?.length) report(`"from" names no question for ${track}`);
    for (const entry of data.from?.[track] ?? []) checkQuestion(track, entry, report);
  }
}

/** A design case with a `question` opens as a timed round, so it needs a sample answer and points for every step. */
const STEP_HEADINGS = ['Step 1: Requirements', 'Step 2: Estimates', 'Step 3: The contract', 'Step 4: The drawing', 'Step 5: Deep dives', 'Step 6: Wrap-up'];
const STEP_NAMES = ['Requirements', 'Estimates', 'Contract', 'Drawing', 'Deep dives', 'Wrap-up'];
function checkRound(file) {
  const report = (message) => problems.push(`${path.relative(root, file)}: ${message}`);
  const [, front, body] = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/) ?? [];
  let data;
  try {
    data = parseYaml(front ?? '') ?? {};
  } catch {
    return; // named by checkFrontmatter
  }
  for (const [track, topic] of Object.entries(data.joins ?? {})) if (!questionsOf(track, topic)) report(`"joins" names no topic "${topic}" in ${track}`);
  if (!data.question) return;
  const text = body.replace(/^```[\s\S]*?^```/gm, '');
  const part = (name) => (text.split(/^## /m).find((item) => item.split('\n')[0].trim() === name) ?? '').split('\n').slice(1);
  for (const heading of STEP_HEADINGS) if (!part(heading).some((line) => line.trim())) report(`a timed round needs the part "${heading}"`);
  const asks = part(STEP_HEADINGS[0]).filter((line) => line.startsWith('|'));
  if (!/^\|\s*You ask\s*\|\s*They answer\s*\|/.test(asks[0] ?? '')) report('Step 1 must start with the table "You ask | They answer | What it changes"');
  const levels = new Map([['Mid-level', []], ['Senior', []], ['Staff', []]]);
  let level;
  for (const line of part('What each level covers')) {
    const heading = line.match(/^### (.+?)\s*$/);
    if (heading) level = levels.get(heading[1]);
    if (!line.startsWith('- ')) continue;
    const name = line.match(/^- \*\*(.+?):\*\* \S/)?.[1];
    if (!level || !STEP_NAMES.includes(name)) report(`"${line.slice(0, 60)}" must stand under a level and start with a step, like "- **Contract:** ..."`);
    else if (level.includes(line)) report(`"${line.slice(0, 60)}" is listed twice`);
    else level.push(line);
    if (/\]\(/.test(line)) report(`"${line.slice(0, 60)}" has a link, which the round can't show`);
  }
  for (const [name, lines] of levels) if (lines.length < 3) report(`"${name}" needs at least three points`);
  const all = [...levels.values()].flat();
  for (const name of STEP_NAMES) if (!all.some((line) => line.startsWith(`- **${name}:**`))) report(`no point for the step "${name}"`);
}

const PATH_BACKGROUNDS = { ios: 'mobile', android: 'mobile', flutter: 'mobile', 'react-native': 'mobile', backend: 'backend', new: 'new' };
function checkPaths(dir) {
  const load = (name) => parseYaml(fs.readFileSync(path.join(dir, name), 'utf8')) ?? {};
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.yaml'));
  const slugOf = (name) => name.replace(/^\d+-/, '').replace(/\.yaml$/, '');
  const slugs = files.filter((name) => !name.startsWith('_')).map(slugOf);
  const shared = files.includes('_stages.yaml') ? load('_stages.yaml') : {};
  const sections = new Set();
  for (const track of fs.readdirSync(root, { withFileTypes: true })) {
    if (!track.isDirectory() || track.name.startsWith('_')) continue;
    for (const folder of fs.readdirSync(path.join(root, track.name), { withFileTypes: true })) if (folder.isDirectory()) sections.add(`${track.name}/${folder.name.replace(/^\d+-/, '')}`);
  }
  const isTopic = (id) => typeof id === 'string' && id.split('/').length === 3 && Boolean(questionsOf(id.split('/')[0], id.split('/').slice(1).join('/')));
  const expand = (names) => [names].flat().flatMap((name) => Object.keys(PATH_BACKGROUNDS).filter((id) => id === name || PATH_BACKGROUNDS[id] === name));
  const known = (name) => name in PATH_BACKGROUNDS || Object.values(PATH_BACKGROUNDS).includes(name);
  const used = new Set();
  const text = (value) => typeof value === 'string' && value.trim().length > 0;

  for (const name of files) {
    if (name.startsWith('_')) continue;
    const report = (message) => problems.push(`_paths/${name}: ${message}`);
    const data = load(name);
    for (const field of ['title', 'goal', 'group', 'summary']) if (!text(data[field])) report(`has no ${field} text`);
    for (const field of ['from', 'outcome', 'gaps', 'next', 'stages']) if (!Array.isArray(data[field]) || !data[field].length) report(`"${field}" needs a list`);
    for (const line of [...(data.outcome ?? []), ...(data.gaps ?? [])]) if (!text(line)) report('a line under "outcome" or "gaps" is not text. Put a line that contains a colon in double quotes.');
    for (const from of data.from ?? []) if (!known(from)) report(`no background "${from}"`);
    for (const slug of data.next ?? []) if (!slugs.includes(slug) || slug === slugOf(name)) report(`"next" names no other path "${slug}"`);
    const seen = new Map();
    const keys = new Set();
    for (const entry of data.stages ?? []) {
      const key = typeof entry === 'string' ? entry : entry.stage;
      if (typeof entry === 'string' && !shared[entry]) report(`no shared stage "${entry}" in _stages.yaml`);
      if (keys.has(key)) report(`the stage "${key}" is there twice`);
      keys.add(key);
      used.add(key);
      const stage = { ...shared[key], ...(typeof entry === 'string' ? {} : entry) };
      const say = (message) => report(`stage "${key}": ${message}`);
      for (const field of ['title', 'why', 'ready', ...('build' in stage ? ['build'] : [])]) if (!text(stage[field])) say(`has no ${field} text`);
      for (const [from, note] of Object.entries(stage.know ?? {})) if (!known(from) || !text(note)) say(`the note under "know" for "${from}" can't be used`);
      if (!stage.topics?.length) say('has no topics');
      for (const item of stage.topics ?? []) {
        const id = item.topic ?? item;
        if (!isTopic(id)) say(`no topic "${id}"`);
        for (const from of item.for ? [item.for].flat() : []) if (!known(from)) say(`no background "${from}"`);
        for (const from of expand(item.for ?? data.from ?? [])) {
          if (seen.has(`${from} ${id}`)) say(`"${id}" is also in the stage "${seen.get(`${from} ${id}`)}"`);
          seen.set(`${from} ${id}`, key);
        }
      }
      for (const id of stage.more ?? []) if (!isTopic(id) && !sections.has(id)) say(`no topic or section "${id}"`);
    }
  }
  for (const key of Object.keys(shared)) if (!used.has(key)) problems.push(`_paths/_stages.yaml: no path uses the stage "${key}"`);
}

walk(root);
for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  checkMustKnow(entry.name);
  checkFollowUps(entry.name);
  checkQuick(entry.name);
}
const compared = path.join(root, '_compare');
if (fs.existsSync(compared)) for (const name of fs.readdirSync(compared)) if (name.endsWith('.md')) checkComparison(path.join(compared, name));
const careers = path.join(root, '_paths');
if (fs.existsSync(careers)) checkPaths(careers);
const tracks = new Set(fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('_')).map(({ name }) => name));
const plainName = (name) => name.replace(/^\d+-/, '').replace(/\.md$/, '');
const topicIds = new Set(
  [...tracks].flatMap((track) =>
    fs.readdirSync(path.join(root, track), { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap(({ name: folder }) => fs.readdirSync(path.join(root, track, folder)).filter((name) => name.endsWith('.md') && !name.startsWith('_')).map((name) => `${track}/${plainName(folder)}/${plainName(name)}`)),
  ),
);
const solved = checkCases(root, topicIds, tracks, (file, message) => problems.push(`${path.relative(root, file)}: ${message}`));
const told = checkStories(root, questionsOf, (file, message) => problems.push(`${path.relative(root, file)}: ${message}`));
const played = checkPlays(root, playPages, (file, message) => problems.push(`${path.relative(root, file)}: ${message}`));
if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s) in ${topics} topics.`);
  process.exit(1);
}
console.log(`OK: ${topics} topics, ${questions} questions, ${quizzes} quizzes, ${snippets} code questions, ${stepped} topics in short steps, ${played.plays} plays with ${played.guesses} guesses, ${solved.cases} cases with ${solved.choices} choices, ${told} questions for the reader's own stories.`);
