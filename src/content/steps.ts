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

/** The nodes under the named headings. A single heading goes, because the step has a name of its own; so does "Overview", which says nothing here. */
export function stepNodes(children: RootContent[], read: readonly string[]): RootContent[] {
  return read.flatMap((name) => {
    const start = children.findIndex((node) => node.type === 'heading' && (node.depth === 2 || node.depth === 3) && toString(node) === name);
    const heading = children[start];
    if (heading?.type !== 'heading') return [];
    const length = children.slice(start + 1).findIndex((node) => node.type === 'heading' && node.depth <= heading.depth);
    const body = children.slice(start + 1, length < 0 ? undefined : start + 1 + length);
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
