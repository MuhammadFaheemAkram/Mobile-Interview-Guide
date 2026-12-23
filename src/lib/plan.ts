/**
 * Plan by days left. Everything here is plain arithmetic on the manifest: which pieces fit the hours
 * the reader has, most important first, and on which day each one goes.
 */
import { findPlatform, mustKnowTopics, topicsOf } from '../content';
import type { Platform, Topic } from '../content/types';
import { today } from './day';
import type { DrillState } from './storage';

export type PlanKind = 'read' | 'case' | 'rapid' | 'puzzles' | 'stories' | 'drill';

export interface PlanItem {
  id: string;
  kind: PlanKind;
  minutes: number;
  topic?: string;
  view?: 'short' | 'full';
  /** Critical questions of a drill. */
  questions?: string[];
  /** How many questions the drill asks in all; the rest are earlier misses and other questions. */
  count?: number;
}

export interface PlanDay {
  day: number;
  items: PlanItem[];
  /** Planned time, counting only this day's part of a read that runs into the next one. */
  minutes: number;
  /** Id of an item that started on an earlier day and runs into this one. */
  carry?: string;
}

export interface Plan {
  version: 1;
  track: string;
  /** Time in ms. Work done after this moment counts for the plan. */
  created: number;
  interview: number;
  hours: number;
  days: PlanDay[];
  left: PlanLeft;
  /** Items ticked by hand, by id. */
  ticks: Record<string, number>;
  /** Items finished before the plan was last spread over the days left. */
  finished: number;
}

/** What did not fit, so the reader knows. */
export interface PlanLeft {
  topics: string[];
  shortOnly: string[];
  questions: number;
  items: PlanKind[];
}

export type PlanShape = 'day' | 'sprint' | 'weeks' | 'month';

export const MINUTES_PER_QUESTION = 2;
export const HOUR_CHOICES = [1, 2, 3, 4, 6, 8];
export const DAY_CHOICES: [days: number, label: string][] = [
  [1, 'Tomorrow'],
  [2, '2 days'],
  [3, '3 days'],
  [4, '4 days'],
  [7, '1 week'],
  [14, '2 weeks'],
  [30, 'A month'],
];

export function shapeOf(days: number): PlanShape {
  if (days <= 1) return 'day';
  if (days <= 4) return 'sprint';
  if (days <= 20) return 'weeks';
  return 'month';
}

export const SHAPE_TEXT: Record<PlanShape, string> = {
  day: 'The questions most likely to come up, your opening story, the rapid-fire page and one design case in outline.',
  sprint: 'Must-know topics in short form, critical questions every day, then design cases, puzzles and your own stories.',
  weeks: 'Must-know topics in full, the other topics in short form, and a drill every day.',
  month: 'The whole track in order, with a drill every day.',
};

interface Candidate {
  kind: PlanKind | 'upgrade';
  minutes: number;
  topic?: Topic;
  questions?: string[];
  /** Fills spare time, so nobody needs to hear that it was left out. */
  extra?: boolean;
  /** A design case to work through, not only to talk through in outline. */
  practise?: boolean;
}

export interface PlanInput {
  track: string;
  interview: number;
  hours: number;
  /** Set when an existing plan is spread again: work done since then is skipped. */
  created?: number;
  finished?: number;
  ticks?: Record<string, number>;
}

const shortMinutes = (topic: Topic) => topic.short ?? topic.minutes;

function candidatesFor(platform: Platform, shape: PlanShape, minutesPerDay: number, skip: (id: string) => boolean): Candidate[] {
  const { pages } = platform;
  const special = new Set([pages.rapid, pages.puzzles, pages.stories, ...pages.cases]);
  const byId = new Map(topicsOf(platform).map((ref) => [ref.topic.id, ref]));
  const must = mustKnowTopics(platform).map((ref) => ref.topic);
  const others = [...byId.values()]
    .filter(({ topic, section }) => topic.mustKnow === undefined && !special.has(topic.id) && (shape === 'month' || section.slug !== 'start-here'))
    .map((ref) => ref.topic)
    // Pages with critical questions come first; the sort keeps track order between equals.
    .sort((a, b) => (b.critical?.length ?? 0) - (a.critical?.length ?? 0));

  const read = (topic: Topic, extra = false): Candidate => ({ kind: 'read', topic, minutes: shortMinutes(topic), extra });
  const upgrade = (topic: Topic, extra = false): Candidate => ({ kind: 'upgrade', topic, minutes: topic.minutes - shortMinutes(topic), extra });
  const drill = (from: number, to: number): Candidate[] => {
    const chunks: Candidate[] = [];
    for (let start = from; start < to; start += 10) {
      const questions = platform.critical.slice(start, Math.min(start + 10, to)).map(([id]) => id).filter((id) => !skip(id));
      if (questions.length) chunks.push({ kind: 'drill', questions, minutes: questions.length * MINUTES_PER_QUESTION });
    }
    return chunks;
  };
  const page = (kind: PlanKind, id: string | undefined, minutes: (topic: Topic) => number): Candidate[] => {
    const topic = id ? byId.get(id)?.topic : undefined;
    return topic ? [{ kind, topic, minutes: minutes(topic) }] : [];
  };

  const boxed = Math.round(minutesPerDay * 0.6);
  const rapid = page('rapid', pages.rapid, (topic) => Math.min(topic.minutes, 45, boxed));
  const stories = page('stories', pages.stories, () => Math.min(shape === 'day' ? 15 : 30, boxed));
  const puzzles = page('puzzles', pages.puzzles, () => Math.min(45, boxed));
  const outline = (id: string | undefined) => page('case', id, (topic) => shortMinutes(topic) + 10);
  const timed = (id: string | undefined) => Boolean(id && byId.get(id)?.topic.round);
  // A timed round takes 45 minutes and the scoring after it, however short the day is.
  const practice = (id: string | undefined): Candidate[] =>
    page('case', id, () => (timed(id) ? 60 : Math.min(45, boxed))).map((item) => ({ ...item, practise: true }));
  const [first, second] = pages.cases;

  let list: Candidate[];
  if (shape === 'day') {
    list = [...drill(0, 20), ...stories, ...rapid, ...drill(20, 40), ...outline(first), ...must.map((topic) => read(topic, true))];
  } else if (shape === 'sprint') {
    list = [
      ...drill(0, 40),
      ...must.slice(0, 8).map((topic) => read(topic)),
      ...stories,
      ...rapid,
      ...(timed(first) && minutesPerDay >= 120 ? practice(first) : outline(first)),
      ...must.slice(8).map((topic) => read(topic)),
      ...drill(40, 70),
      ...outline(second),
      ...puzzles,
      ...drill(70, 100),
      ...must.map((topic) => upgrade(topic, true)),
    ];
  } else if (shape === 'weeks') {
    list = [
      ...must.map((topic) => read(topic)),
      ...stories,
      ...rapid,
      ...practice(first),
      ...others.map((topic) => read(topic)),
      ...puzzles,
      ...practice(second),
      ...must.map((topic) => upgrade(topic)),
      ...others.map((topic) => upgrade(topic, true)),
    ];
  } else {
    list = [
      ...must.map((topic) => read(topic)),
      ...stories,
      ...rapid,
      ...practice(first),
      ...practice(second),
      ...puzzles,
      ...others.map((topic) => read(topic)),
      ...must.map((topic) => upgrade(topic)),
      ...others.map((topic) => upgrade(topic)),
    ];
  }
  return list.filter((item) => {
    if (item.kind === 'drill') return true;
    if (item.kind === 'read' || item.kind === 'upgrade') return item.minutes > 0 && !skip(`read:${item.topic!.id}`);
    return !skip(`${item.kind}:${item.topic!.id}`);
  });
}

/** Works out the plan. `skip` says which items and questions are done already. */
export function buildPlan(input: PlanInput, skip: (id: string) => boolean = () => false): Plan | null {
  const platform = findPlatform(input.track);
  if (!platform) return null;
  const start = today();
  const count = Math.max(1, input.interview - start);
  const shape = shapeOf(count);
  const perDay = input.hours * 60;
  const candidates = candidatesFor(platform, shape, perDay, skip);
  const critical = platform.critical.filter(([id]) => !skip(id));

  // Longer plans drill every day, so their questions come off the top of each day.
  const daily = shape === 'weeks' || shape === 'month';
  let drillSize = Math.max(10, Math.ceil(critical.length / count));
  if (drillSize * MINUTES_PER_QUESTION > perDay * 0.4) drillSize = 10;
  let budget = count * perDay - (daily ? count * drillSize * MINUTES_PER_QUESTION : 0);

  // Most important first: take what still fits.
  const taken = new Set<Candidate>();
  const full = new Set<string>();
  const kept = new Set<string>();
  for (const item of candidates) {
    if (item.kind === 'upgrade' && !kept.has(item.topic!.id)) continue;
    if (item.minutes > budget + 5) continue;
    budget -= item.minutes;
    taken.add(item);
    if (item.kind === 'read') kept.add(item.topic!.id);
    if (item.kind === 'upgrade') full.add(item.topic!.id);
  }

  const missed = candidates.filter((item) => !taken.has(item) && !item.extra);
  const questions = daily
    ? critical.slice(0, drillSize * count).map(([id]) => id)
    : [...taken].flatMap((item) => (item.kind === 'drill' ? item.questions! : []));
  const wanted = daily ? critical.length : candidates.reduce((sum, item) => sum + (item.kind === 'drill' ? item.questions!.length : 0), 0);
  const left: PlanLeft = {
    topics: missed.filter((item) => item.kind === 'read').map((item) => item.topic!.id),
    shortOnly: missed.filter((item) => item.kind === 'upgrade' && kept.has(item.topic!.id)).map((item) => item.topic!.id),
    questions: wanted - questions.length,
    items: missed.filter((item) => !['read', 'upgrade', 'drill'].includes(item.kind)).map((item) => item.kind as PlanKind),
  };

  // Lay it out. Each day keeps room for its drill, then the special pages, then reading.
  const days: PlanDay[] = Array.from({ length: count }, (_, index) => ({ day: start + index, items: [], minutes: 0 }));
  const share = daily ? drillSize : Math.ceil(questions.length / count);
  const free = days.map((_, index) => perDay - (daily ? share : Math.max(0, Math.min(share, questions.length - index * share))) * MINUTES_PER_QUESTION);
  const last = count - 1;
  const special = [...taken].filter((item) => !['read', 'upgrade', 'drill'].includes(item.kind));
  const extras: PlanItem[][] = days.map(() => []);
  for (const item of special) {
    let best = last;
    if (item.kind !== 'rapid' && last > 0) {
      // The day before last with the most room, so practice comes after some reading.
      best = last - 1;
      for (let index = last - 2; index >= 0; index--) if (free[index] > free[best] + 1) best = index;
    }
    free[best] -= item.minutes;
    extras[best].push({ id: `${item.kind}:${item.topic!.id}`, kind: item.kind as PlanKind, topic: item.topic!.id, minutes: item.minutes, view: item.kind === 'case' && !item.practise ? 'short' : 'full' });
  }

  // Practise the likelier design case first, if both days have room for the change.
  const caseDays = platform.pages.cases.map((id) => extras.findIndex((items) => items.some((item) => item.topic === id)));
  if (caseDays.length === 2 && caseDays[1] >= 0 && caseDays[0] > caseDays[1]) {
    const [a, b] = caseDays.map((index) => extras[index].findIndex((item) => item.kind === 'case'));
    const [first, second] = [extras[caseDays[0]][a], extras[caseDays[1]][b]];
    const more = first.minutes - second.minutes;
    if (free[caseDays[1]] - more >= -5 && free[caseDays[0]] + more >= -5) {
      [extras[caseDays[0]][a], extras[caseDays[1]][b]] = [second, first];
      free[caseDays[0]] += more;
      free[caseDays[1]] -= more;
    }
  }

  const reading = [...taken].filter((item) => item.kind === 'read').map((item) => item.topic!);
  for (const { topic, minutes, view } of readingOrder(platform, shape, reading, full)) {
    const item: PlanItem = { id: `read:${topic.id}`, kind: 'read', topic: topic.id, minutes, view };
    placeReading(item, days, free);
  }
  days.forEach((day, index) => {
    day.minutes = perDay - free[index];
    day.items.push(...extras[index]);
  });

  // Give each day the questions of the topics it has covered, then the most important of the rest.
  const topicOf = new Map(platform.critical.map(([id, topic]) => [id, `${platform.id}/${topic}`]));
  const covered = new Set<string>();
  const pool = [...questions];
  for (const day of days) {
    day.items.forEach((item) => item.topic && covered.add(item.topic));
    const pick = pool.filter((id) => covered.has(topicOf.get(id)!)).slice(0, share);
    for (const id of pool) {
      if (pick.length >= share) break;
      if (!pick.includes(id)) pick.push(id);
    }
    pick.forEach((id) => pool.splice(pool.indexOf(id), 1));
    const size = daily ? share : pick.length;
    if (size === 0) continue;
    const item: PlanItem = { id: `drill:${day.day}`, kind: 'drill', questions: pick, count: size, minutes: size * MINUTES_PER_QUESTION };
    // With one day left the drill is the plan, so it comes first. Otherwise it follows the reading.
    if (shape === 'day') day.items.unshift(item);
    else day.items.push(item);
  }

  return {
    version: 1,
    track: platform.id,
    created: input.created ?? Date.now(),
    interview: input.interview,
    hours: input.hours,
    days,
    left,
    ticks: input.ticks ?? {},
    finished: input.finished ?? 0,
  };
}

function readingOrder(platform: Platform, shape: PlanShape, topics: Topic[], full: Set<string>) {
  const position = new Map(topicsOf(platform).map((ref, index) => [ref.topic.id, index]));
  const ordered = [...topics];
  if (shape === 'month') {
    ordered.sort((a, b) => position.get(a.id)! - position.get(b.id)!);
  } else if (shape === 'weeks') {
    // Section by section, starting with the section that holds the most important topic.
    const best = new Map<string, number>();
    for (const section of platform.sections) {
      best.set(section.slug, Math.min(...section.topics.map((topic) => topic.mustKnow ?? 900)));
    }
    const sectionOf = (topic: Topic) => topic.id.split('/')[1];
    ordered.sort((a, b) => best.get(sectionOf(a))! - best.get(sectionOf(b))! || position.get(a.id)! - position.get(b.id)!);
  } else {
    ordered.sort((a, b) => (a.mustKnow ?? 900) - (b.mustKnow ?? 900));
  }
  return ordered.map((topic) => {
    const view: 'short' | 'full' = full.has(topic.id) || topic.short === undefined ? 'full' : 'short';
    return { topic, view, minutes: view === 'full' ? topic.minutes : shortMinutes(topic) };
  });
}

/** Puts one item on the first day with room. A long read may start today and finish tomorrow. */
function placeReading(item: PlanItem, days: PlanDay[], free: number[]) {
  let from = 0;
  // Reading goes in order: never before the day the previous item landed on.
  for (let index = days.length - 1; index >= 0; index--) {
    if (days[index].items.length || days[index].carry) {
      from = index;
      break;
    }
  }
  for (let index = from; index < days.length; index++) {
    if (free[index] + 5 >= item.minutes) {
      days[index].items.push(item);
      free[index] -= item.minutes;
      return;
    }
    if (free[index] >= 15 && index < days.length - 1) {
      let rest = item.minutes - free[index];
      free[index] = 0;
      days[index].items.push(item);
      for (let next = index + 1; rest > 0 && next < days.length; next++) {
        if (free[next] <= 0) continue;
        const part = Math.min(rest, free[next]);
        free[next] -= part;
        rest -= part;
        days[next].carry = item.id;
      }
      return;
    }
  }
  let best = 0;
  free.forEach((minutes, index) => {
    if (minutes > free[best]) best = index;
  });
  days[best].items.push(item);
  free[best] -= item.minutes;
}

// ---- Reading a plan back --------------------------------------------------------------------

export type Done = Record<string, number>;

export function itemDone(plan: Plan, item: PlanItem, done: Done, drill: DrillState): boolean {
  if (plan.ticks[item.id]) return true;
  if (item.kind !== 'drill') return (done[item.topic!] ?? 0) >= plan.created;
  return drillProgress(plan, item, drill) >= (item.count ?? 0);
}

export const drillDay = (item: PlanItem) => Number(item.id.split(':')[1]);

/**
 * How many of a drill's questions are answered. Its own questions count whenever they were answered. A
 * drill can also keep room for returning misses, and other answers from its day onward fill only that room.
 */
export function drillProgress(plan: Plan, item: PlanItem, drill: DrillState): number {
  const own = item.questions!.filter((id) => (drill.cards[id]?.at ?? 0) >= plan.created).length;
  const size = item.count ?? 0;
  const room = Math.max(0, size - item.questions!.length);
  const since = Object.entries(drill.log).reduce((sum, [day, answers]) => (Number(day) >= drillDay(item) ? sum + answers : sum), 0);
  return Math.min(size, own + Math.min(room, Math.max(0, since - own)));
}

export function planStatus(plan: Plan, done: Done, drill: DrillState) {
  const now = today();
  const items = plan.days.flatMap((day) => day.items);
  const isDone = (item: PlanItem) => itemDone(plan, item, done, drill);
  const finished = plan.finished + items.filter(isDone).length;
  const current = plan.days.find((day) => day.day === now);
  const late = plan.days.filter((day) => day.day < now).flatMap((day) => day.items).filter((item) => !isDone(item));
  const open = (current?.items ?? []).filter((item) => !isDone(item));
  return {
    now,
    daysLeft: plan.interview - now,
    finished,
    total: plan.finished + items.length,
    current,
    late,
    open,
    minutesLeft: Math.min(current?.minutes ?? 0, open.reduce((sum, item) => sum + item.minutes, 0)),
    next: open[0] ?? late[0],
  };
}

/** Spreads everything unfinished over the days left. Also used when the date or the hours change. */
export function respread(plan: Plan, done: Done, drill: DrillState, change: Partial<Pick<Plan, 'interview' | 'hours'>> = {}): Plan | null {
  const items = plan.days.flatMap((day) => day.items);
  const finished = items.filter((item) => itemDone(plan, item, done, drill));
  const ids = new Set(finished.map((item) => item.id));
  const skip = (id: string) => {
    if (id.startsWith('read:')) return ids.has(id) || (done[id.slice(5)] ?? 0) >= plan.created;
    if (id.includes(':')) return ids.has(id) || Boolean(plan.ticks[id]) || (done[id.slice(id.indexOf(':') + 1)] ?? 0) >= plan.created;
    return (drill.cards[id]?.at ?? 0) >= plan.created;
  };
  return buildPlan(
    {
      track: plan.track,
      interview: change.interview ?? plan.interview,
      hours: change.hours ?? plan.hours,
      created: plan.created,
      finished: plan.finished + finished.length,
      // Today's drill keeps its id, so its old tick must not carry over.
      ticks: Object.fromEntries(Object.entries(plan.ticks).filter(([id]) => !id.startsWith('drill:'))),
    },
    skip,
  );
}
