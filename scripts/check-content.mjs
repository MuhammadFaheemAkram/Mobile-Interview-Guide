/**
 * Quick structural check for content files. Run with `npm run check:content`.
 *
 * Checks every topic for: frontmatter with a title, closed code fences with a language,
 * question numbering without gaps, and no level-1 headings.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('content');
const problems = [];
let topics = 0;
let questions = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.md') && !entry.name.startsWith('_')) check(full);
  }
}

function check(file) {
  topics += 1;
  const rel = path.relative(root, file);
  const text = fs.readFileSync(file, 'utf8');
  const report = (message) => problems.push(`${rel}: ${message}`);

  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!front) report('missing frontmatter');
  else if (!/^title:\s*\S/m.test(front[1])) report('frontmatter has no title');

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

walk(root);
if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s) in ${topics} topics.`);
  process.exit(1);
}
console.log(`OK: ${topics} topics, ${questions} questions.`);
