/**
 * "One question, four platforms": how a page in content/_compare splits into parts. Shared by the
 * build (plugins/) and the site (src/), so both read the same Markdown the same way.
 */

/** The platforms in the order of the pages' tables and answers: track id and heading. */
export const COMPARED = [
  ['ios', 'iOS'],
  ['android', 'Android'],
  ['flutter', 'Flutter'],
  ['react-native', 'React Native'],
] as const;

export type ComparedId = (typeof COMPARED)[number][0];

/** A question in a track that an answer is built from: topic id, its number on that page, its words. */
export type SourceQuestion = [topic: string, number: number, text: string];

export interface ComparisonMeta {
  slug: string;
  file: string;
  /** Short name for lists and menus. */
  title: string;
  /** The question as an interviewer asks it. */
  question: string;
  summary: string;
  minutes: number;
  from: Record<ComparedId, SourceQuestion[]>;
  /** The day of the last full check. */
  checked: string;
}

export interface ComparisonParts {
  /** What to say first, whatever the platform. */
  opening: string;
  rows: { label: string; cells: string[] }[];
  answers: Record<ComparedId, string>;
  switching: string;
  lead: string;
}

const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

export function splitComparison(body: string): ComparisonParts {
  const parts = new Map<string, string>();
  let name = '';
  let fence = false;
  const lines: string[] = [];
  const close = () => {
    parts.set(name, lines.join('\n').trim());
    lines.length = 0;
  };
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence;
    const heading = fence ? null : line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      close();
      name = heading[1];
    } else lines.push(line);
  }
  close();

  const table = (parts.get('Side by side') ?? '').split('\n').filter((line) => line.trim().startsWith('|'));
  return {
    opening: parts.get('') ?? '',
    // The first two lines are the platform names and the rule under them.
    rows: table.slice(2).map((line) => {
      const [label, ...cells] = cellsOf(line);
      return { label, cells };
    }),
    answers: Object.fromEntries(COMPARED.map(([id, heading]) => [id, parts.get(heading) ?? ''])) as Record<ComparedId, string>,
    switching: parts.get('Changing platform') ?? '',
    lead: parts.get('What a lead adds') ?? '',
  };
}
