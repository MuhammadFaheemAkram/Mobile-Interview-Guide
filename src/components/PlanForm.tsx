import { useId, useState } from 'react';
import { findPlatform, platformGroups, platformStats } from '../content';
import { dayLabel, isoDay, parseIsoDay, today } from '../lib/day';
import { DAY_CHOICES, designFor, HOUR_CHOICES, SHAPE_TEXT, shapeOf } from '../lib/plan';
import { ChevronRight } from './Icons';
import { Choice, primaryButton } from './ui';

export interface PlanChoice {
  track: string;
  interview: number;
  hours: number;
}

interface PlanFormProps {
  initial?: Partial<PlanChoice>;
  /** Hides the track question when the track is already known and fixed. */
  fixedTrack?: boolean;
  submitLabel: string;
  onSubmit: (choice: PlanChoice) => void;
}

/** Three questions: which track, how many days, how many hours a day. The site does the choosing. */
export function PlanForm({ initial = {}, fixedTrack = false, submitLabel, onSubmit }: PlanFormProps) {
  const id = useId();
  const [track, setTrack] = useState(initial.track);
  const [days, setDays] = useState<number | undefined>(initial.interview !== undefined ? Math.max(1, initial.interview - today()) : undefined);
  const [picking, setPicking] = useState(initial.interview !== undefined && !DAY_CHOICES.some(([value]) => value === initial.interview! - today()));
  const [hours, setHours] = useState(initial.hours ?? 2);
  const platform = findPlatform(track);
  const withDesign = platform !== undefined && designFor(platform) !== undefined;
  const ready = track !== undefined && days !== undefined;
  const legend = 'mb-2.5 text-base font-semibold text-slate-900 dark:text-slate-100';

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSubmit({ track, interview: today() + days, hours });
      }}
    >
      {!fixedTrack && (
        <fieldset>
          <legend className={legend}>What is the interview about?</legend>
          <div className="flex flex-wrap gap-2">
            {platformGroups
              .flatMap((group) => group.platforms)
              .filter((platform) => platformStats(platform).topics > 0)
              .map((platform) => (
                <Choice key={platform.id} active={track === platform.id} onClick={() => setTrack(platform.id)}>
                  {platform.name}
                </Choice>
              ))}
          </div>
        </fieldset>
      )}

      <fieldset>
        <legend className={legend}>When is it?</legend>
        <div className="flex flex-wrap gap-2">
          {DAY_CHOICES.map(([value, label]) => (
            <Choice
              key={value}
              active={!picking && days === value}
              onClick={() => {
                setPicking(false);
                setDays(value);
              }}
            >
              {label}
            </Choice>
          ))}
          <Choice
            active={picking}
            onClick={() => {
              setPicking(true);
              // An iPhone opens an empty calendar on today, which is too late to plan, so a first date is set.
              setDays((day) => day ?? 7);
            }}
          >
            Pick a date
          </Choice>
        </div>
        {picking && (
          <div className="mt-3">
            <label htmlFor={`${id}-date`} className="block text-sm font-semibold text-slate-600 dark:text-slate-300">
              Interview date
            </label>
            <input
              id={`${id}-date`}
              type="date"
              min={isoDay(today() + 1)}
              max={isoDay(today() + 180)}
              value={days !== undefined ? isoDay(today() + days) : ''}
              onChange={(event) => {
                const day = parseIsoDay(event.target.value);
                if (day !== null && day > today()) setDays(Math.min(180, day - today()));
              }}
              className="mt-1 h-11 rounded-xl border border-slate-300 bg-panel px-3 text-base text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        )}
      </fieldset>

      <fieldset>
        <legend className={legend}>How many hours can you give it each day?</legend>
        <div className="flex flex-wrap gap-2">
          {HOUR_CHOICES.map((value) => (
            <Choice key={value} active={hours === value} onClick={() => setHours(value)} aria-label={value === 1 ? '1 hour' : `${value} hours`}>
              {value} h
            </Choice>
          ))}
        </div>
      </fieldset>

      <div>
        <button type="submit" disabled={!ready} className={`${primaryButton} w-full sm:w-auto`}>
          {submitLabel} <ChevronRight width={18} height={18} />
        </button>
        <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-600 dark:text-slate-400" aria-live="polite">
          {days === undefined
            ? 'Pick your interview and the day it is on. You get a list for today straight away.'
            : `Interview on ${dayLabel(today() + days)}. ${SHAPE_TEXT[shapeOf(days)]}`}
          {days !== undefined && withDesign && ' System design, for the app and its server together, and what interviewers ask about AI are part of it as far as the hours allow.'}
        </p>
      </div>
    </form>
  );
}
