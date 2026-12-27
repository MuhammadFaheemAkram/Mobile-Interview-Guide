/** A career path as one reader sees it: which topics count, what is done and what comes next. */
import { useEffect, useState } from 'react';
import { findTopic } from '../content';
import { stageTopics, type CareerPath, type PathStage } from '../content/paths';
import type { TopicRef } from '../content/types';
import type { MyPath, PathChoice } from './storage';

export interface StageView {
  stage: PathStage;
  number: number;
  topics: TopicRef[];
  /** Offered for going deeper, not counted. */
  more: TopicRef[];
  known: boolean;
  /** Finished topics, and the project if it is built. */
  done: number;
  total: number;
  complete: boolean;
  /** All reading of the stage, and what is left of it. */
  minutes: number;
  minutesLeft: number;
}

export interface PathView {
  stages: StageView[];
  /** The first stage with something left to do. */
  current?: StageView;
  /** The next topic to read there. Missing when only the project is left. */
  next?: TopicRef;
  topics: number;
  minutes: number;
  minutesLeft: number;
  done: number;
  total: number;
}

const refs = (ids: string[]) => ids.map((id) => findTopic(id)).filter((ref) => ref !== undefined);
const sum = (topics: TopicRef[]) => topics.reduce((total, { topic }) => total + topic.minutes, 0);

export function viewPath(path: CareerPath, choice: Pick<PathChoice, 'from' | 'deep' | 'known'>, done: Record<string, number>, builds: Record<string, number>): PathView {
  const stages = path.stages.map((stage, index): StageView => {
    const topics = refs(stageTopics(stage, choice.from, choice.deep));
    const open = topics.filter(({ topic }) => !done[topic.id]);
    const finished = topics.length - open.length + (stage.build && builds[stage.id] ? 1 : 0);
    const total = topics.length + (stage.build ? 1 : 0);
    return {
      stage,
      number: index + 1,
      topics,
      more: choice.deep ? [] : refs(stage.more),
      known: choice.known.includes(stage.id),
      done: finished,
      total,
      complete: finished === total,
      minutes: sum(topics),
      minutesLeft: sum(open),
    };
  });
  // A stage the reader knows already is off the list, not finished work.
  const counted = stages.filter((item) => !item.known);
  const add = (key: 'minutes' | 'minutesLeft' | 'done' | 'total') => counted.reduce((total, item) => total + item[key], 0);
  const current = counted.find((item) => !item.complete);
  return {
    stages,
    current,
    next: current?.topics.find(({ topic }) => !done[topic.id]),
    topics: counted.reduce((total, item) => total + item.topics.length, 0),
    minutes: add('minutes'),
    minutesLeft: add('minutesLeft'),
    done: add('done'),
    total: add('total'),
  };
}

/** The stages of every path. A file of its own, because most visits never need them. */
export const loadPaths = () => import('virtual:paths').then((module) => module.default as CareerPath[]);

let loaded: CareerPath[] | null = null;

/** The path the reader is on, once its stages are here. */
export function usePathStages(mine: MyPath | null): CareerPath | undefined {
  const [list, setList] = useState(loaded);
  const wanted = mine !== null && list === null;
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    loadPaths().then(
      (paths) => {
        loaded = paths;
        if (!cancelled) setList(paths);
      },
      () => {
        /* offline: the page works without its path panel */
      },
    );
    return () => {
      cancelled = true;
    };
  }, [wanted]);
  return mine ? list?.find((path) => path.slug === mine.slug) : undefined;
}
