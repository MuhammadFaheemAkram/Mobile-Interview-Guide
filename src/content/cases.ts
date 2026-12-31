/** "What would you do next?": something is broken, and the reader looks, sees the output and chooses again. Shared by the build (plugins/), the checks (scripts/) and the site (src/). */

/** good: a good next step. slow: true and useful, but it costs time. wrong: it doesn't help, or makes things worse. */
export type CaseTurn = 'good' | 'slow' | 'wrong';
export type CaseLevel = 'easy' | 'medium' | 'hard';

export const CASE_LEVELS: Record<CaseLevel, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

export interface CaseOption {
  /** `scene.number`, by its place in the file. Saved with the reader's way. */
  id: string;
  do: string;
  turn: CaseTurn;
  minutes: number;
  /** Markdown: what comes back. */
  see?: string;
  /** Markdown. */
  why: string;
  /** The scene it leads to, or `end`. Without it the reader stays and chooses again. */
  to?: string;
  /** What is lost each minute from now on. */
  harm?: number;
}

export interface CaseScene {
  id: string;
  /** Markdown: what is known by now. */
  say?: string;
  ask: string;
  options: CaseOption[];
}

export interface CaseSummary {
  id: string;
  title: string;
  summary: string;
  level: CaseLevel;
  /** For the reader. The clock in the story runs on its own. */
  minutes: number;
  /** The first is its home. */
  tracks: string[];
  /** Topic ids: what to read next. Each of these pages links back to the case. */
  topics: string[];
  /** The day of the last full check. */
  checked: string;
}

export interface Case extends CaseSummary {
  /** Minutes since Monday, 00:00. */
  clock: number;
  harm?: { name: string; rate: number };
  opening: string;
  scenes: CaseScene[];
  ending: { cause: string; tell: string; keep: string[]; lesson: string };
}

export const END = 'end';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** `Thu 19:42` as minutes since Monday. */
export function readClock(text: string): number {
  const [, day, hours, minutes] = /^(\w{3}) (\d\d):(\d\d)$/.exec(text) ?? [];
  const index = DAYS.indexOf(day);
  return index < 0 ? NaN : (index * 24 + Number(hours)) * 60 + Number(minutes);
}

export function showClock(at: number): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${DAYS[Math.floor(at / 1440) % 7]} ${two(Math.floor(at / 60) % 24)}:${two(at % 60)}`;
}

/** `8 min`, `1 h 35 min`, `2 days 3 h`. */
export function showTime(minutes: number): string {
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  if (days) return `${days} ${days === 1 ? 'day' : 'days'}${hours ? ` ${hours} h` : ''}`;
  if (hours) return `${hours} h${rest ? ` ${rest} min` : ''}`;
  return `${rest} min`;
}

export interface CaseStep {
  scene: CaseScene;
  option: CaseOption;
  /** Minutes since the beginning, when it was done. */
  at: number;
  lost: number;
}

export interface CaseRun {
  steps: CaseStep[];
  /** Where the reader stands. Undefined at the end. */
  scene?: CaseScene;
  minutes: number;
  lost: number;
  /** Lost each minute right now. */
  rate: number;
  /** When the damage stopped. */
  stopped?: number;
}

/** Where a way leads. A choice that no longer exists ends it there. */
export function replay(item: Case, picks: string[]): CaseRun {
  const run: CaseRun = { steps: [], scene: item.scenes[0], minutes: 0, lost: 0, rate: item.harm?.rate ?? 0 };
  for (const pick of picks) {
    const scene: CaseScene | undefined = run.scene;
    const option = scene?.options.find(({ id }) => id === pick);
    if (!scene || !option) break;
    run.minutes += option.minutes;
    run.lost += option.minutes * run.rate;
    if (option.harm !== undefined) {
      run.stopped = option.harm === 0 ? (run.stopped ?? run.minutes) : undefined;
      run.rate = option.harm;
    }
    run.steps.push({ scene, option, at: run.minutes, lost: run.lost });
    if (option.to) run.scene = item.scenes.find(({ id }) => id === option.to);
  }
  return run;
}

/** The shortest way that takes only good steps. */
export function directWay(item: Case): string[] {
  let best: { picks: string[]; minutes: number } | undefined;
  const walk = (scene: CaseScene | undefined, picks: string[], seen: string[]) => {
    if (!scene) {
      const { minutes } = replay(item, picks);
      if (!best || minutes < best.minutes) best = { picks, minutes };
      return;
    }
    for (const option of scene.options)
      if (option.turn === 'good' && option.to && !seen.includes(option.to)) walk(item.scenes.find(({ id }) => id === option.to), [...picks, option.id], [...seen, option.to]);
  };
  walk(item.scenes[0], [], [item.scenes[0].id]);
  return best?.picks ?? [];
}

export const casePath = (id: string) => `/cases/${id}`;
