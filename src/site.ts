/** Name and address of the site. Used by the pages and by the build, so a move means one change here. */
export const SITE_NAME = 'Dev Guide';
/** Title of the home page, where the name alone would say too little. */
export const HOME_TITLE = 'Dev Guide: interview plans and career paths';
export const SITE_URL = 'https://devguide.vercel.app';
/** Where readers report a mistake: a new issue in the guide's public repository. */
export const REPORT_URL = 'https://github.com/MuhammadFaheemAkram/Mobile-Interview-Guide/issues/new';
export const DEFAULT_DESCRIPTION =
  'Prepare for a senior interview in the days you have, or follow a career path over the next months. Daily plans, must-know topics and a quick drill for iOS, Android, Flutter, React Native, mobile AI, system design, Python, SQL and data, DevOps, security and AI engineering.';

/** Title and description of the pages that aren't topics, sections or tracks. */
export const pageText = {
  plan: {
    title: 'Interview plan by days left',
    description: 'Say when your interview is and how many hours you have. You get a list for each day, with the most important topics and questions first.',
  },
  paths: {
    title: 'Career paths',
    description: 'Learn in a good order over the next months: from mobile to AI engineer, to a Python backend, to data engineering, to DevOps, to app or cyber security, to senior level on iOS, Android, Flutter or React Native, or to leading a team. Answer five questions and get your own path.',
  },
  today: {
    title: 'Five-minute mix',
    description: 'Seven quick interview questions from the tracks you follow, marked at once. What you missed on earlier days comes first.',
  },
  progress: {
    title: 'Your progress',
    description: 'See your readiness, stars and weak spots in every track you have started. Save your finished topics, answers, saved pages, notes, stories, plan and career path to a file, and restore them on another phone or computer.',
  },
  saved: {
    title: 'Saved for later',
    description: 'The pages and questions you saved in the guide, with your notes. They stay on this device.',
  },
  stories: {
    title: 'Your own stories for the interview',
    description: 'Write six true stories from your work in short notes, and see which behavioural questions each one answers. It tells you how long a story takes out loud and what is still missing. Your stories stay on your device.',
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
    title: `${track} quiz and quick drill`,
    description: `Test yourself on ${track} interview questions: a quick quiz marked at once, code questions where you find the bug, and a spoken drill with a checklist. Earn stars for each topic and a readiness score.`,
  }),
  mock: {
    title: 'Mock interview, 20 or 30 minutes',
    description: 'A mock interview you take alone: a warm-up, big questions with follow-ups, code and a story, against the clock. No answers until the end, then a score sheet and what to read next. Recording your voice is optional and stays on your device.',
  },
  mockOf: (track: string) => ({
    title: `${track} mock interview`,
    description: `A ${track} mock interview you take alone, in 20 or 30 minutes: a warm-up, big questions with follow-ups, code and a story. Then check your answers and see your score and what to read next.`,
  }),
  round: {
    title: 'Timed system design round',
    description: 'Practise a 45-minute system design interview. A clock moves you through six steps, you type your notes, then score them against what a mid-level, senior and staff answer covers.',
  },
  cases: {
    title: 'What would you do next? Cases to solve',
    description: 'A checkout that fails, an app update that crashes for some users, files that are suddenly locked. Choose what to look at first, see what comes back, and choose again. Wrong turns cost time and are explained.',
  },
  caseOf: ({ title, summary }: { title: string; summary: string }) => ({ title: `${title}: what would you do next?`, description: `${summary} Choose what to look at, see what comes back, and choose again.` }),
  exercises: (track: string, count: number) => ({
    title: `${track} exercises that run in your browser`,
    description: `${count} ${track} interview exercises, from easy to hard. Write the code on the page, run it, and see at once whether it's right. No account and nothing to install.`,
  }),
  mustKnow: (track: string, topics: number, questions: number) => ({
    title: `${track}: must-know topics and critical questions`,
    description: `The ${topics} ${track} topics and ${questions} interview questions a senior interviewer is most likely to ask, most important first.`,
  }),
};
