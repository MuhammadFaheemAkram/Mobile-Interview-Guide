/**
 * Plan by days left. Everything here is plain arithmetic on the manifest: which pieces fit the hours
 * the reader has, most important first, and on which day each one goes.
 */
import { findPlatform, findTopic, joinedBy, mustKnowTopics, topicsOf } from '../content';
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
/** 45 minutes on the clock, then the scoring. */
export const ROUND_MINUTES = 60;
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
  /** Only worth its time next to a design case. */
  withCase?: boolean;
  /** Only when everything before it fits. */
  spare?: boolean;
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

const SYSTEM_DESIGN = 'system-design';
const AI_TRACK = 'ai-engineering';

/** What a mobile plan takes from the System Design track. */
interface Design {
  method: Topic;
  /** Building blocks, most important first. */
  blocks: Topic[];
  /** Cases that no page of the platform covers. */
  more: Topic[];
  /** A platform's own case, by id, and the case that joins it with the server. */
  joined: Map<string, Topic>;
  /** The other way round: joined case to the platform's own. */
  own: Map<string, string>;
}

/** Senior mobile interviews ask for the app and its server, so mobile plans cover both. Other tracks plan alone. */
export function designFor(platform: Platform): Design | undefined {
  const track = platform.group === 'Mobile' ? findPlatform(SYSTEM_DESIGN) : undefined;
  if (!track) return undefined;
  const [method, ...blocks] = mustKnowTopics(track).map((ref) => ref.topic).filter((topic) => !topic.round);
  if (!method) return undefined;
  const joined = new Map<string, Topic>();
  for (const { topic } of topicsOf(platform)) {
    const [match] = joinedBy(topic.id);
    if (match) joined.set(topic.id, match.topic);
  }
  const own = new Map([...joined].map(([id, topic]) => [topic.id, id]));
  const more = topicsOf(track).map((ref) => ref.topic).filter((topic) => topic.round && !own.has(topic.id));
  return { method, blocks, more, joined, own };
}

/** Pages of the AI track that a mobile plan takes too, most important first. The track's `_must-know.yaml` lists them. */
export function aiPagesFor(platform: Platform): Topic[] {
  if (platform.group !== 'Mobile') return [];
  return (findPlatform(AI_TRACK)?.pages.mobile ?? []).flatMap((id) => findTopic(id)?.topic ?? []);
}

/** The design cases to practise, the likelier one first. */
const casesOf = (platform: Platform, design: Design | undefined) => platform.pages.cases.map((id) => design?.joined.get(id)?.id ?? id);

function candidatesFor(platform: Platform, design: Design | undefined, shape: PlanShape, minutesPerDay: number, skip: (id: string) => boolean): Candidate[] {
  const { pages } = platform;
  const special = new Set([pages.rapid, pages.puzzles, pages.stories, ...pages.cases]);
  const byId = new Map(topicsOf(platform).map((ref) => [ref.topic.id, ref]));
  const find = (id: string) => byId.get(id)?.topic ?? [...(design?.joined.values() ?? [])].find((topic) => topic.id === id);
  const must = mustKnowTopics(platform).map((ref) => ref.topic);
  const others = [...byId.values()]
    .filter(({ topic, section }) => topic.mustKnow === undefined && !special.has(topic.id) && (shape === 'month' || section.slug !== 'start-here'))
    .map((ref) => ref.topic)
    // Pages with critical questions come first; the sort keeps track order between equals.
    .sort((a, b) => (b.critical?.length ?? 0) - (a.critical?.length ?? 0))
    // The joined case links to the platform's own page, so a plan holds one of the two.
    .map((topic) => design?.joined.get(topic.id) ?? topic);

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
    const topic = id ? find(id) : undefined;
    return topic ? [{ kind, topic, minutes: minutes(topic) }] : [];
  };

  const boxed = Math.round(minutesPerDay * 0.6);
  const rapid = page('rapid', pages.rapid, (topic) => Math.min(topic.minutes, 45, boxed));
  const stories = page('stories', pages.stories, () => Math.min(shape === 'day' ? 15 : 30, boxed));
  const puzzles = page('puzzles', pages.puzzles, () => Math.min(45, boxed));
  const outline = (id: string | undefined) => page('case', id, (topic) => shortMinutes(topic) + 10);
  // In a mobile plan the round shares the day with a drill, so a one-hour day has no room for it.
  const timed = (id: string | undefined) => Boolean(id && find(id)?.round && (!design || minutesPerDay >= 120));
  // A timed round takes 45 minutes and the scoring after it.
  const practice = (id: string | undefined): Candidate[] =>
    page('case', id, () => (timed(id) ? ROUND_MINUTES : Math.min(45, boxed))).map((item) => ({ ...item, practise: true }));
  const [first, second] = casesOf(platform, design);
  const roundInSprint = timed(first) && minutesPerDay >= (design ? 240 : 120);

  const method = design ? [read(design.method)] : [];
  const methodWithCase = method.map((item): Candidate => ({ ...item, extra: true, withCase: true }));
  const methodFull = design ? [upgrade(design.method)] : [];
  const blocks = design?.blocks ?? [];
  const ai = aiPagesFor(platform);
  const more = (design?.more ?? []).map((topic): Candidate => ({ ...read(topic, true), spare: true }));

  let list: Candidate[];
  if (shape === 'day') {
    list = [...drill(0, 20), ...stories, ...rapid, ...drill(20, 40), ...outline(first), ...methodWithCase, ...must.map((topic) => read(topic, true))];
  } else if (shape === 'sprint') {
    list = [
      ...drill(0, 40),
      ...must.slice(0, 8).map((topic) => read(topic)),
      ...stories,
      ...rapid,
      ...(roundInSprint ? practice(first) : outline(first)),
      ...methodWithCase,
      ...must.slice(8).map((topic) => read(topic)),
      ...drill(40, 70),
      ...outline(second),
      ...puzzles,
      ...drill(70, 100),
      ...(minutesPerDay >= 240 ? [...ai.slice(0, 1), ...blocks, ...ai.slice(1)].map((topic) => read(topic, true)) : []),
      ...must.map((topic) => upgrade(topic, true)),
    ];
  } else if (shape === 'weeks') {
    list = [
      ...must.map((topic) => read(topic)),
      ...stories,
      ...rapid,
      ...method,
      ...practice(first),
      ...blocks.slice(0, 4).map((topic) => read(topic)),
      ...ai.slice(0, 2).map((topic) => read(topic)),
      ...others.map((topic) => read(topic)),
      ...[...blocks.slice(4), ...ai.slice(2)].map((topic) => read(topic)),
      ...puzzles,
      ...practice(second),
      ...methodFull,
      ...must.map((topic) => upgrade(topic)),
      ...[...blocks, ...ai, ...others].map((topic) => upgrade(topic, true)),
      ...more,
    ];
  } else {
    list = [
      ...must.map((topic) => read(topic)),
      ...stories,
      ...rapid,
      ...method,
      ...practice(first),
      ...practice(second),
      ...puzzles,
      ...[...blocks, ...ai, ...others].map((topic) => read(topic)),
      ...methodFull,
      ...[...must, ...blocks, ...ai, ...others].map((topic) => upgrade(topic)),
      ...more,
    ];
  }
  return list.filter((item) => {
    if (item.kind === 'drill') return true;
    const kind = item.kind === 'upgrade' ? 'read' : item.kind;
    if (kind === 'read' && item.minutes <= 0) return false;
    // A plan made before the joined cases came in may have the platform's own page ticked.
    const own = design?.own.get(item.topic!.id);
    return !skip(`${kind}:${item.topic!.id}`) && !(own && skip(`${kind}:${own}`));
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
  const design = designFor(platform);
  const candidates = candidatesFor(platform, design, shape, perDay, skip);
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
  let skipped = false;
  for (const item of candidates) {
    if (item.kind === 'upgrade' && !kept.has(item.topic!.id)) continue;
    if (item.withCase && ![...taken].some(({ kind }) => kind === 'case')) continue;
    if (item.minutes > budget + 5 || (item.spare && skipped)) {
      skipped = true;
      continue;
    }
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
      if (free[best] + 5 < item.minutes && free[last] > free[best]) best = last;
    }
    free[best] -= item.minutes;
    extras[best].push({ id: `${item.kind}:${item.topic!.id}`, kind: item.kind as PlanKind, topic: item.topic!.id, minutes: item.minutes, view: item.kind === 'case' && !item.practise ? 'short' : 'full' });
  }

  // Practise the likelier design case first, if both days have room for the change.
  const caseDays = casesOf(platform, design).map((id) => extras.findIndex((items) => items.some((item) => item.topic === id)));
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

  const reading = readingOrder(
    platform,
    design,
    shape,
    [...taken].filter((item) => item.kind === 'read').map((item) => item.topic!),
    full,
  );
  const readItem = ({ topic, minutes, view }: (typeof reading)[number]): PlanItem => ({ id: `read:${topic.id}`, kind: 'read', topic: topic.id, minutes, view });
  // The 45-minute method comes right before the first case that uses it.
  const method = reading.findIndex(({ topic }) => topic === design?.method);
  const caseDay = extras.findIndex((items) => items.some((item) => item.kind === 'case'));
  if (method >= 0 && caseDay >= 0) {
    const [entry] = reading.splice(method, 1);
    if (free[caseDay] + 5 < entry.minutes) Object.assign(entry, { view: 'short', minutes: shortMinutes(entry.topic) });
    free[caseDay] -= entry.minutes;
    const items = extras[caseDay];
    items.splice(items.findIndex((item) => item.kind === 'case'), 0, readItem(entry));
  }
  for (const entry of reading) {
    const item = readItem(entry);
    if (placeReading(item, days, free)) continue;
    // No day has room for the full page, so the day with the most time gets the short one.
    if (item.view === 'full' && entry.topic.short !== undefined) {
      Object.assign(item, { view: 'short', minutes: entry.topic.short });
      if (![...taken].some(({ kind, topic, extra }) => kind === 'upgrade' && topic === entry.topic && extra)) left.shortOnly.push(entry.topic.id);
    }
    const best = free.indexOf(Math.max(...free));
    days[best].items.push(item);
    free[best] -= item.minutes;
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

function readingOrder(platform: Platform, design: Design | undefined, shape: PlanShape, topics: Topic[], full: Set<string>) {
  const position = new Map(topicsOf(platform).map((ref, index) => [ref.topic.id, index]));
  const ordered = [...topics];
  if (design) {
    // Pages from System Design go into the platform's own design section: the general ones after its first page,
    // a joined case where the platform's own case stands, and the other cases at the end.
    const section = platform.sections.find((item) => item.slug === SYSTEM_DESIGN)?.topics ?? [];
    const first = position.get(section[0]?.id) ?? position.size;
    const last = position.get(section[section.length - 1]?.id) ?? position.size;
    [design.method, ...design.blocks].forEach((topic, index) => position.set(topic.id, first + (index + 1) / 100));
    design.own.forEach((own, id) => position.set(id, position.get(own)!));
    design.more.forEach((topic, index) => position.set(topic.id, last + (index + 1) / 100));
  }
  // Pages from the AI track follow the platform's own page about AI, in its last section.
  const senior = platform.sections[platform.sections.length - 1];
  const own = senior?.topics.find((topic) => /^ai-in-/.test(topic.slug)) ?? senior?.topics[0];
  aiPagesFor(platform).forEach((topic, index) => position.set(topic.id, (own ? position.get(own.id)! : position.size) + (index + 1) / 100));
  if (shape === 'month') {
    ordered.sort((a, b) => position.get(a.id)! - position.get(b.id)!);
  } else if (shape === 'weeks') {
    // Section by section, starting with the section that holds the most important topic.
    const best = new Map<string, number>();
    for (const section of platform.sections) {
      best.set(section.slug, Math.min(...section.topics.map((topic) => topic.mustKnow ?? 900)));
    }
    const sectionOf = (topic: Topic) => {
      const [track, section] = topic.id.split('/');
      return track === platform.id ? section : track === AI_TRACK ? senior.slug : SYSTEM_DESIGN;
    };
    ordered.sort((a, b) => best.get(sectionOf(a))! - best.get(sectionOf(b))! || position.get(a.id)! - position.get(b.id)!);
  } else {
    // A must-know number counts inside its own track, so pages from another one come after.
    const rank = (topic: Topic) => (topic.id.startsWith(`${platform.id}/`) ? (topic.mustKnow ?? 900) : 900);
    ordered.sort((a, b) => rank(a) - rank(b));
  }
  return ordered.map((topic) => {
    const view: 'short' | 'full' = full.has(topic.id) || topic.short === undefined ? 'full' : 'short';
    return { topic, view, minutes: view === 'full' ? topic.minutes : shortMinutes(topic) };
  });
}

/** Puts one item on the first day with room, and says whether there was one. A long read may start today and finish tomorrow. */
function placeReading(item: PlanItem, days: PlanDay[], free: number[]): boolean {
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
      return true;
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
      return true;
    }
  }
  return false;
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
