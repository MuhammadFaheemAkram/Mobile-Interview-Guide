/** The short steps of a topic: a part of the page, then one question about it. Shared by the build (plugins/) and the site (src/). */
import type { RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { questionNumber } from './parts';
import type { QuickQuestion } from './quiz';

export interface TopicStep {
  name: string;
  /** Headings of the page that this step shows, word for word. */
  read: string[];
  minutes: number;
  question: QuickQuestion;
}

/** Questions written for a step are named in the track's own file, so the track is part of the key. */
export const stepId = (track: string, name: string) => `step:${track}/${name}`;

/** Parts that a step may borrow one heading from. What stands above that heading belongs to the full page. */
const BORROWED = /^(Code examples|In practice)$/i;

/**
 * The nodes under the named headings. A single heading goes, because the step has a name of its own; so does "Overview", which says nothing here.
 * Text between a `##` heading and its first `###` has no name to call it by, so it comes with that first one.
 */
export function stepNodes(children: RootContent[], read: readonly string[]): RootContent[] {
  return read.flatMap((name) => {
    const start = children.findIndex((node) => node.type === 'heading' && (node.depth === 2 || node.depth === 3) && toString(node) === name);
    const heading = children[start];
    if (heading?.type !== 'heading') return [];
    const length = children.slice(start + 1).findIndex((node) => node.type === 'heading' && node.depth <= heading.depth);
    const body = children.slice(start + 1, length < 0 ? undefined : start + 1 + length);
    let above = start - 1;
    while (above >= 0 && children[above].type !== 'heading') above -= 1;
    const part = children[above];
    const intro = heading.depth === 3 && part?.type === 'heading' && part.depth === 2 && !BORROWED.test(toString(part)) ? children.slice(above + 1, start) : [];
    if (intro.length) return [...intro, heading, ...body];
    return read.length === 1 || name === 'Overview' ? body : [heading, ...body];
  });
}

/** Only the cards of the critical questions, for the end of the steps. */
export function criticalNodes(children: RootContent[], critical: readonly number[]): RootContent[] {
  let keep = false;
  return children.filter((node) => {
    if (node.type === 'heading' && node.depth <= 3) keep = node.depth === 3 && critical.includes(questionNumber(toString(node)) ?? -1);
    return keep;
  });
}
