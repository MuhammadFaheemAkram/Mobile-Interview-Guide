/**
 * The timed design round. A case page holds everything a round needs: the questions its interviewer
 * answers, a sample answer for each step, and what each level covers, which is the checklist. Shared by
 * the site (src/) and the content check, so a page that opens as a round always has all of its parts.
 */

export type RoundLevel = 'mid' | 'senior' | 'staff';

export interface RoundStep {
  /** Name in the checklist and on the clock. */
  name: string;
  /** Heading of the sample answer on the case page. */
  heading: string;
  minutes: number;
  /** What to have on paper at the end of the step. */
  goal: string;
  prompts: string[];
}

export const STEPS: RoundStep[] = [
  {
    name: 'Requirements',
    heading: 'Step 1: Requirements',
    minutes: 6,
    goal: 'What is in, what is out, and three targets with numbers.',
    prompts: ['Which answer would change your drawing?', 'What must work offline?', 'What can never be wrong?'],
  },
  {
    name: 'Estimates',
    heading: 'Step 2: Estimates',
    minutes: 3,
    goal: 'Three numbers, and what each one decides.',
    prompts: ['How many a second at the peak?', 'How much is stored in a year?', 'What does it cost one phone?'],
  },
  {
    name: 'Contract',
    heading: 'Step 3: The contract',
    minutes: 8,
    goal: 'Calls, ids, order and errors between the app and the server.',
    prompts: ['Who makes the id of something new?', 'What gives the order?', 'How does a phone catch up?', 'What does an old app do?'],
  },
  {
    name: 'Drawing',
    heading: 'Step 4: The drawing',
    minutes: 9,
    goal: 'App and server on one picture, and one action traced from tap to storage and back.',
    prompts: ['Sketch it on paper, then list the boxes and arrows here.', 'Is every arrow between app and server in your contract?'],
  },
  {
    name: 'Deep dives',
    heading: 'Step 5: Deep dives',
    minutes: 13,
    goal: 'The two hardest parts, solved as mechanisms and not as product names.',
    prompts: ['What if the answer gets lost?', 'What if two of them happen at once?', 'What if it arrives late, or twice?'],
  },
  {
    name: 'Wrap-up',
    heading: 'Step 6: Wrap-up',
    minutes: 6,
    goal: 'What breaks, how you ship it, and what you gave up.',
    prompts: ['Walk along each arrow: slow, lost, twice?', 'Which number tells you to stop a release?', '“I would change my mind if…”'],
  },
];

export const ROUND_MINUTES = STEPS.reduce((sum, step) => sum + step.minutes, 0);

export const LEVELS: { id: RoundLevel; name: string }[] = [
  { id: 'mid', name: 'Mid-level' },
  { id: 'senior', name: 'Senior' },
  { id: 'staff', name: 'Staff' },
];

export interface RoundCheck {
  level: RoundLevel;
  /** Index in STEPS. */
  step: number;
  /** Markdown, without the step's name. */
  text: string;
}

export interface Round {
  /** What the reader can ask, and what the interviewer says. */
  asks: { question: string; answer: string }[];
  /** The sample answer of each step, as Markdown. */
  samples: string[];
  checks: RoundCheck[];
}

/** The `##` parts of a page, by heading. Lines inside code blocks are never headings. */
function partsOf(body: string): Map<string, string> {
  const parts = new Map<string, string>();
  let name = '';
  let fence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence;
    const heading = fence ? null : line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      name = heading[1];
      parts.set(name, '');
    } else parts.set(name, `${parts.get(name) ?? ''}${line}\n`);
  }
  return parts;
}

const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

export function splitRound(body: string): Round {
  const parts = partsOf(body);
  const table: string[] = [];
  for (const line of (parts.get(STEPS[0].heading) ?? '').split('\n')) {
    if (line.startsWith('|')) table.push(line);
    else if (table.length) break;
  }
  const checks: RoundCheck[] = [];
  let level: RoundLevel | undefined;
  for (const line of (parts.get('What each level covers') ?? '').split('\n')) {
    const heading = line.match(/^###\s+(.+?)\s*$/);
    if (heading) level = LEVELS.find((item) => item.name === heading[1])?.id;
    const bullet = line.match(/^- \*\*(.+?):\*\*\s+(.+?)\s*$/);
    const step = bullet ? STEPS.findIndex((item) => item.name === bullet[1]) : -1;
    if (bullet && level && step >= 0) checks.push({ level, step, text: bullet[2] });
  }
  return {
    asks: /^\|\s*You ask\s*\|/.test(table[0] ?? '') ? table.slice(2).map(cellsOf).map(([question, answer]) => ({ question, answer })) : [],
    samples: STEPS.map((step) => (parts.get(step.heading) ?? '').trim()),
    checks,
  };
}

export type RoundCount = Record<RoundLevel, number>;

export function countChecks(checks: RoundCheck[], ticked: (index: number) => boolean = () => true): RoundCount {
  const count: RoundCount = { mid: 0, senior: 0, staff: 0 };
  checks.forEach((check, index) => {
    if (ticked(index)) count[check.level] += 1;
  });
  return count;
}

/** How much of a level's list an answer needs. A higher level also needs the ones below it. */
const NEEDED: RoundCount = { mid: 0.75, senior: 0.7, staff: 0.6 };

/** The level an answer reads as, or null when it falls short of the first one. */
export function levelOf(got: RoundCount, of: RoundCount): RoundLevel | null {
  let reached: RoundLevel | null = null;
  for (const { id } of LEVELS) {
    if (!of[id] || got[id] / of[id] < NEEDED[id]) break;
    reached = id;
  }
  return reached;
}

/** Which step the clock is in after this many seconds. The last one goes on after the end. */
export function stepAt(seconds: number): number {
  let end = 0;
  for (let index = 0; index < STEPS.length; index++) {
    end += STEPS[index].minutes * 60;
    if (seconds < end) return index;
  }
  return STEPS.length - 1;
}

/** When a step ends, in seconds from the start. */
export const stepEnd = (step: number) => STEPS.slice(0, step + 1).reduce((sum, item) => sum + item.minutes * 60, 0);
