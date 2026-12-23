import { findTopic } from '../content';
import { duration, plural } from '../lib/day';
import { drillProgress, itemDone, ROUND_MINUTES, type Plan, type PlanItem } from '../lib/plan';
import { Link } from '../lib/router';
import { setDone, tickPlanItem, useDone, useDrill } from '../lib/storage';
import { CheckIcon } from './Icons';

/** A case with less time than a round needs is worked through on its own page. */
const roundOf = (item: PlanItem) => (item.kind === 'case' && item.minutes >= ROUND_MINUTES && item.topic ? findTopic(item.topic)?.topic.round : undefined);

/** Where an item of the plan is done. */
export function itemPath(plan: Plan, item: PlanItem): string {
  if (item.kind === 'drill') return `/${plan.track}/drill?set=plan&day=${item.id.split(':')[1]}`;
  // With time to practise, a design case starts as a timed round and not as a page to read.
  if (roundOf(item)) {
    const [track, , slug] = item.topic!.split('/');
    return `/${track}/round?case=${slug}`;
  }
  return `/${item.topic}?view=${item.view ?? 'full'}`;
}

export function itemTitle(item: PlanItem): string {
  const title = item.topic ? (findTopic(item.topic)?.topic.title ?? item.topic) : '';
  switch (item.kind) {
    case 'drill':
      return `Drill ${plural(item.count ?? 0, 'question')}`;
    case 'case':
      return title;
    case 'rapid':
      return 'Rapid-fire revision';
    case 'puzzles':
      return title;
    case 'stories':
      return 'Prepare two of your own stories';
    default:
      return title;
  }
}

function itemHint(item: PlanItem): string {
  switch (item.kind) {
    case 'drill':
      return 'Answer out loud, then check';
    case 'case':
      if (roundOf(item)) return 'Timed round: 45 minutes, then score yourself';
      return item.view === 'short' ? 'Design case: talk the outline through out loud' : 'Design case: sketch your own answer first, then compare';
    case 'rapid':
      return 'Read the question, answer in one line, move on';
    case 'puzzles':
      return 'Say your answer before you open the solution';
    case 'stories':
      return '“Tell me about yourself”, and one thing that went wrong';
    default:
      return item.view === 'short' ? 'Short version' : 'Full topic';
  }
}

export function PlanItemRow({ plan, item, carried = false }: { plan: Plan; item: PlanItem; carried?: boolean }) {
  const done = useDone();
  const drill = useDrill();
  const finished = itemDone(plan, item, done, drill);
  const answered = item.kind === 'drill' ? drillProgress(plan, item, drill) : 0;
  const title = itemTitle(item);
  const continues = !carried && plan.days.some((day) => day.carry === item.id);
  // A drill counts itself. A tick only adds "I did this somewhere else".
  const locked = item.kind === 'drill' && finished && !plan.ticks[item.id];

  const toggle = () => {
    if (item.kind === 'read' && item.topic) setDone(item.topic, !finished);
    // A tick made by hand always wins, so ticking off also clears it.
    if (item.kind !== 'read' || plan.ticks[item.id]) tickPlanItem(item.id, !finished);
    if (item.kind !== 'read' && item.topic && finished) setDone(item.topic, false);
  };

  return (
    <li className="flex items-stretch border-t border-slate-100 first:border-t-0 dark:border-slate-800">
      <button
        type="button"
        role="checkbox"
        aria-checked={finished}
        aria-label={`${title}: ${finished ? 'done' : 'not done'}`}
        onClick={toggle}
        disabled={locked}
        className="flex w-14 shrink-0 items-center justify-center"
      >
        <span
          className={`flex h-6 w-6 items-center justify-center rounded-full ${
            finished ? 'bg-emerald-600 text-white' : 'border-2 border-slate-400 dark:border-slate-500'
          }`}
        >
          {finished && <CheckIcon width={14} height={14} strokeWidth={3.5} />}
        </span>
      </button>
      <Link to={itemPath(plan, item)} className="group flex min-w-0 flex-1 items-center gap-3 py-3.5 pr-4">
        <span className="min-w-0 flex-1">
          <span
            className={`block font-bold leading-snug group-hover:text-brand-700 dark:group-hover:text-brand-300 ${
              finished ? 'text-slate-500 line-through decoration-slate-400 dark:text-slate-400' : 'text-slate-900 dark:text-white'
            }`}
          >
            {carried && 'Carry on: '}
            {title}
          </span>
          <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">
            {item.kind === 'drill' && answered > 0 && !finished ? `${answered} of ${item.count} answered` : itemHint(item)}
            {continues && !finished && ', carries on the next day'}
          </span>
        </span>
        <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-500 dark:text-slate-400">{duration(item.minutes)}</span>
      </Link>
    </li>
  );
}

export function PlanItemList({ plan, items, carry }: { plan: Plan; items: PlanItem[]; carry?: string }) {
  const carried = carry ? plan.days.flatMap((day) => day.items).find((item) => item.id === carry) : undefined;
  return (
    <ul className="card overflow-hidden">
      {carried && <PlanItemRow plan={plan} item={carried} carried />}
      {items.map((item) => (
        <PlanItemRow key={item.id} plan={plan} item={item} />
      ))}
    </ul>
  );
}
