/** Picks the questions of a drill round and finds their answers. */
import { all, critical } from 'virtual:drill';
import { findTopic, loadTopicBody } from '../content';
import { questionId, splitQuestions } from '../content/parts';
import { today } from './day';
import { dueCards, forgetCards, getDone, getDrill, type DrillState } from './storage';
import type { PlanItem } from './plan';

export const ROUND = 10;

export interface DrillQuestion {
  id: string;
  /** Topic id. */
  topic: string;
  number: number;
  text: string;
  answer: string;
}

/** What to drill: the critical list, everything, one section, or today's questions from the plan. */
export type DrillSet = { kind: 'critical' } | { kind: 'all' } | { kind: 'due' } | { kind: 'section'; slug: string } | { kind: 'plan'; item: PlanItem };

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

async function loadAll(track: string): Promise<{ id: string; topic: string }[]> {
  const module = await all[track]?.();
  const rows = (module?.default ?? []) as QuestionRow[];
  return rows.flatMap(([topic, questions]) => questions.map(([id]) => ({ id, topic })));
}

function shuffle<T>(items: T[]): T[] {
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
  const inSet = (topic: string) => set.kind !== 'section' || topic.startsWith(`${track}/${set.slug}/`);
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

  if (set.kind === 'plan') {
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
    // Critical questions of a section come before the rest of it.
    const first = set.kind === 'section' ? list.filter(({ id, topic }) => inSet(topic) && !state.cards[id]) : [];
    add(first, Math.max(picked.length, Math.ceil(size * 0.6)));
    add(fresh.sort(byNeed(state)));
    add(shuffle(every));
  }
  return picked;
}

function startOfToday() {
  return new Date().setHours(0, 0, 0, 0);
}
