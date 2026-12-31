/** Reads `_steps.yaml` of a track. `npm run check:content` names what is wrong in it; the build leaves out a topic it can't use. */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { QuickQuestion, QuizOption } from '../src/content/quiz';
import { stepId, type TopicStep } from '../src/content/steps';
import type { TrackQuiz } from './quiz';

interface StepEntry {
  name: string;
  read: string[];
  /** One of these three: a critical question that has a quiz, a code question, or a question of its own. */
  quiz?: string;
  code?: string;
  id?: string;
  ask?: string;
  right?: QuizOption;
  wrong?: QuizOption[];
}

/** The steps by topic id. `find` gives the id of a critical question, `minutes` the reading time of some headings of a page. */
export function readSteps(platformDir: string, track: string, quick: TrackQuiz, find: (topic: string, text: string) => string | undefined, minutes: (topicId: string, read: string[]) => number): Record<string, TopicStep[]> {
  const file = path.join(platformDir, '_steps.yaml');
  if (!fs.existsSync(file)) return {};
  const entries = (parseYaml(fs.readFileSync(file, 'utf8')) as { topic: string; steps: StepEntry[] }[] | null) ?? [];
  const result: Record<string, TopicStep[]> = {};
  for (const { topic, steps } of entries) {
    const id = `${track}/${topic}`;
    const questionOf = (step: StepEntry): QuickQuestion | undefined => {
      if (step.quiz) return quick.quiz.find((question) => question.id === find(topic, step.quiz!));
      if (step.code) return quick.code.find((question) => question.id === `code:${track}/${step.code}`);
      if (step.id && step.ask && step.right && step.wrong) return { kind: 'choice', id: stepId(track, step.id), topic: id, ask: step.ask, right: step.right, wrong: step.wrong };
      return undefined;
    };
    const list = steps.flatMap((step): TopicStep[] => {
      const question = questionOf(step);
      return question ? [{ name: step.name, read: step.read, minutes: minutes(id, step.read), question }] : [];
    });
    // A step without its question would leave a hole in the page, so then the topic keeps its normal versions only.
    if (list.length === steps.length) result[id] = list;
  }
  return result;
}
