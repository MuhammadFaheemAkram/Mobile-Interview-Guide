import manifest, { cases as caseList, comparisons as comparisonList, paths as pathList } from 'virtual:content-manifest';
import type { CaseSummary } from './cases';
import type { ComparisonMeta } from './compare';
import type { PathSummary } from './paths';
import type { Platform, Section, Topic, TopicRef } from './types';

export const platforms = manifest as Platform[];

/** Tracks under their group heading, in the order they appear in `platforms.json`. */
export const platformGroups = platforms.reduce<{ name: string; platforms: Platform[] }[]>((groups, platform) => {
  const group = groups.find((item) => item.name === platform.group);
  if (group) group.platforms.push(platform);
  else groups.push({ name: platform.group, platforms: [platform] });
  return groups;
}, []);

/** One lazy loader per Markdown file. Each topic becomes its own small chunk. */
const loaders = import.meta.glob<string>(['/content/**/*.md', '!/content/**/_*.md'], {
  query: '?raw',
  import: 'default',
});

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;

/** The Markdown of a topic, or of a comparison page. */
export async function loadTopicBody({ file }: Pick<Topic, 'file'>): Promise<string> {
  const load = loaders[file];
  if (!load) throw new Error(`Missing content file: ${file}`);
  const raw = await load();
  return raw.replace(FRONTMATTER, '');
}

export function findPlatform(id: string | undefined): Platform | undefined {
  return platforms.find((platform) => platform.id === id);
}

export function findSection(platform: Platform, slug: string | undefined): Section | undefined {
  return platform.sections.find((section) => section.slug === slug);
}

const allTopics: TopicRef[] = platforms.flatMap((platform) =>
  platform.sections.flatMap((section) => section.topics.map((topic) => ({ platform, section, topic }))),
);

const byId = new Map(allTopics.map((ref) => [ref.topic.id, ref]));

export function findTopic(id: string): TopicRef | undefined {
  return byId.get(id);
}

export function topicsOf(platform: Platform): TopicRef[] {
  return allTopics.filter((ref) => ref.platform.id === platform.id);
}

export function neighbours(id: string): { prev?: TopicRef; next?: TopicRef } {
  const ref = byId.get(id);
  if (!ref) return {};
  const list = topicsOf(ref.platform);
  const index = list.findIndex((item) => item.topic.id === id);
  return { prev: list[index - 1], next: list[index + 1] };
}

/** Pages that answer one question for four platforms. */
export const comparisons = comparisonList as ComparisonMeta[];

export function findComparison(slug: string | undefined): ComparisonMeta | undefined {
  return comparisons.find((page) => page.slug === slug);
}

/** Comparison pages with an answer built from this topic. */
export function comparisonsOf(topicId: string): ComparisonMeta[] {
  return comparisons.filter((page) => Object.values(page.from).some((sources) => sources.some(([topic]) => topic === topicId)));
}

/** Career paths, in the order of their files. */
export const paths = pathList as PathSummary[];

export function findPath(slug: string | undefined): PathSummary | undefined {
  return paths.find((path) => path.slug === slug);
}

/** Something is broken, and the reader chooses what to do next. */
export const cases = caseList as CaseSummary[];

export function findCase(id: string | undefined): CaseSummary | undefined {
  return cases.find((item) => item.id === id);
}

/** Design cases of a track that open as a timed round, in track order. */
export function roundsOf(platform: Platform): TopicRef[] {
  return topicsOf(platform).filter((ref) => ref.topic.round);
}

/** Tracks with a timed round, for links from elsewhere. */
export const roundTracks = platforms.filter((platform) => platform.sections.some((section) => section.topics.some((topic) => topic.round)));

/** Pages that join this topic with its twins in other tracks. */
export function joinedBy(topicId: string): TopicRef[] {
  return allTopics.filter((ref) => ref.topic.joins?.includes(topicId));
}

export function topicPath(topic: Topic): string {
  return `/${topic.id}`;
}

/** Must-know topics of a track, most important first. */
export function mustKnowTopics(platform: Platform): TopicRef[] {
  return topicsOf(platform)
    .filter((ref) => ref.topic.mustKnow !== undefined)
    .sort((a, b) => a.topic.mustKnow! - b.topic.mustKnow!);
}

export function sectionPath(section: Section): string {
  return `/${section.id}`;
}

export function platformStats(platform: Platform) {
  const topics = platform.sections.flatMap((section) => section.topics);
  return {
    sections: platform.sections.length,
    topics: topics.length,
    questions: topics.reduce((sum, topic) => sum + topic.questions, 0),
    minutes: topics.reduce((sum, topic) => sum + topic.minutes, 0),
  };
}

export const levelLabel: Record<string, string> = {
  core: 'Core',
  advanced: 'Advanced',
  senior: 'Senior',
};
