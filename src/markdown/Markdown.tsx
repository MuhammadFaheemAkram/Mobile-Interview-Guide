import { Children, createContext, isValidElement, memo, Suspense, useContext, useMemo, type ComponentProps, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Element, ElementContent } from 'hast';
import { CodeBlock } from './CodeBlock';
import { Mermaid } from './Mermaid';
import { ProblemLinks } from './problems';
import { remarkCallouts, remarkCollapsibles, remarkHeadingIds, remarkShortVersion, type TopicMarks } from './remark';
import { QuestionFollowUps } from '../components/FollowUps';
import { SaveQuestion } from '../components/Save';
import { Link } from '../lib/router';
import { splitPage } from '../lib/splitPage';
import { usePractice } from '../lib/storage';

/** Few pages have one, so it comes in a file of its own. */
const Play = splitPage(() => import('../components/Play').then((module) => module.Play));

const CALLOUT_LABELS: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  warning: 'Watch out',
  caution: 'Watch out',
  important: 'Important',
  trap: 'Interview trap',
  senior: 'Senior insight',
};

function textOf(nodes: ElementContent[]): string {
  return nodes
    .map((child) => (child.type === 'text' ? child.value : child.type === 'element' ? textOf(child.children) : ''))
    .join('');
}

function classes(node: Element | undefined): string[] {
  const value: unknown = node?.properties?.className;
  if (Array.isArray(value)) return value.map(String);
  return typeof value === 'string' ? value.split(' ') : [];
}

/** The words of a question card's heading, without the number and with the marks of code. */
function questionText(node: Element | undefined): string {
  const heading = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'h3');
  const words = (heading?.children ?? []).map((child) => (child.type === 'element' && child.tagName === 'code' ? `\`${textOf(child.children)}\`` : textOf([child]))).join('');
  return words.replace(/^Q\d+[.:)]\s*/, '');
}

/** Keeps every answer closed until the reader opens it, whatever Practice mode says. */
export const ClosedAnswers = createContext(false);

function QuestionCard({ number, critical, text, children }: { number: number; critical: boolean; text: string; children: ReactNode }) {
  const closed = useContext(ClosedAnswers);
  const practice = usePractice() || closed;
  const [heading, ...body] = Children.toArray(children);
  const title = isValidElement<{ children?: ReactNode; id?: string }>(heading) ? heading.props.children : heading;
  const id = isValidElement<{ id?: string }>(heading) ? heading.props.id : undefined;
  return (
    // Re-mount when Practice mode changes so every card follows the new default.
    <details key={String(practice)} className="qa" open={!practice} id={id}>
      <summary>
        <span className="qa__title">
          {title}
          {critical && <span className="qa__mark">◆ Critical</span>}
        </span>
        <span className="qa__toggle" aria-hidden="true" />
      </summary>
      {body}
      {critical && <QuestionFollowUps number={number} />}
      <SaveQuestion anchor={id} text={text} />
    </details>
  );
}

function Reveal({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="reveal">
      <summary>
        <span>Show {label.toLowerCase()}</span>
      </summary>
      <div className="reveal__body">{children}</div>
    </details>
  );
}

function Heading({ text, children, ...rest }: ComponentProps<'h3'> & { text: string }) {
  const to = useContext(ProblemLinks).get(text);
  return (
    <>
      <h3 {...rest}>{children}</h3>
      {to && (
        <p className="no-print not-prose -mt-1 mb-4 font-sans text-[0.9375rem]">
          <Link to={to} className="text-link">
            Solve it here
          </Link>
          <span className="text-slate-600 dark:text-slate-400">, with an editor that checks your code</span>
        </p>
      )}
    </>
  );
}

const components: Components = {
  h3({ node, children, ...rest }) {
    return (
      <Heading {...rest} text={textOf(node?.children ?? [])}>
        {children}
      </Heading>
    );
  },
  pre({ node }) {
    const code = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code');
    const language = classes(code).find((name) => name.startsWith('language-'))?.slice(9) ?? 'text';
    const source = textOf(code?.children ?? []).replace(/\n$/, '');
    if (language === 'mermaid') return <Mermaid code={source} />;
    if (language === 'play') {
      return (
        <Suspense fallback={<div className="play play--loading not-prose">Loading…</div>}>
          <Play id={source.trim()} />
        </Suspense>
      );
    }
    return <CodeBlock code={source} language={language} />;
  },
  table({ children }) {
    return (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    );
  },
  aside({ node, children }) {
    const kind = String(node?.properties?.dataCallout ?? 'note');
    return (
      <aside className={`callout callout-${kind}`}>
        <p className="callout__label">{CALLOUT_LABELS[kind] ?? kind}</p>
        {children}
      </aside>
    );
  },
  section({ node, children, ...rest }) {
    const names = classes(node);
    if (names.includes('qa')) {
      return (
        <QuestionCard number={Number(node?.properties?.dataQuestion)} critical={names.includes('qa--critical')} text={questionText(node)}>
          {children}
        </QuestionCard>
      );
    }
    return <section {...rest}>{children}</section>;
  },
  div({ node, children, ...rest }) {
    const names = classes(node);
    if (names.includes('reveal')) {
      return <Reveal label={String(node?.properties?.dataLabel ?? 'Solution')}>{children}</Reveal>;
    }
    return (
      <div {...rest} className={names.join(' ') || undefined}>
        {children}
      </div>
    );
  },
  a({ href = '', children, node: _node, ...rest }) {
    if (href.startsWith('/')) return <Link to={href}>{children}</Link>;
    if (/^https?:\/\//.test(href)) {
      return (
        <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
          {children}
        </a>
      );
    }
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  },
};

type Plugins = ComponentProps<typeof ReactMarkdown>['remarkPlugins'];

export const Markdown = memo(function Markdown({ source, short, critical, only }: { source: string } & TopicMarks) {
  const plugins = useMemo<Plugins>(
    () => [remarkGfm, remarkHeadingIds, [remarkShortVersion, { short, critical, only }], remarkCallouts, [remarkCollapsibles, { critical }]],
    [short, critical, only],
  );
  return (
    <ReactMarkdown remarkPlugins={plugins} components={components}>
      {source}
    </ReactMarkdown>
  );
});

export default Markdown;
