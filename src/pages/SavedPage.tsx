import { useState } from 'react';
import { NoteEditor } from '../components/Save';
import { InlineCode } from '../components/ui';
import { findCase, findComparison, findTopic, platforms } from '../content';
import { usePageMeta } from '../lib/meta';
import { Link } from '../lib/router';
import { forgetPage, putBack, useSaved, type Saved } from '../lib/storage';
import { pageText } from '../site';

interface Entry extends Saved {
  address: string;
  /** Where it is, when its title doesn't say. */
  place?: string;
}

/** The entry with the name its page has today. */
function entryOf(address: string, item: Saved): { group: string; entry: Entry } {
  const [path, hash] = address.slice(1).split('#');
  const [first, second, third] = path.split('/');
  const topic = findTopic(path);
  if (topic) return { group: topic.platform.name, entry: { ...item, address, title: hash ? item.title : topic.topic.title, place: hash ? `Question on ${topic.topic.title}` : topic.section.title } };
  if (first === 'cases') return { group: 'Cases', entry: { ...item, address, title: findCase(second)?.title ?? item.title } };
  if (first === 'compare') return { group: 'Compare platforms', entry: { ...item, address, title: findComparison(second)?.question ?? item.title } };
  const platform = platforms.find(({ id }) => id === first);
  const exercise = second === 'exercises' ? platform?.exercises.find(({ id }) => id === third) : undefined;
  return { group: platform?.name ?? 'Other pages', entry: { ...item, address, title: exercise?.title ?? item.title, place: exercise ? 'Exercise' : undefined } };
}

const ORDER = [...platforms.map(({ name }) => name), 'Cases', 'Compare platforms', 'Other pages'];

/** Pages and questions that the reader keeps, by track, the newest first, each with its note. */
export function SavedPage() {
  usePageMeta('/saved', pageText.saved.title, pageText.saved.description);
  const saved = useSaved();
  // What was removed keeps its place until the reader leaves, so one tap brings it back.
  const [gone, setGone] = useState<Record<string, Saved>>({});
  const groups = new Map<string, Entry[]>();
  for (const [address, item] of Object.entries({ ...gone, ...saved })) {
    const { group, entry } = entryOf(address, item);
    groups.set(group, [...(groups.get(group) ?? []), entry]);
  }
  const shown = [...groups].sort(([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b));

  const remove = (address: string) => {
    setGone((previous) => ({ ...previous, [address]: saved[address] }));
    forgetPage(address);
  };
  const undo = (address: string) => {
    putBack(address, gone[address]);
    setGone(({ [address]: _back, ...rest }) => rest);
  };

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 pt-8 sm:px-8 sm:pt-12">
      <h1 className="text-[2rem] font-semibold leading-tight tracking-tight text-slate-900 dark:text-slate-100 sm:text-[2.625rem]">{pageText.saved.title}</h1>
      {shown.length === 0 ? (
        <>
          <p className="lede mt-3">Nothing here yet. Every topic, case and exercise has a “Save for later” near its title, and every interview question has one under its answer.</p>
          <p className="mt-4 leading-relaxed text-slate-600 dark:text-slate-300">You can add a short note to whatever you save.</p>
        </>
      ) : (
        <p className="lede mt-3">
          Kept on this device, with your notes. A new phone starts empty, so{' '}
          <Link to="/progress" className="text-link">
            save a copy
          </Link>{' '}
          now and then.
        </p>
      )}
      {shown.map(([group, entries]) => (
        <section key={group} className="mt-12" aria-label={group}>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">{group}</h2>
          <ul className="mt-3 border-b border-slate-200 dark:border-slate-800">
            {entries
              .sort((a, b) => b.at - a.at)
              .map((entry) => (
                <li key={entry.address} className="border-t border-slate-200 py-4 dark:border-slate-800">
                  {saved[entry.address] ? (
                    <Row entry={entry} onRemove={() => remove(entry.address)} />
                  ) : (
                    <p className="flex flex-wrap items-center gap-x-4 text-slate-600 dark:text-slate-400" role="status">
                      <span className="min-w-0">
                        Removed: <InlineCode text={entry.title} />
                      </span>
                      <button type="button" className="quiet-action" onClick={() => undo(entry.address)}>
                        Undo
                      </button>
                    </p>
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Row({ entry, onRemove }: { entry: Entry; onRemove: () => void }) {
  const [writing, setWriting] = useState(false);
  return (
    <>
      <Link to={entry.address} className="group -mb-1.5 -mt-4 block pb-1.5 pt-4">
        <span className="block text-[1.0625rem] font-semibold leading-snug text-slate-900 group-hover:text-brand-700 dark:text-slate-100 dark:group-hover:text-brand-300">
          <InlineCode text={entry.title} />
        </span>
        {entry.place && <span className="mt-1 block text-sm text-slate-500 dark:text-slate-400">{entry.place}</span>}
      </Link>
      {writing ? <NoteEditor address={entry.address} note={entry.note} onClose={() => setWriting(false)} /> : entry.note && <p className="note">{entry.note}</p>}
      {!writing && (
        <p className="save-bar">
          <button type="button" className="quiet-action" onClick={() => setWriting(true)}>
            {entry.note ? 'Edit your note' : 'Add a note'}
          </button>
          <button type="button" className="quiet-action" onClick={onRemove}>
            Remove<span className="sr-only">: {entry.title}</span>
          </button>
        </p>
      )}
    </>
  );
}
