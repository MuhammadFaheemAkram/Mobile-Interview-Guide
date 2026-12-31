import { useEffect, useRef, type KeyboardEvent } from 'react';
import type { Language } from '../content/exercises';
import { useLines } from './CodeLines';

const INDENT: Record<Language, string> = { sql: '  ', python: '    ' };
/** Signs that a phone keyboard hides on its second or third page. */
const KEYS: Record<Language, string[]> = {
  sql: ['(', ')', ',', "'", '=', '<', '>', '*', '_', '.', ';'],
  python: ['(', ')', '[', ']', ':', '=', '_', "'", '{', '}', '.', ',', '+', '-', '*', '<', '>'],
};

/** Types into the field like a key press, so the browser's own undo keeps working. */
function type(field: HTMLTextAreaElement, text: string) {
  field.focus();
  if (text === '' ? document.execCommand?.('delete') : document.execCommand?.('insertText', false, text)) return;
  field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

interface CodeEditorProps {
  language: Language;
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  /** Line that an error message points to, from 1. */
  errorLine?: number;
  label: string;
}

/**
 * A plain text field with coloured code behind it. The field does the typing, so the phone's keyboard, undo,
 * selection and screen readers work as everywhere. Both layers wrap alike, so no line runs out of a phone.
 */
export function CodeEditor({ language, value, onChange, onRun, errorLine, label }: CodeEditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const lines = useLines(value, language);
  /** After Escape, Tab moves on to the next button, so nobody is caught in the field. */
  const leaving = useRef(false);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const input = event.currentTarget;
    const { selectionStart: start, selectionEnd: end, value: text } = input;
    const indent = INDENT[language];
    if (event.key === 'Escape') {
      leaving.current = true;
      return;
    }
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onRun();
    } else if (event.key === 'Tab' && !leaving.current) {
      event.preventDefault();
      const from = text.lastIndexOf('\n', start - 1) + 1;
      if (!event.shiftKey && start === end) type(input, indent.slice((start - from) % indent.length));
      else {
        const block = text.slice(from, end);
        const next = event.shiftKey ? block.replace(new RegExp(`^ {1,${indent.length}}`, 'gm'), '') : block.replace(/^(?=.)/gm, indent);
        if (next === block) return;
        input.setSelectionRange(from, end);
        type(input, next);
        if (start !== end) input.setSelectionRange(from, from + next.length);
      }
    } else if (event.key === 'Enter' && !event.shiftKey) {
      const line = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
      const deeper = language === 'python' && /:\s*(#.*)?$/.test(line) ? indent : '';
      const more = (line.match(/^ */)?.[0] ?? '') + deeper;
      if (more) {
        event.preventDefault();
        type(input, `\n${more}`);
      }
    } else if (event.key === 'Backspace' && start === end) {
      // In front of the first letter of a line, one press takes back one step.
      const before = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
      if (before.length > 1 && !before.trim()) {
        event.preventDefault();
        input.setSelectionRange(start - (((before.length - 1) % indent.length) + 1), start);
        type(input, '');
      }
    }
    leaving.current = false;
  };

  useEffect(() => {
    const input = field.current;
    if (input && input.value !== value) input.value = value;
  }, [value]);

  return (
    <div className="editor">
      <div className="editor__code">
        <div className="editor__lines" aria-hidden="true">
          {lines.map((html, index) => (
            <div key={index} className={`editor__line ${errorLine === index + 1 ? 'is-error' : ''}`} dangerouslySetInnerHTML={{ __html: html || ' ' }} />
          ))}
        </div>
        <textarea
          ref={field}
          className="editor__field"
          defaultValue={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          aria-label={`${label}. Tab indents. Press Escape, then Tab, to leave the editor.`}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
        />
      </div>
      <div className="editor__keys" role="group" aria-label="Signs">
        <button type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => field.current && type(field.current, INDENT[language])}>
          Tab
        </button>
        {KEYS[language].map((sign) => (
          // Keeps the focus in the field, so the phone's keyboard stays open.
          <button key={sign} type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => field.current && type(field.current, sign)}>
            {sign}
          </button>
        ))}
      </div>
    </div>
  );
}
