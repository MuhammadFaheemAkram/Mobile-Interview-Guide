/** Checks every case in `content/_cases`: its texts, that every way comes to an end, and that the pages it names exist. */
import fs from 'node:fs';
import path from 'node:path';
import { readCaseFile, toCase } from '../plugins/cases.ts';
import { checkDay } from './check-day.mjs';
import { directWay } from '../src/content/cases.ts';

const LIMITS = { title: 50, summary: 130, opening: 900, say: 700, ask: 130, do: 150, why: 480, cause: 420, tell: 900, keep: 160, lesson: 130 };
/** What a phone shows of a code block without sliding is less. This keeps the slide short. */
const LINE = 66;
const TURNS = ['good', 'slow', 'wrong'];
const LEVELS = ['easy', 'medium', 'hard'];

/** `topics` holds the ids of all topics, `tracks` those of all tracks. */
export function checkCases(contentDir, topics, tracks, report) {
  const dir = path.join(contentDir, '_cases');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.yaml')) : [];
  let choices = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    const say = (text) => report(file, text);
    const id = name.slice(0, -5);
    let item;
    try {
      item = readCaseFile(file);
    } catch (error) {
      say(error.message);
      continue;
    }
    const long = (what, text, limit, optional = false) => {
      if (text === undefined && optional) return;
      if (typeof text !== 'string' || !text.trim()) return say(`${what} is missing`);
      // Output is counted by its lines, words by their length.
      const words = text.replace(/```[\s\S]*?```/g, '');
      if (words.length > limit) say(`${what} is longer than ${limit} characters (${words.length})`);
      if ((text.match(/^```/gm) ?? []).length % 2) say(`${what}: a code fence isn't closed`);
      for (const [, language, body] of text.matchAll(/^```(\w*)\n([\s\S]*?)^```/gm)) {
        if (!language) say(`${what}: code fence without a language`);
        const lines = body.trimEnd().split('\n');
        if (lines.length > 18) say(`${what}: ${lines.length} lines of output, 18 at most`);
        for (const line of lines) if (line.length > LINE) say(`${what}: a line is longer than ${LINE} characters: ${line.slice(0, 40)}…`);
      }
    };
    if (!/^[a-z0-9-]+$/.test(id)) say('the file name becomes the address: small letters, digits and hyphens only');
    for (const key of ['title', 'summary', 'opening']) long(key, item[key], LIMITS[key]);
    if (!LEVELS.includes(item.level)) say('level has to be easy, medium or hard');
    if (!(item.minutes > 0)) say('minutes are missing');
    checkDay(item.checked, say);
    if (!item.tracks?.length) say('needs at least one track');
    for (const track of item.tracks ?? []) if (!tracks.has(track)) say(`no track "${track}"`);
    if (!(item.topics?.length >= 2 && item.topics.length <= 5)) say('needs two to five topics to read next');
    for (const topic of item.topics ?? []) if (!topics.has(topic)) say(`no topic "${topic}"`);
    if (item.harm && !(item.harm.name && item.harm.rate > 0)) say('harm needs a name and a rate for each minute');
    const scenes = Object.keys(item.scenes ?? {});
    if (scenes.length < 4 || scenes.length > 7) say('needs four to seven scenes');
    if (scenes.includes('end')) say('no scene may be called "end"');
    const leads = new Map();
    let stops = !item.harm;
    for (const [key, scene] of Object.entries(item.scenes ?? {})) {
      long(`${key}: say`, scene.say, LIMITS.say, true);
      long(`${key}: ask`, scene.ask, LIMITS.ask);
      const options = scene.options ?? [];
      if (options.length < 3 || options.length > 4) say(`${key}: needs three or four options`);
      if (!options.some((option) => option.turn === 'good' && option.to)) say(`${key}: no good option leads on`);
      leads.set(key, options.map((option) => option.to).filter(Boolean));
      options.forEach((option, index) => {
        const at = `${key}, option ${index + 1}`;
        choices += 1;
        long(`${at}: do`, option.do, LIMITS.do);
        long(`${at}: why`, option.why, LIMITS.why);
        long(`${at}: see`, option.see, 400, true);
        if (!TURNS.includes(option.turn)) say(`${at}: turn has to be good, slow or wrong`);
        if (option.turn === 'good' && !option.to) say(`${at}: a good step has to lead on`);
        if (!(Number.isInteger(option.minutes) && option.minutes > 0)) say(`${at}: minutes have to be a whole number`);
        if (option.to && option.to !== 'end' && !scenes.includes(option.to)) say(`${at}: leads to "${option.to}", which doesn't exist`);
        if (option.harm !== undefined && !(item.harm && option.harm >= 0)) say(`${at}: harm without a harm at the top`);
        if (option.harm === 0) stops = true;
      });
    }
    if (!stops) say('the damage never stops');
    // From every scene there has to be a way out, and every scene has to be on some way.
    const reached = new Set([scenes[0]]);
    for (const key of reached) for (const to of leads.get(key) ?? []) if (to !== 'end') reached.add(to);
    for (const key of scenes) if (!reached.has(key)) say(`no way leads to scene "${key}"`);
    const { cause, tell, keep, lesson } = item.ending ?? {};
    long('cause', cause, LIMITS.cause);
    long('tell', tell, LIMITS.tell);
    long('lesson', lesson, LIMITS.lesson);
    if (!(keep?.length >= 2 && keep.length <= 5)) say('keep needs two to five lines');
    for (const line of keep ?? []) long('keep', line, LIMITS.keep);
    try {
      const built = toCase(id, item);
      if (Number.isNaN(built.clock)) say('clock has to look like "Thu 19:42"');
      if (!directWay(built).length) say('no way of good steps leads to the end');
    } catch (error) {
      say(error.message);
    }
    // A reader soon notices when the longest option is always the right one.
    const longest = Object.values(item.scenes ?? {}).filter(({ options = [] }) => [...options].sort((a, b) => b.do?.length - a.do?.length)[0]?.turn === 'good').length;
    if (longest > Math.ceil(scenes.length / 2)) say(`the good option is the longest one in ${longest} of ${scenes.length} scenes`);
  }
  return { cases: names.length, choices };
}
