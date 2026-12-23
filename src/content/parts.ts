/**
 * How a topic file splits into parts. Shared by the build (plugins/) and the site (src/), so the
 * reading times, the short version, the drill and the ready-made pages always agree.
 */
import type { Heading, RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';

/** `Q12. What is ...` as it reads in a heading. */
export const QUESTION = /^Q(\d+)[.:)]\s*/;

/** The `##` parts that make up the short version. The last ones only appear in system design cases. */
const SHORT_PARTS =
  /^(Overview|Pitfalls and interview traps|Recap|Clarifying questions and requirements|Requirements and (scope|estimates)|(High-level )?Architecture|Step 1: .*|Step 4: .*|What each level covers)$/i;

/** A page with this many questions is a revision page already, so it has no short version. */
export const REVISION_PAGE_QUESTIONS = 100;

export function questionNumber(heading: string): number | undefined {
  const match = heading.match(QUESTION);
  return match ? Number(match[1]) : undefined;
}

/** The nodes of the short version: overview, traps, critical questions and recap. */
export function shortNodes(children: RootContent[], critical: readonly number[]): RootContent[] {
  const result: RootContent[] = [];
  let keepPart = true;
  let keepCard = false;
  let pending: Heading | null = null;

  for (const node of children) {
    if (node.type === 'heading' && node.depth <= 2) {
      const title = toString(node);
      keepPart = SHORT_PARTS.test(title.trim());
      keepCard = false;
      // A questions part stays only if one of its questions is critical.
      pending = keepPart ? null : ({ ...node, children: [{ type: 'text', value: 'Critical questions' }] } as Heading);
      if (keepPart) result.push(node);
      continue;
    }
    if (node.type === 'heading' && node.depth === 3) {
      const number = questionNumber(toString(node));
      keepCard = number !== undefined && critical.includes(number);
      if (keepCard && pending) {
        result.push(pending);
        pending = null;
      }
    }
    if (keepPart || keepCard) result.push(node);
  }
  return result;
}

export interface QuestionPart {
  number: number;
  /** The question as Markdown, without its number. */
  text: string;
  /** The answer as Markdown. */
  answer: string;
}

/** Every question card in a topic body, read line by line so it is cheap enough to run in the browser. */
export function splitQuestions(body: string): QuestionPart[] {
  const questions: QuestionPart[] = [];
  let lines: string[] | null = null;
  let fence = '';
  const close = () => {
    if (lines) questions[questions.length - 1].answer = lines.join('\n').trim();
    lines = null;
  };
  for (const line of body.split(/\r?\n/)) {
    const mark = line.match(/^\s*(`{3,})(.*)$/);
    if (mark) {
      if (!fence) fence = mark[1];
      else if (!mark[2].trim() && mark[1].length >= fence.length) fence = '';
    } else if (!fence) {
      const question = line.match(/^###\s+Q(\d+)[.:)]\s*(.*)$/);
      if (question) {
        close();
        questions.push({ number: Number(question[1]), text: question[2].trim(), answer: '' });
        lines = [];
        continue;
      }
      if (/^#{1,3}\s/.test(line)) close();
    }
    if (lines) (lines as string[]).push(line);
  }
  close();
  return questions;
}

/**
 * A short, stable id for one question. It comes from the words of the question, not its number, so a
 * reader's drill history survives new questions and new order. Rewording a question starts it fresh.
 */
export function questionId(topicId: string, text: string): string {
  const [track, , topic] = topicId.split('/');
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}=<>!+]+/gu, ' ').trim();
  const input = `${track}/${topic}/${words}`;
  // cyrb53: small, fast and spread widely enough for a few thousand ids per track.
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
