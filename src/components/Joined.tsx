import { findTopic, joinedBy } from '../content';
import type { TopicRef } from '../content/types';
import { Link } from '../lib/router';
import { ChevronRight, ClockIcon } from './Icons';

const roundPath = ({ platform, topic }: TopicRef) => `/${platform.id}/round?case=${topic.slug}`;
const action = 'inline-flex min-h-11 items-center gap-1.5 font-bold text-brand-700 hover:underline dark:text-brand-300';

/** At the top of a design case that has a timed round: better tried first than read first. */
export function TryRound({ refInfo }: { refInfo: TopicRef }) {
  if (!refInfo.topic.round) return null;
  return (
    <p className="no-print mt-5 leading-relaxed text-slate-600 dark:text-slate-400">
      <Link to={roundPath(refInfo)} className={action}>
        <ClockIcon width={18} height={18} /> Try it before you read it: 45 minutes on the clock
      </Link>
    </p>
  );
}

/** At the end of a page: the same case for one platform, or the page that joins app and server. */
export function JoinedLinks({ refInfo }: { refInfo: TopicRef }) {
  const sides = (refInfo.topic.joins ?? []).map((id) => findTopic(id)).filter((ref) => ref !== undefined);
  const joined = joinedBy(refInfo.topic.id);
  if (!sides.length && !joined.length) return null;
  return (
    <div className="mt-8">
      <h2 className="text-sm font-bold text-slate-600 dark:text-slate-400">{sides.length ? 'One side of this case in depth' : 'The app and its server in one answer'}</h2>
      <ul className="mt-1">
        {sides.map(({ platform, topic }) => (
          <li key={topic.id}>
            <Link to={`/${topic.id}`} className={action}>
              {platform.name}: {topic.title} <ChevronRight width={16} height={16} className="shrink-0" />
            </Link>
          </li>
        ))}
        {joined.map((ref) => (
          <li key={ref.topic.id} className="flex flex-wrap gap-x-6">
            <Link to={`/${ref.topic.id}`} className={action}>
              {ref.platform.name}: {ref.topic.title} <ChevronRight width={16} height={16} className="shrink-0" />
            </Link>
            <Link to={roundPath(ref)} className={action}>
              Practise it in 45 minutes <ChevronRight width={16} height={16} className="shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
