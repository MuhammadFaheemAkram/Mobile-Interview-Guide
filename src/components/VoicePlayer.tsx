import { useEffect, useRef, useState } from 'react';
import type { Voice } from '../lib/voice';
import { PauseIcon, PlayIcon } from './Icons';

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Two answers at once help nobody. */
let playing: HTMLAudioElement | null = null;

/** Plays one recorded answer. The browser's own player looks different everywhere and often shows no length for a fresh recording. */
export function VoicePlayer({ voice, label }: { voice: Voice; label: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [failed, setFailed] = useState(false);
  const length = voice.ms / 1000;

  useEffect(() => {
    const element = audio.current;
    return () => {
      if (playing === element) playing = null;
      element?.pause();
    };
  }, []);

  const toggle = () => {
    const element = audio.current;
    if (!element) return;
    if (on) return element.pause();
    if (playing && playing !== element) playing.pause();
    playing = element;
    element.play()?.catch((error: Error) => {
      // Pausing right after the start also ends here, and that is no failure.
      if (error?.name !== 'AbortError') setFailed(true);
    });
  };

  if (failed) return <p className="text-sm text-slate-600 dark:text-slate-400">This browser can't play the recording.</p>;
  return (
    <div className="flex min-h-14 items-center gap-3 rounded-xl border border-slate-200 bg-panel py-1.5 pl-1.5 pr-4 dark:border-slate-800 dark:bg-panel-dark" role="group" aria-label={label}>
      <audio
        ref={audio}
        src={voice.url}
        preload="metadata"
        onPlay={() => setOn(true)}
        onPause={() => setOn(false)}
        onEnded={() => {
          setOn(false);
          setAt(0);
        }}
        onLoadedMetadata={(event) => {
          // A fresh recording doesn't know its own length. A jump far past the end makes the browser look for it.
          const element = event.currentTarget;
          if (element.duration !== Infinity) return;
          const back = () => {
            element.removeEventListener('timeupdate', back);
            element.currentTime = 0;
            setAt(0);
          };
          element.addEventListener('timeupdate', back);
          element.currentTime = 1e101;
        }}
        onTimeUpdate={(event) => setAt(Math.min(length, event.currentTarget.currentTime))}
        onError={() => setFailed(true)}
      />
      <button type="button" onClick={toggle} aria-label={on ? 'Pause' : 'Play'} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-900 transition-colors hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700">
        {on ? <PauseIcon width={20} height={20} /> : <PlayIcon width={20} height={20} />}
      </button>
      <input
        type="range"
        className="voice-range"
        min={0}
        max={length}
        step={0.1}
        value={at}
        aria-label="Place in the recording"
        aria-valuetext={`${clock(at)} of ${clock(length)}`}
        onChange={(event) => {
          const next = Number(event.target.value);
          setAt(next);
          if (audio.current) audio.current.currentTime = next;
        }}
      />
      <span className="shrink-0 text-sm tabular-nums text-slate-600 dark:text-slate-400">
        {clock(at)} / {clock(length)}
      </span>
    </div>
  );
}
