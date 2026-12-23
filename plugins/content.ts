/**
 * Build-time content scanner.
 *
 * Reads every Markdown file under `content/` and exposes two virtual modules:
 *
 * - `virtual:content-manifest`: platforms, sections and topic metadata. Small, loaded up front,
 *   drives navigation, progress and prev/next.
 * - `virtual:search-index`: a tiny module with one loader per platform. Each loader imports
 *   `virtual:search-index/search-<platform>`, which holds one entry per heading of that platform with a
 *   short plain-text excerpt. A platform's index loads only when search needs it, so it never
 *   weighs on the first page load and adding a platform does not slow down search on the others.
 *
 * Topic bodies are not part of either module. The app imports them one by one with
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

const MANIFEST_ID = 'virtual:content-manifest';
const SEARCH_ID = 'virtual:search-index';
const resolved = (id: string) => '\0' + id;

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const QUESTION = /^Q\d+[.:)]/;
const ORDER_PREFIX = /^(\d+)-/;
const WORDS_PER_MINUTE = 200;
const EXCERPT_LENGTH = 280;

interface Frontmatter {
  title?: string;
  summary?: string;
  level?: string;
  tags?: string[];
}

interface TopicMeta {
  id: string;
  slug: string;
  file: string;
  title: string;
  summary: string;
  level: string;
  tags: string[];
  minutes: number;
  questions: number;
}

interface SectionMeta {
  id: string;
  slug: string;
  title: string;
  summary: string;
  intro: string;
  topics: TopicMeta[];
}

interface PlatformMeta {
  id: string;
  name: string;
  group: string;
  tagline: string;
  accent: string;
  status: 'ready' | 'planned';
  sections: SectionMeta[];
}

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

function analyseTopic(topicId: string, body: string, docs: SearchDoc[]) {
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
      if (node.depth === 3 && QUESTION.test(heading)) questions += 1;
      current = { heading, anchor: anchors.get(node) ?? '', nodes: [] };
    } else {
      current.nodes.push(node);
    }
  }
  flush();

  const prose = countWords(plainText(tree.children));
  let codeLines = 0;
  visit(tree, 'code', (node) => {
    codeLines += node.value.split('\n').length;
  });
  // Roughly: prose at 200 words a minute, code at 10 lines a minute.
  const minutes = Math.max(1, Math.round(prose / WORDS_PER_MINUTE + codeLines / 10));

  return { questions, minutes };
}

function scan(root: string) {
  const contentDir = path.join(root, 'content');
  const platformsFile = path.join(contentDir, 'platforms.json');
  const declared: Omit<PlatformMeta, 'sections'>[] = fs.existsSync(platformsFile)
    ? JSON.parse(fs.readFileSync(platformsFile, 'utf8'))
    : [];

  const docs: SearchDoc[] = [];
  const platforms: PlatformMeta[] = declared.map((platform) => {
    const platformDir = path.join(contentDir, platform.id);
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
        const { questions, minutes } = analyseTopic(id, body, docs);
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
    return { ...platform, sections };
  });

  return { platforms, docs };
}

export function contentPlugin(): Plugin {
  let root = process.cwd();
  let cache: ReturnType<typeof scan> | null = null;
  const data = () => (cache ??= scan(root));

  const reload = (server: ViteDevServer, file: string) => {
    if (!file.includes(`${path.sep}content${path.sep}`)) return;
    cache = null;
    for (const mod of server.moduleGraph.idToModuleMap.values()) {
      if (mod.id === resolved(MANIFEST_ID) || mod.id?.startsWith(resolved(SEARCH_ID))) server.moduleGraph.invalidateModule(mod);
    }
    server.ws.send({ type: 'full-reload' });
  };

  return {
    name: 'mobile-guide-content',
    configResolved(config) {
      root = config.root;
    },
    resolveId(id) {
      if (id === MANIFEST_ID || id === SEARCH_ID || id.startsWith(`${SEARCH_ID}/`)) return resolved(id);
      return null;
    },
    load(id) {
      if (id === resolved(MANIFEST_ID)) {
        return `export default ${JSON.stringify(data().platforms)};`;
      }
      if (id === resolved(SEARCH_ID)) {
        // One lazy loader per platform that has content, so search downloads only what it needs.
        const ids = data().platforms.filter((platform) => platform.sections.some((section) => section.topics.length)).map((platform) => platform.id);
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
