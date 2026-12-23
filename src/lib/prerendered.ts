/**
 * Every address has a ready-made HTML file, so text shows before JavaScript runs. React replaces it
 * on start. This keeps the article's HTML, so the topic page can go on showing it instead of a grey
 * placeholder until the topic's own file has loaded.
 */
let saved: { path: string; html: string } | null = null;

export function savePrerendered(root: HTMLElement) {
  const article = root.querySelector('[data-article]');
  if (article && root.dataset.path) saved = { path: root.dataset.path, html: article.innerHTML };
}

export function prerenderedArticle(path: string): string | null {
  return saved?.path === path ? saved.html : null;
}
