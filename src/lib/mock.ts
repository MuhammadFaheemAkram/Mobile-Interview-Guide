/** A mock interview: which questions it asks, how its time is shared out, and what its score means. */
import { findPlatform, findTopic, loadTopicBody, platforms } from '../content';
import { questionId, splitQuestions } from '../content/parts';
import type { Platform } from '../content/types';
import { loadCritical, loadFollowUps, shuffle, type FollowUp } from './drill';
import { loadCode, loadPoints } from './quick';
import { getDrill, getMock, getQuick, type DrillCard, type DrillResult, type Mock, type MockItem, type MockKind, type MockPart } from './storage';
import { followedNow } from './today';

export const MOCK_LENGTHS = [20, 30] as const;
export type MockLength = (typeof MOCK_LENGTHS)[number];

/** Minutes of each part. The big questions take what an answer and its follow-ups need. */
const SHAPES: Record<MockLength, { warm: number; main: number; each: number; code: number; story: number }> = {
  20: { warm: 2, main: 3, each: 4, code: 3, story: 3 },
  30: { warm: 2, main: 5, each: 4, code: 4, story: 4 },
};
export const shapeOf = (minutes: MockLength) => SHAPES[minutes];

const FOLLOW_UPS = 2;
/** The warm-up is something most people in the job can answer: near the top of the list, basic, and short to ask. */
const WARM_FROM = 60;
const isEasy = (text: string) => text.length < 90 && /^(What('s| is| are| does| do| makes)|How (do|does)|Why|When (do|would)|Explain|Compare|List|Is |In simple)/.test(text) && !/^What do you do|your first/.test(text);

/** A question about something the reader did. The page of stories also holds others, such as questions to ask back. */
const isStory = (text: string) => /Tell me about |Describe |How (did|have) you|achievement|What happened\?/i.test(text);

/** What a story needs, when its question has no points of its own. */
export const STORY_POINTS = [
  'The situation, in two or three sentences',
  'What you did yourself, said with "I"',
  'Why you did it that way, and what else you could have done',
  'How it ended, with a number or another clear result',
  'What you learned, or would do differently now',
];

/** Asked lately goes to the back. Chance decides between the rest, with a lead for the important ones. */
function inOrder<T extends { id: string }>(list: T[], cards: Record<string, DrillCard>, lead: number): T[] {
  const now = Date.now();
  const weight = new Map(
    list.map(({ id }, index) => {
      const days = cards[id] ? (now - cards[id].at) / 86_400_000 : Infinity;
      return [id, (index / Math.max(1, list.length)) * lead + Math.random() + (days < 1 ? 4 : days < 7 ? 2 : 0)];
    }),
  );
  return [...list].sort((a, b) => weight.get(a.id)! - weight.get(b.id)!);
}

const sectionOf = (topic: string) => topic.split('/')[1];

/** The page with the stories to ask about. System design has none, so it asks one of a track the reader follows. */
function storiesOf(platform: Platform): string | undefined {
  if (platform.pages.stories) return platform.pages.stories;
  return [...followedNow(), findPlatform('python'), ...platforms].find((track) => track?.pages.stories)?.pages.stories;
}

const blank = (parts: number) => ({ spent: Array<number>(parts).fill(0), notes: '', ticks: [], rates: Array<DrillResult | null>(parts).fill(null) });

/** The questions of one interview, in the order they are asked. */
export async function pickMock(platform: Platform, minutes: MockLength): Promise<MockItem[]> {
  const shape = SHAPES[minutes];
  const stories = storiesOf(platform);
  const [critical, code, nexts, points, storyBody] = await Promise.all([
    loadCritical(platform.id),
    loadCode(platform.id),
    // An interview works without its follow-ups.
    loadFollowUps(platform.id).catch(() => []),
    loadPoints(platform.id).catch((): Record<string, string[]> => ({})),
    stories ? loadTopicBody(findTopic(stories)!.topic).catch(() => '') : '',
  ]);
  const { cards } = getDrill();
  const followUps = new Map(nexts.map(({ id, next }) => [id, next]));
  const spoken = (kind: MockKind, length: number, question: { id: string; topic: string; number: number; text: string }, next: FollowUp[] = []): MockItem => ({
    kind,
    minutes: length,
    id: question.id,
    topic: question.topic,
    number: question.number,
    text: question.text,
    next: next.map(({ id, topic, number, text }) => ({ id, topic, number, text })),
    ...blank(1 + next.length),
  });

  const asked = critical.filter(({ id, topic }) => topic !== platform.pages.stories && points[id]);
  const easy = asked.slice(0, WARM_FROM).filter(({ text }) => isEasy(text));
  const basic = easy.filter(({ topic }) => findTopic(topic)?.topic.level === 'core');
  const [warm] = inOrder(basic.length > 5 ? basic : easy.length ? easy : asked, cards, 0);
  const sections = new Set(warm ? [sectionOf(warm.topic)] : []);
  const big: typeof asked = [];
  const rest = inOrder(asked.filter(({ id }) => id !== warm?.id && followUps.has(id)), cards, 1.5);
  // One from each corner of the track. A small track may have to come back to a section.
  for (const again of [false, true]) {
    for (const question of rest) {
      if (big.length >= shape.main) break;
      if (big.includes(question) || (!again && sections.has(sectionOf(question.topic)))) continue;
      big.push(question);
      sections.add(sectionOf(question.topic));
    }
  }
  // Two questions in one interview must not give each other away.
  const used = new Set([warm?.id, ...big.map(({ id }) => id)]);
  const nextOf = (id: string) => {
    const next = (followUps.get(id) ?? []).filter((item) => !used.has(item.id)).slice(0, FOLLOW_UPS);
    next.forEach((item) => used.add(item.id));
    return next;
  };

  const [snippet] = inOrder(shuffle(code), getQuick().cards, 0);
  const told = splitQuestions(storyBody).map((part) => ({ ...part, id: questionId(stories!, part.text), topic: stories! }));
  const [story] = inOrder(told.filter(({ id, text }) => (points[id] || isStory(text)) && !/about yourself/.test(text)), cards, 0);

  return [
    ...(warm ? [spoken('warm', shape.warm, warm)] : []),
    ...big.map((question) => spoken('main', shape.each, question, nextOf(question.id))),
    ...(snippet ? [{ kind: 'code' as const, minutes: shape.code, id: snippet.id, topic: snippet.topic, text: snippet.ask, next: [], ...blank(1) }] : []),
    // Some pages sort their stories, as in `Conflict: Tell me about…`, and nobody says that part.
    ...(story ? [{ ...spoken('story', shape.story, story), text: story.text.replace(/^[A-Z][\w -]+: (?=[A-Z])/, '') }] : []),
  ];
}

/** Minute by minute: when the part at this place should be over, in seconds. */
export const partEnd = (items: readonly MockItem[], index: number) => items.slice(0, index + 1).reduce((sum, item) => sum + item.minutes * 60, 0);

/** Which part the clock is in. */
export function partAt(items: readonly MockItem[], seconds: number): number {
  const index = items.findIndex((_, at) => seconds < partEnd(items, at));
  return index < 0 ? items.length - 1 : index;
}

/** `Question 2 of 3`, `Warm-up`, `Code`, `A story` */
export function partName(items: readonly MockItem[], index: number): string {
  const { kind } = items[index];
  if (kind === 'warm') return 'Warm-up';
  if (kind === 'code') return 'Code';
  if (kind === 'story') return 'Your story';
  const all = items.filter((item) => item.kind === 'main');
  return `Question ${all.indexOf(items[index]) + 1} of ${all.length}`;
}

/** Whether the interview got as far as this question, or this follow-up of it. */
export const wasAsked = ({ at, part }: Pick<Mock, 'at' | 'part'>, index: number, follow = 0) => index < at || (index === at && follow <= part);

// ---- Score ------------------------------------------------------------------------------------

export const PARTS: { id: MockPart; name: string }[] = [
  { id: 'answers', name: 'Your answers' },
  { id: 'follow', name: 'Follow-ups' },
  { id: 'code', name: 'Code' },
  { id: 'story', name: 'Your story' },
];

const VALUE: Record<DrillResult, number> = { missed: 0, almost: 0.5, got: 1 };
/** What each part of an interview weighs. */
const WEIGHT: Record<MockKind, number> = { warm: 1, main: 2, code: 2, story: 2 };
const FOLLOW_WEIGHT = 0.75;

/** How good the main answer was, from 0 to 1. `points` is how many its checklist has. */
export function answerValue(item: MockItem, points: number): number {
  if (item.kind === 'code') return item.right ? 1 : 0;
  if (points > 0) return Math.min(1, item.ticks.length / points);
  return VALUE[item.rates[0] ?? 'missed'];
}

export interface MockScore {
  /** Out of 100. What was never asked counts as open, like in a real interview. */
  score: number;
  parts: Partial<Record<MockPart, [got: number, of: number]>>;
  /** Main questions reached, and all of them. */
  reached: [number, number];
}

export function scoreMock(mock: Pick<Mock, 'items' | 'at' | 'part'>, pointsOf: (item: MockItem) => number): MockScore {
  const parts: MockScore['parts'] = {};
  const add = (id: MockPart, weight: number, value: number) => {
    const [got, of] = parts[id] ?? [0, 0];
    parts[id] = [got + weight * value, of + weight];
  };
  mock.items.forEach((item, index) => {
    add(item.kind === 'code' ? 'code' : item.kind === 'story' ? 'story' : 'answers', WEIGHT[item.kind], wasAsked(mock, index) ? answerValue(item, pointsOf(item)) : 0);
    item.next.forEach((_, at) => add('follow', FOLLOW_WEIGHT, wasAsked(mock, index, at + 1) ? VALUE[item.rates[at + 1] ?? 'missed'] : 0));
  });
  const all = Object.values(parts);
  const of = all.reduce((sum, [, weight]) => sum + weight, 0);
  return {
    score: of ? Math.round((all.reduce((sum, [got]) => sum + got, 0) / of) * 100) : 0,
    parts,
    reached: [mock.items.filter((_, index) => wasAsked(mock, index)).length, mock.items.length],
  };
}

export interface NextRead {
  topic: string;
  /** What went missing there, in words. */
  why: string;
}

const READS = 4;

/** The pages that would have helped most, the largest gap first. */
export function whatToRead(mock: Pick<Mock, 'items' | 'at' | 'part'>, pointsOf: (item: MockItem) => number): NextRead[] {
  const gaps: (NextRead & { loss: number })[] = [];
  mock.items.forEach((item, index) => {
    const asked = wasAsked(mock, index);
    const points = pointsOf(item);
    const value = answerValue(item, points);
    // What was never asked is no gap in knowledge.
    if (asked && value < 0.75) {
      const why = item.kind === 'code' ? 'The code question' : points > 0 ? `${item.ticks.length} of ${points} points on “${item.text}”` : `“${item.text}”`;
      gaps.push({ topic: item.topic, why, loss: WEIGHT[item.kind] * (1 - value) });
    }
    item.next.forEach((next, at) => {
      const rate = item.rates[at + 1] ?? 'missed';
      if (wasAsked(mock, index, at + 1) && rate !== 'got') gaps.push({ topic: next.topic, why: `Follow-up: “${next.text}”`, loss: FOLLOW_WEIGHT * (1 - VALUE[rate]) });
    });
  });
  const byTopic = new Map<string, NextRead & { loss: number }>();
  for (const gap of gaps.sort((a, b) => b.loss - a.loss)) {
    const known = byTopic.get(gap.topic);
    if (known) known.loss += gap.loss;
    else if (findTopic(gap.topic)) byTopic.set(gap.topic, gap);
  }
  return [...byTopic.values()].sort((a, b) => b.loss - a.loss).slice(0, READS);
}

/** The last finished or open interview, if it is one of this track. */
export function mockOf(track: string): Mock | undefined {
  const mock = getMock();
  return mock?.track === track ? mock : undefined;
}
