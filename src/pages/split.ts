import { splitPage } from '../lib/splitPage';

// Each of these loads when it is first opened, so the first page stays light.
export const PlanPage = splitPage(() => import('./PlanPage').then((module) => module.PlanPage));
export const PathsIndexPage = splitPage(() => import('./PathsPage').then((module) => module.PathsIndexPage));
export const PathPage = splitPage(() => import('./PathsPage').then((module) => module.PathPage));
export const DrillPage = splitPage(() => import('./DrillPage').then((module) => module.DrillPage));
export const MustKnowPage = splitPage(() => import('./MustKnowPage').then((module) => module.MustKnowPage));
export const ComparePage = splitPage(() => import('./ComparePage').then((module) => module.ComparePage));
export const CompareIndexPage = splitPage(() => import('./ComparePage').then((module) => module.CompareIndexPage));
export const RoundPage = splitPage(() => import('./RoundPage').then((module) => module.RoundPage));
export const MockPage = splitPage(() => import('./MockPage').then((module) => module.MockPage));
export const MixPage = splitPage(() => import('./MixPage').then((module) => module.MixPage));
export const ExercisesPage = splitPage(() => import('./ExercisesPage').then((module) => module.ExercisesPage));
export const ExercisePage = splitPage(() => import('./ExercisePage').then((module) => module.ExercisePage));
export const CasesPage = splitPage(() => import('./CasesPage').then((module) => module.CasesPage));
export const CasePage = splitPage(() => import('./CasePage').then((module) => module.CasePage));
export const SavedPage = splitPage(() => import('./SavedPage').then((module) => module.SavedPage));
export const StoriesPage = splitPage(() => import('./StoriesPage').then((module) => module.StoriesPage));
export const ProgressPage = splitPage(() => import('./ProgressPage').then((module) => module.ProgressPage));

/** Fetches the file of the page at this address, if it has one of its own. */
export function preloadPage(segments: string[]): Promise<unknown> {
  const [first, second] = segments;
  if (segments.length === 1 && first === 'plan') return PlanPage.preload();
  if (segments.length === 1 && first === 'today') return MixPage.preload();
  if (segments.length === 1 && first === 'mock') return MockPage.preload();
  if (segments.length === 1 && first === 'progress') return ProgressPage.preload();
  if (segments.length === 1 && first === 'saved') return SavedPage.preload();
  if (segments.length === 1 && first === 'stories') return StoriesPage.preload();
  if (first === 'paths') return segments.length === 2 ? PathPage.preload() : PathsIndexPage.preload();
  if (first === 'cases') return segments.length === 2 ? CasePage.preload() : CasesPage.preload();
  if (first === 'compare') return segments.length === 2 ? ComparePage.preload() : CompareIndexPage.preload();
  if (segments.length === 2 && (second === 'drill' || second === 'shared')) return DrillPage.preload();
  if (segments.length === 2 && second === 'mock') return MockPage.preload();
  if (segments.length === 2 && second === 'round') return RoundPage.preload();
  if (second === 'exercises') return segments.length === 3 ? ExercisePage.preload() : ExercisesPage.preload();
  if (segments.length === 2 && second === 'must-know') return MustKnowPage.preload();
  return Promise.resolve();
}
