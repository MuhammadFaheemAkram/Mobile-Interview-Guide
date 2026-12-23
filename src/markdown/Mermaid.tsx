import { useEffect, useId, useState } from 'react';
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
        if (initialisedFor !== theme) {
          mermaid.initialize({
            startOnLoad: false,
            theme: theme as 'dark' | 'default',
            securityLevel: 'strict',
            fontFamily: 'Manrope, system-ui, sans-serif',
            flowchart: { htmlLabels: true, curve: 'basis' },
          });
          initialisedFor = theme;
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

  if (failed) return <CodeBlock code={code} language="text" />;
  return (
    <figure className="mermaid-diagram not-prose" aria-label="Diagram">
      {svg ? (
        <div style={{ minWidth: smallestWidth(svg) }} dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <div className="mermaid-diagram__loading">Loading diagram…</div>
      )}
    </figure>
  );
}
