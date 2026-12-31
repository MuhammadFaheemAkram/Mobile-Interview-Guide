/** Reads the career paths in `content/_paths`. `npm run check:content` names every line that is wrong; the build leaves it out. */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { checkedRange } from '../src/content/checked';
import { BACKGROUNDS, stageTopics, type Background, type CareerPath, type PathStage, type PathSummary, type PathTopic } from '../src/content/paths';

interface TopicTime {
  id: string;
  minutes: number;
  checked: string;
}

type TopicEntry = string | { topic: string; for: string | string[] };

/** A stage as the files write it. */
interface StageEntry {
  stage?: string;
  title?: string;
  why?: string;
  know?: Record<string, string>;
  topics?: TopicEntry[];
  more?: string[];
  build?: string;
  ready?: string;
}

const asList = (value: string | string[]) => (Array.isArray(value) ? value : [value]);

/** In the order the file has them. `mobile` stands for the four platforms. */
const backgrounds = (names: string[]): Background[] => names.flatMap((name) => BACKGROUNDS.filter(({ id, group }) => id === name || group === name).map(({ id }) => id));

export function readPaths(contentDir: string, topics: TopicTime[]): { list: CareerPath[]; summaries: PathSummary[] } {
  const dir = path.join(contentDir, '_paths');
  if (!fs.existsSync(dir)) return { list: [], summaries: [] };
  const days = new Map(topics.map((topic) => [topic.id, topic.checked]));
  const minutes = new Map(topics.map((topic) => [topic.id, topic.minutes]));
  const read = <T>(name: string) => parseYaml(fs.readFileSync(path.join(dir, name), 'utf8')) as T;
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.yaml')).sort();
  const shared = files.includes('_stages.yaml') ? read<Record<string, StageEntry>>('_stages.yaml') : {};

  const list = files
    .filter((name) => !name.startsWith('_'))
    .map((name): CareerPath => {
      const data = read<Omit<CareerPath, 'slug' | 'stages'> & { stages: (string | StageEntry)[] }>(name);
      const slug = name.replace(/^\d+-/, '').replace(/\.yaml$/, '');
      const entries = data.stages.map((entry): StageEntry => {
        const own = typeof entry === 'string' ? { stage: entry } : entry;
        return { ...shared[own.stage ?? ''], ...own };
      });
      const normal = entries.map((entry) =>
        (entry.topics ?? [])
          .map((item): PathTopic => (typeof item === 'string' ? { id: item } : { id: item.topic, for: backgrounds(asList(item.for)) }))
          .filter((topic) => minutes.has(topic.id)),
      );
      // A topic appears once in a path: as a normal one if any stage has it, or in the first stage that goes deeper with it.
      const used = new Set(normal.flat().map((topic) => topic.id));
      const stages = entries.map((entry, index): PathStage => {
        const more = (entry.more ?? [])
          // `track/section` stands for the rest of that section.
          .flatMap((id) => (minutes.has(id) ? [id] : [...minutes.keys()].filter((topic) => topic.startsWith(`${id}/`))))
          .filter((id) => !used.has(id) && used.add(id));
        return {
          id: entry.stage && shared[entry.stage] ? entry.stage : `${slug}/${entry.stage}`,
          title: entry.title ?? '',
          why: entry.why ?? '',
          know: entry.know ?? {},
          topics: normal[index],
          more,
          build: entry.build,
          ready: entry.ready ?? '',
        };
      });
      return { ...data, slug, from: backgrounds(data.from), next: data.next ?? [], stages };
    });

  const summaries = list.map(({ stages, outcome: _outcome, gaps: _gaps, next: _next, ...rest }): PathSummary => {
    const ids = stages.flatMap((stage) => stageTopics(stage, rest.from[0]));
    const counts = new Map<string, number>();
    for (const id of ids) counts.set(id.split('/')[0], (counts.get(id.split('/')[0]) ?? 0) + 1);
    return {
      ...rest,
      stages: stages.length,
      topics: ids.length,
      minutes: ids.reduce((sum, id) => sum + minutes.get(id)!, 0),
      checked: checkedRange(ids.map((id) => days.get(id)!)),
      tracks: [...counts].sort((a, b) => b[1] - a[1]).map(([track]) => track),
    };
  });
  return { list, summaries };
}
