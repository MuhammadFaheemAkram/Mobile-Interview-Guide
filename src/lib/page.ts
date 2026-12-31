/** What stands at the end of every page: when it was last checked, and where a reader can report a mistake in it. */
import { cases, comparisons, findCase, findComparison, findPath, findPlatform, findSection, findTopic, platforms } from '../content';
import { checkedRange, checkedText, type Checked } from '../content/checked';
import type { Platform } from '../content/types';
import { REPORT_URL, SITE_URL } from '../site';

export interface AboutPage {
  /** What a report calls it. */
  name: string;
  /** Missing on pages that hold only the reader's own things. */
  checked?: Checked;
  /** One page of content, and not a way to others. */
  single?: boolean;
}

const daysOf = (platform: Platform) => platform.sections.flatMap((section) => section.topics.map((topic) => topic.checked));
const one = (name: string, day: string): AboutPage => ({ name, checked: checkedRange([day]), single: true });

export function aboutPage(segments: string[]): AboutPage {
  const [first, second, third] = segments;
  if (!first) return { name: 'Home page', checked: checkedRange(platforms.flatMap(daysOf)) };
  // An address that leads nowhere was never checked.
  const nowhere: AboutPage = { name: `/${segments.join('/')}` };
  const topic = findTopic(segments.join('/'));
  if (topic) return one(topic.topic.title, topic.topic.checked);
  if (first === 'compare') {
    const page = findComparison(second);
    if (second && !page) return nowhere;
    return page ? one(page.title, page.checked) : { name: 'Compare platforms', checked: checkedRange(comparisons.map(({ checked }) => checked)) };
  }
  if (first === 'cases') {
    const item = findCase(second);
    if (second && !item) return nowhere;
    return item ? one(item.title, item.checked) : { name: 'Cases', checked: checkedRange(cases.map(({ checked }) => checked)) };
  }
  if (first === 'paths') {
    const path = findPath(second);
    return path ? { name: path.title, checked: path.checked } : { name: 'Career paths' };
  }
  const platform = findPlatform(first);
  if (!platform) return nowhere;
  if (second === 'exercises') {
    const exercise = platform.exercises.find(({ id }) => id === third);
    if (third && !exercise) return nowhere;
    return exercise ? one(exercise.title, exercise.checked) : { name: `${platform.name} exercises`, checked: checkedRange(platform.exercises.map(({ checked }) => checked)) };
  }
  const section = findSection(platform, second);
  if (section && third) return nowhere;
  if (section) return { name: `${section.title}, ${platform.name}`, checked: checkedRange(section.topics.map(({ checked }) => checked)) };
  // The drill, the mock interview and the timed round ask what other pages teach, so they have no day of their own.
  return { name: second ? `${platform.name}, ${second.replace('-', ' ')}` : platform.name, checked: !second || second === 'must-know' ? checkedRange(daysOf(platform)) : undefined };
}

/** Opens a new entry in the public list of issues, with the page filled in. */
export function reportLink({ name, checked, single }: AboutPage, path: string, hash = ''): string {
  const body = [
    `Page: ${SITE_URL}${path}${hash ? `#${hash}` : ''}`,
    ...(checked ? [checkedText(checked, Boolean(single))] : []),
    '',
    'What is wrong?',
    '',
    '',
    'What would be right, and where did you read it? (if you know)',
    '',
  ].join('\n');
  return `${REPORT_URL}?${new URLSearchParams({ title: `Mistake: ${name}`, body })}`;
}
