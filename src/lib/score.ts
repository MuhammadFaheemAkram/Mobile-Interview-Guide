/**
 * Stars for a topic and a readiness score for a track. Both come only from the reader's own answers,
 * and always from the first try on a day: getting it right a minute later is practice, not knowledge.
 */
import type { Platform } from '../content/types';
import type { DrillCard, DrillState } from './storage';
import { firstTry } from './weak';

export const MAX_STARS = 3;

export interface TopicScore {
  stars: number;
  /** What each star asks for, and whether it is there. Stars fill up from the left, whatever came first. */
  steps: { label: string; done: number; of: number }[];
  /** Quick questions on this topic. */
  quick: number;
  /** Critical questions on this topic. */
  spoken: number;
}

/** The ids of a track by full topic id, worked out once. */
const topicsOf = new WeakMap<Platform, Map<string, { quick: string[]; spoken: string[] }>>();

function idsByTopic(platform: Platform) {
  let map = topicsOf.get(platform);
  if (!map) {
    map = new Map();
    const at = (local: string) => {
      const id = `${platform.id}/${local}`;
      if (!map!.has(id)) map!.set(id, { quick: [], spoken: [] });
      return map!.get(id)!;
    };
    for (const [id, topic, quiz] of platform.critical) {
      at(topic).spoken.push(id);
      if (quiz) at(topic).quick.push(id);
    }
    for (const [id, topic] of platform.code) at(topic).quick.push(id);
    topicsOf.set(platform, map);
  }
  return map;
}

const right = (card: DrillCard | undefined) => card !== undefined && firstTry(card) === 'got';
/** Right on two different days in a row. */
const again = (card: DrillCard | undefined) => right(card) && card!.streak >= 2;

/** Null for a topic without questions that count. */
export function topicScore(platform: Platform, topicId: string, drill: DrillState, quick: DrillState): TopicScore | null {
  const ids = idsByTopic(platform).get(topicId);
  if (!ids) return null;
  const count = (list: string[], state: DrillState, test: (card: DrillCard | undefined) => boolean) => list.filter((id) => test(state.cards[id])).length;
  // The first star is a start, so that a first round already shows something. The other two take work.
  const quickSteps = [
    { label: ids.quick.length > 1 ? 'A first quick question right' : 'The quick question right', done: count(ids.quick, quick, right), of: 1 },
    { label: ids.quick.length > 1 ? 'All of them right, on two different days' : 'Right again on a later day', done: count(ids.quick, quick, again), of: ids.quick.length },
  ];
  let steps: TopicScore['steps'];
  if (ids.quick.length && ids.spoken.length) {
    steps = [
      ...quickSteps,
      { label: ids.spoken.length > 1 ? 'Critical questions said out loud' : 'Critical question said out loud', done: count(ids.spoken, drill, right), of: ids.spoken.length },
    ];
  } else if (ids.spoken.length) {
    // Stories and open questions have no options to pick from, so speaking earns every star.
    steps = [
      { label: 'Tried out loud', done: count(ids.spoken, drill, (card) => card !== undefined && firstTry(card) !== 'missed'), of: ids.spoken.length },
      { label: 'Said out loud with most points', done: count(ids.spoken, drill, right), of: ids.spoken.length },
      { label: 'Said well again on a later day', done: count(ids.spoken, drill, again), of: ids.spoken.length },
    ];
  } else {
    // Only a code question. Any question of the page said out loud well earns the last star.
    const said = Object.values(drill.cards).some((card) => card.topic === topicId && right(card));
    steps = [
      ...quickSteps,
      { label: 'A question of this page said out loud', done: said ? 1 : 0, of: 1 },
    ];
  }
  return { stars: steps.filter(({ done, of }) => done >= of).length, steps, quick: ids.quick.length, spoken: ids.spoken.length };
}

/** Stars of every topic that has some to give, by topic id. */
export function trackStars(platform: Platform, drill: DrillState, quick: DrillState): Map<string, number> {
  return new Map([...idsByTopic(platform).keys()].map((id) => [id, topicScore(platform, id, drill, quick)!.stars]));
}

export const QUICK_SHARE = 40;
export const SPOKEN_SHARE = 60;

export interface Readiness {
  /** 0 to 100. */
  score: number;
  quick: { right: number; answered: number; of: number };
  /** `sum` adds up the share of each answer: 4 of 5 points is 0.8. */
  spoken: { sum: number; answered: number; of: number };
  stars: number;
  starsOf: number;
}

function share(card: DrillCard | undefined): number {
  if (!card) return 0;
  if (card.points && card.points[1] > 0) return card.points[0] / card.points[1];
  return { got: 1, almost: 0.5, missed: 0 }[firstTry(card)];
}

/** 40 points for the quick questions, 60 for the critical questions said out loud. */
export function readiness(platform: Platform, drill: DrillState, quick: DrillState): Readiness {
  const quickIds = [...platform.critical.filter(([, , quiz]) => quiz), ...platform.code].map(([id]) => id);
  const spokenIds = platform.critical.map(([id]) => id);
  const rightOnes = quickIds.filter((id) => right(quick.cards[id])).length;
  const sum = spokenIds.reduce((total, id) => total + share(drill.cards[id]), 0);
  const part = (value: number, of: number) => (of ? value / of : 0);
  const spokenShare = quickIds.length ? SPOKEN_SHARE : 100;
  const exact = part(rightOnes, quickIds.length) * QUICK_SHARE + part(sum, spokenIds.length) * spokenShare;
  const stars = trackStars(platform, drill, quick);
  return {
    // A first right answer should show, and 100 should mean all of them.
    score: exact > 0 && exact < 1 ? 1 : Math.floor(exact + 1e-9),
    quick: { right: rightOnes, answered: quickIds.filter((id) => quick.cards[id]).length, of: quickIds.length },
    spoken: { sum, answered: spokenIds.filter((id) => drill.cards[id]).length, of: spokenIds.length },
    stars: [...stars.values()].reduce((total, value) => total + value, 0),
    starsOf: stars.size * MAX_STARS,
  };
}

/** What the score says, without promising anything. */
export function readinessWords({ score, quick, spoken }: Readiness): string {
  if (score === 0) return quick.answered + spoken.answered ? 'Your first right answer moves this' : 'Your first round sets the score';
  if (score < 25) return 'A start';
  if (score < 50) return 'Getting there';
  if (score < 75) return 'Most of it is in place';
  if (score < 90) return 'Strong on what is asked most';
  return 'Ready for the questions on this list';
}

/** How a checklist rates an answer: at least three quarters of the points is a good one, half is close. */
export function rateChecklist(said: number, of: number): 'missed' | 'almost' | 'got' {
  return said / of >= 0.75 ? 'got' : said / of >= 0.5 ? 'almost' : 'missed';
}
