/** Days as whole numbers in the reader's own time zone, so "tomorrow" never depends on the hour. */
export function dayOf(time: number | Date = Date.now()): number {
  const date = new Date(time);
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
}

export const today = () => dayOf();

function toDate(day: number): Date {
  const utc = new Date(day * 86_400_000);
  return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
}

/** `Thu, 24 Dec` in the reader's language. */
export function dayLabel(day: number): string {
  return toDate(day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

export function relativeDay(day: number): string {
  const distance = day - today();
  if (distance === 0) return 'Today';
  if (distance === 1) return 'Tomorrow';
  if (distance === -1) return 'Yesterday';
  return dayLabel(day);
}

/** For the middle of a sentence: `tomorrow`, but `Fri, Dec 25`. */
export function relativeDayInline(day: number): string {
  return Math.abs(day - today()) <= 1 ? relativeDay(day).toLowerCase() : `on ${dayLabel(day)}`;
}

/** `2026-12-24`, for date inputs and file names. */
export function isoDay(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

export function parseIsoDay(value: string): number | null {
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) ? null : Math.round(time / 86_400_000);
}

export function duration(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`;
  const rounded = minutes >= 600 ? Math.round(minutes / 60) * 60 : Math.round(minutes / 5) * 5;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}
