/**
 * Build-time content scanner.
 *
 * Reads every Markdown file under `content/` and exposes four virtual modules:
 *
 * - `virtual:content-manifest`: platforms, sections and topic metadata, with the must-know marks from
 *   each track's `_must-know.yaml`, the list of pages in `content/_compare` and a summary of each career path. Small, loaded up front, drives navigation, progress and plans.
 * - `virtual:search-index`: a tiny module with one loader per platform. Each loader imports
 *   `virtual:search-index/search-<platform>`, which holds one entry per heading of that platform with a
 *   short plain-text excerpt. A platform's index loads only when search needs it, so it never
 *   weighs on the first page load and adding a platform does not slow down search on the others.
 *
 * - `virtual:drill`: loaders for the quick drill, one of each kind per platform. `critical` holds the critical
 *   questions with their answers, so that list works offline after one download. `all` lists every
 *   question without its answer; the drill reads those answers from the topic files. `followUps` holds
 *   what an interviewer asks after each critical question, from each track's `_follow-ups.yaml`. `quiz`,
 *   `code` and `points` hold the quick quiz, the code questions and the checklists of the spoken drill,
 *   from `_quiz.yaml` and `_code.yaml`. `steps` holds the short steps of `_steps.yaml`, in two
 *   turns: a track's module holds one loader per topic, because all its steps are too much for one page.
 *
 * - `virtual:plays`: hard ideas to play step by step, from `content/_plays`. One small file each, loaded by the page that shows it.
 * - `virtual:cases`: something is broken, and the reader chooses what to do next, from `content/_cases`. One file each; the manifest holds the list.
 * - `virtual:stories`: what the form for the reader's own stories needs, from `content/_stories.yaml`.
 * - `virtual:paths`: the career paths from `content/_paths` with all their stages. Loads only where a path is shown.
 *
 * Topic bodies are not part of any module. The app imports them one by one with
 * `import.meta.glob`, so each topic is its own small chunk.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import { parse as parseYaml } from 'yaml';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import GithubSlugger from 'github-slugger';
import type { Root, RootContent, Heading } from 'mdast';
import { COMPARED, splitComparison, type ComparedId, type ComparisonMeta, type SourceQuestion } from '../src/content/compare';
import { questionId, questionNumber, REVISION_PAGE_QUESTIONS, shortNodes, splitQuestions } from '../src/content/parts';
import { readPaths } from './paths';
import { readQuiz, type TrackQuiz } from './quiz';
import { readExercises } from './exercises.ts';
import { readCases } from './cases.ts';
import { readPlays } from './plays.ts';
import { readStories } from './stories.ts';
import { readSteps } from './steps';
import type { Exercise, ExerciseSummary } from '../src/content/exercises.ts';
import { stepNodes, type TopicStep } from '../src/content/steps';

const MANIFEST_ID = 'virtual:content-manifest';
const SEARCH_ID = 'virtual:search-index';
const DRILL_ID = 'virtual:drill';
const PLAYS_ID = 'virtual:plays';
const CASES_ID = 'virtual:cases';
const PATHS_ID = 'virtual:paths';
const STORIES_ID = 'virtual:stories';
const resolved = (id: string) => '\0' + id;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const ORDER_PREFIX = /^(\d+)-/;
const WORDS_PER_MINUTE = 200;
const EXCERPT_LENGTH = 280;

interface Frontmatter {
  title?: string;
  summary?: string;
  level?: string;
  tags?: string[];
  /** Design cases that open as a timed round: what the interviewer asks. */
  question?: string;
  /** Topics of other tracks that this page joins, by track. */
  joins?: Record<string, string>;
  /** The day somebody last read the whole page against its sources. */
  checked?: string;
}

export interface TopicMeta {
  id: string;
  slug: string;
  file: string;
  title: string;
  summary: string;
  level: string;
  tags: string[];
  minutes: number;
  questions: number;
  /** Minutes for the short version. Left out on revision pages, which are short already. */
  short?: number;
  /** Place in the track's must-know list, 1 being the most important. */
  mustKnow?: number;
  /** Numbers of the critical questions on this page. */
  critical?: number[];
  /** The interviewer's opening line. Only on design cases that open as a timed round. */
  round?: string;
  steps?: [count: number, minutes: number];
  /** Ids of the topics in other tracks that this page joins into one answer. */
  joins?: string[];
  /** `2026-12-23`: the day of the last full check against the sources. */
  checked: string;
}

export interface SectionMeta {
  id: string;
  slug: string;
  title: string;
  summary: string;
  intro: string;
  topics: TopicMeta[];
}

export interface PlatformMeta {
  id: string;
  name: string;
  group: string;
  tagline: string;
  accent: string;
  status: 'ready' | 'planned';
  sections: SectionMeta[];
  /** Critical questions, most important first: the question's id, its topic's id without the track, and 1 if it has a quick quiz. */
  critical: [id: string, topic: string, quiz?: 1][];
  /** Code questions: the id and its topic's id without the track. */
  code: [id: string, topic: string][];
  /** Exercises that run on the page, in the order of the list. */
  exercises: ExerciseSummary[];
  /** Pages with a job of their own in a plan. */
  pages: { cases: string[]; mobile?: string[]; rapid?: string; puzzles?: string; stories?: string };
}

/** One critical question with its answer, as the drill needs it. */
export interface CriticalQuestion {
  id: string;
  topic: string;
  number: number;
  text: string;
  answer: string;
}

/** `_must-know.yaml`: ranked topics, ranked questions and the two design cases most often asked. */
interface MustKnow {
  topics?: string[];
  questions?: Record<string, string>[];
  cases?: string[];
  /** Only in the AI track: its pages that a mobile plan takes too. */
  mobile?: string[];
}

/** One follow-up: the question's id, its topic without the track, its number there and its words. */
export type FollowUpRow = [id: string, topic: string, number: number, text: string];

/** A critical question and what an interviewer asks next, in order. */
export type FollowUpEntry = [id: string, topic: string, number: number, next: FollowUpRow[]];

interface SearchDoc {
  id: string;
  topic: string;
  heading: string;
  anchor: string;
  text: string;
}

const processor = unified().use(remarkParse).use(remarkGfm);

function splitFrontmatter(raw: string): { data: Frontmatter; body: string } {
  const match = raw.match(FRONTMATTER);
  if (!match) return { data: {}, body: raw };
  let data: Frontmatter = {};
  try {
    data = (parseYaml(match[1]) as Frontmatter) ?? {};
  } catch (error) {
    console.warn('[content] invalid frontmatter:', (error as Error).message);
  }
  return { data, body: raw.slice(match[0].length) };
}

const stripOrder = (name: string) => name.replace(ORDER_PREFIX, '').replace(/\.md$/, '');
const orderOf = (name: string) => Number(name.match(ORDER_PREFIX)?.[1] ?? 9999);
const byOrder = (a: string, b: string) => orderOf(a) - orderOf(b) || a.localeCompare(b);

function listDirs(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort(byOrder);
}

function listTopics(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.md') && !name.startsWith('_') && !name.startsWith('.'))
    .sort(byOrder);
}

/** Plain text of the nodes between two headings, without code blocks. */
function plainText(nodes: RootContent[]): string {
  return nodes
    .filter((node) => node.type !== 'code' && node.type !== 'html')
    .map((node) => toString(node))
    .join(' ')
    .replace(/\[!(NOTE|TIP|WARNING|TRAP|SENIOR)\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Roughly: prose at 200 words a minute, code at 10 lines a minute. */
function readingMinutes(nodes: RootContent[]): number {
  const prose = countWords(plainText(nodes));
  let codeLines = 0;
  visit({ type: 'root', children: nodes } as Root, 'code', (node) => {
    // A play takes about two minutes.
    codeLines += node.lang === 'play' ? 20 : node.value.split('\n').length;
  });
  return Math.max(1, Math.round(prose / WORDS_PER_MINUTE + codeLines / 10));
}

function analyseTopic(topicId: string, body: string, critical: number[], docs: SearchDoc[]) {
  const tree = processor.parse(body) as Root;

  // Slugs follow document order, exactly like the renderer does.
  const slugger = new GithubSlugger();
  const anchors = new Map<Heading, string>();
  visit(tree, 'heading', (node: Heading) => {
    anchors.set(node, slugger.slug(toString(node)));
  });

  let questions = 0;
  let current: { heading: string; anchor: string; nodes: RootContent[] } = {
    heading: '',
    anchor: '',
    nodes: [],
  };
  const flush = () => {
    const text = plainText(current.nodes);
    if (!current.heading && !text) return;
    docs.push({
      id: `${topicId}#${current.anchor || 'top'}`,
      topic: topicId,
      heading: current.heading,
      anchor: current.anchor,
      text: text.length > EXCERPT_LENGTH ? text.slice(0, EXCERPT_LENGTH) + '…' : text,
    });
  };

  for (const node of tree.children) {
    if (node.type === 'heading' && node.depth <= 4) {
      flush();
      const heading = toString(node);
      if (node.depth === 3 && questionNumber(heading) !== undefined) questions += 1;
      current = { heading, anchor: anchors.get(node) ?? '', nodes: [] };
    } else {
      current.nodes.push(node);
    }
  }
  flush();

  const minutes = readingMinutes(tree.children);
  const short = questions < REVISION_PAGE_QUESTIONS ? readingMinutes(shortNodes(tree.children, critical)) : undefined;

  return { questions, minutes, short };
}

function readMustKnow(platformDir: string): MustKnow {
  const file = path.join(platformDir, '_must-know.yaml');
  return fs.existsSync(file) ? ((parseYaml(fs.readFileSync(file, 'utf8')) as MustKnow | null) ?? {}) : {};
}

/** Entries like `section/topic: "Question text"`, as every list of questions writes them. */
const firstEntry = (entry: Record<string, unknown>) => Object.entries(entry)[0] as [topic: string, text: string];

/** `_follow-ups.yaml`. `npm run check:content` names a line that no longer matches; the build leaves it out. */
function readFollowUps(platformDir: string, find: (topic: string, text: string) => FollowUpRow | undefined): FollowUpEntry[] {
  const file = path.join(platformDir, '_follow-ups.yaml');
  if (!fs.existsSync(file)) return [];
  const entries = (parseYaml(fs.readFileSync(file, 'utf8')) as Record<string, unknown>[] | null) ?? [];
  return entries.flatMap((entry): FollowUpEntry[] => {
    const asked = find(...firstEntry(entry));
    const next = ((entry.then as Record<string, string>[] | undefined) ?? []).map((item) => find(...firstEntry(item))).filter((row) => row !== undefined);
    return asked && next.length ? [[asked[0], asked[1], asked[2], next]] : [];
  });
}

/** The pages in `content/_compare`: one question, answered for four platforms. */
function readComparisons(contentDir: string, find: (track: string, topic: string, text: string) => FollowUpRow | undefined) {
  const dir = path.join(contentDir, '_compare');
  const bodies = new Map<string, string>();
  const list = (fs.existsSync(dir) ? listTopics(dir) : []).map((name): ComparisonMeta => {
    const { data, body } = splitFrontmatter(fs.readFileSync(path.join(dir, name), 'utf8'));
    const page = data as Frontmatter & { question?: string; from?: Partial<Record<ComparedId, Record<string, string>[]>> };
    const slug = stripOrder(name);
    bodies.set(slug, body);
    const from = COMPARED.map(([track]) => [
      track,
      (page.from?.[track] ?? []).flatMap((entry): SourceQuestion[] => {
        const row = find(track, ...firstEntry(entry));
        return row ? [[`${track}/${row[1]}`, row[2], row[3]]] : [];
      }),
    ]);
    // A reader takes in the table, one or two of the answers and the last two parts.
    const parts = splitComparison(body);
    const reading = [parts.opening, parts.answers.ios, parts.answers.android, parts.switching, parts.lead].join('\n\n');
    return {
      slug,
      file: `/content/_compare/${name}`,
      title: page.title ?? slug,
      question: page.question ?? page.title ?? slug,
      summary: page.summary ?? '',
      minutes: readingMinutes((processor.parse(reading) as Root).children) + 1,
      from: Object.fromEntries(from) as ComparisonMeta['from'],
      checked: page.checked ?? '',
    };
  });
  return { list, bodies };
}

export type Content = ReturnType<typeof scan>;

export function scan(root: string) {
  const contentDir = path.join(root, 'content');
  const platformsFile = path.join(contentDir, 'platforms.json');
  const declared: Omit<PlatformMeta, 'sections' | 'critical' | 'code' | 'exercises' | 'pages'>[] = fs.existsSync(platformsFile)
    ? JSON.parse(fs.readFileSync(platformsFile, 'utf8'))
    : [];

  const docs: SearchDoc[] = [];
  const bodies = new Map<string, string>();
  const critical = new Map<string, CriticalQuestion[]>();
  const followUps = new Map<string, FollowUpEntry[]>();
  const quizzes = new Map<string, TrackQuiz>();
  const steps = new Map<string, Record<string, TopicStep[]>>();
  const exercises = new Map<string, Exercise[]>();
  // Finds a question by its topic and its words. Splitting a page is done once, and only for pages that are named.
  const pages = new Map<string, ReturnType<typeof splitQuestions>>();
  const find = (track: string, topic: string, text: string): FollowUpRow | undefined => {
    const id = `${track}/${topic}`;
    if (!pages.has(id)) pages.set(id, splitQuestions(bodies.get(id) ?? ''));
    const question = pages.get(id)!.find((item) => item.text === text);
    return question && [questionId(id, text), topic, question.number, text];
  };
  const platforms: PlatformMeta[] = declared.map((platform) => {
    const platformDir = path.join(contentDir, platform.id);
    const marks = readMustKnow(platformDir);
    const ranks = new Map((marks.topics ?? []).map((id, index) => [id, index + 1]));
    const wanted = (marks.questions ?? []).map((entry) => Object.entries(entry)[0]);
    const found: (CriticalQuestion | undefined)[] = wanted.map(() => undefined);
    const sections = listDirs(platformDir).map((folder): SectionMeta => {
      const sectionDir = path.join(platformDir, folder);
      const slug = stripOrder(folder);
      const sectionFile = path.join(sectionDir, '_section.md');
      const section = fs.existsSync(sectionFile)
        ? splitFrontmatter(fs.readFileSync(sectionFile, 'utf8'))
        : { data: {} as Frontmatter, body: '' };

      const topics = listTopics(sectionDir).map((file): TopicMeta => {
        const raw = fs.readFileSync(path.join(sectionDir, file), 'utf8');
        const { data, body } = splitFrontmatter(raw);
        const topicSlug = stripOrder(file);
        const id = `${platform.id}/${slug}/${topicSlug}`;
        bodies.set(id, body);
        const localId = `${slug}/${topicSlug}`;
        const numbers: number[] = [];
        if (wanted.some(([topic]) => topic === localId)) {
          for (const question of splitQuestions(body)) {
            const rank = wanted.findIndex(([topic, text]) => topic === localId && text === question.text);
            if (rank < 0) continue;
            numbers.push(question.number);
            found[rank] = { id: questionId(id, question.text), topic: id, ...question };
          }
        }
        const { questions, minutes, short } = analyseTopic(id, body, numbers, docs);
        // Title and summary are searchable too.
        docs.push({
          id: `${id}#title`,
          topic: id,
          heading: data.title ?? topicSlug,
          anchor: '',
          text: [data.summary, (data.tags ?? []).join(' ')].filter(Boolean).join(' '),
        });
        return {
          id,
          slug: topicSlug,
          file: `/content/${platform.id}/${folder}/${file}`,
          title: data.title ?? topicSlug,
          summary: data.summary ?? '',
          level: data.level ?? 'core',
          tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
          minutes,
          questions,
          short,
          mustKnow: ranks.get(localId),
          critical: numbers.length ? numbers : undefined,
          round: data.question,
          joins: data.joins ? Object.entries(data.joins).map(([track, topic]) => `${track}/${topic}`) : undefined,
          checked: data.checked ?? '',
        };
      });

      return {
        id: `${platform.id}/${slug}`,
        slug,
        title: section.data.title ?? slug,
        summary: section.data.summary ?? '',
        intro: section.body.trim(),
        topics,
      };
    });

    // `npm run check:content` names a mark that no longer matches; the build just leaves it out.
    const list = found.filter((question) => question !== undefined);
    critical.set(platform.id, list);
    followUps.set(platform.id, readFollowUps(platformDir, (topic, text) => find(platform.id, topic, text)));
    const quick = readQuiz(platformDir, platform.id, (topic, text) => find(platform.id, topic, text));
    quizzes.set(platform.id, quick);
    // A topic's steps follow each other, so its page is parsed once for all of them.
    let open: { id: string; children: Root['children'] } | undefined;
    const minutes = (id: string, read: string[]) => {
      if (open?.id !== id) open = { id, children: (processor.parse(bodies.get(id) ?? '') as Root).children };
      return readingMinutes(stepNodes(open.children, read));
    };
    const parts = readSteps(platformDir, platform.id, quick, (topic, text) => find(platform.id, topic, text)?.[0], minutes);
    steps.set(platform.id, parts);
    const written = readExercises(platformDir, platform.id);
    exercises.set(platform.id, written.exercises);
    for (const topic of sections.flatMap((section) => section.topics)) {
      const list = parts[topic.id];
      if (list) topic.steps = [list.length, list.reduce((sum, step) => sum + step.minutes, 0)];
    }
    const asked = new Set(quick.quiz.map(({ id }) => id));
    const local = (topic: string) => topic.slice(platform.id.length + 1);
    const page = (pattern: RegExp) => sections.flatMap((section) => section.topics).find((topic) => pattern.test(topic.slug))?.id;
    return {
      ...platform,
      sections,
      critical: list.map(({ id, topic }) => (asked.has(id) ? [id, local(topic), 1] : [id, local(topic)])),
      code: quick.code.map(({ id, topic }) => [id, local(topic)]),
      exercises: written.list,
      pages: {
        cases: (marks.cases ?? []).map((id) => `${platform.id}/${id}`),
        mobile: marks.mobile?.map((id) => `${platform.id}/${id}`),
        rapid: page(/^rapid-fire/),
        puzzles: page(/^(output-prediction-puzzles|find-the-bug)$/),
        stories: page(/^behaviou?ral-(star|questions-with-star)$/),
      },
    };
  });

  const comparisons = readComparisons(contentDir, find);
  for (const page of comparisons.list) {
    const id = `compare/${page.slug}`;
    const parts = splitComparison(comparisons.bodies.get(page.slug)!);
    const text = (markdown: string) => plainText((processor.parse(markdown) as Root).children).slice(0, EXCERPT_LENGTH);
    docs.push({ id: `${id}#title`, topic: id, heading: page.question, anchor: '', text: `${page.summary} ${text(parts.opening)}` });
    for (const [track, name] of COMPARED) docs.push({ id: `${id}#${track}`, topic: id, heading: name, anchor: '', text: text(parts.answers[track]) });
  }

  const paths = readPaths(contentDir, platforms.flatMap((platform) => platform.sections.flatMap((section) => section.topics)));
  for (const item of paths.list) {
    const id = `paths/${item.slug}`;
    docs.push({ id: `${id}#title`, topic: id, heading: item.title, anchor: '', text: `Career path. ${item.summary}` });
  }

  const stories = readCases(contentDir);
  for (const item of stories.list) docs.push({ id: `cases/${item.id}#title`, topic: `cases/${item.id}`, heading: item.title, anchor: '', text: `Case to solve. ${item.summary}` });

  return { stories, book: readStories(contentDir, find), platforms, docs, bodies, critical, followUps, quizzes, steps, exercises, comparisons, paths, plays: readPlays(contentDir) };
}

export function contentPlugin(): Plugin {
  let root = process.cwd();
  let cache: ReturnType<typeof scan> | null = null;
  const data = () => (cache ??= scan(root));
  const readyIds = () => data().platforms.filter((platform) => platform.sections.some((section) => section.topics.length)).map((platform) => platform.id);

  const reload = (server: ViteDevServer, file: string) => {
    if (!file.includes(`${path.sep}content${path.sep}`)) return;
    cache = null;
    for (const mod of server.moduleGraph.idToModuleMap.values()) {
      if (mod.id?.startsWith(resolved('virtual:'))) server.moduleGraph.invalidateModule(mod);
    }
    server.ws.send({ type: 'full-reload' });
  };

  return {
    name: 'mobile-guide-content',
    configResolved(config) {
      root = config.root;
    },
    resolveId(id) {
      if (id === MANIFEST_ID || id === PATHS_ID || id === STORIES_ID || [SEARCH_ID, DRILL_ID, PLAYS_ID, CASES_ID].some((name) => id === name || id.startsWith(`${name}/`))) return resolved(id);
      return null;
    },
    load(id) {
      if (id === resolved(MANIFEST_ID)) {
        return `export default ${JSON.stringify(data().platforms)};\nexport const comparisons = ${JSON.stringify(data().comparisons.list)};\nexport const paths = ${JSON.stringify(data().paths.summaries)};\nexport const cases = ${JSON.stringify(data().stories.list)};`;
      }
      if (id === resolved(PATHS_ID)) return `export default ${JSON.stringify(data().paths.list)};`;
      if (id === resolved(STORIES_ID)) return `export default ${JSON.stringify(data().book)};`;
      if (id === resolved(PLAYS_ID)) {
        return `export const plays = {\n${[...data().plays.keys()].map((name) => `  ${JSON.stringify(name)}: () => import(${JSON.stringify(`${PLAYS_ID}/${name}`)})`).join(',\n')}\n};`;
      }
      if (id.startsWith(resolved(`${PLAYS_ID}/`))) return `export default ${JSON.stringify(data().plays.get(id.slice(resolved(`${PLAYS_ID}/`).length)) ?? null)};`;
      if (id === resolved(CASES_ID)) {
        return `export const cases = {\n${data().stories.list.map((item) => `  ${JSON.stringify(item.id)}: () => import(${JSON.stringify(`${CASES_ID}/${item.id}`)})`).join(',\n')}\n};`;
      }
      if (id.startsWith(resolved(`${CASES_ID}/`))) return `export default ${JSON.stringify(data().stories.cases.get(id.slice(resolved(`${CASES_ID}/`).length)) ?? null)};`;
      if (id === resolved(SEARCH_ID)) {
        // One lazy loader per platform that has content, so search downloads only what it needs.
        const ids = [...readyIds(), ...(data().comparisons.list.length ? ['compare'] : []), ...(data().paths.list.length ? ['paths'] : []), ...(data().stories.list.length ? ['cases'] : [])];
        const entries = ids.map((platformId) => `  ${JSON.stringify(platformId)}: () => import(${JSON.stringify(`${SEARCH_ID}/search-${platformId}`)})`);
        return `export const loaders = {\n${entries.join(',\n')}\n};`;
      }
      if (id.startsWith(resolved(`${SEARCH_ID}/`))) {
        const platformId = id.slice(resolved(`${SEARCH_ID}/search-`).length);
        // Compact rows keep each lazily loaded index small: [topicIndex, heading, anchor, text].
        const topics: string[] = [];
        const lookup = new Map<string, number>();
        const rows = data()
          .docs.filter((doc) => doc.topic.startsWith(`${platformId}/`))
          .map((doc) => {
            if (!lookup.has(doc.topic)) {
              lookup.set(doc.topic, topics.length);
              topics.push(doc.topic);
            }
            return [lookup.get(doc.topic), doc.heading, doc.anchor, doc.text];
          });
        return `export default ${JSON.stringify({ topics, rows })};`;
      }
      if (id === resolved(DRILL_ID)) {
        const loaders = (name: string) =>
          readyIds()
            .map((platformId) => `  ${JSON.stringify(platformId)}: () => import(${JSON.stringify(`${DRILL_ID}/${name}-${platformId}`)})`)
            .join(',\n');
        return `export const critical = {\n${loaders('critical')}\n};\nexport const all = {\n${loaders('questions')}\n};\nexport const followUps = {\n${loaders('follow-ups')}\n};\nexport const quiz = {\n${loaders('quiz')}\n};\nexport const code = {\n${loaders('code')}\n};\nexport const points = {\n${loaders('points')}\n};\nexport const steps = {\n${loaders('steps')}\n};\nexport const exercises = {\n${loaders('exercises')}\n};`;
      }
      if (id.startsWith(resolved(`${DRILL_ID}/follow-ups-`))) {
        const platformId = id.slice(resolved(`${DRILL_ID}/follow-ups-`).length);
        return `export default ${JSON.stringify(data().followUps.get(platformId) ?? [])};`;
      }
      for (const part of ['quiz', 'code', 'points'] as const) {
        const prefix = resolved(`${DRILL_ID}/${part}-`);
        if (id.startsWith(prefix)) return `export default ${JSON.stringify(data().quizzes.get(id.slice(prefix.length))?.[part] ?? [])};`;
      }
      if (id.startsWith(resolved(`${DRILL_ID}/steps-`))) {
        const name = id.slice(resolved(`${DRILL_ID}/steps-`).length);
        const topics = data().steps.get(name.split('/')[0]) ?? {};
        if (name.includes('/')) return `export default ${JSON.stringify(topics[name] ?? [])};`;
        return `export default {\n${Object.keys(topics)
          .map((topic) => `  ${JSON.stringify(topic)}: () => import(${JSON.stringify(`${DRILL_ID}/steps-${topic}`)})`)
          .join(',\n')}\n};`;
      }
      if (id.startsWith(resolved(`${DRILL_ID}/exercises-`))) {
        const [track, name] = id.slice(resolved(`${DRILL_ID}/exercises-`).length).split('/');
        const list = data().exercises.get(track) ?? [];
        if (name) return `export default ${JSON.stringify(list.find((exercise) => exercise.id === name) ?? null)};`;
        return `export default {\n${list.map((exercise) => `  ${JSON.stringify(exercise.id)}: () => import(${JSON.stringify(`${DRILL_ID}/exercises-${track}/${exercise.id}`)})`).join(',\n')}\n};`;
      }
      if (id.startsWith(resolved(`${DRILL_ID}/critical-`))) {
        const platformId = id.slice(resolved(`${DRILL_ID}/critical-`).length);
        return `export default ${JSON.stringify(data().critical.get(platformId) ?? [])};`;
      }
      if (id.startsWith(resolved(`${DRILL_ID}/questions-`))) {
        const platformId = id.slice(resolved(`${DRILL_ID}/questions-`).length);
        const topics = data().platforms.find((platform) => platform.id === platformId)?.sections.flatMap((section) => section.topics) ?? [];
        // One row per topic: its id, then [id, number, text] for each question.
        const rows = topics
          .filter((topic) => topic.questions > 0)
          .map((topic) => [topic.id, splitQuestions(data().bodies.get(topic.id) ?? '').map(({ number, text }) => [questionId(topic.id, text), number, text])]);
        return `export default ${JSON.stringify(rows)};`;
      }
      return null;
    },
    configureServer(server) {
      server.watcher.add(path.join(root, 'content'));
      server.watcher.on('add', (file) => reload(server, file));
      server.watcher.on('unlink', (file) => reload(server, file));
      server.watcher.on('change', (file) => reload(server, file));
    },
  };
}
