import { useMemo, useRef, type KeyboardEvent } from 'react';
import { highlight, languageName, resolveLanguage } from '../markdown/prism';
import { CheckIcon, CloseIcon } from './Icons';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Highlighted code, one piece of HTML per line. A token that runs over a line end is closed and opened again. */
export function useLines(code: string, language: string): string[] {
  return useMemo(() => {
    const html = highlight(code, resolveLanguage(language)) ?? escapeHtml(code);
    const open: string[] = [];
    return html.split('\n').map((line) => {
      const start = open.join('');
      for (const [tag] of line.matchAll(/<span[^>]*>|<\/span>/g)) {
        if (tag === '</span>') open.pop();
        else open.push(tag);
      }
      return start + line + '</span>'.repeat(open.length);
    });
  }, [code, language]);
}

/** Long lines wrap on a phone, two characters further in than they start, so nobody scrolls sideways. */
function hang(line: string) {
  const indent = line.length - line.trimStart().length + 2;
  return { paddingLeft: `${indent}ch`, textIndent: `-${indent}ch` };
}

interface Picker {
  selected: number | null;
  onSelect: (line: number) => void;
  /** After the check: the lines that were wrong in the code. Null until then. */
  bug: number[] | null;
}

/** Code with numbered lines. With a picker, each line that holds code can be chosen. `now` marks the lines that run at this moment. */
export function CodeLines({ code, language, picker, now }: { code: string; language: string; picker?: Picker; now?: number[] }) {
  const source = code.split('\n');
  const lines = useLines(code, language);
  const list = useRef<HTMLDivElement>(null);
  const usable = source.flatMap((line, index) => (/\w/.test(line) ? [index + 1] : []));
  const open = picker && !picker.bug;

  const onKey = (event: KeyboardEvent) => {
    if (!open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const at = usable.indexOf(Number((event.target as HTMLElement).dataset.line));
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? usable.length - 1 : Math.min(usable.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)));
    list.current?.querySelector<HTMLElement>(`[data-line="${usable[next]}"]`)?.focus();
    picker.onSelect(usable[next]);
  };

  return (
    <div className="code-block code-lines not-prose">
      <div className="code-block__bar">
        <span className="py-1">{languageName(resolveLanguage(language))}</span>
        {open && <span className="normal-case tracking-normal">{picker.selected ? `Line ${picker.selected}` : 'Tap a line'}</span>}
      </div>
      <div ref={list} className="code-lines__list" role={open ? 'radiogroup' : undefined} aria-label={open ? 'Lines of code' : undefined} onKeyDown={onKey}>
        {source.map((text, index) => {
          const number = index + 1;
          const body = (
            <>
              <span className="code-lines__number" aria-hidden="true">
                {number}
              </span>
              <code className="code-lines__text" style={hang(text)} dangerouslySetInnerHTML={{ __html: lines[index] || ' ' }} />
            </>
          );
          if (open && usable.includes(number)) {
            const selected = picker.selected === number;
            return (
              <div
                key={number}
                role="radio"
                aria-checked={selected}
                aria-label={`Line ${number}: ${text.trim()}`}
                tabIndex={selected || (picker.selected === null && number === usable[0]) ? 0 : -1}
                data-line={number}
                className={`code-line code-line--pick ${selected ? 'is-selected' : ''}`}
                onClick={() => picker.onSelect(number)}
                onKeyDown={(event) => {
                  if (event.key !== ' ') return;
                  event.preventDefault();
                  picker.onSelect(number);
                }}
              >
                {body}
              </div>
            );
          }
          const isBug = picker?.bug?.includes(number);
          const isMiss = picker?.bug && picker.selected === number && !isBug;
          return (
            <div key={number} className={`code-line ${isBug ? 'is-bug' : ''} ${isMiss ? 'is-miss' : ''} ${now?.includes(number) ? 'is-now' : ''}`}>
              {body}
              {isBug && (
                <span className="code-line__tag">
                  <CheckIcon width={13} height={13} strokeWidth={3.5} aria-hidden="true" /> the bug
                </span>
              )}
              {isMiss && (
                <span className="code-line__tag">
                  <CloseIcon width={13} height={13} strokeWidth={3.5} aria-hidden="true" /> your pick
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
