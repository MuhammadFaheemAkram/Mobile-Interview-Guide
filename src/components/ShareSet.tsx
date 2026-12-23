import { useRef, useState } from 'react';
import type { Platform } from '../content/types';
import { sharedSetUrl } from '../lib/share';
import { quietButton, secondaryButton } from './ui';

const canShare = () => typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches;

/** Sends the same questions to someone else: the phone's share sheet where there is one, otherwise a link to copy. */
export function ShareSet({ platform, ids }: { platform: Platform; ids: string[] }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'by-hand'>('no');
  const field = useRef<HTMLInputElement>(null);
  const url = sharedSetUrl(platform.id, ids);
  const text = `${ids.length} ${platform.name} interview questions. How many can you answer out loud?`;

  const copy = () => {
    const byHand = () => {
      setCopied('by-hand');
      requestAnimationFrame(() => field.current?.select());
    };
    if (!navigator.clipboard) return byHand();
    navigator.clipboard.writeText(url).then(() => setCopied('yes'), byHand);
  };
  // Closing the share sheet without choosing is not an error.
  const share = () => void navigator.share({ title: text, text, url }).catch((error: Error) => error.name !== 'AbortError' && copy());

  return (
    <div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        {canShare() && (
          <button type="button" className={secondaryButton} onClick={share}>
            Send the link
          </button>
        )}
        <button type="button" className={canShare() ? quietButton : secondaryButton} onClick={copy}>
          Copy the link
        </button>
        <span role="status" className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">
          {copied === 'yes' && 'Copied. Paste it in a message.'}
        </span>
      </div>
      {copied === 'by-hand' && (
        <label className="mt-3 block text-sm font-semibold text-slate-600 dark:text-slate-400">
          Copy this link:
          <input
            ref={field}
            readOnly
            value={url}
            onFocus={(event) => event.currentTarget.select()}
            className="mt-1 block min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
        </label>
      )}
    </div>
  );
}
