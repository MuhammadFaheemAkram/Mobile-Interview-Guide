import { Suspense, useEffect, useRef, useState } from 'react';
import { cases, comparisons, findCase, findComparison, findPath, findPlatform, findSection, findTopic, paths, roundTracks } from './content';
import { useModal } from './lib/modal';
import { useRoute } from './lib/router';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { SearchDialog } from './components/SearchDialog';
import { Footer } from './components/Footer';
import { CloseIcon } from './components/Icons';
import { PageGuard } from './components/PageGuard';
import { HomePage } from './pages/HomePage';
import { PlatformPage } from './pages/PlatformPage';
import { SectionPage } from './pages/SectionPage';
import { TopicPage } from './pages/TopicPage';
import { NotFound } from './pages/NotFound';
import { CasePage, CasesPage, CompareIndexPage, ComparePage, DrillPage, ExercisePage, ExercisesPage, MixPage, MockPage, MustKnowPage, PathPage, PathsIndexPage, PlanPage, ProgressPage, RoundPage, SavedPage, StoriesPage } from './pages/split';

export default function App() {
  const route = useRoute();
  const [drawer, setDrawer] = useState(false);
  const [search, setSearch] = useState(false);
  const [platformId, sectionSlug, topicSlug] = route.segments;

  const platform = findPlatform(platformId);
  const section = platform ? findSection(platform, sectionSlug) : undefined;
  const comparison = platformId === 'compare' ? findComparison(sectionSlug) : undefined;
  const story = platformId === 'cases' ? findCase(sectionSlug) : undefined;
  const topic = topicSlug ? findTopic(`${platformId}/${sectionSlug}/${topicSlug}`) : undefined;

  const exercise = sectionSlug === 'exercises' ? platform?.exercises.find((item) => item.id === topicSlug) : undefined;

  useEffect(() => setDrawer(false), [route.path]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing)) {
        event.preventDefault();
        setSearch(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  let page;
  let notFound = false;
  if (route.segments.length === 0) page = <HomePage />;
  else if (route.path === '/plan') page = <PlanPage />;
  else if (route.path === '/progress') page = <ProgressPage />;
  else if (route.path === '/saved') page = <SavedPage />;
  else if (route.path === '/stories') page = <StoriesPage />;
  else if (route.path === '/today') page = <MixPage />;
  else if (route.path === '/mock') page = <MockPage />;
  else if (route.path === '/paths' && paths.length > 0) page = <PathsIndexPage />;
  else if (route.segments.length === 2 && platformId === 'paths' && findPath(sectionSlug)) page = <PathPage key={sectionSlug} slug={sectionSlug} />;
  else if (route.path === '/cases' && cases.length > 0) page = <CasesPage />;
  else if (route.segments.length === 2 && story) page = <CasePage key={story.id} summary={story} />;
  else if (route.path === '/compare' && comparisons.length > 0) page = <CompareIndexPage />;
  else if (route.segments.length === 2 && comparison) page = <ComparePage key={comparison.slug} page={comparison} />;
  else if (!platform) notFound = true;
  else if (route.segments.length === 1) page = <PlatformPage platform={platform} />;
  else if (route.segments.length === 2 && sectionSlug === 'drill' && platform.sections.length > 0) page = <DrillPage key={platform.id} platform={platform} />;
  else if (route.segments.length === 2 && sectionSlug === 'shared' && platform.sections.length > 0) page = <DrillPage key={`${platform.id}-shared`} platform={platform} shared />;
  else if (route.segments.length === 2 && sectionSlug === 'mock' && platform.sections.length > 0) page = <MockPage platform={platform} />;
  else if (route.segments.length === 2 && sectionSlug === 'round' && roundTracks.includes(platform)) page = <RoundPage platform={platform} />;
  else if (route.segments.length === 2 && sectionSlug === 'must-know' && platform.critical.length > 0) page = <MustKnowPage key={platform.id} platform={platform} />;
  else if (route.segments.length === 2 && sectionSlug === 'exercises' && platform.exercises.length > 0) page = <ExercisesPage platform={platform} />;
  else if (route.segments.length === 3 && exercise) page = <ExercisePage key={exercise.id} platform={platform} summary={exercise} />;
  else if (route.segments.length === 2 && section) page = <SectionPage platform={platform} section={section} />;
  else if (route.segments.length === 3 && topic) page = <TopicPage key={topic.topic.id} refInfo={topic} />;
  else notFound = true;
  if (notFound) page = <NotFound />;

  // The drill, an exercise, a case, the mock interview and the timed round are quiet pages with one thing to do.
  const focused = route.path === '/today' || route.path === '/mock' || Boolean(exercise) || Boolean(story) || Boolean(platform && ['drill', 'shared', 'mock', 'round'].includes(sectionSlug ?? ''));
  const hasSidebar = Boolean(platform && platform.sections.length > 0 && !notFound && !focused);

  // The list of topics stands beside the page from 1024 px, so its window closes when the screen gets that wide.
  const listOpen = hasSidebar && drawer;
  const closeList = useRef<HTMLButtonElement>(null);
  useModal(listOpen, () => setDrawer(false), closeList);
  useEffect(() => {
    if (!listOpen) return;
    const wide = window.matchMedia('(min-width: 1024px)');
    const close = () => setDrawer(false);
    wide.addEventListener('change', close);
    return () => wide.removeEventListener('change', close);
  }, [listOpen]);

  return (
    <div className="min-h-screen overflow-x-clip">
      <div className="contents" inert={search || listOpen}>
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-lg focus:bg-panel focus:px-3 focus:py-2 focus:font-semibold dark:focus:bg-panel-dark">
          Skip to content
        </a>
        <Header platformId={platform?.id} onMenu={hasSidebar ? () => setDrawer(true) : undefined} onSearch={() => setSearch(true)} />

        <div className="site-body mx-auto flex max-w-[90rem]">
          {hasSidebar && platform && (
            <aside className="no-print sticky top-[var(--header-h)] hidden h-[calc(100vh-var(--header-h))] w-72 shrink-0 border-r border-slate-200 dark:border-slate-800 lg:block">
              <Sidebar platform={platform} activeSection={sectionSlug} activeTopic={topic?.topic.id} />
            </aside>
          )}
          <div className="min-w-0 flex-1">
            <main id="main" className="relative min-h-[calc(100dvh-var(--header-h)-8rem)]">
              <PageGuard path={route.path}>
                <Suspense fallback={<div className="min-h-[70vh]" />}>{page}</Suspense>
              </PageGuard>
            </main>
            <Footer quiet={focused} />
          </div>
        </div>
      </div>

      {platform && listOpen && (
        <div className="drawer fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="absolute inset-0 bg-slate-950/50" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 flex w-[86%] max-w-sm flex-col bg-paper pl-[env(safe-area-inset-left)] shadow-2xl dark:bg-paper-dark">
            <button ref={closeList} type="button" className="icon-button absolute right-2 top-3 z-10" aria-label="Close navigation" onClick={() => setDrawer(false)}>
              <CloseIcon />
            </button>
            <Sidebar platform={platform} activeSection={sectionSlug} activeTopic={topic?.topic.id} onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}

      <SearchDialog open={search} onClose={() => setSearch(false)} />
    </div>
  );
}
