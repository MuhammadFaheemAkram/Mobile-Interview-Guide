/** The questions the site marks by itself, and the points of a spoken answer. Shared by the build (plugins/) and the site (src/). */

/** One answer to pick, and the reason it is right or wrong. */
export interface QuizOption {
  text: string;
  why: string;
}

interface QuickBase {
  /** Key of its card in the reader's history. */
  id: string;
  /** Topic id. */
  topic: string;
  ask: string;
}

/** Four options about a critical question. It shares that question's id and number. A question written for a short step has no number. */
export interface ChoiceQuestion extends QuickBase {
  kind: 'choice';
  number?: number;
  right: QuizOption;
  wrong: QuizOption[];
}

/** "What does this print?" The options are outputs. */
export interface PrintQuestion extends QuickBase {
  kind: 'print';
  language: string;
  code: string;
  right: QuizOption;
  wrong: QuizOption[];
}

/** "Tap the line with the bug." */
export interface BugQuestion extends QuickBase {
  kind: 'bug';
  language: string;
  code: string;
  /** Lines that count as right, from 1. */
  bug: number[];
  why: string;
  /** What the line becomes. */
  fix: string;
  /** Lines that look wrong and are not. */
  fine: { line: number; why: string }[];
}

export type CodeQuestion = PrintQuestion | BugQuestion;
export type QuickQuestion = ChoiceQuestion | CodeQuestion;

/** Each track names its code questions in its own file, so the track is part of the key. */
export const codeId = (track: string, name: string) => `code:${track}/${name}`;
