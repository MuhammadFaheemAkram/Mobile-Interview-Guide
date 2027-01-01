import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import storyBook from 'virtual:stories';
import { CheckIcon, ChevronLeft, ChevronRight } from '../components/Icons';
import { InlineCode, primaryButton, ProgressBar, secondaryButton } from '../components/ui';
import { findPlatform, platforms } from '../content';
import { adviceOn, bareQuestion, isStarted, isTold, LONGEST_PART, PARTS, sayTime, storyAsText, storyFor, storySeconds, type Story, type StoryBook, type StoryKind, type StoryQuestion, type StoryText } from '../content/stories';
import { plural } from '../lib/day';
import { usePageMeta } from '../lib/meta';
import { Link, navigate, useRoute } from '../lib/router';
import { chooseStory, deleteStory, putStoryBack, useStories, useStoryChoices, writeStory } from '../lib/storage';
import { useFollowedTracks } from '../lib/today';
import { pageText } from '../site';

const { kinds, example, questions } = storyBook as StoryBook;
const h2 = 'text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100';
const wrap = 'mx-auto max-w-3xl px-5 pb-24 pt-8 sm:px-8 sm:pt-12';
const tracks = platforms.filter(({ id }) => questions[id]?.length);

/** Six true stories in short notes, and which question each one answers. One address for the list, and one for each story. */
export function StoriesPage() {
  const { search } = useRoute();
  const kind = kinds.find(({ id }) => id === new URLSearchParams(search).get('story'));
  usePageMeta('/stories', pageText.stories.title, pageText.stories.description);
  return kind ? <WriteStory key={kind.id} kind={kind} /> : <StoryList />;
}

const addressOf = (kind: string) => `/stories?story=${kind}`;
const nameOf = (kind: string, stories: Record<string, Story>) => stories[kind]?.headline?.trim() || kinds.find(({ id }) => id === kind)?.title || kind;

/** The track whose questions are shown: chosen here, or the one the reader works on. */
function useTrack() {
  const followed = useFollowedTracks().find(({ id }) => questions[id]?.length);
  const [picked, setPicked] = useState('');
  return { track: picked || followed?.id || tracks[0].id, setPicked };
}

function StoryList() {
  const stories = useStories();
  const told = kinds.filter(({ id }) => isTold(stories[id])).length;
  const next = kinds.find(({ id }) => isStarted(stories[id]) && !isTold(stories[id])) ?? kinds.find(({ id }) => !isTold(stories[id]));
  return (
    <div className={wrap}>
      <h1 className="text-[2.25rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.875rem]">Your own stories</h1>
      <p className="lede mt-3">“Tell me about a time when…” Six true stories from your work answer nearly all of these questions. Write each one down once, in short notes.</p>
      <p className="mt-4 leading-relaxed text-slate-600 dark:text-slate-300">They stay on this device and are never sent anywhere. Leave out names of clients and other secrets all the same.</p>
      {next && (
        <Link to={addressOf(next.id)} className={`${primaryButton} mt-6 w-full sm:w-auto`}>
          {isStarted(stories[next.id]) ? 'Go on with' : told ? 'Next' : 'Start with'}: {next.title}
        </Link>
      )}
      <div className="mt-8">
        <p className="mb-2 text-[0.9375rem] text-slate-600 dark:text-slate-400">
          {told} of {kinds.length} written
        </p>
        <ProgressBar value={told} max={kinds.length} label="Stories written" />
      </div>
      <ol className="mt-6">
        {kinds.map((kind) => {
          const story = stories[kind.id];
          const done = isTold(story);
          return (
            <li key={kind.id} className="border-t border-slate-200 dark:border-slate-800">
              <Link to={addressOf(kind.id)} className="group flex min-h-14 gap-3.5 py-4">
                <span className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${done ? 'bg-emerald-700 text-white' : 'border border-slate-400 dark:border-slate-500'}`}>
                  {done && <CheckIcon width={12} height={12} strokeWidth={3.5} aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[1.0625rem] font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">
                    {kind.title}
                    {done && <span className="sr-only"> (written)</span>}
                  </span>
                  <span className="mt-1 block break-words leading-relaxed text-slate-600 dark:text-slate-300">{story?.headline?.trim() || kind.about}</span>
                  {isStarted(story) && <span className="mt-1 block text-sm text-slate-500 dark:text-slate-400">{done ? `About ${sayTime(storySeconds(story))} out loud` : 'Started'}</span>}
                </span>
                <ChevronRight className="mt-1 shrink-0 text-slate-400" />
              </Link>
            </li>
          );
        })}
      </ol>
      <Example />
      <Questions stories={stories} />
    </div>
  );
}

function Example() {
  return (
    <details className="help">
      <summary>See an example, and how long each part is</summary>
      <div className="pb-6">
        <p className="text-[0.9375rem] text-slate-600 dark:text-slate-400">This one is invented. Yours have to be true, because the next question goes into the details.</p>
        <StoryAsRead story={example} />
      </div>
    </details>
  );
}

/** A story as text, with the names of its parts. */
function StoryAsRead({ story }: { story: StoryText }) {
  return (
    <div className="story">
      {story.headline?.trim() && <p className="story__headline">{story.headline}</p>}
      {PARTS.map(({ id, name }) =>
        story[id]?.trim() ? (
          <div key={id}>
            <h2>{name}</h2>
            <p>{story[id]}</p>
          </div>
        ) : null,
      )}
    </div>
  );
}

/** Every question about the past from one track, with the story to tell. */
function Questions({ stories }: { stories: Record<string, Story> }) {
  const choices = useStoryChoices();
  const { track, setPicked } = useTrack();
  const id = useId();
  const written = kinds.filter((kind) => isStarted(stories[kind.id]));
  const rows = questions[track].map((question) => ({ question, kind: storyFor(question, stories, choices[question.id]) }));
  const open = rows.filter(({ kind }) => !kind).length;
  return (
    <section className="mt-16" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className={h2}>
        Which story for which question
      </h2>
      <p className="mt-2 leading-relaxed text-slate-600 dark:text-slate-300">
        {written.length === 0
          ? 'Under each question stands the kind of story that answers it.'
          : open === 0
            ? 'You have a story for every one of them. Change a match if another story of yours fits better.'
            : `You have a story for ${rows.length - open} of ${rows.length}. Change a match if another story of yours fits better.`}
      </p>
      <label className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.9375rem] font-medium text-slate-700 dark:text-slate-300">
        Questions from
        <select className="field h-11 max-w-full px-3 text-base" value={track} onChange={(event) => setPicked(event.target.value)}>
          {tracks.map((platform) => (
            <option key={platform.id} value={platform.id}>
              {platform.name}
            </option>
          ))}
        </select>
      </label>
      <ul className="mt-5 border-b border-slate-200 dark:border-slate-800">
        {rows.map(({ question, kind }) => (
          <QuestionRow key={question.id} question={question} kind={kind} written={written} stories={stories} />
        ))}
      </ul>
    </section>
  );
}

function QuestionRow({ question, kind, written, stories }: { question: StoryQuestion; kind?: string; written: StoryKind[]; stories: Record<string, Story> }) {
  const text = bareQuestion(question.text);
  return (
    <li className="border-t border-slate-200 py-4 dark:border-slate-800">
      <Link to={`/${question.topic}#q${question.number}`} className="font-semibold leading-snug text-slate-900 hover:text-brand-700 dark:text-slate-100 dark:hover:text-brand-300">
        <InlineCode text={text} />
        <span className="sr-only"> (how to answer it)</span>
      </Link>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-4 text-[0.9375rem] text-slate-600 dark:text-slate-400">
        {kind ? (
          <>
            <Link to={addressOf(kind)} className="inline-flex min-h-11 min-w-0 items-center gap-2 break-words text-slate-800 hover:text-brand-700 dark:text-slate-200 dark:hover:text-brand-300">
              <CheckIcon width={16} height={16} strokeWidth={3} className="shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <span className="min-w-0">
                Tell: <span className="font-medium">{nameOf(kind, stories)}</span>
              </span>
            </Link>
            {written.length > 1 && (
              <select className="story-choice" aria-label={`Another story for: ${text}`} value={kind} onChange={(event) => chooseStory(question.id, event.target.value)}>
                {written.map(({ id }) => (
                  <option key={id} value={id}>
                    {nameOf(id, stories)}
                  </option>
                ))}
              </select>
            )}
          </>
        ) : (
          <Link to={addressOf(question.fits[0])} className="inline-flex min-h-11 items-center hover:text-brand-700 dark:hover:text-brand-300">
            No story yet. What fits: “{kinds.find(({ id }) => id === question.fits[0])?.title}”
          </Link>
        )}
      </p>
    </li>
  );
}

function WriteStory({ kind }: { kind: StoryKind }) {
  const stories = useStories();
  const story: StoryText = stories[kind.id] ?? {};
  const { track } = useTrack();
  const [gone, setGone] = useState<Story | null>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const [reading, setReading] = useState(false);
  const top = useRef<HTMLHeadingElement>(null);
  const advice = adviceOn(story);
  const started = isStarted(story);
  // Stays while the first words are typed, so that the fields don't jump away under them.
  const [blank] = useState(!started);
  const answers = questions[track].filter(({ fits }) => fits.includes(kind.id));
  const place = kinds.indexOf(kind);
  const next = [...kinds.slice(place + 1), ...kinds.slice(0, place)].find(({ id }) => !isTold(stories[id]));

  const copy = () => navigator.clipboard.writeText(storyAsText(kind, story)).then(() => setCopied(true), () => setCopied(false));
  // The button that was pressed goes away and the page gets shorter, so start again at the title.
  const toTop = () => {
    top.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  };
  const show = (asText: boolean) => {
    setReading(asText);
    toTop();
  };
  const remove = () => {
    setGone(stories[kind.id]);
    deleteStory(kind.id);
    show(false);
  };

  return (
    <div className={wrap}>
      <nav className="text-[0.9375rem] text-slate-500 dark:text-slate-400" aria-label="Breadcrumb">
        <Link to="/stories" className="tap inline-flex min-h-8 items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100">
          <ChevronLeft width={14} height={14} /> Your own stories
        </Link>
      </nav>
      <h1 ref={top} tabIndex={-1} className="mt-3 text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 !outline-none !ring-0 dark:text-slate-100 sm:text-[2.5rem]">{kind.title}</h1>
      <p className="lede mt-3">{kind.about}</p>

      {blank && !gone && !(reading && started) && (
        <div className="mt-6">
          <p className="font-semibold text-slate-900 dark:text-slate-100">To remember one:</p>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-relaxed text-slate-700 dark:text-slate-300">
            {kind.remember.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {gone && !started && (
        <p className="mt-6 flex flex-wrap items-center gap-x-4 text-slate-700 dark:text-slate-300" role="status">
          The story is deleted.
          <button
            type="button"
            className="quiet-action"
            onClick={() => {
              putStoryBack(kind.id, gone);
              setGone(null);
            }}
          >
            Undo
          </button>
        </p>
      )}

      {reading && started ? (
        <div className="mt-8">
          <StoryAsRead story={story} />
          <button type="button" className={`${secondaryButton} mt-8 w-full sm:w-auto`} onClick={() => show(false)}>
            Change it
          </button>
        </div>
      ) : (
        <form className="mt-8 space-y-7" onSubmit={(event) => event.preventDefault()}>
          <Field label="In one line" hint="The name you give it for yourself, like a headline." value={story.headline ?? ''} onChange={(headline) => writeStory(kind.id, { headline: headline.replace(/\n/g, ' ') })} lines={1} />
          {PARTS.map(({ id, name, hint }) => (
            <Field key={id} label={name} hint={hint} value={story[id] ?? ''} onChange={(value) => writeStory(kind.id, { [id]: value })} lines={id === 'action' ? 5 : 2} />
          ))}
        </form>
      )}

      {started && (
        <section className="story-check" aria-label="How it sounds">
          <p className="font-semibold text-slate-900 dark:text-slate-100">{storySeconds(story) > 0 ? `About ${sayTime(storySeconds(story))} out loud` : 'A name is a start'}</p>
          <p className="mt-1 text-[0.9375rem] text-slate-600 dark:text-slate-400">Two minutes are a good length. Your words stay on this device, so the hints below only count them.</p>
          {advice.length > 0 && (
            <ul>
              {advice.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          {isTold(story) && advice.length === 0 && <p className="mt-3 leading-relaxed text-slate-800 dark:text-slate-200">Nothing stands out. Now say it out loud, without looking at the words.</p>}
          <p className="mt-3 flex flex-wrap gap-x-5">
            {!reading && (
              <button type="button" className="quiet-action" onClick={() => show(true)}>
                Read it in one piece
              </button>
            )}
            <button type="button" className="quiet-action" onClick={copy}>
              {copied === true ? 'Copied' : 'Copy as text'}
            </button>
            <button type="button" className="quiet-action" onClick={remove}>
              Delete this story
            </button>
          </p>
          {copied === false && (
            <p className="text-[0.9375rem] text-slate-600 dark:text-slate-400" role="status">
              Copying isn't allowed here. Choose “Read it in one piece” and select the text.
            </p>
          )}
        </section>
      )}

      <section className="mt-12">
        <h2 className={h2}>What they ask next</h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 leading-relaxed text-slate-700 dark:text-slate-300">
          {kind.next.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      {answers.length > 0 && (
        <section className="mt-12">
          <h2 className={h2}>Questions it can answer</h2>
          <p className="mt-2 text-slate-600 dark:text-slate-400">
            {plural(answers.length, 'question')} from {findPlatform(track)?.name}. The page behind each one shows what a strong answer holds.
          </p>
          <ul className="mt-3 border-b border-slate-200 dark:border-slate-800">
            {answers.map((question) => (
              <li key={question.id} className="border-t border-slate-200 dark:border-slate-800">
                <Link to={`/${question.topic}#q${question.number}`} className="flex min-h-12 items-center gap-3 py-3 leading-snug text-slate-800 hover:text-brand-700 dark:text-slate-200 dark:hover:text-brand-300">
                  <span className="min-w-0 flex-1">
                    <InlineCode text={bareQuestion(question.text)} />
                  </span>
                  <ChevronRight className="shrink-0 text-slate-400" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mt-10 flex flex-col gap-3 sm:flex-row">
        {next && (
          <button type="button" className={isTold(story) ? primaryButton : secondaryButton} onClick={() => navigate(addressOf(next.id))}>
            Next: {next.title}
          </button>
        )}
        <button type="button" className={!next && isTold(story) ? primaryButton : secondaryButton} onClick={() => navigate('/stories')}>
          All stories and questions
        </button>
      </div>
    </div>
  );
}

/** Grows with its text, so nobody writes through a slot. */
function Field({ label, hint, value, onChange, lines }: { label: string; hint: string; value: string; onChange: (value: string) => void; lines: number }) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight + 2}px`;
  }, [value, width]);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return (
    <div>
      <label htmlFor={id} className="block font-semibold text-slate-900 dark:text-slate-100">
        {label}
      </label>
      <p id={`${id}-hint`} className="mt-0.5 text-[0.9375rem] leading-relaxed text-slate-600 dark:text-slate-400">
        {hint}
      </p>
      <textarea ref={field} id={id} aria-describedby={`${id}-hint`} className="writing-field writing-field--grows mt-2" rows={lines} maxLength={LONGEST_PART} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
