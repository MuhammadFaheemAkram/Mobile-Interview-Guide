/** Weak spots: the sections of a track where the reader's drill answers keep going wrong. */
import type { Platform, Section } from '../content/types';
import { dayOf } from './day';
import type { DrillCard, DrillResult, DrillState } from './storage';

/** Fewer answers than this say nothing about a section yet. */
export const ENOUGH_ANSWERS = 5;
/** Below this share a miss is an accident, not a weak spot. */
const WEAK_FROM = 0.2;

/**
 * The first answer on the day a question was last asked. That one shows what the reader knows: getting
 * it right a minute after reading the answer is practice. Cards saved before this was kept have only
 * the last answer, but a correct one that comes back the next day followed a miss.
 */
export function firstTry(card: DrillCard): DrillResult {
  if (card.first) return card.first;
  if (card.result === 'got' && card.due > 0 && card.due - dayOf(card.at) === 1) return 'missed';
  return card.result;
}

/** On how many days the first answer was a miss. */
export function missedDays(card: DrillCard): number {
  return card.misses ?? (firstTry(card) === 'missed' ? 1 : 0);
}

export interface WeakSection {
  section: Section;
  /** First answers by how they went. */
  missed: number;
  almost: number;
  got: number;
}

/** Weakest first, from spoken and quick answers together. Empty until there are enough answers to judge by. */
export function weakSections(platform: Platform, ...states: DrillState[]): WeakSection[] {
  const bySection = new Map<string, Record<DrillResult, number>>();
  let answers = 0;
  for (const card of states.flatMap(({ cards }) => Object.values(cards))) {
    const [track, slug] = card.topic.split('/');
    if (track !== platform.id) continue;
    answers += 1;
    const id = `${track}/${slug}`;
    const counts = bySection.get(id) ?? { missed: 0, almost: 0, got: 0 };
    counts[firstTry(card)] += 1;
    bySection.set(id, counts);
  }
  if (answers < ENOUGH_ANSWERS) return [];
  // The 2 keeps one unlucky answer from outranking a section missed again and again.
  const score = ({ missed, almost, got }: WeakSection) => (missed + almost / 2) / (missed + almost + got + 2);
  return platform.sections
    .flatMap((section): WeakSection[] => {
      const counts = bySection.get(section.id);
      return counts ? [{ section, ...counts }] : [];
    })
    .filter((item) => score(item) >= WEAK_FROM)
    .sort((a, b) => score(b) - score(a));
}

/** How many sections the weak spots view shows and its drill draws from. */
export const WEAK_SHOWN = 4;
