/**
 * Quick structural check for content files. Run with `npm run check:content`.
 *
 * Checks every topic and `_section.md` for frontmatter the site can read, with a title and a summary.
 * Checks every topic for: closed code fences with a language, question numbering without gaps,
 * and no level-1 headings.
 * Checks every `_must-know.yaml`: each topic and question it names must exist, word for word.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

const root = path.resolve('content');
const problems = [];
let topics = 0;
let questions = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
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
}

function check(file) {
  topics += 1;
  const rel = path.relative(root, file);
  const text = fs.readFileSync(file, 'utf8');
  const report = (message) => problems.push(`${rel}: ${message}`);

  checkFrontmatter(file);

  let inFence = false;
  let fenceLine = 0;
  const numbers = [];
  text.split('\n').forEach((line, index) => {
    const fence = line.match(/^\s*(`{3,})(.*)$/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceLine = index + 1;
        if (!fence[2].trim()) report(`line ${index + 1}: code fence without a language`);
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
    if (['drill', 'must-know'].includes(plain(folder.name))) problems.push(`${track}/${folder.name}: this address belongs to a page of the site, rename the folder`);
    for (const name of fs.readdirSync(path.join(root, track, folder.name))) {
      files.set(`${plain(folder.name)}/${plain(name)}`, path.join(root, track, folder.name, name));
    }
  }
  const marks = parseYaml(fs.readFileSync(file, 'utf8')) ?? {};
  for (const id of [...(marks.topics ?? []), ...(marks.cases ?? [])]) if (!files.has(id)) report(`no topic "${id}"`);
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

walk(root);
for (const entry of fs.readdirSync(root, { withFileTypes: true })) if (entry.isDirectory()) checkMustKnow(entry.name);
if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s) in ${topics} topics.`);
  process.exit(1);
}
console.log(`OK: ${topics} topics, ${questions} questions.`);
