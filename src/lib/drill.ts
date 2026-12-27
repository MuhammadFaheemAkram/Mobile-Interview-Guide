/** Picks the questions of a drill round and finds their answers. */
import { all, critical, followUps } from 'virtual:drill';
import { findPlatform, findTopic, loadTopicBody } from '../content';
import { questionId, splitQuestions } from '../content/parts';
import { today } from './day';
import { dueCards, forgetCards, getDone, getDrill, getQuick, type DrillState } from './storage';
import type { PlanItem } from './plan';
import { firstTry, missedDays, WEAK_SHOWN, weakSections } from './weak';

export const ROUND = 10;

export interface DrillQuestion {
  id: string;
  /** Topic id. */
  topic: string;
  number: number;
  text: string;
  answer: string;
}

/** What to drill: the critical list, everything, one section, one topic, today's questions from the plan, the weak spots, or a set someone shared. */
export type DrillSet =
  | { kind: 'critical' | 'all' | 'due' | 'weak' }
  | { kind: 'section'; slug: string }
  | { kind: 'topic'; topic: string }
  | { kind: 'plan'; item: PlanItem }
  | { kind: 'shared'; ids: string[] };

type QuestionRow = [topic: string, questions: [id: string, number: number, text: string][]];

const criticalCache = new Map<string, Promise<DrillQuestion[]>>();

export function loadCritical(track: string): Promise<DrillQuestion[]> {
  let list = criticalCache.get(track);
  if (!list) {
    const load = critical[track];
    list = load ? load().then((module) => module.default as DrillQuestion[]) : Promise.resolve([]);
    // A failed download must not stick: the next try should ask again.
    list.catch(() => criticalCache.delete(track));
    criticalCache.set(track, list);
  }
  return list;
}

/** A question an interviewer asks next. Its answer loads when the reader opens it. */
export type FollowUp = Omit<DrillQuestion, 'answer'>;

export interface FollowUps {
  /** The critical question they follow. */
  id: string;
  topic: string;
  number: number;
  next: FollowUp[];
}

const followUpCache = new Map<string, Promise<FollowUps[]>>();

/** Every critical question of a track with what an interviewer asks after it. */
export function loadFollowUps(track: string): Promise<FollowUps[]> {
  let list = followUpCache.get(track);
  if (!list) {
    list = Promise.resolve(followUps[track]?.()).then((module) => {
      const rows = (module?.default ?? []) as [string, string, number, [string, string, number, string][]][];
      return rows.map(([id, topic, number, next]) => ({
        id,
        topic: `${track}/${topic}`,
        number,
        next: next.map(([nextId, nextTopic, nextNumber, text]) => ({ id: nextId, topic: `${track}/${nextTopic}`, number: nextNumber, text })),
      }));
    });
    list.catch(() => followUpCache.delete(track));
    followUpCache.set(track, list);
  }
  return list;
}

/** The answer of one question, read from its topic's file. */
export async function loadAnswer({ id, topic }: { id: string; topic: string }): Promise<string> {
  const ref = findTopic(topic);
  const part = ref && splitQuestions(await loadTopicBody(ref.topic)).find((question) => questionId(topic, question.text) === id);
  if (!part) throw new Error(`No question ${id} in ${topic}`);
  return part.answer;
}

/** Ten critical questions for a set to share, picked at random. */
export async function pickSharedSet(track: string): Promise<string[]> {
  return shuffle(await loadCritical(track)).slice(0, ROUND).map(({ id }) => id);
}

async function loadAll(track: string): Promise<{ id: string; topic: string }[]> {
  const module = await all[track]?.();
  const rows = (module?.default ?? []) as QuestionRow[];
  return rows.flatMap(([topic, questions]) => questions.map(([id]) => ({ id, topic })));
}

export function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Never answered first, then the ones answered longest ago. Today's answers go last. */
function byNeed(state: DrillState) {
  return (a: { id: string }, b: { id: string }) => (state.cards[a.id]?.at ?? 0) - (state.cards[b.id]?.at ?? 0);
}

async function withAnswers(track: string, wanted: { id: string; topic: string }[]): Promise<DrillQuestion[]> {
  const known = new Map((await loadCritical(track)).map((question) => [question.id, question]));
  const topics = [...new Set(wanted.filter(({ id }) => !known.has(id)).map(({ topic }) => topic))];
  await Promise.all(
    topics.map(async (id) => {
      const ref = findTopic(id);
      if (!ref) return;
      for (const part of splitQuestions(await loadTopicBody(ref.topic))) {
        const question = { id: questionId(id, part.text), topic: id, ...part };
        known.set(question.id, question);
      }
    }),
  );
  return wanted.map(({ id }) => known.get(id)).filter((question) => question !== undefined);
}

/** One round of up to ten questions. Earlier misses that are due come first, then new questions. */
export async function pickRound(track: string, set: DrillSet, size = ROUND): Promise<DrillQuestion[]> {
  if (set.kind === 'shared') {
    // Exactly the questions of the link, in its order. One that no longer exists is left out.
    const topics = new Map((await loadCritical(track)).map(({ id, topic }) => [id, topic]));
    if (set.ids.some((id) => !topics.has(id))) for (const { id, topic } of await loadAll(track)) topics.set(id, topic);
    return withAnswers(track, set.ids.flatMap((id) => (topics.has(id) ? [{ id, topic: topics.get(id)! }] : [])));
  }
  const wanted = await pickIds(track, set, size);
  const questions = await withAnswers(track, wanted);
  if (questions.length === wanted.length) return questions;
  // Some were reworded or removed since they were last answered. Forget them and pick again.
  const found = new Set(questions.map(({ id }) => id));
  forgetCards(wanted.filter(({ id }) => !found.has(id)).map(({ id }) => id));
  return withAnswers(track, await pickIds(track, set, size));
}

async function pickIds(track: string, set: DrillSet, size: number): Promise<{ id: string; topic: string }[]> {
  const state = getDrill();
  const now = today();
  const inSet = (topic: string) => (set.kind === 'section' ? topic.startsWith(`${track}/${set.slug}/`) : set.kind === 'topic' ? topic === set.topic : true);
  const due = dueCards(state, track)
    .filter(([, card]) => inSet(card.topic))
    .map(([id, card]) => ({ id, topic: card.topic }));
  if (set.kind === 'due') return due.slice(0, size);

  const picked: { id: string; topic: string }[] = [];
  const add = (items: { id: string; topic: string }[], limit = size) => {
    for (const item of items) {
      if (picked.length >= Math.min(limit, size)) return;
      if (!picked.some((other) => other.id === item.id)) picked.push(item);
    }
  };
  const list = await loadCritical(track);

  if (set.kind === 'weak') {
    const platform = findPlatform(track);
    const slugs = (platform ? weakSections(platform, state, getQuick()) : []).slice(0, WEAK_SHOWN).map(({ section }) => section.slug);
    const sectionOf = (topic: string) => slugs.indexOf(topic.split('/')[1]);
    // One from each section in turn, so the weakest doesn't fill the round alone.
    const inTurn = (items: { id: string; topic: string }[]) => {
      const groups = slugs.map((_, index) => items.filter(({ topic }) => sectionOf(topic) === index));
      return Array.from({ length: Math.max(0, ...groups.map((group) => group.length)) }, (_, row) => groups.flatMap((group) => group.slice(row, row + 1))).flat();
    };
    const wrong = Object.entries(state.cards)
      .filter(([, card]) => card.topic.startsWith(`${track}/`) && sectionOf(card.topic) >= 0 && firstTry(card) !== 'got')
      .sort(([, a], [, b]) => missedDays(b) - missedDays(a) || a.at - b.at)
      .map(([id, card]) => ({ id, topic: card.topic }));
    const waiting = wrong.filter(({ id }) => state.cards[id].at < startOfToday());
    // What went wrong before, then new questions of the same sections: a weak spot is wider than the questions that showed it.
    add(inTurn(waiting), Math.ceil(size * 0.6));
    add(inTurn(list.filter(({ id }) => !state.cards[id])));
    add(inTurn(shuffle(await loadAll(track)).filter(({ id, topic }) => !state.cards[id] && !topic.includes('/rapid-fire'))));
    add(inTurn(wrong));
  } else if (set.kind === 'plan') {
    const planned = new Set(set.item.questions);
    // The plan's own questions must all get their turn, so earlier misses take at most half the round.
    add(due, Math.ceil(size / 2));
    add(list.filter(({ id }) => planned.has(id) && (state.cards[id]?.at ?? 0) < startOfToday()));
    add(due);
    if (planned.size < (set.item.count ?? 0)) {
      // The critical list is through: test the topics read so far, half and half with a second look at it.
      const read = new Set(Object.keys(getDone()));
      add([...list].sort(byNeed(state)), Math.max(picked.length, Math.ceil(size / 2)));
      add(shuffle((await loadAll(track)).filter(({ topic }) => read.has(topic) && !topic.includes('/rapid-fire'))).sort(byNeed(state)));
    }
    add([...list].sort(byNeed(state)));
  } else if (set.kind === 'critical') {
    add(due, Math.ceil(size / 2));
    // The sort is stable, so new questions keep their rank: the most important come first.
    add([...list].sort(byNeed(state)));
  } else {
    const every = (await loadAll(track)).filter(({ topic }) => inSet(topic) && !topic.includes('/rapid-fire'));
    add(due, Math.ceil(size / 2));
    const fresh = shuffle(every).filter(({ id }) => (state.cards[id]?.at ?? 0) < (now - 1) * 86_400_000);
    // Critical questions of a section or topic come before the rest of it.
    // On a single topic they always come first, because its last star asks for them.
    const first = set.kind === 'all' ? [] : list.filter(({ id, topic }) => inSet(topic) && (set.kind === 'topic' || !state.cards[id]));
    add(first, Math.max(picked.length, Math.ceil(size * 0.6)));
    add(fresh.sort(byNeed(state)));
    add(shuffle(every));
  }
  return picked;
}

function startOfToday() {
  return new Date().setHours(0, 0, 0, 0);
}
