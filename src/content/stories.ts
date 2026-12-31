/**
 * The reader's own work stories: what the build and the site share, and what the form can tell about a
 * text without anybody reading it. The kinds and the questions come from `content/_stories.yaml`.
 */

/** The parts of a story, in the order they are told. */
export const PARTS = [
  { id: 'situation', name: 'The situation', hint: 'Where were you, and what was at stake? Two or three sentences.' },
  { id: 'task', name: 'Your part', hint: 'What were you responsible for, and why was it hard?' },
  { id: 'action', name: 'What you did', hint: 'Step by step, and why. Write “I”, not “we”. This is the longest part.' },
  { id: 'result', name: 'How it ended', hint: 'A number helps, before and after. A rough one is fine.' },
  { id: 'lesson', name: 'What you do differently since', hint: 'One or two sentences. This is what a senior answer has and others don’t.' },
] as const;

export type PartId = (typeof PARTS)[number]['id'];

export type StoryText = Partial<Record<PartId, string>> & { headline?: string };

/** One of the reader's stories. */
export interface Story extends StoryText {
  /** Last change, in ms. */
  at: number;
}

export interface StoryKind {
  id: string;
  title: string;
  about: string;
  /** Questions that help to remember one. */
  remember: string[];
  /** What an interviewer asks next. */
  next: string[];
}

/** A question about the past from a track's page: its id, topic, number and words, and the kinds that answer it, the best first. */
export interface StoryQuestion {
  id: string;
  topic: string;
  number: number;
  text: string;
  fits: string[];
}

export interface StoryBook {
  kinds: StoryKind[];
  example: Required<StoryText>;
  /** By track. */
  questions: Record<string, StoryQuestion[]>;
}

/** Longer than any story. It keeps one pasted file from filling the storage. */
export const LONGEST_PART = 4000;

const WORDS_PER_MINUTE = 130;
const wordsOf = (text = '') => text.trim().split(/\s+/).filter(Boolean).length;

export const storyWords = (story: StoryText) => PARTS.reduce((sum, { id }) => sum + wordsOf(story[id]), 0);
/** Seconds it takes to say the story out loud, at a calm pace. */
export const storySeconds = (story: StoryText) => (storyWords(story) / WORDS_PER_MINUTE) * 60;

export const isStarted = (story: StoryText | undefined): story is Story => Boolean(story && (story.headline?.trim() || storyWords(story) > 0));
/** Enough to tell it: where, what you did, and how it ended. */
export const isTold = (story: StoryText | undefined): story is Story => Boolean(story && (['situation', 'action', 'result'] as const).every((id) => wordsOf(story[id]) >= 4));

/** `about 1 min 40 s`, in steps of ten seconds. */
export function sayTime(seconds: number): string {
  const rounded = Math.max(10, Math.round(seconds / 10) * 10);
  const minutes = Math.floor(rounded / 60);
  return [minutes && `${minutes} min`, rounded % 60 && `${rounded % 60} s`].filter(Boolean).join(' ');
}

const count = (text: string | undefined, pattern: RegExp) => (text?.match(pattern) ?? []).length;
const NUMBER = /\d|\b(half|twice|double[ds]?|tripled?|dozens?|hundreds?|thousands?|millions?|none|nobody|two|three|four|five|six|seven|eight|nine|ten)\b/i;

/** What an interviewer would miss, as far as counting can tell. At most three, the most useful first. Empty when nothing stands out. */
export function adviceOn(story: StoryText): string[] {
  const words = storyWords(story);
  const advice: string[] = [];
  const we = count(story.action, /\b(we|our|us)\b/gi);
  const i = count(story.action, /\b(i|my|me|myself)\b/gi);
  if (we > i) advice.push(`You write “we” more often than “I” in what you did. The interviewer wants to know your part.`);
  if (wordsOf(story.result) > 0 && !NUMBER.test(story.result ?? '')) advice.push('The result has no number yet. How many people, how many minutes, how much less than before?');
  const seconds = storySeconds(story);
  if (seconds > 190) advice.push('It takes more than three minutes. Shorten the situation first, and keep the rest for the follow-up questions.');
  if (words > 60 && wordsOf(story.situation) + wordsOf(story.task) > words * 0.45) advice.push('Almost half of it comes before you do anything. Two or three sentences are enough there.');
  if (isTold(story) && seconds < 60) advice.push('It takes less than a minute. Say more about what you did, and why you did it that way.');
  if (isTold(story) && !wordsOf(story.lesson)) advice.push('What do you do differently since then? One sentence is enough.');
  return advice.slice(0, 3);
}

/** The story for a question: the reader's own choice, or the first kind that fits and is written. */
export function storyFor(question: StoryQuestion, stories: Record<string, Story>, choice: string | undefined): string | undefined {
  if (choice && isStarted(stories[choice])) return choice;
  return question.fits.find((kind) => isTold(stories[kind])) ?? question.fits.find((kind) => isStarted(stories[kind]));
}

/** Questions without the theme that some pages put in front, as in `Failure: Tell me about…`. */
export const bareQuestion = (text: string) => text.replace(/^[A-Z][\w -]+: (?=[A-Z])/, '');

/** The story as plain text, to copy or to print. */
export function storyAsText(kind: StoryKind, story: StoryText): string {
  const parts = PARTS.flatMap(({ id, name }) => (story[id]?.trim() ? [`${name}\n${story[id]!.trim()}`] : []));
  return [story.headline?.trim() || kind.title, ...parts].join('\n\n');
}
