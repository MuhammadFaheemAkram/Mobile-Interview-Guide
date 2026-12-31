/**
 * Career paths: ordered stages through topics that already exist. Shared by the build (plugins/) and
 * the site (src/), so the ready-made pages and the app always show the same path.
 */

import type { Checked } from './checked';

/** Where a reader starts from: id, name and the group that path files can use for several at once. */
export const BACKGROUNDS = [
  { id: 'ios', name: 'iOS', group: 'mobile' },
  { id: 'android', name: 'Android', group: 'mobile' },
  { id: 'flutter', name: 'Flutter', group: 'mobile' },
  { id: 'react-native', name: 'React Native', group: 'mobile' },
  { id: 'backend', name: 'Backend or web', group: 'backend' },
  { id: 'new', name: 'New to programming', group: 'new' },
] as const;

export type Background = (typeof BACKGROUNDS)[number]['id'];

export const backgroundOf = (id: string | undefined) => BACKGROUNDS.find((item) => item.id === id);

export const WEEK_HOURS = [3, 5, 8, 12, 20];

export interface PathTopic {
  id: string;
  /** Only for readers with one of these backgrounds. Missing when it is for everybody. */
  for?: Background[];
}

export interface PathStage {
  /** Shared stages keep their own key, others start with the path's: a finished project counts wherever its stage appears. */
  id: string;
  title: string;
  why: string;
  /** What a reader can skim, by background id or group. */
  know: Record<string, string>;
  topics: PathTopic[];
  /** For readers who want to go deeper. Ids of topics that no stage of this path has as a normal one. */
  more: string[];
  /** Something to build with what the stage taught. */
  build?: string;
  /** How a reader knows that the stage is finished. */
  ready: string;
}

export interface CareerPath {
  slug: string;
  title: string;
  /** What the reader wants, as an answer to a question. */
  goal: string;
  group: string;
  summary: string;
  featured?: boolean;
  /** Backgrounds the path is written for. The first one is shown until the reader chooses. */
  from: Background[];
  outcome: string[];
  /** What this guide does not cover, so nobody finds out at the end. */
  gaps: string[];
  /** Slugs of paths that go well after this one. */
  next: string[];
  stages: PathStage[];
}

/** What lists and menus need. The stages load only where a path is shown. */
export interface PathSummary extends Omit<CareerPath, 'stages' | 'outcome' | 'gaps' | 'next'> {
  stages: number;
  /** For the first background. */
  topics: number;
  minutes: number;
  /** Tracks with a normal topic in it, the one with most of them first. */
  tracks: string[];
  /** Between which days its topics were last checked. */
  checked?: Checked;
}

export function fitsBackground(allowed: readonly string[] | undefined, from: Background): boolean {
  return !allowed || allowed.includes(from);
}

/** The topics of a stage for one reader. `deep` adds the ones for going further. */
export function stageTopics(stage: PathStage, from: Background, deep = false): string[] {
  const topics = stage.topics.filter((topic) => fitsBackground(topic.for, from)).map((topic) => topic.id);
  return deep ? [...topics, ...stage.more] : topics;
}

/** The note for this background, or the one for its group. */
export function knowNote(stage: PathStage, from: Background): string | undefined {
  return stage.know[from] ?? stage.know[backgroundOf(from)?.group ?? ''];
}

/** Whole weeks of reading. */
export const weeksFor = (minutes: number, hours: number) => Math.max(1, Math.ceil(minutes / 60 / hours));
