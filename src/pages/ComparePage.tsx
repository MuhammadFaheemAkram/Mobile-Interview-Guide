import { Suspense, useEffect, useMemo, useState } from 'react';
import { comparisons, findTopic, loadTopicBody } from '../content';
import { COMPARED, splitComparison, type ComparedId, type ComparisonMeta } from '../content/compare';
import { CompareTable } from '../components/CompareTable';
import { ChevronLeft, ChevronRight } from '../components/Icons';
import { InlineCode } from '../components/ui';
import { usePageMeta } from '../lib/meta';
import { prerenderedArticle } from '../lib/prerendered';
import { Link } from '../lib/router';
import { setCompared, useCompared } from '../lib/storage';
import { Markdown } from '../markdown/lazy';
import { pageText } from '../site';

const article = 'article prose prose-slate dark:prose-invert';
const heading = 'text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white';

/** One question, answered for four platforms. */
export function ComparePage({ page }: { page: ComparisonMeta }) {
  const path = `/compare/${page.slug}`;
  usePageMeta(path, pageText.comparison(page.title).title, page.summary);
  const [body, setBody] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const index = comparisons.indexOf(page);

  useEffect(() => {
    let cancelled = false;
    // The renderer comes along, so the whole page appears at once.
    Promise.all([loadTopicBody(page), Markdown.preload()]).then(
      ([text]) => !cancelled && setBody(text),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [page]);

  const parts = useMemo(() => (body === null ? null : splitComparison(body)), [body]);
  const ready = prerenderedArticle(path);

  return (
    <div className="mx-auto max-w-7xl px-4 pb-24 pt-6 sm:px-8 lg:pt-10">
      <nav className="mb-4 text-sm font-semibold text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to="/compare" className="inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-white">
          <ChevronLeft width={14} height={14} /> {pageText.compare.title}
        </Link>
      </nav>
      <h1 className="max-w-reading text-[1.75rem] font-extrabold leading-tight tracking-tight text-slate-900 dark:text-white sm:text-4xl sm:leading-tight">{page.question}</h1>

      {failed && (
        <p className="mt-6 text-lg text-slate-600 dark:text-slate-300">This page could not load. If you are offline, open it again once you are connected.</p>
      )}
      {!parts && !failed && (ready ? <div dangerouslySetInnerHTML={{ __html: ready }} /> : <div className="min-h-[70vh]" />)}
      {parts && (
        <Suspense fallback={<div className="min-h-[70vh]" />}>
          {/* An article fills its box, so the reading width sits on the box. */}
          <div className="mt-5 max-w-reading">
            <div className={article}>
              <Markdown source={parts.opening} />
            </div>
          </div>

          <h2 className={`${heading} mt-12`}>Side by side</h2>
          <CompareTable rows={parts.rows} />

          <h2 className={`${heading} mt-14`}>What you would say</h2>
          <Answers page={page} answers={parts.answers} />

          <div className="mt-14 max-w-reading">
            <div className={article}>
              <h2>If you are changing platform</h2>
              <Markdown source={parts.switching} />
              <h2>What a lead adds</h2>
              <Markdown source={parts.lead} />
            </div>
          </div>

          <div className="no-print mt-14 grid gap-3 border-t border-slate-200 pt-8 dark:border-slate-800 sm:grid-cols-2">
            <Neighbour page={comparisons[index - 1]} label="Previous" />
            <Neighbour page={comparisons[index + 1]} label="Next" />
          </div>
        </Suspense>
      )}
    </div>
  );
}

function Neighbour({ page, label }: { page?: ComparisonMeta; label: 'Previous' | 'Next' }) {
  if (!page) return <span className="max-sm:hidden" />;
  const next = label === 'Next';
  return (
    <Link to={`/compare/${page.slug}`} className={`card group p-4 hover:border-brand-300 dark:hover:border-brand-700 ${next ? 'text-right' : ''}`}>
      <span className={`flex items-center gap-1 text-sm font-semibold text-slate-500 dark:text-slate-400 ${next ? 'justify-end' : ''}`}>
        {!next && <ChevronLeft width={14} height={14} />}
        {label}
        {next && <ChevronRight width={14} height={14} />}
      </span>
      <span className="mt-1 block font-bold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">{page.title}</span>
    </Link>
  );
}

const known = (id: string | undefined): id is ComparedId => COMPARED.some(([other]) => other === id);

/** One answer at a time on a phone, two next to each other where they fit. The reader picks which, and the choice holds for every page. */
function Answers({ page, answers }: { page: ComparisonMeta; answers: Record<ComparedId, string> }) {
  const saved = useCompared();
  const left: ComparedId = known(saved?.[0]) ? saved[0] : 'ios';
  const right: ComparedId = known(saved?.[1]) && saved[1] !== left ? saved[1] : left === 'android' ? 'ios' : 'android';
  // Picking what the other side shows swaps the two, so they never show the same answer.
  const choose = (side: 0 | 1, id: ComparedId) => {
    const other = side === 0 ? right : left;
    const mine = side === 0 ? left : right;
    const pair: [string, string] = side === 0 ? [id, id === other ? mine : other] : [id === other ? mine : other, id];
    setCompared(pair);
  };
  return (
    <div className="mt-4 lg:grid lg:grid-cols-2 lg:gap-10">
      <Answer page={page} id={left} text={answers[left]} onChoose={(id) => choose(0, id)} label="Platform" />
      <div className="hidden lg:block">
        <Answer page={page} id={right} text={answers[right]} onChoose={(id) => choose(1, id)} label="Platform to compare with" />
      </div>
    </div>
  );
}

function Answer({ page, id, text, onChoose, label }: { page: ComparisonMeta; id: ComparedId; text: string; onChoose: (id: ComparedId) => void; label: string }) {
  return (
    <section className="min-w-0" aria-label={COMPARED.find(([other]) => other === id)![1]}>
      {/* Stays in reach while reading, so the same line of two answers is one tap apart. */}
      <div className="no-print sticky top-[var(--header-h)] z-20 -mx-4 bg-paper/95 px-4 py-2 backdrop-blur dark:bg-paper-dark/95 sm:-mx-8 sm:px-8 lg:mx-0 lg:px-0">
        <div className="grid grid-cols-4 gap-1 rounded-2xl bg-slate-200/70 p-1 dark:bg-slate-800" role="group" aria-label={label}>
          {COMPARED.map(([other, name]) => (
            <button
              key={other}
              type="button"
              aria-pressed={other === id}
              onClick={() => onChoose(other)}
              className={`min-h-11 rounded-xl px-1 text-sm font-bold leading-tight transition-colors ${
                other === id
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className={`${article} compare-answer`}>
        <Markdown key={id} source={text} />
      </div>
      <h3 className="mt-6 text-sm font-bold text-slate-600 dark:text-slate-400">The full answers</h3>
      <ul className="mt-1">
        {page.from[id].map(([topic, number, question]) => (
          <li key={`${topic}#${number}`}>
            <Link to={`/${topic}#q${number}`} className="group flex items-start gap-2 py-2">
              <ChevronRight width={16} height={16} className="mt-1 shrink-0 text-slate-400" />
              <span>
                <span className="block font-semibold leading-snug text-slate-800 group-hover:text-brand-700 dark:text-slate-200 dark:group-hover:text-brand-300">
                  <InlineCode text={question} />
                </span>
                <span className="block text-sm text-slate-600 dark:text-slate-400">{findTopic(topic)?.topic.title}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The list of comparison pages. */
export function CompareIndexPage() {
  usePageMeta('/compare', pageText.compare.title, pageText.compare.description);
  return (
    <div className="guide-surface mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-4xl">{pageText.compare.title}</h1>
      <p className="mt-3 text-lg leading-relaxed text-slate-600 dark:text-slate-300">
        A lead is asked about the platforms they don't write every day, and so is anyone changing platform. Each page answers one question for iOS, Android, Flutter and React Native, with the same small task in code for all four.
      </p>
      <ol className="card mt-8 divide-y divide-slate-100 dark:divide-slate-800">
        {comparisons.map((page, index) => (
          <li key={page.slug}>
            <Link to={`/compare/${page.slug}`} className="group flex items-start gap-4 px-4 py-4 sm:px-5">
              <span className="w-6 shrink-0 pt-0.5 text-right text-sm font-bold tabular-nums text-slate-500 dark:text-slate-400">{index + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-bold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">{page.question}</span>
                <span className="mt-1 block text-sm leading-relaxed text-slate-600 dark:text-slate-400">{page.summary}</span>
              </span>
              <ChevronRight className="mt-0.5 shrink-0 text-slate-400" />
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
