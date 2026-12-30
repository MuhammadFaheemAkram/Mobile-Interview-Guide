import type { Config } from 'tailwindcss';
import typography from '@tailwindcss/typography';

/**
 * The design in one place. Text a person reads is set in the serif, everything they press in the sans.
 * See docs/design.md for the reasons and the rules.
 */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}', './plugins/pages.tsx'],
  // Names put together in the code (`chip-${level}`), which Tailwind can't find by itself.
  safelist: ['chip-core', 'chip-advanced', 'chip-senior', 'track-badge--sm', 'track-badge--lg', 'phone__stage--done', 'phone__stage--current'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        paper: { DEFAULT: '#FAFAF8', dark: '#15191E' },
        panel: { DEFAULT: '#FFFFFF', dark: '#1B2026' },
        // Ink: a neutral grey with a little blue in it. 500 is the lightest step that is still readable as text on paper.
        slate: {
          50: '#F5F6F5',
          100: '#EDEFEE',
          200: '#DFE2E3',
          300: '#C5CACD',
          400: '#98A1A8',
          500: '#606B75',
          600: '#4A545E',
          700: '#38424C',
          800: '#29313A',
          900: '#1B2229',
          950: '#101418',
        },
        brand: {
          50: '#EEF4FB',
          100: '#D9E6F6',
          200: '#B4CFEE',
          300: '#8DB6E8',
          400: '#4B8FDB',
          500: '#1F6FC9',
          600: '#0E57A8',
          700: '#0B4585',
          800: '#0A2E57',
          900: '#0A2140',
        },
      },
      fontFamily: {
        sans: ['"Public Sans Variable"', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        serif: ['"Source Serif 4 Variable"', 'Charter', '"Iowan Old Style"', 'Georgia', 'serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      // Three weights carry the whole site: 400 to read, 500 for labels, 600 for headings.
      fontWeight: { medium: '500', semibold: '500', bold: '600', extrabold: '600' },
      letterSpacing: { tight: '-0.012em' },
      borderRadius: { md: '0.25rem', lg: '0.375rem', xl: '0.5rem', '2xl': '0.625rem' },
      maxWidth: {
        reading: '46rem',
      },
    },
  },
  plugins: [typography],
} satisfies Config;
