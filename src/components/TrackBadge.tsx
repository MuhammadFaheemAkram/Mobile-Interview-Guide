import type { CSSProperties } from 'react';
import type { Platform } from '../content/types';

const BADGE_TEXT: Record<string, string> = {
  ios: 'i',
  android: 'A',
  flutter: 'F',
  'react-native': 'R',
  'system-design': '◇',
  python: 'Py',
  devops: '∞',
  'app-security': '•••',
  'cyber-security': '◉',
  'sql-and-data': 'SQL',
  'ai-engineering': 'AI',
};

export function TrackBadge({ platform, size = 'md' }: { platform: Platform; size?: 'md' | 'lg' }) {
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
