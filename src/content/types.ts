import type { ExerciseSummary } from './exercises';

export type Level = 'core' | 'advanced' | 'senior' | string;

export interface Topic {
  /** `platform/section/topic` */
  id: string;
  slug: string;
  /** Glob key of the Markdown file, e.g. `/content/flutter/01-dart-language/01-dart-fundamentals.md`. */
  file: string;
  title: string;
  summary: string;
  level: Level;
  tags: string[];
  minutes: number;
  questions: number;
  /** Minutes for the short version. Missing on revision pages, which are short already. */
  short?: number;
  /** Place in the track's must-know list, 1 being the most important. */
  mustKnow?: number;
  /** Numbers of the critical questions on this page. */
  critical?: number[];
  /** The interviewer's opening line. Only on design cases that open as a timed round. */
  round?: string;
  /** How many short steps the page has, and the minutes they take. Only on topics in `_steps.yaml`. */
  steps?: [count: number, minutes: number];
  /** Ids of the topics in other tracks that this page joins into one answer. */
  joins?: string[];
  /** `2026-12-23`: the day of the last full check against the sources. */
  checked: string;
}

export interface Section {
  /** `platform/section` */
  id: string;
  slug: string;
  title: string;
  summary: string;
  intro: string;
  topics: Topic[];
}

/** One track of the guide: a mobile platform, or another field such as Python. */
export interface Platform {
  id: string;
  name: string;
  /** Heading it appears under on the home page, e.g. `Mobile` or `Backend`. */
  group: string;
  tagline: string;
  accent: string;
  status: 'ready' | 'planned';
  sections: Section[];
  /** Critical questions, most important first: the question's id, its topic's id without the track, and 1 if it has a quick quiz. */
  critical: [id: string, topic: string, quiz?: 1][];
  /** Code questions: the id and its topic's id without the track. */
  code: [id: string, topic: string][];
  /** Exercises that run on the page, in the order of the list. */
  exercises: ExerciseSummary[];
  /** Pages with a job of their own in a plan. */
  pages: { cases: string[]; mobile?: string[]; rapid?: string; puzzles?: string; stories?: string };
}

export interface SearchDoc {
  id: string;
  topic: string;
  heading: string;
  anchor: string;
  text: string;
}

export interface TopicRef {
  platform: Platform;
  section: Section;
  topic: Topic;
}
