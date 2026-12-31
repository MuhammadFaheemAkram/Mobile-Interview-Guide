/**
 * Remark plugins that turn plain Markdown conventions into reading features.
 * See docs/content-guide.md for the authoring side.
 */
import type { Root, RootContent, Heading, Blockquote, Text } from 'mdast';
import type { Data } from 'unist';
import type { Properties } from 'hast';
import { visit } from 'unist-util-visit';
import { toString } from 'mdast-util-to-string';
import GithubSlugger from 'github-slugger';
import { questionNumber, shortNodes } from '../content/parts';
import { criticalNodes, stepNodes } from '../content/steps';

type HData = Data & { hName?: string; hProperties?: Properties };

/** Gives every heading the same id the search index uses, so search results can jump to it. */
export function remarkHeadingIds() {
  return (tree: Root) => {
    const slugger = new GithubSlugger();
    visit(tree, 'heading', (node: Heading) => {
      const data = (node.data ??= {}) as HData;
      data.hProperties = { ...(data.hProperties ?? {}), id: slugger.slug(toString(node)) };
    });
  };
}

const CALLOUT = /^\s*\[!(NOTE|TIP|WARNING|TRAP|SENIOR|IMPORTANT|CAUTION)\][ \t]*\n?/i;

/** `> [!TRAP]` style blockquotes become labelled callouts. */
export function remarkCallouts() {
  return (tree: Root) => {
    visit(tree, 'blockquote', (node: Blockquote) => {
      const first = node.children[0];
      if (!first || first.type !== 'paragraph') return;
      const text = first.children[0];
      if (!text || text.type !== 'text') return;
      const match = (text as Text).value.match(CALLOUT);
      if (!match) return;
      const kind = match[1].toLowerCase();
      (text as Text).value = (text as Text).value.slice(match[0].length);
      if (!(text as Text).value) {
        first.children.shift();
        if (first.children[0]?.type === 'break') first.children.shift();
      }
      if (first.children.length === 0) node.children.shift();
      node.data = {
        ...(node.data ?? {}),
        hName: 'aside',
        hProperties: { className: ['callout', `callout-${kind}`], dataCallout: kind },
      } as HData;
    });
  };
}

export interface TopicMarks {
  /** Show only the short version. */
  short?: boolean;
  /** Numbers of the critical questions on the page. */
  critical?: readonly number[];
  /** Show only the parts under these headings, or only the critical questions. For the short steps. */
  only?: readonly string[] | 'critical';
}

/** Cuts a topic down to its short version. Runs after the heading ids, so links keep working. */
export function remarkShortVersion({ short, critical = [], only }: TopicMarks = {}) {
  return (tree: Root) => {
    if (only) tree.children = only === 'critical' ? criticalNodes(tree.children, critical) : stepNodes(tree.children, only);
    else if (short) tree.children = shortNodes(tree.children, critical);
  };
}

const REVEAL = /^(Solution|Answer|Hint|Explanation|Model answer)\b/i;

function isHeading(node: RootContent, maxDepth: number): node is Heading {
  return node.type === 'heading' && node.depth <= maxDepth;
}

function block(name: string, props: Properties, children: RootContent[]): RootContent {
  return {
    type: 'collapsible',
    data: { hName: name, hProperties: props },
    children,
  } as unknown as RootContent;
}

/**
 * - `#### Solution` / `#### Answer` blocks start collapsed so the reader can try first.
 * - `### Q1. ...` headings become question cards that Practice mode can hide.
 */
export function remarkCollapsibles({ critical = [] }: TopicMarks = {}) {
  return (tree: Root) => {
    // Pass 1: reveal blocks.
    const withReveals: RootContent[] = [];
    for (let i = 0; i < tree.children.length; i++) {
      const node = tree.children[i];
      if (node.type === 'heading' && node.depth === 4 && REVEAL.test(toString(node))) {
        const body: RootContent[] = [];
        while (i + 1 < tree.children.length && !isHeading(tree.children[i + 1], 4)) {
          body.push(tree.children[++i]);
        }
        withReveals.push(block('div', { className: ['reveal'], dataLabel: toString(node) }, body));
      } else {
        withReveals.push(node);
      }
    }

    // Pass 2: question cards.
    const result: RootContent[] = [];
    for (let i = 0; i < withReveals.length; i++) {
      const node = withReveals[i];
      const number = node.type === 'heading' && node.depth === 3 ? questionNumber(toString(node)) : undefined;
      if (number !== undefined) {
        const body: RootContent[] = [];
        while (i + 1 < withReveals.length && !isHeading(withReveals[i + 1], 3)) {
          body.push(withReveals[++i]);
        }
        result.push(
          block('section', { className: critical.includes(number) ? ['qa', 'qa--critical'] : ['qa'], dataQuestion: number }, [node, block('div', { className: ['qa-body'] }, body)]),
        );
      } else {
        result.push(node);
      }
    }
    tree.children = result;
  };
}
