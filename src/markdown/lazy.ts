import { splitPage } from '../lib/splitPage';

/** The Markdown renderer, in a file of its own. Shared, so once any page has loaded it the rest use it at once. */
export const Markdown = splitPage(() => import('./Markdown').then((module) => module.default));
