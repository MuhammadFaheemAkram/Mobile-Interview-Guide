/** Name and address of the site. Used by the pages and by the build, so a move means one change here. */
export const SITE_NAME = 'Tech Interview Guide';
export const SITE_URL = 'https://tech-interview-guide.vercel.app';
export const DEFAULT_DESCRIPTION =
  'Prepare for a senior interview in the days you have. Daily plans, must-know topics, critical questions and a quick drill for iOS, Android, Flutter, React Native, system design, Python and AI engineering.';

/** Title and description of the pages that aren't topics, sections or tracks. */
export const pageText = {
  plan: {
    title: 'Interview plan by days left',
    description: 'Say when your interview is and how many hours you have. You get a list for each day, with the most important topics and questions first.',
  },
  progress: {
    title: 'Save and restore your progress',
    description: 'Save your finished topics, drill answers and plan to a file, and restore them on another phone or computer.',
  },
  compare: {
    title: 'One question, four platforms',
    description: 'Interview questions answered side by side for iOS, Android, Flutter and React Native. For lead roles, and for anyone changing platform.',
  },
  comparison: (title: string) => ({ title: `${title}: iOS, Android, Flutter and React Native` }),
  shared: (track: string) => ({
    title: `Ten ${track} interview questions`,
    description: `Someone sent you ten ${track} interview questions. Answer each one out loud in 90 seconds, then check yourself. No account needed.`,
  }),
  drill: (track: string) => ({
    title: `${track} quick drill`,
    description: `Ten ${track} interview questions, one at a time, with a 90-second timer. The questions you miss come back.`,
  }),
  round: {
    title: 'Timed system design round',
    description: 'Practise a 45-minute system design interview. A clock moves you through six steps, you type your notes, then score them against what a mid-level, senior and staff answer covers.',
  },
  mustKnow: (track: string, topics: number, questions: number) => ({
    title: `${track}: must-know topics and critical questions`,
    description: `The ${topics} ${track} topics and ${questions} interview questions a senior interviewer is most likely to ask, most important first.`,
  }),
};
