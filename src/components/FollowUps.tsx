import { createContext, Suspense, useContext, useState } from 'react';
import { findTopic } from '../content';
import { loadAnswer, type FollowUp } from '../lib/drill';
import { Link } from '../lib/router';
import { Markdown } from '../markdown/lazy';
import { ChevronRight } from './Icons';
import { InlineCode } from './ui';

/** The follow-ups of a topic page, by the number of the critical question they belong to. */
export const FollowUpContext = createContext<ReadonlyMap<number, FollowUp[]>>(new Map());

export function QuestionFollowUps({ number }: { number: number }) {
  const items = useContext(FollowUpContext).get(number);
  return items ? <FollowUps items={items} /> : null;
}

interface FollowUpsProps {
  items: FollowUp[];
  /** Show the next question only after the one before it was opened, as in an interview. */
  inTurn?: boolean;
}

/** What an interviewer asks next. Each question opens to its answer without leaving the page. */
export function FollowUps({ items, inTurn = false }: FollowUpsProps) {
  const [reached, setReached] = useState(inTurn ? 1 : items.length);
  return (
    <div className="follow-ups">
      <p className="follow-ups__label">{inTurn ? 'The interviewer goes on' : 'Follow-up questions'}</p>
      {items.slice(0, reached).map((item, index) => (
        <FollowUpCard
          key={item.id}
          item={item}
          place={inTurn ? `${index + 1} of ${items.length}` : undefined}
          onOpen={() => setReached((value) => Math.max(value, Math.min(items.length, index + 2)))}
        />
      ))}
    </div>
  );
}

function FollowUpCard({ item, place, onOpen }: { item: FollowUp; place?: string; onOpen: () => void }) {
  const [answer, setAnswer] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const ref = findTopic(item.topic);

  const open = () => {
    onOpen();
    if (answer !== null) return;
    setFailed(false);
    Promise.all([loadAnswer(item), Markdown.preload()]).then(
      ([text]) => setAnswer(text),
      () => setFailed(true),
    );
  };

  return (
    <details className="follow-up" onToggle={(event) => event.currentTarget.open && open()}>
      <summary>
        <span className="min-w-0 flex-1">
          {place && <span className="follow-up__place">{place}</span>}
          <InlineCode text={item.text} />
        </span>
        <span className="follow-up__toggle" aria-hidden="true" />
      </summary>
      <div className="follow-up__body">
        {failed && <p>This answer could not load. Close it and open it again when you are connected.</p>}
        {!failed && answer === null && <p role="status">Loading the answer…</p>}
        {answer !== null && (
          <Suspense fallback={null}>
            <Markdown source={answer} />
          </Suspense>
        )}
        {ref && (
          <p>
            <Link to={`/${item.topic}#q${item.number}`} className="inline-flex min-h-11 items-center gap-1">
              Read it in {ref.topic.title} <ChevronRight width={16} height={16} className="shrink-0" />
            </Link>
          </p>
        )}
      </div>
    </details>
  );
}
