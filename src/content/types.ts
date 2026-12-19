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

export interface Platform {
  id: string;
  name: string;
  tagline: string;
  accent: string;
  status: 'ready' | 'planned';
  sections: Section[];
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
