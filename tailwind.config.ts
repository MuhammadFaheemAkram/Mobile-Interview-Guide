import type { Config } from 'tailwindcss';
import typography from '@tailwindcss/typography';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}', './plugins/pages.tsx'],
  // Built from a topic's level (`chip-${level}`), so Tailwind can't find these names by itself.
  safelist: ['chip-core', 'chip-advanced', 'chip-senior'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Paper and ink, tuned for long reading sessions in light and dark mode.
        paper: { DEFAULT: '#FBFCFE', dark: '#0B1120' },
        panel: { DEFAULT: '#FFFFFF', dark: '#111a2e' },
        brand: {
          50: '#EEF5FD',
          100: '#D7E8FB',
          200: '#AFD0F6',
          300: '#7DB2EF',
          400: '#3F8DE6',
          500: '#0468D7',
          600: '#0356B3',
          700: '#04458E',
          800: '#042B59',
          900: '#031D3D',
        },
      },
      fontFamily: {
        sans: ['Manrope', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      maxWidth: {
        reading: '46rem',
      },
    },
  },
  plugins: [typography],
} satisfies Config;
