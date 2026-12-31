/** Checks every play in `content/_plays`, and that each stands on exactly one page. */
import fs from 'node:fs';
import path from 'node:path';
import { readPlayFile } from '../plugins/plays.ts';

const TONES = ['plain', 'on', 'wait', 'good', 'bad', 'off'];
const LIMITS = { title: 60, say: 270, ask: 230, option: 70, why: 130, token: 70, line: 60 };

/** `used` maps the id in a ```play block to the pages that hold it. */
export function checkPlays(contentDir, used, report) {
  const dir = path.join(contentDir, '_plays');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.yaml')) : [];
  let guesses = 0;
  for (const [id, pages] of used) if (!names.includes(`${id}.yaml`)) report(pages[0], `no play "${id}" in content/_plays`);
  for (const name of names) {
    const file = path.join(dir, name);
    const say = (text) => report(file, text);
    const id = name.slice(0, -5);
    const pages = used.get(id) ?? [];
    if (pages.length !== 1) say(`stands on ${pages.length} pages instead of one`);
    let play;
    try {
      play = readPlayFile(file);
    } catch (error) {
      say(error.message);
      continue;
    }
    const long = (what, text, limit) => {
      if (typeof text !== 'string' || !text.trim()) say(`${what} is missing`);
      else if (text.length > limit) say(`${what} is longer than ${limit} characters (${text.length})`);
    };
    long('title', play.title, LIMITS.title);
    const code = play.code?.trimEnd().split('\n') ?? [];
    if (code.length && !play.language) say('code without a language');
    code.forEach((line, index) => line.length > LIMITS.line && say(`code line ${index + 1} is longer than ${LIMITS.line} characters`));
    const lanes = Object.keys(play.lanes ?? {});
    if (lanes.length < 2 || lanes.length > 5) say('needs two to five lanes');
    for (const lane of lanes) if (!play.lanes[lane].name || !play.lanes[lane].empty) say(`lane "${lane}" needs a name and a word for empty`);
    for (const [key, text] of Object.entries(play.tokens ?? {})) long(`token "${key}"`, text, LIMITS.token);
    for (const [key, state] of Object.entries(play.states ?? {})) if (!state.word || (state.tone && !TONES.includes(state.tone))) say(`state "${key}" needs a word and a known tone`);
    const seen = new Set();
    let board = {};
    (play.frames ?? []).forEach((frame, index) => {
      const at = `step ${index + 1}`;
      long(`${at}: say`, frame.say, LIMITS.say);
      for (const line of frame.lines ?? []) if (!code[line - 1]?.trim()) say(`${at}: there is no code in line ${line}`);
      for (const fact of Object.keys(frame.facts ?? {})) if (!play.facts?.[fact]) say(`${at}: unknown fact "${fact}"`);
      board = { ...board, ...frame.board };
      const here = new Set();
      for (const [lane, things] of Object.entries(board)) {
        if (!lanes.includes(lane)) say(`${at}: unknown lane "${lane}"`);
        for (const entry of things) {
          const [key, state] = entry.split(':');
          const base = key.split('@')[0];
          seen.add(base);
          if (!play.tokens?.[base]) say(`${at}: unknown token "${base}"`);
          if (state && !play.states?.[state]) say(`${at}: unknown state "${state}"`);
          if (here.has(key)) say(`${at}: "${key}" lies in two places. Give one of them a name of its own, such as "${key}@copy"`);
          here.add(key);
        }
      }
      if (frame.guess) {
        guesses += 1;
        const { ask, options = [] } = frame.guess;
        if (index === 0) say('the first step can\'t be a guess');
        long(`${at}: ask`, ask, LIMITS.ask);
        if (options.length < 2 || options.length > 4) say(`${at}: needs two to four options`);
        if (options.filter((option) => option.right === true).length !== 1) say(`${at}: needs exactly one right option`);
        for (const option of options) {
          long(`${at}: option`, option.text, LIMITS.option);
          long(`${at}: why`, option.why, LIMITS.why);
        }
      }
    });
    if (Object.keys(play.facts ?? {}).some((fact) => play.frames?.[0]?.facts?.[fact] === undefined)) say('the first step has to set every fact');
    for (const key of Object.keys(play.tokens ?? {})) if (!seen.has(key)) say(`token "${key}" is never on the board`);
    for (const key of Object.keys(play.states ?? {})) if (!JSON.stringify(play.frames).includes(`:${key}"`)) say(`state "${key}" is never used`);
  }
  return { plays: names.length, guesses };
}
