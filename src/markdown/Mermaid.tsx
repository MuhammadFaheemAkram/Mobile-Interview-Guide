import { useEffect, useId, useRef, useState } from 'react';
import { CodeBlock } from './CodeBlock';

type MermaidApi = typeof import('mermaid').default;
let mermaidPromise: Promise<MermaidApi> | null = null;
let initialisedFor: string | null = null;

/** Mermaid is large, so it only loads on pages that have a diagram. */
function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import('mermaid').then((module) => module.default);
  return mermaidPromise;
}

/**
 * Sequence diagrams print quotes literally, while flowcharts need them around labels.
 * Authors always quote, so drop the quotes for sequence diagrams.
 */
function normalise(source: string): string {
  const trimmed = source.trim();
  if (/^sequenceDiagram\b/.test(trimmed)) return trimmed.replace(/"/g, '');
  return trimmed;
}

/**
 * A wide diagram squeezed into a phone screen is unreadable, so it never shrinks below about 70% of
 * its natural size (labels stay near 11px). Beyond that the figure scrolls sideways.
 */
const SMALLEST_SCALE = 0.7;

function smallestWidth(svg: string): number | undefined {
  const width = Number(svg.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/)?.[1]);
  return width ? Math.round(width * SMALLEST_SCALE) : undefined;
}

/** Tighter spacing on a narrow screen, so more of a diagram fits before it has to scroll. */
const NARROW = '(max-width: 640px)';
const COMPACT = {
  flowchart: {
    nodeSpacing: 24,
    rankSpacing: 36,
    padding: 8,
    wrappingWidth: 130,
    diagramPadding: 4,
    // With so little room between ranks, a group's name would sit under its first box.
    subGraphTitleMargin: { top: 2, bottom: 10 },
  },
  sequence: { width: 110, actorMargin: 16, diagramMarginX: 8, messageFontSize: 14, actorFontSize: 14 },
};

/** The site's own colours (tailwind.config.ts), so a diagram belongs to its page. */
const COLORS = {
  light: {
    background: '#FFFFFF',
    primaryColor: '#EEF4FB',
    primaryBorderColor: '#8DB6E8',
    primaryTextColor: '#1B2229',
    secondaryColor: '#EDEFEE',
    tertiaryColor: '#F5F6F5',
    tertiaryBorderColor: '#C5CACD',
    lineColor: '#606B75',
    textColor: '#1B2229',
    noteBkgColor: '#FBF3DF',
    noteBorderColor: '#D9BE82',
    noteTextColor: '#1B2229',
    edgeLabelBackground: '#FFFFFF',
  },
  dark: {
    darkMode: true,
    background: '#1B2026',
    primaryColor: '#22344B',
    primaryBorderColor: '#4B79AE',
    primaryTextColor: '#EDEFEE',
    secondaryColor: '#29313A',
    tertiaryColor: '#20262D',
    tertiaryBorderColor: '#4A545E',
    lineColor: '#98A1A8',
    textColor: '#EDEFEE',
    noteBkgColor: '#3A3322',
    noteBorderColor: '#77673B',
    noteTextColor: '#EDEFEE',
    edgeLabelBackground: '#1B2026',
  },
} as const;

export function Mermaid({ code }: { code: string }) {
  const id = 'mmd-' + useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [theme, setTheme] = useState(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'default',
  );

  useEffect(() => {
    const update = () => setTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'default');
    window.addEventListener('mig-theme', update);
    return () => window.removeEventListener('mig-theme', update);
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadMermaid()
      .then(async (mermaid) => {
        const compact = window.matchMedia(NARROW).matches;
        if (initialisedFor !== `${theme}-${compact}`) {
          mermaid.initialize({
            startOnLoad: false,
            theme: 'base',
            themeVariables: COLORS[theme === 'dark' ? 'dark' : 'light'],
            securityLevel: 'strict',
            fontFamily: '"Public Sans Variable", system-ui, sans-serif',
            flowchart: { htmlLabels: true, curve: 'basis', ...(compact && COMPACT.flowchart) },
            ...(compact && { sequence: COMPACT.sequence }),
          });
          initialisedFor = `${theme}-${compact}`;
        }
        const { svg: rendered } = await mermaid.render(`${id}-${theme}`, normalise(code));
        if (!cancelled) setSvg(rendered);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
        document.getElementById(`d${id}-${theme}`)?.remove();
      });
    return () => {
      cancelled = true;
    };
  }, [code, id, theme]);

  const frame = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const element = frame.current;
    if (!element || !svg) return;
    const measure = () => setWide(element.scrollWidth > element.clientWidth + 8);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [svg]);

  if (failed) return <CodeBlock code={code} language="text" />;
  return (
    <figure className="mermaid-diagram not-prose" aria-label="Diagram">
      {svg ? (
        <>
          <div ref={frame} className="mermaid-diagram__scroll" {...(wide && { tabIndex: 0, role: 'group', 'aria-label': 'Diagram, slides sideways' })}>
            <div style={{ minWidth: smallestWidth(svg) }} dangerouslySetInnerHTML={{ __html: svg }} />
          </div>
          {wide && <p className="mermaid-diagram__hint">Slide sideways to see the rest</p>}
        </>
      ) : (
        <div className="mermaid-diagram__loading">Loading diagram…</div>
      )}
    </figure>
  );
}
