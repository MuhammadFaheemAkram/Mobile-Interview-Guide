/** A hard idea that the reader plays step by step: a board of lanes, and things that move between them. Shared by the build (plugins/) and the site (src/). */

export type PlayTone = 'plain' | 'on' | 'wait' | 'good' | 'bad' | 'off';

export interface PlayThing {
  /** The same thing keeps its key from step to step, so it can be seen to move. */
  key: string;
  text: string;
  /** What state it is in, in a word or two. Colour alone never says it. */
  word?: string;
  tone: PlayTone;
}

export interface PlayOption {
  text: string;
  why: string;
  right?: boolean;
}

export interface PlayStep {
  say: string;
  /** Lines of the code that run now, from 1. */
  lines: number[];
  /** What lies in each lane, in the order of `lanes`. */
  board: PlayThing[][];
  facts: (string | number)[];
  /** Asked before this step is shown. */
  guess?: { ask: string; options: PlayOption[] };
}

export interface Play {
  id: string;
  title: string;
  language?: string;
  code?: string;
  lanes: { name: string; empty: string }[];
  facts: string[];
  steps: PlayStep[];
}

/** One idea can lie in two places at once: `code` and `code@web` are the same value. */
export const sameThing = (key: string) => key.split('@')[0];

/** All steps in words, for readers who would rather read, and for the ready-made pages. */
export const playText = (play: Play) => play.steps.map((step) => step.say);
