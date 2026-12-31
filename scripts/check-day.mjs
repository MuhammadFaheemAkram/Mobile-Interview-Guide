/** `checked:` is the day somebody last read the whole page against its sources, so it can't be missing, unreadable or still to come. */
export function checkDay(value, report) {
  const day = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) report('needs "checked" with the day of its last full check, like 2026-12-23');
  // A day ahead is allowed, because it can be tomorrow already where the author is.
  else if (Date.parse(day) > Date.now() + 86_400_000) report(`"checked" lies in the future: ${day}`);
}
