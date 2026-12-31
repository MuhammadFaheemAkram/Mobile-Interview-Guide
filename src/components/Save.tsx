import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { plural } from '../lib/day';
import { Link } from '../lib/router';
import { forgetPage, LONGEST_NOTE, savePage, setNote, useSaved } from '../lib/storage';
import { BookmarkIcon, ChevronRight } from './Icons';

/** The address of the topic whose questions can be saved one by one. Empty where they can't, as in the drill. */
export const SaveContext = createContext('');

/** The note of something saved, in a box of its own while it is written. */
export function NoteEditor({ address, note, onClose }: { address: string; note?: string; onClose: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => {
    const box = field.current;
    box?.focus({ preventScroll: true });
    box?.setSelectionRange(box.value.length, box.value.length);
  }, []);
  return (
    <div className="note-editor">
      <label htmlFor={id}>Your note</label>
      <textarea
        ref={field}
        id={id}
        className="writing-field min-h-28"
        defaultValue={note}
        maxLength={LONGEST_NOTE}
        placeholder="What do you want to remember about it?"
        onChange={(event) => setNote(address, event.target.value)}
        onKeyDown={(event) => event.key === 'Escape' && onClose()}
      />
      <p>
        <button type="button" className="quiet-action" onClick={onClose}>
          Done
        </button>
        <span>Kept on this device as you type.</span>
      </p>
    </div>
  );
}

/** Save a page for later, and add a note. The note stands under the button when the reader comes back. */
export function SaveBar({ address, title, question, className = '' }: { address: string; title: string; question?: boolean; className?: string }) {
  const saved = useSaved()[address];
  const [writing, setWriting] = useState(false);
  return (
    <div className={`no-print ${className}`}>
      <p className="save-bar">
        <SaveToggle address={address} title={title} question={question} onChange={() => setWriting(false)} />
        {saved && !writing && (
          <button type="button" className="quiet-action" onClick={() => setWriting(true)}>
            {saved.note ? 'Edit your note' : 'Add a note'}
          </button>
        )}
      </p>
      {saved && writing && <NoteEditor address={address} note={saved.note} onClose={() => setWriting(false)} />}
      {saved?.note && !writing && <p className="note">{saved.note}</p>}
    </div>
  );
}

function SaveToggle({ address, title, onChange, question }: { address: string; title: string; onChange: () => void; question?: boolean }) {
  const saved = useSaved()[address];
  const toggle = () => {
    onChange();
    if (!saved) savePage(address, title);
    else if (!saved.note || window.confirm('Remove it from your saved list? Your note goes too.')) forgetPage(address);
  };
  return (
    <button type="button" className="quiet-action" aria-pressed={Boolean(saved)} onClick={toggle}>
      <BookmarkIcon width={18} height={18} filled={Boolean(saved)} />
      {saved ? 'Saved' : question ? 'Save this question' : 'Save for later'}
    </button>
  );
}

/** Under the answer of a question card. */
export function SaveQuestion({ anchor, text }: { anchor?: string; text: string }) {
  const topic = useContext(SaveContext);
  return topic && anchor ? <SaveBar address={`${topic}#${anchor}`} title={text} question className="save-question" /> : null;
}

/** One line for the home page, once there is something to go back to. */
export function SavedLine() {
  const count = Object.keys(useSaved()).length;
  if (!count) return null;
  return (
    <Link to="/saved" className="mt-4 inline-flex min-h-11 items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
      {plural(count, 'thing')} saved for later <ChevronRight width={18} height={18} className="shrink-0" />
    </Link>
  );
}
