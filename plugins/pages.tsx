/** @jsxRuntime automatic */
/**
 * Ready-made HTML for every address, written after the site is built.
 *
 * The site itself runs in the browser, so without this every address would share one empty page with
 * one title. Search engines and link previews read these files; readers see the text at once, and the
 * app takes over when it has loaded. Also writes sitemap.xml, robots.txt, 404.html and app.html, an
 * empty shell the service worker keeps for offline use.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Element, ElementContent } from 'hast';
import { DEFAULT_DESCRIPTION, HOME_TITLE, pageText, SITE_NAME, SITE_URL } from '../src/site';
import { remarkCallouts, remarkCollapsibles, remarkHeadingIds } from '../src/markdown/remark';
import { CompareTable } from '../src/components/CompareTable';
import { RowsTable, TableOfRows } from '../src/components/RowsTable';
import { LEVELS } from '../src/content/exercises';
import { CASE_LEVELS } from '../src/content/cases';
import { checkedText } from '../src/content/checked';
import { playText } from '../src/content/plays';
import { COMPARED, splitComparison } from '../src/content/compare';
import { knowNote, stageTopics } from '../src/content/paths';
import type { Content, FollowUpRow, PlatformMeta, TopicMeta } from './content';

interface Page {
  path: string;
  title?: string;
  description: string;
  image: string;
  body: string;
  sidebar?: boolean;
  /** Keeps the page out of search. Its address carries a query, so it names no address of its own either: a chat app could open that one instead. */
  unlisted?: boolean;
}

const classes = (node: Element | undefined): string[] => {
  const value: unknown = node?.properties?.className;
  return Array.isArray(value) ? value.map(String) : [];
};

function textOf(nodes: ElementContent[]): string {
  return nodes.map((node) => (node.type === 'text' ? node.value : node.type === 'element' ? textOf(node.children) : '')).join('');
}

const CALLOUT_LABELS: Record<string, string> = { tip: 'Tip', warning: 'Watch out', caution: 'Watch out', important: 'Important', trap: 'Interview trap', senior: 'Senior insight' };

/** The same markup as src/markdown/Markdown.tsx, without anything that needs JavaScript. */
function components(base: string, plays: Content['plays'], track = '', followUps?: ReadonlyMap<number, FollowUpRow[]>): Components {
  const link = (to: string) => base.replace(/\/$/, '') + to;
  return {
    section({ node, children }) {
      const next = followUps?.get(Number(node?.properties?.dataQuestion));
      return (
        <section className={classes(node).join(' ') || undefined}>
          {children}
          {next && (
            <div className="follow-ups">
              <p className="follow-ups__label">Follow-up questions</p>
              <ul>
                {next.map(([id, topic, number, text]) => (
                  <li key={id}>
                    <a href={link(`/${track}/${topic}#q${number}`)}>{plain(text)}</a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      );
    },
    pre({ node }) {
      const code = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code');
      const language = classes(code).find((name) => name.startsWith('language-'))?.slice(9);
      // The app draws diagrams; their source would only confuse a reader.
      if (language === 'mermaid') return null;
      // Without JavaScript a play is what happens in it, told in order.
      const play = language === 'play' && plays.get(textOf(code?.children ?? []).trim());
      if (play) {
        return (
          <figure>
            <figcaption>{play.title}</figcaption>
            {play.code && (
              <div className="code-block not-prose">
                <pre>
                  <code>{play.code}</code>
                </pre>
              </div>
            )}
            <ol>
              {playText(play).map((text) => (
                <li key={text}>{text.split(/`([^`]+)`/).map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part))}</li>
              ))}
            </ol>
          </figure>
        );
      }
      return (
        <div className="code-block not-prose">
          <pre>
            <code>{textOf(code?.children ?? [])}</code>
          </pre>
        </div>
      );
    },
    table: ({ children }) => (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    ),
    aside({ node, children }) {
      const kind = String(node?.properties?.dataCallout ?? 'note');
      return (
        <aside className={`callout callout-${kind}`}>
          <p className="callout__label">{CALLOUT_LABELS[kind] ?? 'Note'}</p>
          {children}
        </aside>
      );
    },
    div({ node, children }) {
      const names = classes(node);
      if (!names.includes('reveal')) return <div className={names.join(' ') || undefined}>{children}</div>;
      return (
        <details className="reveal">
          <summary>Show {String(node?.properties?.dataLabel ?? 'solution').toLowerCase()}</summary>
          <div className="reveal__body">{children}</div>
        </details>
      );
    },
    a({ href = '', children }) {
      return <a href={href.startsWith('/') ? link(href) : href}>{children}</a>;
    },
  };
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Titles from Markdown without its marks. */
const plain = (text: string) => text.replace(/[`*]/g, '');

function Frame({ base, sidebar, children }: { base: string; sidebar?: boolean; children: ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="site-header">
        <div className="mx-auto flex h-full max-w-[90rem] items-center gap-2 px-3.5 sm:px-7">
          <a href={base} className="font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            {SITE_NAME}
          </a>
        </div>
      </header>
      <div className="site-body mx-auto flex max-w-[90rem]">
        {sidebar && <div className="hidden w-72 shrink-0 border-r border-slate-200 dark:border-slate-800 lg:block" />}
        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}

const h1 = 'text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 sm:text-4xl';
const lead = 'mt-3 lede';

function Listing({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl px-4 pb-24 pt-8 sm:px-8 sm:pt-12">
      <h1 className={h1}>{title}</h1>
      <p className={lead}>{text}</p>
      {children && <div className="article prose prose-slate mt-8 dark:prose-invert">{children}</div>}
    </div>
  );
}

function pagesOf(content: Content, base: string): Page[] {
  const pages: Page[] = [];
  const link = (to: string) => base.replace(/\/$/, '') + to;
  const render = (page: Omit<Page, 'body'>, body: ReactNode) =>
    pages.push({
      ...page,
      body: renderToStaticMarkup(
        <Frame base={base} sidebar={page.sidebar}>
          {body}
        </Frame>,
      ),
    });
  const ready = content.platforms.filter((platform) => platform.sections.some((section) => section.topics.length));
  const image = (platform?: PlatformMeta) => (platform ? `/previews/${platform.id}.png` : '/previews/site.png');

  render(
    { path: '/', description: DEFAULT_DESCRIPTION, image: image() },
    <Listing title="Interview coming up? Start with what matters." text={DEFAULT_DESCRIPTION}>
      <ul>
        {ready.map((platform) => (
          <li key={platform.id}>
            <a href={link(`/${platform.id}`)}>{platform.name}</a>: {platform.tagline}
          </li>
        ))}
      </ul>
      {content.paths.list.length > 0 && (
        <>
          <h2>
            <a href={link('/paths')}>{pageText.paths.title}</a>
          </h2>
          <ul>
            {content.paths.list.map((path) => (
              <li key={path.slug}>
                <a href={link(`/paths/${path.slug}`)}>{path.title}</a>
              </li>
            ))}
          </ul>
        </>
      )}
    </Listing>,
  );
  render({ path: '/plan', ...pageText.plan, image: image() }, <Listing title={pageText.plan.title} text={pageText.plan.description} />);
  render({ path: '/mock', ...pageText.mock, image: image() }, <Listing title={pageText.mock.title} text={pageText.mock.description} />);
  render(
    { path: '/stories', ...pageText.stories, image: image() },
    <Listing title="Your own stories" text={pageText.stories.description}>
      {content.book.kinds.map((kind) => (
        <section key={kind.id}>
          <h2>{kind.title}</h2>
          <p>{kind.about}</p>
        </section>
      ))}
    </Listing>,
  );
  render({ path: '/saved', ...pageText.saved, image: image() }, <Listing title={pageText.saved.title} text={pageText.saved.description} />);
  render({ path: '/today', ...pageText.today, image: image() }, <Listing title={pageText.today.title} text={pageText.today.description} />);
  render({ path: '/progress', ...pageText.progress, image: image() }, <Listing title={pageText.progress.title} text={pageText.progress.description} />);

  const topicsById = new Map(ready.flatMap((platform) => platform.sections.flatMap((section) => section.topics.map((topic) => [topic.id, { platform, topic }] as const))));
  const joinedBy = (id: string) => [...topicsById.values()].filter(({ topic }) => topic.joins?.includes(id));
  /** Links between a joined case and the pages it joins, both ways. */
  const related = (topic: TopicMeta) => [...(topic.joins ?? []).flatMap((id) => topicsById.get(id) ?? []), ...joinedBy(topic.id)];

  if (content.paths.list.length) {
    const picture = '/previews/paths.png';
    render(
      { path: '/paths', ...pageText.paths, image: picture },
      <Listing title={pageText.paths.title} text={pageText.paths.description}>
        <ul>
          {content.paths.list.map((path) => (
            <li key={path.slug}>
              <a href={link(`/paths/${path.slug}`)}>{path.title}</a>: {path.summary}
            </li>
          ))}
        </ul>
      </Listing>,
    );
    for (const path of content.paths.list) {
      const from = path.from[0];
      render(
        { path: `/paths/${path.slug}`, title: path.title, description: path.summary, image: path.featured ? `/previews/path-${path.slug}.png` : picture },
        <Listing title={path.title} text={path.summary}>
          <h2>Where you end up</h2>
          <ul>
            {path.outcome.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {path.stages.map((stage, index) => (
            <section key={stage.id}>
              <h2>
                {index + 1}. {stage.title}
              </h2>
              <p>{stage.why}</p>
              {knowNote(stage, from) && <p>{knowNote(stage, from)}</p>}
              <ul>
                {stageTopics(stage, from).map((id) => (
                  <li key={id}>
                    <a href={link(`/${id}`)}>{topicsById.get(id)?.topic.title}</a>
                  </li>
                ))}
              </ul>
              {stage.build && (
                <p>
                  <strong>Build it:</strong> {stage.build}
                </p>
              )}
              <p>
                <strong>Move on when:</strong> {stage.ready}
              </p>
            </section>
          ))}
          <h2>What this guide doesn't cover</h2>
          <ul>
            {path.gaps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Listing>,
      );
    }
  }

  const markdown = components(base, content.plays);
  if (content.stories.list.length) {
    render(
      { path: '/cases', ...pageText.cases, image: image() },
      <Listing title="What would you do next?" text={pageText.cases.description}>
        <ul>
          {content.stories.list.map((item) => (
            <li key={item.id}>
              <a href={link(`/cases/${item.id}`)}>{item.title}</a>: {item.summary}
            </li>
          ))}
        </ul>
      </Listing>,
    );
    for (const item of content.stories.cases.values()) {
      const text = (source: string) => (
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdown}>
          {source}
        </ReactMarkdown>
      );
      render(
        { path: `/cases/${item.id}`, ...pageText.caseOf(item), image: image(ready.find(({ id }) => id === item.tracks[0])) },
        // Same widths as src/pages/CasePage.tsx. Without JavaScript the case is told with all its choices.
        <div className="mx-auto max-w-3xl px-5 pb-24 pt-6 sm:px-8 sm:pt-10">
          <nav className="text-[0.9375rem] text-slate-500 dark:text-slate-400">
            <a href={link('/cases')} className="inline-flex min-h-8 items-center">
              All cases
            </a>
          </nav>
          <h1 className="mt-3 text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.5rem]">{item.title}</h1>
          <p className="mt-3 text-[0.9375rem] text-slate-600 dark:text-slate-400">
            {item.tracks.map((track) => ready.find(({ id }) => id === track)?.name).join(', ')}. {CASE_LEVELS[item.level]}, about {item.minutes} min
          </p>
          {/* Room for the button that saves the page. */}
          <div className="mt-2 h-11" />
          <div className="article prose prose-slate mt-8 dark:prose-invert">
            {text(item.opening)}
            {item.scenes.map((scene) => (
              <section key={scene.id}>
                {scene.say && text(scene.say)}
                <h2>{plain(scene.ask)}</h2>
                {scene.options.map((option) => (
                  <details key={option.id}>
                    <summary>{plain(option.do)}</summary>
                    {option.see && text(option.see)}
                    {text(option.why)}
                  </details>
                ))}
              </section>
            ))}
            <details>
              <summary>What happened</summary>
              {text(item.ending.cause)}
              {text(item.ending.tell)}
              {text(item.ending.keep.map((line) => `- ${line}`).join('\n'))}
            </details>
            <h2>Read next</h2>
            <ul>
              {item.topics.map((id) => (
                <li key={id}>
                  <a href={link(`/${id}`)}>{topicsById.get(id)?.topic.title}</a>
                </li>
              ))}
            </ul>
          </div>
        </div>,
      );
    }
  }

  const comparisons = content.comparisons.list;
  if (comparisons.length) {
    const picture = '/previews/compare.png';
    render(
      { path: '/compare', ...pageText.compare, image: picture },
      <Listing title={pageText.compare.title} text={pageText.compare.description}>
        <ol>
          {comparisons.map((page) => (
            <li key={page.slug}>
              <a href={link(`/compare/${page.slug}`)}>{page.question}</a> {page.summary}
            </li>
          ))}
        </ol>
      </Listing>,
    );
    for (const page of comparisons) {
      const parts = splitComparison(content.comparisons.bodies.get(page.slug)!);
      const text = (source: string) => <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdown}>{source}</ReactMarkdown>;
      const heading = 'text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100';
      const article = 'article prose prose-slate dark:prose-invert';
      // Same widths and spacing as src/pages/ComparePage.tsx.
      render(
        { path: `/compare/${page.slug}`, title: pageText.comparison(page.title).title, description: page.summary, image: picture },
        <div className="mx-auto max-w-7xl px-4 pb-24 pt-6 sm:px-8 lg:pt-10">
          <nav className="mb-4 text-[0.9375rem] text-slate-500 dark:text-slate-400">
            <a href={link('/compare')} className="inline-flex min-h-8 items-center">
              {pageText.compare.title}
            </a>
          </nav>
          <h1 className="max-w-reading text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.625rem]">{page.question}</h1>
          <div className="mt-3 h-11" />
          <div data-article="">
            <div className="mt-5 max-w-reading">
              <div className={article}>{text(parts.opening)}</div>
            </div>
            <h2 className={`${heading} mt-12`}>Side by side</h2>
            <CompareTable rows={parts.rows} />
            <div className="mt-14 max-w-reading">
              <div className={article}>
                {COMPARED.map(([id, name]) => (
                  <section key={id}>
                    <h2>{name}</h2>
                    {text(parts.answers[id])}
                    <ul>
                      {page.from[id].map(([topic, number, question]) => (
                        <li key={`${topic}#${number}`}>
                          <a href={link(`/${topic}#q${number}`)}>{plain(question)}</a>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
                <h2>If you are changing platform</h2>
                {text(parts.switching)}
                <h2>What a lead adds</h2>
                {text(parts.lead)}
              </div>
            </div>
          </div>
        </div>,
      );
    }
  }
  for (const platform of ready) {
    const followUps = new Map<string, Map<number, FollowUpRow[]>>();
    for (const [, topic, number, next] of content.followUps.get(platform.id) ?? []) {
      const id = `${platform.id}/${topic}`;
      followUps.set(id, (followUps.get(id) ?? new Map<number, FollowUpRow[]>()).set(number, next));
    }
    const topics = platform.sections.flatMap((section) => section.topics);
    const questions = topics.reduce((sum, topic) => sum + topic.questions, 0);
    const common = { image: image(platform), sidebar: true };
    render(
      {
        path: `/${platform.id}`,
        title: `${platform.name} interview guide`,
        description: `${platform.tagline}. ${topics.length} topics and ${questions.toLocaleString('en')} interview questions with answers.`,
        ...common,
      },
      <Listing title={platform.name} text={platform.tagline}>
        <ul>
          <li>
            <a href={link(`/${platform.id}/must-know`)}>Must-know topics and critical questions</a>
          </li>
          <li>
            <a href={link(`/${platform.id}/drill`)}>Quick drill</a>
          </li>
          <li>
            <a href={link(`/${platform.id}/mock`)}>Mock interview</a>
          </li>
          {platform.exercises.length > 0 && (
            <li>
              <a href={link(`/${platform.id}/exercises`)}>Exercises that run on the page</a>
            </li>
          )}
          {content.stories.list
            .filter(({ tracks }) => tracks.includes(platform.id))
            .map((item) => (
              <li key={item.id}>
                <a href={link(`/cases/${item.id}`)}>What would you do next? {item.title}</a>
              </li>
            ))}
          {topics.some((topic) => topic.round) && (
            <li>
              <a href={link(`/${platform.id}/round`)}>{pageText.round.title}</a>
            </li>
          )}
        </ul>
        {platform.sections.map((section) => (
          <section key={section.id}>
            <h2>
              <a href={link(`/${section.id}`)}>{section.title}</a>
            </h2>
            <ul>
              {section.topics.map((topic) => (
                <li key={topic.id}>
                  <a href={link(`/${topic.id}`)}>{topic.title}</a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </Listing>,
    );

    const drill = pageText.drill(platform.name);
    render({ path: `/${platform.id}/drill`, ...drill, image: common.image }, <Listing title={drill.title} text={drill.description} />);

    const exercises = content.exercises.get(platform.id) ?? [];
    if (exercises.length) {
      const text = pageText.exercises(platform.name, exercises.length);
      render(
        { path: `/${platform.id}/exercises`, ...text, ...common },
        <Listing title="Write it and run it" text={text.description}>
          {[...new Set(exercises.map(({ part }) => part))].map((part) => (
            <section key={part}>
              <h2>{part}</h2>
              <ul>
                {exercises
                  .filter((exercise) => exercise.part === part)
                  .map((exercise) => (
                    <li key={exercise.id}>
                      <a href={link(`/${platform.id}/exercises/${exercise.id}`)}>{exercise.title}</a>, {LEVELS[exercise.level].toLowerCase()}, about {exercise.minutes} minutes
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </Listing>,
      );
      for (const exercise of exercises)
        render(
          {
            path: `/${platform.id}/exercises/${exercise.id}`,
            title: `${exercise.title}: ${platform.name} exercise`,
            description: `Write it, run it and get it checked: a ${platform.name} interview exercise on ${exercise.part.toLowerCase()}, about ${exercise.minutes} minutes.`,
            image: common.image,
          },
          // Same widths as src/pages/ExercisePage.tsx.
          <div className="mx-auto max-w-[84rem] px-5 pb-24 pt-6 sm:px-8 sm:pt-10">
            <nav className="text-[0.9375rem] text-slate-500 dark:text-slate-400">
              <a href={link(`/${platform.id}/exercises`)} className="inline-flex min-h-8 items-center">
                {platform.name} exercises
              </a>
            </nav>
            <h1 className="mt-3 text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.5rem]">{exercise.title}</h1>
            <p className="mt-3 text-[0.9375rem] text-slate-600 dark:text-slate-400">
              {LEVELS[exercise.level]}, about {exercise.minutes} min
            </p>
            <div className="mt-2 h-11" />
            <div className="exercise mt-8">
              <div className="exercise__task">
                <div className="article prose prose-slate dark:prose-invert">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{exercise.ask}</ReactMarkdown>
                </div>
                {exercise.language === 'sql' ? (
                  <>
                    <h2 className="exercise__heading mt-8">The tables</h2>
                    {exercise.tables.map((table) => (
                      <TableOfRows key={table.name} table={table} />
                    ))}
                    <h2 className="exercise__heading mt-8">{exercise.look ? 'What should be there afterwards' : 'What should come out'}</h2>
                    <RowsTable rows={exercise.result} />
                  </>
                ) : (
                  <>
                    <h2 className="exercise__heading mt-8">Examples</h2>
                    {exercise.tests.slice(0, exercise.examples).map((test) => (
                      <pre key={test.name} className="printed">
                        {test.before && `${test.before.trimEnd()}\n`}
                        {test.call}
                        {'\n'}
                        <b>{test.raises ? `raises ${test.raises}` : `→ ${test.gives}`}</b>
                      </pre>
                    ))}
                  </>
                )}
              </div>
            </div>
          </div>,
        );
    }

    const interview = pageText.mockOf(platform.name);
    render({ path: `/${platform.id}/mock`, ...interview, image: common.image }, <Listing title={interview.title} text={interview.description} />);

    const rounds = topics.filter((topic) => topic.round);
    if (rounds.length) {
      render(
        { path: `/${platform.id}/round`, ...pageText.round, image: common.image },
        <Listing title={pageText.round.title} text={pageText.round.description}>
          <ul>
            {rounds.map((topic) => (
              <li key={topic.id}>
                <a href={link(`/${platform.id}/round?case=${topic.slug}`)}>{topic.title}</a>: {topic.round}
              </li>
            ))}
          </ul>
        </Listing>,
      );
    }

    const shared = pageText.shared(platform.name);
    render(
      { path: `/${platform.id}/shared`, ...shared, image: common.image, unlisted: true },
      <Listing title={shared.title} text={shared.description} />,
    );

    const critical = content.critical.get(platform.id) ?? [];
    const must = topics.filter((topic) => topic.mustKnow).sort((a, b) => a.mustKnow! - b.mustKnow!);
    if (critical.length) {
      const text = pageText.mustKnow(platform.name, must.length, critical.length);
      render(
        { path: `/${platform.id}/must-know`, ...text, ...common },
        <Listing title={text.title} text={text.description}>
          <h2>Must-know topics</h2>
          <ol>
            {must.map((topic) => (
              <li key={topic.id}>
                <a href={link(`/${topic.id}`)}>{topic.title}</a>
              </li>
            ))}
          </ol>
          <h2>Critical questions</h2>
          <ol>
            {critical.map((question) => (
              <li key={question.id}>
                <a href={link(`/${question.topic}#q${question.number}`)}>{plain(question.text)}</a>
              </li>
            ))}
          </ol>
        </Listing>,
      );
    }

    for (const section of platform.sections) {
      render(
        { path: `/${section.id}`, title: `${section.title} · ${platform.name}`, description: section.summary, ...common },
        <Listing title={section.title} text={section.summary}>
          <ul>
            {section.topics.map((topic) => (
              <li key={topic.id}>
                <a href={link(`/${topic.id}`)}>{topic.title}</a>: {topic.summary}
              </li>
            ))}
          </ul>
        </Listing>,
      );
      for (const topic of section.topics) {
        render(
          { path: `/${topic.id}`, title: `${topic.title} · ${platform.name}`, description: topic.summary, ...common },
          // Same widths and spacing as src/pages/TopicPage.tsx, so nothing jumps when the app takes over.
          <div className="mx-auto flex w-full max-w-[76rem] gap-16 px-5 pb-28 pt-8 sm:px-10 lg:pt-14">
            <article className="min-w-0 max-w-reading flex-1">
              <div className="max-w-[var(--measure)]">
                <nav className="mb-5 text-[0.9375rem] text-slate-500 dark:text-slate-400">
                  <a href={link(`/${platform.id}`)}>{platform.name}</a> › <a href={link(`/${section.id}`)}>{section.title}</a>
                </nav>
                <h1 className="text-[2.125rem] font-semibold leading-[1.12] tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.875rem]">{topic.title}</h1>
                <p className="lede mt-4">{topic.summary}</p>
                {topic.checked && <p className="mt-6 text-[0.9375rem] text-slate-500 dark:text-slate-400">{checkedText([topic.checked, topic.checked], true)}</p>}
              </div>
              <div className="article prose prose-slate mt-10 dark:prose-invert sm:mt-12" data-article="">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkHeadingIds, remarkCallouts, [remarkCollapsibles, { critical: topic.critical }]]}
                  components={followUps.has(topic.id) ? components(base, content.plays, platform.id, followUps.get(topic.id)) : markdown}
                >
                  {content.bodies.get(topic.id) ?? ''}
                </ReactMarkdown>
              </div>
              {related(topic).length > 0 && (
                <ul className="mt-8">
                  {related(topic).map((other) => (
                    <li key={other.topic.id}>
                      <a href={link(`/${other.topic.id}`)}>
                        {other.platform.name}: {other.topic.title}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </div>,
        );
      }
    }
  }
  return pages;
}

function headTags(page: Page): string {
  const title = page.title ? `${page.title} · ${SITE_NAME}` : HOME_TITLE;
  const url = SITE_URL + page.path;
  const meta = (key: 'name' | 'property', name: string, content: string) => `<meta ${key}="${name}" content="${escapeHtml(content)}" />`;
  return [
    `<title>${escapeHtml(title)}</title>`,
    meta('name', 'description', page.description),
    page.unlisted ? '<meta name="robots" content="noindex" />' : `<link rel="canonical" href="${url}" />`,
    meta('property', 'og:type', page.path.split('/').length === 4 ? 'article' : 'website'),
    meta('property', 'og:site_name', SITE_NAME),
    meta('property', 'og:title', page.title ?? HOME_TITLE),
    meta('property', 'og:description', page.description),
    page.unlisted ? '' : meta('property', 'og:url', url),
    meta('property', 'og:image', SITE_URL + page.image),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('name', 'twitter:card', 'summary_large_image'),
  ]
    .filter(Boolean)
    .join('\n    ');
}

const TITLE = /<title>[\s\S]*?<\/title>\s*<meta\s+name="description"[\s\S]*?\/>/;
const ROOT = '<div id="root"></div>';

/** Writes every page into the output folder. `base` is where the site is served from. */
export function writePages(outDir: string, base: string, content: Content): number {
  const shell = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  if (!TITLE.test(shell) || !shell.includes(ROOT)) throw new Error('index.html no longer has the title, description or root element that plugins/pages.tsx replaces');

  // Unknown addresses and offline visits start from the empty shell. Search engines should skip it.
  const empty = shell.replace('</title>', '</title>\n    <meta name="robots" content="noindex" />');
  fs.writeFileSync(path.join(outDir, 'app.html'), empty);
  fs.writeFileSync(path.join(outDir, '404.html'), empty);

  const pages = pagesOf(content, base);
  for (const page of pages) {
    const html = shell
      .replace(TITLE, () => headTags(page))
      .replace(ROOT, () => `<div id="root" data-path="${page.path}">${page.body}</div>`);
    const dir = path.join(outDir, page.path);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), html);
  }

  // The reader's own pages and shared sets hold nothing to find by search.
  const listed = pages.filter((page) => !['/progress', '/saved', '/today'].includes(page.path) && !page.unlisted);
  const urls = listed.map((page) => `  <url><loc>${SITE_URL}${page.path}</loc></url>`).join('\n');
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
  fs.writeFileSync(path.join(outDir, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
  return pages.length;
}
