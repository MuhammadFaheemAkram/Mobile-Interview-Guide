import { useSyncExternalStore } from 'react';
import { dayOf, today } from './day';
import { buildPlan, respread, type Plan, type PlanInput } from './plan';
import { backgroundOf, type Background } from '../content/paths';
import type { RoundCount } from '../content/rounds';
import { LONGEST_PART, PARTS, type Story, type StoryText } from '../content/stories';
import { firstTry, missedDays } from './weak';

/**
 * Small localStorage-backed stores. Everything stays on the reader's device: no account, no server.
 */
function createStore<T>(key: string, fallback: T, options: { raw?: boolean } = {}) {
  const listeners = new Set<() => void>();
  const decode = (raw: string) => (options.raw ? (raw as unknown as T) : (JSON.parse(raw) as T));
  const encode = (input: T) => (options.raw ? String(input) : JSON.stringify(input));
  let value: T = fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) value = decode(raw);
  } catch {
    /* private mode or corrupt value: keep the fallback */
  }

  const set = (next: T | ((previous: T) => T)) => {
    value = typeof next === 'function' ? (next as (previous: T) => T)(value) : next;
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, encode(value));
    } catch {
      /* storage full or unavailable */
    }
    listeners.forEach((listener) => listener());
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  window.addEventListener('storage', (event) => {
    if (event.key !== key || event.newValue === null) return;
    try {
      value = decode(event.newValue);
      listeners.forEach((listener) => listener());
    } catch {
      /* ignore */
    }
  });

  const use = () => useSyncExternalStore(subscribe, () => value, () => value);
  return { get: () => value, set, use };
}

// ---- Progress -------------------------------------------------------------------------------

const done = createStore<Record<string, number>>('mig.done', {});

export function useDone() {
  return done.use();
}

export function getDone() {
  return done.get();
}

export function toggleDone(topicId: string) {
  done.set((previous) => {
    const next = { ...previous };
    if (next[topicId]) delete next[topicId];
    else next[topicId] = Date.now();
    return next;
  });
}

/** Marks a topic done now, or not done. Unlike the toggle, it refreshes the date on a topic done long ago. */
export function setDone(topicId: string, on: boolean) {
  done.set((previous) => {
    const next = { ...previous };
    if (on) next[topicId] = Date.now();
    else delete next[topicId];
    return next;
  });
}

export function resetProgress(topicIds: string[]) {
  done.set((previous) => {
    const next = { ...previous };
    topicIds.forEach((id) => delete next[id]);
    return next;
  });
}

const lastRead = createStore<Record<string, string>>('mig.lastRead', {});

export function useLastRead() {
  return lastRead.use();
}

export function getLastRead() {
  return lastRead.get();
}

export function rememberTopic(platformId: string, topicId: string) {
  if (lastRead.get()[platformId] === topicId) return;
  lastRead.set((previous) => ({ ...previous, [platformId]: topicId }));
}

// ---- Reading settings -----------------------------------------------------------------------

export type FontSize = 'sm' | 'md' | 'lg' | 'xl';

// Stored as plain strings, because the inline script in index.html reads them before React loads.
const fontSize = createStore<FontSize>('mig.fontSize', 'md', { raw: true });

export function useFontSize() {
  return fontSize.use();
}

export function setFontSize(size: FontSize) {
  fontSize.set(size);
  document.documentElement.dataset.fontSize = size;
}

const theme = createStore<'light' | 'dark' | null>('mig.theme', null, { raw: true });

export function useTheme(): 'light' | 'dark' {
  const saved = theme.use();
  return saved ?? (document.documentElement.classList.contains('dark') ? 'dark' : 'light');
}

export function setTheme(next: 'light' | 'dark') {
  theme.set(next);
  document.documentElement.classList.toggle('dark', next === 'dark');
  window.dispatchEvent(new Event('mig-theme'));
}

/** Practice mode hides every answer until the reader opens it. */
const practice = createStore<boolean>('mig.practice', false);

export function usePractice() {
  return practice.use();
}

export function setPractice(on: boolean) {
  practice.set(on);
}

/** Short or full version of a topic. The reader's last choice holds for every topic. */
export type TopicView = 'short' | 'full';

const view = createStore<TopicView>('mig.view', 'full', { raw: true });

export function useView() {
  return view.use();
}

export function setView(next: TopicView) {
  view.set(next);
}

/** Where the reader is in the short steps of a topic. */
export interface StepProgress {
  /** Index of the step on the screen. One past the last is the end, where the critical questions wait. */
  step: number;
  at: number;
  /** By question id: whether the first answer was right. */
  answers: Record<string, boolean>;
}

const stepProgress = createStore<Record<string, StepProgress>>('mig.steps', {});

export function useStepProgress() {
  return stepProgress.use();
}

export function goToStep(topicId: string, step: number) {
  const old = stepProgress.get()[topicId];
  if (old?.step === step) return;
  stepProgress.set((previous) => ({ ...previous, [topicId]: { step, at: Date.now(), answers: old?.answers ?? {} } }));
}

export function answerStep(topicId: string, question: string, right: boolean) {
  stepProgress.set((previous) => {
    const old = previous[topicId] ?? { step: 0, answers: {} };
    return { ...previous, [topicId]: { step: old.step, at: Date.now(), answers: { [question]: right, ...old.answers } } };
  });
}

/** Whether a topic that has short steps opens with them. Off once the reader has chosen another version. */
const stepsFirst = createStore<boolean>('mig.stepsFirst', true);

export function useStepsFirst() {
  return stepsFirst.use();
}

export function setStepsFirst(on: boolean) {
  if (stepsFirst.get() !== on) stepsFirst.set(on);
}

/** The two platforms a comparison page shows side by side. A narrow screen shows the first. */
const compared = createStore<[string, string]>('mig.compare', ['ios', 'android']);

export function useCompared() {
  return compared.use();
}

export function setCompared(next: [string, string]) {
  compared.set(next);
}

// ---- Quick drill ----------------------------------------------------------------------------

export type DrillResult = 'missed' | 'almost' | 'got';

export interface DrillCard {
  /** Topic the question belongs to. */
  topic: string;
  result: DrillResult;
  /** When it was last answered, in ms. */
  at: number;
  /** Day it should come back, or 0 when nothing is scheduled. */
  due: number;
  /** Correct answers in a row, on different days. */
  streak: number;
  /** First answer on that day, before the question came back in the same round. Missing on older cards. */
  first?: DrillResult;
  /** Days on which the first answer was a miss. Missing on older cards. */
  misses?: number;
  /** Points ticked in the checklist of that first answer, and how many there were. Only on spoken answers that have one. */
  points?: [said: number, of: number];
}

export interface DrillState {
  /** By question id, see `questionId` in src/content/parts.ts. */
  cards: Record<string, DrillCard>;
  /** Answers per day. */
  log: Record<string, number>;
}

const drill = createStore<DrillState>('mig.drill', { cards: {}, log: {} });

export function useDrill() {
  return drill.use();
}

export function getDrill() {
  return drill.get();
}

const GOT_IT_GAPS = [4, 10, 21, 45];

/** Missed comes back tomorrow, almost in two days, and correct answers after longer and longer gaps. */
function withAnswer(previous: DrillState, id: string, topic: string, result: DrillResult, points?: [number, number]): DrillState {
  const now = today();
  const active = plan.get();
  const interview = active && topic.startsWith(`${active.track}/`) && active.interview > now ? active.interview : undefined;
  const old = previous.cards[id];
  const sameDay = old !== undefined && now === dayOf(old.at);
  const streak = result !== 'got' ? 0 : sameDay ? Math.max(1, old.streak) : (old?.streak ?? 0) + 1;
  let due = now + (result === 'missed' ? 1 : result === 'almost' ? 2 : GOT_IT_GAPS[Math.min(streak, GOT_IT_GAPS.length) - 1]);
  // Missed earlier today and right at the end of the round: still worth one look tomorrow.
  if (result === 'got' && sameDay && old.result !== 'got') due = now + 1;
  if (interview !== undefined && due >= interview) {
    // Nothing is scheduled for the interview day or later. A weak answer moves to the day before.
    due = result !== 'got' && interview - 1 > now ? interview - 1 : 0;
  }
  const first = sameDay ? firstTry(old) : result;
  const misses = (old ? missedDays(old) : 0) + (!sameDay && result === 'missed' ? 1 : 0);
  const log = Object.fromEntries(Object.entries(previous.log).filter(([day]) => Number(day) > now - 60));
  log[now] = (log[now] ?? 0) + 1;
  const card: DrillCard = { topic, result, at: Date.now(), due, streak, first, misses };
  const kept = sameDay ? old.points : points;
  if (kept) card.points = kept;
  return { cards: { ...previous.cards, [id]: card }, log };
}

/** An answer said out loud, with the points the reader ticked if it had a checklist. */
export function recordAnswer(id: string, topic: string, result: DrillResult, points?: [number, number]) {
  drill.set((previous) => withAnswer(previous, id, topic, result, points));
}

const without = (ids: string[]) => (previous: DrillState): DrillState => {
  const cards = { ...previous.cards };
  ids.forEach((id) => delete cards[id]);
  return { ...previous, cards };
};

/** Drops history of questions that no longer exist. */
export function forgetCards(ids: string[]) {
  drill.set(without(ids));
}

export function forgetQuick(ids: string[]) {
  quick.set(without(ids));
}

/**
 * Quick questions: the quiz and the code questions, which the site marks. They have a store of their
 * own because picking an answer proves less than saying one, so plans count spoken answers only.
 */
const quick = createStore<DrillState>('mig.quiz', { cards: {}, log: {} });

export function useQuick() {
  return quick.use();
}

export function getQuick() {
  return quick.get();
}

export function recordQuick(id: string, topic: string, right: boolean) {
  quick.set((previous) => withAnswer(previous, id, topic, right ? 'got' : 'missed'));
}

/** Questions of a track that should come back today, the oldest first. */
export function dueCards(state: DrillState, track: string): [id: string, card: DrillCard][] {
  const now = today();
  return Object.entries(state.cards)
    .filter(([, card]) => card.due > 0 && card.due <= now && card.topic.startsWith(`${track}/`))
    .sort((a, b) => a[1].due - b[1].due || a[1].at - b[1].at);
}

// ---- Exercises ------------------------------------------------------------------------------

/** What the reader wrote in an exercise, by `track/id`. */
export interface Attempt {
  code: string;
  /** Last change, in ms. */
  at: number;
  /** When it first passed every check. */
  solved?: number;
}

/** Longer than any answer. It keeps one pasted file from filling the storage. */
const LONGEST_CODE = 20000;
const attempts = createStore<Record<string, Attempt>>('mig.code', {});

export function useAttempts() {
  return attempts.use();
}

export function getAttempt(id: string): Attempt | undefined {
  return attempts.get()[id];
}

export function saveAttempt(id: string, code: string, solved = false) {
  attempts.set((previous) => {
    const old = previous[id];
    const now = Date.now();
    return { ...previous, [id]: { code: code.slice(0, LONGEST_CODE), at: now, ...(old?.solved || solved ? { solved: old?.solved ?? now } : {}) } };
  });
}

// ---- Cases ----------------------------------------------------------------------------------

/** The reader's way through a case, by its id. */
export interface CaseWay {
  /** Ids of the options, in the order they were chosen. */
  picks: string[];
  /** Last step, in ms. */
  at: number;
  /** This way has come to its end. */
  ended?: boolean;
  /** When the reader first came to the end. */
  solved?: number;
}

const cases = createStore<Record<string, CaseWay>>('mig.cases', {});

export function useCases() {
  return cases.use();
}

export function getCases() {
  return cases.get();
}

export function chooseInCase(id: string, picks: string[], ended: boolean) {
  cases.set((previous) => {
    const now = Date.now();
    const solved = previous[id]?.solved ?? (ended ? now : undefined);
    return { ...previous, [id]: { picks, at: now, ...(ended ? { ended } : {}), ...(solved ? { solved } : {}) } };
  });
}

/** Back to the opening. A solved case stays solved. */
export function restartCase(id: string) {
  cases.set((previous) => {
    const { [id]: old, ...rest } = previous;
    return old?.solved ? { ...rest, [id]: { picks: [], at: Date.now(), solved: old.solved } } : rest;
  });
}

// ---- Saved for later ------------------------------------------------------------------------

/** A page or a question that the reader keeps, by its address: `/ios/concurrency/actors`, with `#q3-…` for a question. */
export interface Saved {
  /** Its name when it was saved. A question has no other home for its words. */
  title: string;
  at: number;
  note?: string;
}

export const LONGEST_NOTE = 1000;
const saved = createStore<Record<string, Saved>>('mig.saved', {});

export function useSaved() {
  return saved.use();
}

export function savePage(address: string, title: string) {
  saved.set((previous) => ({ ...previous, [address]: previous[address] ?? { title, at: Date.now() } }));
}

export function forgetPage(address: string) {
  saved.set(({ [address]: _gone, ...rest }) => rest);
}

/** Puts back what was just removed, with its note. */
export function putBack(address: string, entry: Saved) {
  saved.set((previous) => ({ ...previous, [address]: entry }));
}

/** An empty note is no note. The page stays saved. */
export function setNote(address: string, note: string) {
  saved.set((previous) => {
    const entry = previous[address];
    if (!entry) return previous;
    const { note: _old, ...rest } = entry;
    return { ...previous, [address]: { ...rest, at: Date.now(), ...(note.trim() ? { note: note.slice(0, LONGEST_NOTE) } : {}) } };
  });
}

// ---- The reader's own stories ---------------------------------------------------------------

/** By kind, see `content/_stories.yaml`. */
const stories = createStore<Record<string, Story>>('mig.stories', {});

export function useStories() {
  return stories.use();
}

export function writeStory(kind: string, change: StoryText) {
  stories.set((previous) => ({ ...previous, [kind]: { ...previous[kind], ...change, at: Date.now() } }));
}

export function deleteStory(kind: string) {
  stories.set(({ [kind]: _gone, ...rest }) => rest);
}

export function putStoryBack(kind: string, story: Story) {
  stories.set((previous) => ({ ...previous, [kind]: story }));
}

/** Which story the reader wants to tell for a question, by the question's id. Without a choice the first one that fits is shown. */
const storyChoices = createStore<Record<string, string>>('mig.storyChoices', {});

export function useStoryChoices() {
  return storyChoices.use();
}

export function chooseStory(question: string, kind: string) {
  storyChoices.set((previous) => ({ ...previous, [question]: kind }));
}

// ---- Plan -----------------------------------------------------------------------------------

const plan = createStore<Plan | null>('mig.plan', null);

export function usePlan() {
  return plan.use();
}

export function getPlan() {
  return plan.get();
}

export function startPlan(input: PlanInput) {
  const next = buildPlan(input);
  if (next) plan.set(next);
  // Ask the browser not to clear this site's storage on its own. It may say no; nothing depends on it.
  void navigator.storage?.persist?.().catch(() => false);
}

/** Moves unfinished work into the days left, with a new date or new hours if given. */
export function updatePlan(change: Partial<Pick<Plan, 'interview' | 'hours'>> = {}) {
  const current = plan.get();
  if (!current) return;
  const next = respread(current, done.get(), drill.get(), change);
  if (next) plan.set(next);
}

export function tickPlanItem(id: string, on: boolean) {
  plan.set((previous) => {
    if (!previous) return previous;
    const ticks = { ...previous.ticks };
    if (on) ticks[id] = Date.now();
    else delete ticks[id];
    return { ...previous, ticks };
  });
}

export function deletePlan() {
  plan.set(null);
}

// ---- Career path ----------------------------------------------------------------------------

/** The reader's answers. The path itself comes from the content, so it grows with the guide. */
export interface PathChoice {
  slug: string;
  from: Background;
  /** Hours a week. */
  hours: number;
  /** Counts the topics for going deeper too. */
  deep: boolean;
  /** Ids of stages the reader can do already. */
  known: string[];
}

export interface MyPath extends PathChoice {
  version: 1;
  started: number;
}

const myPath = createStore<MyPath | null>('mig.path', null);

export function useMyPath() {
  return myPath.use();
}

export function getMyPath() {
  return myPath.get();
}

export function startPath(choice: PathChoice) {
  myPath.set({ version: 1, started: Date.now(), ...choice });
  void navigator.storage?.persist?.().catch(() => false);
}

export function updatePath(change: Partial<PathChoice>) {
  myPath.set((previous) => (previous ? { ...previous, ...change } : previous));
}

export function leavePath() {
  myPath.set(null);
}

/** Finished projects by stage id. They stay when the reader changes path, like finished topics. */
const builds = createStore<Record<string, number>>('mig.builds', {});

export function useBuilds() {
  return builds.use();
}

export function setBuild(stage: string, on: boolean) {
  builds.set((previous) => {
    const next = { ...previous };
    if (on) next[stage] = Date.now();
    else delete next[stage];
    return next;
  });
}

// ---- Timed design round ---------------------------------------------------------------------

/** A round that is going on. It survives a reload, so nobody loses 30 minutes of notes. */
export interface ActiveRound {
  /** Id of the case. */
  topic: string;
  phase: 'design' | 'score';
  /** The step on the screen. The clock can be in another one. */
  step: number;
  /** Time used before the clock last started, in ms. */
  used: number;
  /** When the clock last started, or null while it is paused. */
  since: number | null;
  /** Last sign of life, so a reader who comes back an hour later can choose what counts. */
  seen: number;
  notes: string[];
  /** Questions put to the interviewer, by number. */
  asked: number[];
  /** Points of the checklist the answer had, by their words. */
  ticks: string[];
}

const activeRound = createStore<ActiveRound | null>('mig.round', null);

export function useActiveRound() {
  return activeRound.use();
}

export function getActiveRound() {
  return activeRound.get();
}

export function startRound(topic: string, steps: number) {
  const now = Date.now();
  activeRound.set({ topic, phase: 'design', step: 0, used: 0, since: now, seen: now, notes: Array.from({ length: steps }, () => ''), asked: [], ticks: [] });
}

export function updateRound(change: Partial<ActiveRound> | ((round: ActiveRound) => Partial<ActiveRound>)) {
  activeRound.set((round) => (round ? { ...round, ...(typeof change === 'function' ? change(round) : change) } : round));
}

export function dropRound() {
  activeRound.set(null);
}

/** Time on the clock of a round, in ms. */
export const roundTime = (round: Pick<ActiveRound, 'used' | 'since'>, now = Date.now()) => round.used + (round.since === null ? 0 : Math.max(0, now - round.since));

export interface RoundResult {
  at: number;
  minutes: number;
  got: RoundCount;
  of: RoundCount;
  notes: string[];
}

/** Finished rounds by case, the newest first. */
export type RoundHistory = Record<string, RoundResult[]>;

const ROUNDS_KEPT = 5;
const rounds = createStore<RoundHistory>('mig.rounds', {});

export function useRounds() {
  return rounds.use();
}

export function saveRound(topic: string, result: RoundResult) {
  rounds.set((previous) => ({ ...previous, [topic]: [result, ...(previous[topic] ?? [])].slice(0, ROUNDS_KEPT) }));
  activeRound.set(null);
  // A plan asks for the same practice, so it counts there too.
  const item = plan.get()?.days.flatMap((day) => day.items).find((entry) => entry.kind === 'case' && entry.topic === topic);
  if (item) tickPlanItem(item.id, true);
}

// ---- Mock interview -------------------------------------------------------------------------

export type MockKind = 'warm' | 'main' | 'code' | 'story';
export type MockPart = 'answers' | 'follow' | 'code' | 'story';

interface MockQuestion {
  id: string;
  /** Topic id. */
  topic: string;
  number?: number;
  text: string;
}

/** One question of an interview with its follow-ups, and what the reader did with them. Lists by part: the question first, then each follow-up. */
export interface MockItem extends MockQuestion {
  kind: MockKind;
  /** What the clock allows for all of it. */
  minutes: number;
  next: MockQuestion[];
  /** Time taken by each part, in ms. */
  spent: number[];
  notes: string;
  /** Points of the checklist that the answer had, by their place. */
  ticks: number[];
  /** How close each part was, where there is no checklist. */
  rates: (DrillResult | null)[];
  /** Code questions: the text of the option, or the line. */
  pick?: string | number;
  right?: boolean;
}

/** The interview that is going on, or the last one. A reload keeps it. Recordings are apart, see src/lib/voice.ts. */
export interface Mock {
  /** When it started, in ms. Its recordings carry the same number. */
  id: number;
  track: string;
  length: 20 | 30;
  /** Talking, then checking the answers, then the score. */
  phase: 'talk' | 'check' | 'done';
  items: MockItem[];
  /** The question on the screen, or the last one asked. */
  at: number;
  /** 0 for the question itself, then its follow-ups. */
  part: number;
  /** Time on the clock when this part began, in ms. */
  mark: number;
  /** The clock, as in the design round. */
  used: number;
  since: number | null;
  seen: number;
  /** The answer being checked. */
  view: number;
}

const mock = createStore<Mock | null>('mig.mock', null);

export function useMock() {
  return mock.use();
}

export function getMock() {
  return mock.get();
}

export function startMock(id: number, track: string, length: Mock['length'], items: MockItem[]) {
  const now = Date.now();
  mock.set({ id, track, length, phase: 'talk', items, at: 0, part: 0, mark: 0, used: 0, since: now, seen: now, view: 0 });
}

export function updateMock(change: Partial<Mock> | ((mock: Mock) => Partial<Mock>)) {
  mock.set((current) => (current ? { ...current, ...(typeof change === 'function' ? change(current) : change) } : current));
}

export function updateMockItem(index: number, change: Partial<MockItem>) {
  updateMock((current) => ({ items: current.items.map((item, at) => (at === index ? { ...item, ...change } : item)) }));
}

export function dropMock() {
  mock.set(null);
}

export interface MockResult {
  at: number;
  length: number;
  /** Out of 100. */
  score: number;
  parts: Partial<Record<MockPart, [got: number, of: number]>>;
  reached: [number, number];
}

const MOCKS_KEPT = 10;
/** Finished interviews by track, the newest first. */
const mocks = createStore<Record<string, MockResult[]>>('mig.mocks', {});

export function useMocks() {
  return mocks.use();
}

export function saveMock(track: string, result: MockResult) {
  mocks.set((previous) => ({ ...previous, [track]: [result, ...(previous[track] ?? [])].slice(0, MOCKS_KEPT) }));
}

// ---- Save and restore -----------------------------------------------------------------------

export interface Backup {
  app: 'interview-guide';
  version: 1;
  savedAt: string;
  done: Record<string, number>;
  lastRead: Record<string, string>;
  drill: DrillState;
  /** Missing in files saved before the quick quiz existed. */
  quiz?: DrillState;
  plan: Plan | null;
  /** Missing in files saved before the timed round existed. */
  rounds?: RoundHistory;
  /** Missing in files saved before mock interviews existed. */
  mocks?: Record<string, MockResult[]>;
  /** Missing in files saved before career paths existed. */
  path?: MyPath | null;
  builds?: Record<string, number>;
  /** Missing in files saved before short steps existed. */
  steps?: Record<string, StepProgress>;
  /** Missing in files saved before the exercises existed. */
  code?: Record<string, Attempt>;
  /** Missing in files saved before the cases existed. */
  cases?: Record<string, CaseWay>;
  /** Missing in files saved before pages, notes and stories could be kept. */
  saved?: Record<string, Saved>;
  stories?: Record<string, Story>;
  storyChoices?: Record<string, string>;
  settings: { fontSize?: string; theme?: string; view?: string; practice?: boolean; stepsFirst?: boolean };
}

export function createBackup(): Backup {
  return {
    app: 'interview-guide',
    version: 1,
    savedAt: new Date().toISOString(),
    done: done.get(),
    lastRead: lastRead.get(),
    drill: drill.get(),
    quiz: quick.get(),
    plan: plan.get(),
    rounds: rounds.get(),
    mocks: mocks.get(),
    path: myPath.get(),
    builds: builds.get(),
    steps: stepProgress.get(),
    code: attempts.get(),
    cases: cases.get(),
    saved: saved.get(),
    stories: stories.get(),
    storyChoices: storyChoices.get(),
    settings: { fontSize: fontSize.get(), theme: theme.get() ?? undefined, view: view.get(), practice: practice.get(), stepsFirst: stepsFirst.get() },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function pick<T>(value: unknown, valid: (entry: unknown) => entry is T): Record<string, T> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, T] => valid(entry[1])));
}

const isResult = (value: unknown): value is DrillResult => ['missed', 'almost', 'got'].includes(String(value));

const isCard = (value: unknown): value is DrillCard =>
  isRecord(value) &&
  typeof value.topic === 'string' &&
  isResult(value.result) &&
  (value.first === undefined || isResult(value.first)) &&
  (value.misses === undefined || isNumber(value.misses)) &&
  (value.points === undefined || (Array.isArray(value.points) && value.points.length === 2 && value.points.every(isNumber))) &&
  isNumber(value.at) &&
  isNumber(value.due) &&
  isNumber(value.streak);

const isCount = (value: unknown): value is RoundCount => isRecord(value) && isNumber(value.mid) && isNumber(value.senior) && isNumber(value.staff);

const isRound = (value: unknown): value is RoundResult =>
  isRecord(value) &&
  isNumber(value.at) &&
  isNumber(value.minutes) &&
  isCount(value.got) &&
  isCount(value.of) &&
  Array.isArray(value.notes) &&
  value.notes.every((note) => typeof note === 'string');

const isPair = (value: unknown): value is [number, number] => Array.isArray(value) && value.length === 2 && value.every(isNumber);

const isMockResult = (value: unknown): value is MockResult =>
  isRecord(value) && isNumber(value.at) && isNumber(value.length) && isNumber(value.score) && isRecord(value.parts) && Object.values(value.parts).every(isPair) && isPair(value.reached);

const isStepProgress = (value: unknown): value is StepProgress =>
  isRecord(value) && Number.isInteger(value.step) && (value.step as number) >= 0 && isNumber(value.at) && isRecord(value.answers) && Object.values(value.answers).every((right) => typeof right === 'boolean');

const isAttempt = (value: unknown): value is Attempt => isRecord(value) && typeof value.code === 'string' && isNumber(value.at) && (value.solved === undefined || isNumber(value.solved));

const isCaseWay = (value: unknown): value is CaseWay =>
  isRecord(value) &&
  Array.isArray(value.picks) &&
  value.picks.every((pick) => typeof pick === 'string') &&
  isNumber(value.at) &&
  (value.ended === undefined || typeof value.ended === 'boolean') &&
  (value.solved === undefined || isNumber(value.solved));

/** An address of this site and nothing else, because the page of saved things links to it. */
const isAddress = (value: string) => /^\/[a-z0-9][^\s:\\]*$/i.test(value);
const isSaved = (value: unknown): value is Saved => isRecord(value) && typeof value.title === 'string' && isNumber(value.at) && (value.note === undefined || typeof value.note === 'string');

const isStory = (value: unknown): value is Story =>
  isRecord(value) && isNumber(value.at) && ['headline', ...PARTS.map(({ id }) => id)].every((key) => value[key] === undefined || (typeof value[key] === 'string' && value[key].length <= LONGEST_PART));

const isMyPath = (value: unknown): value is MyPath =>
  isRecord(value) &&
  value.version === 1 &&
  typeof value.slug === 'string' &&
  backgroundOf(String(value.from)) !== undefined &&
  isNumber(value.hours) &&
  value.hours > 0 &&
  typeof value.deep === 'boolean' &&
  isNumber(value.started) &&
  Array.isArray(value.known) &&
  value.known.every((id) => typeof id === 'string');

function isPlan(value: unknown): value is Plan {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.track === 'string' &&
    isNumber(value.created) &&
    isNumber(value.interview) &&
    isNumber(value.hours) &&
    isNumber(value.finished) &&
    isRecord(value.ticks) &&
    isRecord(value.left) &&
    Array.isArray(value.left.topics) &&
    Array.isArray(value.left.shortOnly) &&
    Array.isArray(value.left.items) &&
    isNumber(value.left.questions) &&
    Array.isArray(value.days) &&
    value.days.every(
      (day) =>
        isRecord(day) &&
        isNumber(day.day) &&
        isNumber(day.minutes) &&
        Array.isArray(day.items) &&
        day.items.every(
          (item) =>
            isRecord(item) &&
            typeof item.id === 'string' &&
            isNumber(item.minutes) &&
            (item.kind === 'drill' ? Array.isArray(item.questions) : typeof item.topic === 'string'),
        ),
    )
  );
}

/** Reads a saved file. Returns null when it isn't one of ours; drops any part that is damaged. */
export function readBackup(text: string): Backup | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data) || data.app !== 'interview-guide' || data.version !== 1) return null;
  const state = isRecord(data.drill) ? data.drill : {};
  const quizState = isRecord(data.quiz) ? data.quiz : {};
  const settings = isRecord(data.settings) ? data.settings : {};
  return {
    app: 'interview-guide',
    version: 1,
    savedAt: typeof data.savedAt === 'string' ? data.savedAt : '',
    done: pick(data.done, isNumber),
    lastRead: pick(data.lastRead, (value): value is string => typeof value === 'string'),
    drill: { cards: pick(state.cards, isCard), log: pick(state.log, isNumber) },
    quiz: { cards: pick(quizState.cards, isCard), log: pick(quizState.log, isNumber) },
    plan: isPlan(data.plan) ? data.plan : null,
    rounds: pick(data.rounds, (value): value is RoundResult[] => Array.isArray(value) && value.length > 0 && value.every(isRound)),
    mocks: pick(data.mocks, (value): value is MockResult[] => Array.isArray(value) && value.length > 0 && value.every(isMockResult)),
    path: isMyPath(data.path) ? data.path : null,
    builds: pick(data.builds, isNumber),
    steps: pick(data.steps, isStepProgress),
    code: pick(data.code, isAttempt),
    cases: pick(data.cases, isCaseWay),
    saved: Object.fromEntries(Object.entries(pick(data.saved, isSaved)).filter(([address]) => isAddress(address))),
    stories: pick(data.stories, isStory),
    storyChoices: pick(data.storyChoices, (value): value is string => typeof value === 'string'),
    settings: {
      fontSize: ['sm', 'md', 'lg', 'xl'].includes(String(settings.fontSize)) ? String(settings.fontSize) : undefined,
      theme: ['light', 'dark'].includes(String(settings.theme)) ? String(settings.theme) : undefined,
      view: ['short', 'full'].includes(String(settings.view)) ? String(settings.view) : undefined,
      practice: typeof settings.practice === 'boolean' ? settings.practice : undefined,
      stepsFirst: typeof settings.stepsFirst === 'boolean' ? settings.stepsFirst : undefined,
    },
  };
}

/** Adds a saved file to what is here. The newer of two entries wins, so nothing on this device is lost. */
export function restoreBackup(backup: Backup) {
  done.set((here) => {
    const next = { ...here };
    for (const [id, at] of Object.entries(backup.done)) next[id] = Math.max(at, next[id] ?? 0);
    return next;
  });
  lastRead.set((here) => ({ ...backup.lastRead, ...here }));
  const joined = (saved: DrillState | undefined) => (here: DrillState) => {
    const cards = { ...here.cards };
    for (const [id, card] of Object.entries(saved?.cards ?? {})) if (!cards[id] || card.at > cards[id].at) cards[id] = card;
    const log = { ...here.log };
    for (const [day, count] of Object.entries(saved?.log ?? {})) log[day] = Math.max(count, log[day] ?? 0);
    return { cards, log };
  };
  drill.set(joined(backup.drill));
  quick.set(joined(backup.quiz));
  /** Both lists, the newest first. */
  const merged = <T extends { at: number }>(saved: Record<string, T[]> | undefined, kept: number) => (here: Record<string, T[]>) => {
    const next = { ...here };
    for (const [key, list] of Object.entries(saved ?? {})) {
      const own = next[key] ?? [];
      next[key] = [...own, ...list.filter((entry) => !own.some((other) => other.at === entry.at))].sort((a, b) => b.at - a.at).slice(0, kept);
    }
    return next;
  };
  rounds.set(merged(backup.rounds, ROUNDS_KEPT));
  mocks.set(merged(backup.mocks, MOCKS_KEPT));
  const current = plan.get();
  if (backup.plan && (!current || backup.plan.created > current.created)) plan.set(backup.plan);
  builds.set((here) => {
    const next = { ...here };
    for (const [id, at] of Object.entries(backup.builds ?? {})) next[id] = Math.max(at, next[id] ?? 0);
    return next;
  });
  stepProgress.set((here) => {
    const next = { ...here };
    for (const [id, saved] of Object.entries(backup.steps ?? {})) if (!next[id] || saved.at > next[id].at) next[id] = saved;
    return next;
  });
  attempts.set((here) => {
    const next = { ...here };
    for (const [id, saved] of Object.entries(backup.code ?? {})) {
      const own = next[id];
      // The newer code stays, and an exercise solved on either device is solved.
      const solved = Math.min(own?.solved ?? Infinity, saved.solved ?? Infinity);
      next[id] = { ...(own && own.at >= saved.at ? own : saved), ...(solved < Infinity ? { solved } : {}) };
    }
    return next;
  });
  cases.set((here) => {
    const next = { ...here };
    for (const [id, saved] of Object.entries(backup.cases ?? {})) {
      const own = next[id];
      const solved = Math.min(own?.solved ?? Infinity, saved.solved ?? Infinity);
      next[id] = { ...(own && own.at >= saved.at ? own : saved), ...(solved < Infinity ? { solved } : {}) };
    }
    return next;
  });
  /** Of two entries the newer one stays. */
  const newer = <T extends { at: number }>(list: Record<string, T> | undefined) => (here: Record<string, T>) => {
    const next = { ...here };
    for (const [id, entry] of Object.entries(list ?? {})) if (!next[id] || entry.at > next[id].at) next[id] = entry;
    return next;
  };
  saved.set(newer(backup.saved));
  stories.set(newer(backup.stories));
  storyChoices.set((here) => ({ ...backup.storyChoices, ...here }));
  const walked = myPath.get();
  if (backup.path && (!walked || backup.path.started > walked.started)) myPath.set(backup.path);
  // Settings only fill gaps: the reader may have set this screen up already.
  const { settings } = backup;
  const unset = (key: string) => {
    try {
      return localStorage.getItem(key) === null;
    } catch {
      return false;
    }
  };
  if (settings.fontSize && unset('mig.fontSize')) setFontSize(settings.fontSize as FontSize);
  if (settings.theme && unset('mig.theme')) setTheme(settings.theme as 'light' | 'dark');
  if (settings.view && unset('mig.view')) setView(settings.view as TopicView);
  if (settings.practice !== undefined && unset('mig.practice')) setPractice(settings.practice);
  if (settings.stepsFirst !== undefined && unset('mig.stepsFirst')) setStepsFirst(settings.stepsFirst);
}
