import { useEffect } from 'react';
import { DEFAULT_DESCRIPTION, HOME_TITLE, SITE_NAME, SITE_URL } from '../site';

function setMeta(selector: string, value: string) {
  document.head.querySelector(selector)?.setAttribute('content', value);
}

/**
 * Keeps the title, description and canonical address right while the reader moves around without
 * page loads. The ready-made HTML files carry the same values for search engines and link previews.
 */
export function usePageMeta(path: string, title?: string, description: string = DEFAULT_DESCRIPTION) {
  useEffect(() => {
    document.title = title ? `${title} · ${SITE_NAME}` : HOME_TITLE;
    setMeta('meta[name="description"]', description);
    setMeta('meta[property="og:title"]', title ?? HOME_TITLE);
    setMeta('meta[property="og:description"]', description);
    setMeta('meta[property="og:url"]', SITE_URL + path);
    document.head.querySelector('link[rel="canonical"]')?.setAttribute('href', SITE_URL + path);
  }, [path, title, description]);
}
