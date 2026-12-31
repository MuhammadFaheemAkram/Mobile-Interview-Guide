import { platformGroups } from './index';
import type { Platform } from './types';

/**
 * How the tracks stand in the header. A group in `platforms.json` with two or more tracks becomes one
 * menu (Mobile, Security). A track that is alone in its group is a link of its own.
 */
export type NavEntry = { name: string; platforms: Platform[] };

export const navEntries: NavEntry[] = platformGroups;

export const isMenu = (entry: NavEntry) => entry.platforms.length > 1;

/** Names that are too long for the header bar. Pages and menus use the full name. */
const BAR_NAMES: Record<string, string> = {
  'sql-and-data': 'SQL & Data',
};
export const barName = (platform: Platform) => BAR_NAMES[platform.id] ?? platform.name;

/** A few words under a track's name in a menu. */
const HINTS: Record<string, string> = {
  ios: 'Swift, SwiftUI and UIKit',
  android: 'Kotlin and Jetpack Compose',
  flutter: 'Dart, widgets and rendering',
  'react-native': 'The New Architecture and Expo',
  'mobile-ai': 'AI features on the phone and beyond',
  'system-design': 'The app and its server together',
  python: 'asyncio, FastAPI and SQLAlchemy',
  'ai-engineering': 'Models, tools, agents and RAG',
  devops: 'Containers, Kubernetes and AWS',
  'app-security': 'Logins, APIs and secure design',
  'cyber-security': 'Networks, detection and incidents',
  'sql-and-data': 'Queries, warehouses and pipelines',
};
export const hintOf = (platform: Platform) => HINTS[platform.id];

/** The tracks that aren't in a menu, together under one heading where every track is listed. */
export const SINGLES = 'Systems, data and AI';
export const allTracks: NavEntry[] = [
  ...navEntries.filter(isMenu),
  { name: SINGLES, platforms: navEntries.filter((entry) => !isMenu(entry)).flatMap((entry) => entry.platforms) },
].filter((entry) => entry.platforms.length > 0);
