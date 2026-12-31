/** What a returning reader sees first: what is due, where they stopped, and the days they practised. */
import { cases, findPath, findTopic, platforms } from '../content';
import type { CaseSummary } from '../content/cases';
import type { ExerciseSummary } from '../content/exercises';
import type { Platform, TopicRef } from '../content/types';
import type { QuickQuestion } from '../content/quiz';
import { dayOf, today } from './day';
import { pickQuick } from './quick';
import { dueCards, getDrill, getLastRead, getMyPath, getPlan, getQuick, useAttempts, useCases, useDone, useDrill, useLastRead, useMyPath, usePlan, useQuick, useSaved, useStepProgress, useStories, type DrillState, type MyPath, type StepProgress } from './storage';
import type { Plan } from './plan';

/** About five minutes of quick questions. */
export const MIX = 7;
/** Of those, how many may be old ones while there are new ones to ask. */
const DUE_IN_MIX = 5;
/** More tracks than this in one mix and none of them moves. */
const TRACKS_IN_MIX = 3;

/** The tracks the reader works on, the one with the interview first, then the last answered. */
export function followedTracks(plan: Plan | null, drill: DrillState, quick: DrillState, lastRead: Record<string, string>, path: MyPath | null): Platform[] {
  const answered = new Map<string, number>();
  for (const card of [drill, quick].flatMap(({ cards }) => Object.values(cards))) {
    const track = card.topic.split('/')[0];
    answered.set(track, Math.max(card.at, answered.get(track) ?? 0));
  }
  const recent = [...answered].sort((a, b) => b[1] - a[1]).map(([track]) => track);
  const ids = new Set([...(plan ? [plan.track] : []), ...recent, ...(findPath(path?.slug)?.tracks ?? []), ...Object.keys(lastRead)]);
  return [...ids].flatMap((id) => platforms.find((platform) => platform.id === id && platform.critical.length > 0) ?? []).slice(0, TRACKS_IN_MIX);
}

/** The same outside a component, as it stands now. */
export const followedNow = (): Platform[] => followedTracks(getPlan(), getDrill(), getQuick(), getLastRead(), getMyPath());

export function useFollowedTracks(): Platform[] {
  return followedTracks(usePlan(), useDrill(), useQuick(), useLastRead(), useMyPath());
}

/** Quick questions from several tracks: the ones that are due anywhere, then new ones from the followed tracks in turn. */
export async function pickMix(tracks: readonly Platform[], size = MIX): Promise<QuickQuestion[]> {
  const waiting = platforms.filter((platform) => dueCards(getQuick(), platform.id).length > 0);
  const lists = await Promise.all(waiting.map((platform) => pickQuick(platform.id, { kind: 'due' }, size)));
  const { cards } = getQuick();
  const due = lists.flat().sort((a, b) => cards[a.id].due - cards[b.id].due || cards[a.id].at - cards[b.id].at);
  const fresh = (await Promise.all(tracks.map((platform) => pickQuick(platform.id, { kind: 'mix' })))).map((list) => list.filter((question) => !due.some((other) => other.id === question.id)));
  const more: QuickQuestion[] = [];
  for (let turn = 0; more.length < size && fresh.some((list) => list.length > turn); turn += 1) more.push(...fresh.flatMap((list) => list[turn] ?? []));
  const back = due.slice(0, Math.max(DUE_IN_MIX, size - more.length));
  return [...back, ...more].slice(0, size);
}

/** The seven days of this week, Monday first, and whether the reader answered a question or finished a topic on each. */
export function practisedWeek(done: Record<string, number>, ...logs: Record<string, number>[]): { day: number; practised: boolean }[] {
  const now = today();
  const monday = now - ((now + 3) % 7);
  const finished = new Set(Object.values(done).map((at) => dayOf(at)));
  return Array.from({ length: 7 }, (_, index) => monday + index).map((day) => ({ day, practised: finished.has(day) || logs.some((log) => (log[day] ?? 0) > 0) }));
}

export function useWeek() {
  const done = useDone();
  const attempts = useAttempts();
  const solved = Object.fromEntries(Object.entries(attempts).flatMap(([id, { solved }]) => (solved ? [[`code:${id}`, solved]] : [])));
  return practisedWeek({ ...done, ...solved }, useDrill().log, useQuick().log);
}

/** The topic whose steps were touched last and aren't finished. */
export function openSteps(progress: Record<string, StepProgress>, done: Record<string, number>): { ref: TopicRef; step: number; of: number } | undefined {
  return Object.entries(progress)
    .sort((a, b) => b[1].at - a[1].at)
    .flatMap(([id, { step }]) => {
      const ref = findTopic(id);
      const of = ref?.topic.steps?.[0] ?? 0;
      return ref && !done[id] && of && step > 0 && step <= of ? [{ ref, step, of }] : [];
    })[0];
}

export function useOpenSteps() {
  return openSteps(useStepProgress(), useDone());
}

/** The exercise that the reader changed last and hasn't solved. */
export function useOpenExercise(): { platform: Platform; exercise: ExerciseSummary } | undefined {
  const attempts = useAttempts();
  return Object.entries(attempts)
    .filter(([, { solved }]) => !solved)
    .sort((a, b) => b[1].at - a[1].at)
    .flatMap(([id]) => {
      const [track, name] = id.split('/');
      const platform = platforms.find((item) => item.id === track);
      const exercise = platform?.exercises.find((item) => item.id === name);
      return platform && exercise ? [{ platform, exercise }] : [];
    })[0];
}

/** The case that the reader is in the middle of. */
export function useOpenCase(): CaseSummary | undefined {
  const ways = useCases();
  return cases.filter(({ id }) => ways[id]?.picks.length && !ways[id].ended).sort((a, b) => ways[b.id].at - ways[a.id].at)[0];
}

/** False on a first visit: then the page has to say what the site is. */
export function useReturning(): boolean {
  const done = useDone();
  const drill = useDrill();
  const quick = useQuick();
  const lastRead = useLastRead();
  const path = useMyPath();
  const attempts = useAttempts();
  const ways = useCases();
  const saved = useSaved();
  const stories = useStories();
  return path !== null || [attempts, ways, saved, stories, done, drill.cards, quick.cards, lastRead].some((record) => Object.keys(record).length > 0);
}
