import { useMemo, useState } from 'react';
import { highlight, languageName, resolveLanguage } from './prism';

export function CodeBlock({ code, language }: { code: string; language: string }) {
  const lang = resolveLanguage(language || 'text');
  const html = useMemo(() => highlight(code, lang), [code, lang]);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: nothing to do */
    }
  };

  return (
    <div className="code-block not-prose group">
      <div className="code-block__bar">
        <span>{languageName(lang)}</span>
        <button type="button" onClick={copy} className="code-block__copy tap" aria-label={copied ? 'Copied' : 'Copy code'}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className={`language-${lang}`} tabIndex={0}>
        {html !== null ? (
          <code className={`language-${lang}`} dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <code>{code}</code>
        )}
      </pre>
    </div>
  );
}
