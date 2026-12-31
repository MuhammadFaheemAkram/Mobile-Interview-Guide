/** Picks the questions of a quick round: the quiz and the code questions, which the site marks. */
import { code, points, quiz, steps } from 'virtual:drill';
import { findPlatform } from '../content';
import type { ChoiceQuestion, CodeQuestion, QuickQuestion } from '../content/quiz';
import type { TopicStep } from '../content/steps';
import { ROUND, shuffle } from './drill';
import { dueCards, forgetQuick, getDrill, getQuick } from './storage';
import { WEAK_SHOWN, weakSections } from './weak';

/** `mix` is the critical list with some code in between. */
export type QuickSet = { kind: 'mix' | 'code' | 'due' | 'weak' } | { kind: 'section'; slug: string } | { kind: 'topic'; topic: string };

/** Loads a list of a track once. A failed download must not stick: the next try should ask again. */
function cached<T>(loaders: Record<string, () => Promise<{ default: unknown }>>, empty: T) {
  const lists = new Map<string, Promise<T>>();
  return (track: string): Promise<T> => {
    let list = lists.get(track);
    if (!list) {
      list = Promise.resolve(loaders[track]?.()).then((module) => (module?.default as T | undefined) ?? empty);
      list.catch(() => lists.delete(track));
      lists.set(track, list);
    }
    return list;
  };
}

export const loadQuiz = cached<ChoiceQuestion[]>(quiz, []);
export const loadCode = cached<CodeQuestion[]>(code, []);
/** The points of a strong spoken answer, by the id of its question. */
export const loadPoints = cached<Record<string, string[]>>(points, {});

/** The short steps of a track's topics, by topic id. */
export const loadSteps = cached<Record<string, TopicStep[]>>(steps, {});

/** Code questions in a mixed round of ten. */
const CODE_IN_MIX = 3;

/** One round of up to ten. Earlier misses that are due come first, then new questions, the most important first. */
export async function pickQuick(track: string, set: QuickSet, size = ROUND): Promise<QuickQuestion[]> {
  const [choices, codes, parts] = await Promise.all([loadQuiz(track), loadCode(track), loadSteps(track)]);
  const every: QuickQuestion[] = [...choices, ...codes];
  const state = getQuick();
  // A question that was reworded or removed has a card that nothing can answer any more.
  // The questions of the short steps come back when they are due, but no other round asks them out of their place.
  const stepped = Object.values(parts).flatMap((list) => list.map((step) => step.question));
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
