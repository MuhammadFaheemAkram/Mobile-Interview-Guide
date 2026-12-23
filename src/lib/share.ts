/** Links that open the same ten questions for someone else. The whole set is in the address: nothing is stored anywhere. */
import { href } from './router';

export const SET_SIZE = 10;

export function sharedSetPath(track: string, ids: string[]): string {
  return `/${track}/shared?q=${ids.slice(0, SET_SIZE).join('-')}`;
}

export function sharedSetUrl(track: string, ids: string[]): string {
  return new URL(href(sharedSetPath(track, ids)), window.location.origin).toString();
}

/** Question ids from a link. Anything that can't be an id is left out, so a damaged link still opens what it can. */
export function readSharedSet(search: string): { ids: string[]; asked: number } {
  const parts = (new URLSearchParams(search).get('q') ?? '').split('-').filter(Boolean).slice(0, SET_SIZE);
  return { ids: [...new Set(parts)].filter((id) => /^[a-z0-9]{6,12}$/.test(id)), asked: parts.length };
}
