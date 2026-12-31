import type { ReactNode } from 'react';
import type { Exercise } from '../content/exercises';
import { plural } from '../lib/day';
import type { CheckResult, RunError, RunResult } from '../run/result';
import { CheckIcon, ChevronDown, CloseIcon } from './Icons';
import { RowsTable } from './RowsTable';

/** What the run came to: the verdict in words first, then the reader's own result, then each check. */
export function RunOutput({ exercise, result, children }: { exercise: Exercise; result: RunResult; children?: ReactNode }) {
  const { solved, error, note, table, more, changed, printed, checks } = result;
  const python = exercise.language === 'python';
  const failed = checks.find((check) => !check.ok);
  return (
    <div className="space-y-5">
      <div className={`verdict ${solved ? 'verdict--right' : error ? 'verdict--error' : ''}`}>
        {solved ? (
          <>
            <p className="verdict__title">
              <CheckIcon width={20} height={20} strokeWidth={3} aria-hidden="true" /> That's right
            </p>
            <p className="mt-1">{python ? `All ${checks.length} tests pass.` : `It fits these rows, and ${plural(checks.length, 'other set')} of rows too.`}</p>
          </>
        ) : error ? (
          <ErrorText title="It didn't run to the end" error={error} />
        ) : (
          <>
            <p className="verdict__title">Not there yet</p>
            <p className="mt-1">{note ?? 'It fits the rows on this page. It goes wrong when the rows are different, see below.'}</p>
          </>
        )}
        {children}
      </div>

      {table && (
        <section>
          <h3 className="label">{exercise.language === 'sql' && exercise.look ? 'The outcome' : 'Your result'}</h3>
          {changed !== undefined && changed > 0 && <p className="mt-1 text-[0.9375rem] text-slate-600 dark:text-slate-400">{plural(changed, 'row')} changed.</p>}
          <RowsTable rows={table} />
          {more && <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">and {plural(more, 'more row')}</p>}
        </section>
      )}

      {printed && (
        <section>
          <h3 className="label">Printed</h3>
          <pre className="printed">{printed}</pre>
        </section>
      )}

      {checks.length > 0 && (
        <section>
          <h3 className="label">{python ? 'Tests' : 'With other rows'}</h3>
          <ul className="mt-2 border-b border-slate-200 dark:border-slate-800">
            {checks.map((check) => (
              <CheckRow key={check.name} check={check} open={check === failed} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function ErrorText({ title, error }: { title: string; error: RunError }) {
  return (
    <>
      <p className="verdict__title">{title}</p>
      {error.message && <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[0.875rem]">{error.message}</p>}
      {(error.line || error.hint) && (
        <p className={error.message ? 'mt-2' : 'mt-1'}>
          {error.line && `Line ${error.line} of your code. `}
          {error.hint}
        </p>
      )}
    </>
  );
}

function CheckRow({ check, open }: { check: CheckResult; open: boolean }) {
  const name = (
    <>
      <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white ${check.ok ? 'bg-emerald-700' : 'bg-rose-700'}`}>
        {check.ok ? <CheckIcon width={12} height={12} strokeWidth={4} aria-hidden="true" /> : <CloseIcon width={12} height={12} strokeWidth={4} aria-hidden="true" />}
      </span>
      <span className="min-w-0 flex-1">
        {check.name}
        <span className="sr-only">{check.ok ? ' (passed)' : ' (failed)'}</span>
      </span>
    </>
  );
  if (check.ok) return <li className="flex gap-3 border-t border-slate-200 py-3 text-slate-700 dark:border-slate-800 dark:text-slate-300">{name}</li>;
  return (
    <li className="border-t border-slate-200 dark:border-slate-800">
      <details open={open} className="check">
        <summary className="flex min-h-11 cursor-pointer gap-3 py-3 font-semibold text-slate-900 dark:text-slate-100">
          {name}
          <ChevronDown width={18} height={18} className="check__arrow mt-1 shrink-0 text-slate-500 dark:text-slate-400" />
        </summary>
        <div className="space-y-4 pb-5 pl-8">
          {check.error && <ErrorText title={check.want ? 'It stopped with an error' : 'It didn\'t run with these rows'} error={check.error} />}
          {check.call && (
            <dl className="call">
              <dt>Call</dt>
              <dd>{check.call}</dd>
              {check.got !== undefined && (
                <>
                  <dt>Yours</dt>
                  <dd>{check.got}</dd>
                </>
              )}
              <dt>Right</dt>
              <dd>{check.want}</dd>
              {check.printed && (
                <>
                  <dt>Printed</dt>
                  <dd className="whitespace-pre-wrap">{check.printed.trimEnd()}</dd>
                </>
              )}
            </dl>
          )}
          {check.wantRows && (
            <>
              {check.got && <p>{check.got}</p>}
              {check.gotRows && (
                <div>
                  <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">Yours</p>
                  <RowsTable rows={check.gotRows} />
                </div>
              )}
              <div>
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">Right</p>
                <RowsTable rows={check.wantRows} />
              </div>
            </>
          )}
        </div>
      </details>
    </li>
  );
}
