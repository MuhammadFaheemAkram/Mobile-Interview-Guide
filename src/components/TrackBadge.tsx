import type { CSSProperties } from 'react';
import type { Platform } from '../content/types';

const BADGE_TEXT: Record<string, string> = {
  ios: 'iOS',
  android: 'An',
  flutter: 'Fl',
  'react-native': 'RN',
  'mobile-ai': 'MA',
  'system-design': 'SD',
  python: 'Py',
  devops: 'DO',
  'app-security': 'AS',
  'cyber-security': 'CS',
  'sql-and-data': 'SQL',
  'ai-engineering': 'AI',
};

export function TrackBadge({ platform, size = 'md' }: { platform: Platform; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span
      className={`track-badge track-badge--${size}`}
      style={{ '--track-accent': platform.accent } as CSSProperties}
      aria-hidden="true"
    >
      {BADGE_TEXT[platform.id] ?? platform.name.slice(0, 1)}
    </span>
  );
}
