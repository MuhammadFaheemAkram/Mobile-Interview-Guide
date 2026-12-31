/**
 * When a page was last read in full against its sources. The day stands in the content (`checked:`), and a
 * small correction doesn't move it. Shared by the build and the site.
 */

/** The oldest and the newest day of a group of pages, as `2026-12-23`. */
export type Checked = [from: string, to: string];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function checkedRange(days: readonly string[]): Checked | undefined {
  const known = days.filter((day) => DAY.test(day)).sort();
  return known.length ? [known[0], known[known.length - 1]] : undefined;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `23 December 2026`, or `23 Dec 2026`. The same everywhere, so the ready-made page and the app agree. */
export function dayText(day: string, short = false): string {
  const [year, month, date] = day.split('-').map(Number);
  return `${date} ${short ? MONTHS[month - 1].slice(0, 3) : MONTHS[month - 1]} ${year}`;
}

/** One page says its day, a page that leads to others says between which days they were checked. */
export function checkedText([from, to]: Checked, single: boolean): string {
  if (single) return `Last checked on ${dayText(from)}.`;
  if (from === to) return `These pages were last checked on ${dayText(from)}.`;
  const [start, end] = [dayText(from).split(' '), dayText(to).split(' ')];
  const short = start[2] !== end[2] ? start : start[1] !== end[1] ? start.slice(0, 2) : start.slice(0, 1);
  return `These pages were last checked between ${short.join(' ')} and ${end.join(' ')}.`;
}
