import { useEffect, useState } from 'react';
import { mustKnowTopics } from '../content';
import type { Platform } from '../content/types';
import { CheckIcon, ChevronLeft, ChevronRight } from '../components/Icons';
import { InlineCode, primaryButton, secondaryButton } from '../components/ui';
import { duration, plural } from '../lib/day';
import { loadCritical, type DrillQuestion } from '../lib/drill';
import { usePageMeta } from '../lib/meta';
import { Link } from '../lib/router';
import { pageText } from '../site';
import { useDone, useDrill, usePlan } from '../lib/storage';

const RESULT = {
  got: ['Got it', 'text-emerald-700 dark:text-emerald-300'],
  almost: ['Almost', 'text-amber-800 dark:text-amber-300'],
  missed: ['Missed', 'text-rose-700 dark:text-rose-300'],
} as const;

/** The short list: ranked topics, then the critical questions in order. */
export function MustKnowPage({ platform }: { platform: Platform }) {
  const done = useDone();
  const drill = useDrill();
  const plan = usePlan();
  const topics = mustKnowTopics(platform);
  const text = pageText.mustKnow(platform.name, topics.length, platform.critical.length);
  usePageMeta(`/${platform.id}/must-know`, text.title, text.description);
  const [questions, setQuestions] = useState<DrillQuestion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const answered = platform.critical.filter(([id]) => drill.cards[id]).length;
  const shortTime = topics.reduce((sum, { topic }) => sum + (topic.short ?? topic.minutes), 0);
  const fullTime = topics.reduce((sum, { topic }) => sum + topic.minutes, 0);

  useEffect(() => {
    let cancelled = false;
    loadCritical(platform.id).then(
      (list) => !cancelled && setQuestions(list),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [platform.id]);

  return (
    <div className="guide-surface mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <nav className="text-sm font-semibold text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to={`/${platform.id}`} className="inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-white">
          <ChevronLeft width={14} height={14} /> {platform.name}
        </Link>
      </nav>
      <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl">{platform.name}: what you must know</h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        A senior interviewer is likely to ask these, and a weak answer can cost you the round. Both lists run from most to least important, so start at the top and stop where your time ends.
      </p>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <Link to={`/${platform.id}/drill?quiz=mix`} className={primaryButton}>
          Quick quiz on ten of them
        </Link>
        <Link to={`/${platform.id}/drill?set=critical`} className={secondaryButton}>
          Say ten out loud
        </Link>
        {!plan && (
          <Link to={`/plan?track=${platform.id}`} className={secondaryButton}>
            Make a plan from this
          </Link>
        )}
      </div>

      <h2 className="mt-12 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">{plural(topics.length, 'must-know topic')}</h2>
      <p className="mt-1 text-slate-600 dark:text-slate-400">
        About {duration(shortTime)} in short form, {duration(fullTime)} in full.
      </p>
      <ol className="card mt-4 divide-y divide-slate-100 dark:divide-slate-800">
        {topics.map(({ topic, section }, index) => (
          <li key={topic.id}>
            <Link to={`/${topic.id}?view=short`} className="group flex items-center gap-4 px-4 py-3.5 sm:px-5">
              <span className="w-6 shrink-0 text-right text-sm font-bold tabular-nums text-slate-500 dark:text-slate-400">{index + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-bold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">{topic.title}</span>
                <span className="mt-0.5 block text-sm text-slate-600 dark:text-slate-400">
                  {section.title} · {topic.short ?? topic.minutes} min short, {topic.minutes} min full
                </span>
              </span>
              {done[topic.id] ? <CheckIcon className="shrink-0 text-emerald-600" aria-label="Done" /> : <ChevronRight className="shrink-0 text-slate-400" />}
            </Link>
          </li>
        ))}
      </ol>

      <h2 className="mt-12 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">{platform.critical.length} critical questions</h2>
      <p className="mt-1 text-slate-600 dark:text-slate-400">
        {answered ? `You have answered ${answered} in the drill. ` : ''}Tap one to read its answer.
      </p>
      {failed && <p className="mt-4 text-slate-600 dark:text-slate-400">The questions could not load. Open this page again when you are connected.</p>}
      <ol className="card mt-4 divide-y divide-slate-100 dark:divide-slate-800">
        {questions?.map((question, index) => {
          const card = drill.cards[question.id];
          return (
            <li key={question.id}>
              <Link to={`/${question.topic}#q${question.number}`} className="group flex items-start gap-4 px-4 py-3.5 sm:px-5">
                <span className="w-6 shrink-0 pt-0.5 text-right text-sm font-bold tabular-nums text-slate-500 dark:text-slate-400">{index + 1}</span>
                <span className="min-w-0 flex-1 font-semibold leading-snug text-slate-800 group-hover:text-brand-700 dark:text-slate-200 dark:group-hover:text-brand-300">
                  <InlineCode text={question.text} />
                </span>
                {card && <span className={`shrink-0 pt-0.5 text-sm font-bold ${RESULT[card.result][1]}`}>{RESULT[card.result][0]}</span>}
              </Link>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
