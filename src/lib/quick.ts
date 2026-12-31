/** Picks the questions of a quick round: the quiz and the code questions, which the site marks. */
import { code, exercises, points, quiz, steps } from 'virtual:drill';
import { findPlatform } from '../content';
import type { ChoiceQuestion, CodeQuestion, QuickQuestion } from '../content/quiz';
import type { Exercise } from '../content/exercises';
import { stepId, type TopicStep } from '../content/steps';
import { ROUND, shuffle } from './drill';
import { dueCards, forgetQuick, getDrill, getQuick } from './storage';
import { WEAK_SHOWN, weakSections } from './weak';

/** `mix` is the critical list with some code in between. */
export type QuickSet = { kind: 'mix' | 'code' | 'due' | 'weak' } | { kind: 'section'; slug: string } | { kind: 'topic'; topic: string };

type Loader = () => Promise<{ default: unknown }>;

/** Loads a list once. A failed download must not stick: the next try should ask again. */
function once<T>(lists: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let list = lists.get(key);
  if (!list) {
    list = load();
    list.catch(() => lists.delete(key));
    lists.set(key, list);
  }
  return list;
}

function cached<T>(loaders: Record<string, Loader>, empty: T) {
  const lists = new Map<string, Promise<T>>();
  return (track: string): Promise<T> => once(lists, track, async () => ((await loaders[track]?.())?.default as T | undefined) ?? empty);
}

export const loadQuiz = cached<ChoiceQuestion[]>(quiz, []);
export const loadCode = cached<CodeQuestion[]>(code, []);
/** The points of a strong spoken answer, by the id of its question. */
export const loadPoints = cached<Record<string, string[]>>(points, {});

/** Too much for one file: the track's file holds a loader for each item, and the item comes in a second turn. */
function inTurns<T>(loaders: Record<string, Loader>, empty: T) {
  const tracks = cached<Record<string, Loader>>(loaders, {});
  const items = new Map<string, Promise<T>>();
  return (track: string, name: string): Promise<T> => once(items, `${track} ${name}`, async () => ((await (await tracks(track))[name]?.())?.default as T | undefined) ?? empty);
}

const stepsOf = inTurns<TopicStep[]>(steps, []);
/** The short steps of one topic, by its id. */
export const loadSteps = (topic: string) => stepsOf(topic.split('/')[0], topic);

/** One exercise of a track. */
export const loadExercise = inTurns<Exercise | null>(exercises, null);

/** Code questions in a mixed round of ten. */
const CODE_IN_MIX = 3;

/** One round of up to ten. Earlier misses that are due come first, then new questions, the most important first. */
export async function pickQuick(track: string, set: QuickSet, size = ROUND): Promise<QuickQuestion[]> {
  const state = getQuick();
  // Only the topics whose own step questions the reader has answered: they alone can be due.
  const answered = new Set(Object.entries(state.cards).flatMap(([id, card]) => (id.startsWith(stepId(track, '')) ? [card.topic] : [])));
  const [choices, codes, ...parts] = await Promise.all([loadQuiz(track), loadCode(track), ...[...answered].map(loadSteps)]);
  const every: QuickQuestion[] = [...choices, ...codes];
  // A question that was reworded or removed has a card that nothing can answer any more.
  // The questions of the short steps come back when they are due, but no other round asks them out of their place.
  const stepped = parts.flatMap((list) => list.map((step) => step.question));
  const known = new Map([...stepped, ...every].map((question) => [question.id, question]));
  const gone = Object.entries(state.cards).filter(([id, card]) => card.topic.startsWith(`${track}/`) && !known.has(id));
  if (gone.length) forgetQuick(gone.map(([id]) => id));

  const platform = findPlatform(track);
  const weak = set.kind === 'weak' && platform ? weakSections(platform, getDrill(), state).slice(0, WEAK_SHOWN).map(({ section }) => section.slug) : [];
  const inSet = (question: QuickQuestion) => {
    if (set.kind === 'code') return question.kind !== 'choice';
    if (set.kind === 'section') return question.topic.startsWith(`${track}/${set.slug}/`);
    if (set.kind === 'topic') return question.topic === set.topic;
    if (set.kind === 'weak') return weak.includes(question.topic.split('/')[1]);
    return true;
  };
  const due = dueCards(state, track).flatMap(([id]) => known.get(id) ?? []).filter(inSet);
  if (set.kind === 'due') return due.slice(0, size);

  // New ones first, then the ones answered longest ago. The sort is stable, so new questions keep their rank.
  const byNeed = (a: QuickQuestion, b: QuickQuestion) => (state.cards[a.id]?.at ?? 0) - (state.cards[b.id]?.at ?? 0);
  const back = due.slice(0, set.kind === 'topic' ? size : Math.ceil(size / 2));
  const rest = (list: QuickQuestion[]) => list.filter((question) => inSet(question) && !back.includes(question));
  const words = rest(choices).sort(byNeed);
  const snippets = shuffle(rest(codes)).sort(byNeed);
  if (set.kind === 'weak') {
    // A miss that isn't due yet is still the best thing to ask about a weak spot.
    const missed = (question: QuickQuestion) => (state.cards[question.id]?.first === 'missed' ? 0 : 1);
    words.sort((a, b) => missed(a) - missed(b));
  }
  const room = size - back.length;
  const inCode = set.kind === 'code' ? room : Math.max(0, CODE_IN_MIX - back.filter(({ kind }) => kind !== 'choice').length);
  const taken = snippets.slice(0, Math.min(room, set.kind === 'mix' ? inCode : Math.max(inCode, room - words.length)));
  return spread([...back.filter(({ kind }) => kind === 'choice'), ...words.slice(0, room - taken.length)], [...back.filter(({ kind }) => kind !== 'choice'), ...taken]);
}

/** Puts the code questions evenly between the others, never first when there is a choice. */
function spread(words: QuickQuestion[], snippets: QuickQuestion[]): QuickQuestion[] {
  if (!words.length) return snippets;
  const step = (words.length + snippets.length) / (snippets.length || 1);
  const result: QuickQuestion[] = [...words];
  snippets.forEach((question, index) => result.splice(Math.min(result.length, Math.max(1, Math.round(step * (index + 0.6)))), 0, question));
  return result;
}
