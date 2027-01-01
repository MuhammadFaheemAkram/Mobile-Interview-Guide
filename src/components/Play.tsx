import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { plays } from 'virtual:plays';
import { CheckIcon, ChevronLeft, ChevronRight, CloseIcon } from './Icons';
import { CodeLines } from './CodeLines';
import { InlineCode, quietButton, secondaryButton } from './ui';
import { playText, sameThing, type Play as PlayData, type PlayOption, type PlayThing } from '../content/plays';

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A hard idea that the reader plays step by step: press Next, guess, and watch what moves. */
export function Play({ id }: { id: string }) {
  const [play, setPlay] = useState<PlayData | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    (plays[id]?.() ?? Promise.reject(new Error(`No play "${id}"`))).then((module) => setPlay(module.default as PlayData), () => setFailed(true));
  };
  useEffect(load, [id]);
  if (play) return <Player play={play} />;
  return (
    <figure className="play not-prose play--loading" aria-busy={!failed}>
      {failed ? (
        <>
          <p>This part didn't load.</p>
          <button type="button" className={`${secondaryButton} mt-3`} onClick={() => window.location.reload()}>
            Try again
          </button>
        </>
      ) : (
        'Loading…'
      )}
    </figure>
  );
}

const placeOf = (board: PlayThing[][], key: string) => board.findIndex((lane) => lane.some((thing) => thing.key === key));

function Player({ play }: { play: PlayData }) {
  const { steps, lanes, facts, code, language = 'text' } = play;
  const [at, setAt] = useState(0);
  const [asking, setAsking] = useState(false);
  /** What the reader said at each guess. Null: asked to be shown. */
  const [said, setSaid] = useState<Record<number, PlayOption | null>>({});
  const [moved, setMoved] = useState(false);
  const titleId = useId();
  const board = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const question = useRef<HTMLParagraphElement>(null);
  const forward = useRef<HTMLButtonElement>(null);
  const codeBox = useRef<HTMLDivElement>(null);
  const before = useRef<Map<string, DOMRect> | null>(null);

  const step = steps[at];
  const last = at === steps.length - 1;
  const guess = asking ? steps[at + 1].guess : undefined;
  const answer = step.guess ? said[at] : undefined;
  const things = () => [...(board.current?.querySelectorAll<HTMLElement>('[data-thing]') ?? [])];

  const go = (to: number) => {
    // Where everything lies now, so that it can be seen to move from there.
    before.current = new Map(things().map((element) => [element.dataset.thing!, element.getBoundingClientRect()]));
    setMoved(to > at);
    setAsking(false);
    setAt(to);
  };
  const next = () => {
    if (asking || last) return;
    if (steps[at + 1].guess && !(at + 1 in said)) setAsking(true);
    else go(at + 1);
  };
  const back = () => {
    if (asking) setAsking(false);
    else if (at > 0) go(at - 1);
  };
  const say = (option: PlayOption | null) => {
    setSaid((old) => ({ ...old, [at + 1]: option }));
    go(at + 1);
  };
  const restart = () => {
    setSaid({});
    go(0);
  };

  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    if (!from || calm()) return;
    for (const element of things()) {
      if (!element.animate) return;
      const key = element.dataset.thing!;
      const now = element.getBoundingClientRect();
      const start = from.get(key) ?? [...from].find(([other]) => sameThing(other) === sameThing(key))?.[1];
      const timing = { duration: 320, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
      if (!start) element.animate([{ opacity: 0 }, { opacity: 1 }], timing);
      else if (Math.abs(start.left - now.left) > 1 || Math.abs(start.top - now.top) > 1)
        element.animate([{ transform: `translate(${start.left - now.left}px, ${start.top - now.top}px)` }, { transform: 'none' }], timing);
    }
  }, [at]);

  // The line that runs now stays in sight when the code is longer than its box.
  useLayoutEffect(() => {
    const box = codeBox.current;
    const lines = box?.querySelectorAll<HTMLElement>('.is-now');
    if (!box || !lines?.length) return;
    const top = lines[0].offsetTop;
    const bottom = lines[lines.length - 1].offsetTop + lines[lines.length - 1].offsetHeight;
    if (top < box.scrollTop + 8 || bottom > box.scrollTop + box.clientHeight - 8) box.scrollTop = Math.max(0, top - Math.max(16, (box.clientHeight - (bottom - top)) / 2));
  }, [at]);

  // On a phone the question can start below the edge of the screen. Once it is gone, the keyboard stands on Next again.
  const asked = useRef(false);
  useEffect(() => {
    if (!asking) {
      if (asked.current) forward.current?.focus({ preventScroll: true });
      asked.current = false;
      return;
    }
    asked.current = true;
    question.current?.focus({ preventScroll: true });
    words.current?.scrollIntoView?.({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
  }, [asking]);
  // After the answer, the board shows what happened and the text says why, so both come back into view, and the code as well where it fits.
  // On a small screen the text comes first.
  useEffect(() => {
    const [all, part] = [codeBox.current, stage.current];
    if (answer === undefined || !part) return;
    const room = window.innerHeight - 64;
    const behavior = calm() ? 'auto' : 'smooth';
    if (all && all.offsetHeight + part.offsetHeight < room) all.scrollIntoView?.({ block: 'start', behavior });
    else part.scrollIntoView?.({ block: part.offsetHeight < room ? 'nearest' : 'end', behavior });
  }, [answer]);

  const onKey = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'ArrowRight') next();
    else back();
  };

  // Safari gives a button no focus when a mouse clicks it, and then the arrow keys would do nothing.
  const keep = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === 'mouse') (event.target as HTMLElement).closest('button')?.focus({ preventScroll: true });
  };

  const old = moved && at > 0 ? steps[at - 1].board : null;
  const changed = (thing: PlayThing, lane: number) => {
    if (!old) return false;
    if (placeOf(old, thing.key) !== lane) return true;
    return old[lane].find(({ key }) => key === thing.key)?.word !== thing.word;
  };
  const right = answer && step.guess?.options.find((option) => option.right);

  return (
    <figure className="play not-prose" aria-labelledby={titleId} onKeyDown={onKey}>
      <figcaption className="play__head">
        <span id={titleId} className="play__title">
          {play.title}
        </span>
        <span className="play__hint no-print">Press Next, guess what happens, and watch it.</span>
      </figcaption>

      {code && (
        <div ref={codeBox} className="play__code" tabIndex={0} role="region" aria-label="The code">
          <CodeLines code={code} language={language} now={step.lines} />
        </div>
      )}

      <div ref={stage} className="play__stage">
        <div ref={board} className="play__board">
          {lanes.map((lane, index) => (
            <div key={lane.name} className="play__lane">
              <p id={`${titleId}-${index}`} className="play__lane-name">
                {lane.name}
              </p>
              <div className="play__lane-body">
                {/* Every state of the lane lies here unseen, so the lane is as high as its fullest one and nothing jumps. */}
                {steps.map(({ board: other }, number) => (
                  <div key={number} className="play__things play__things--size" aria-hidden="true">
                    {other[index].map((thing) => (
                      <Thing key={thing.key} thing={thing} />
                    ))}
                  </div>
                ))}
                {step.board[index].length > 0 ? (
                  <ul className="play__things" aria-labelledby={`${titleId}-${index}`}>
                    {step.board[index].map((thing) => (
                      <li key={thing.key} data-thing={thing.key}>
                        <Thing thing={thing} changed={changed(thing, index)} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="play__empty">{lane.empty}</p>
                )}
              </div>
            </div>
          ))}
          {facts.length > 0 && (
            <dl className="play__facts">
              {facts.map((name, index) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{step.facts[index]}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        <div className="play__bar no-print" onPointerUp={keep}>
          <button type="button" className="play__button" onClick={back} disabled={at === 0 && !asking}>
            <ChevronLeft width={16} height={16} aria-hidden="true" /> Back
          </button>
          <span className="play__count">
            Step {at + 1} of {steps.length}
          </span>
          {last ? (
            <button ref={forward} type="button" className="play__button" onClick={restart}>
              Start again
            </button>
          ) : (
            <button ref={forward} type="button" className="play__button play__button--next" onClick={next} disabled={asking}>
              Next <ChevronRight width={16} height={16} aria-hidden="true" />
            </button>
          )}
        </div>

        <div ref={words} className="play__words" aria-live="polite">
          {guess ? (
            <div key="guess">
              <p className="play__label">Your guess</p>
              <p ref={question} tabIndex={-1} className="play__ask">
                <InlineCode text={guess.ask} />
              </p>
              <ul className="play__options">
                {guess.options.map((option) => (
                  <li key={option.text}>
                    <button type="button" className="quiz-option quiz-option--open" onClick={() => say(option)}>
                      <span className="min-w-0 flex-1 self-center">
                        <InlineCode text={option.text} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <button type="button" className={`${quietButton} -ml-3 mt-2`} onClick={() => say(null)}>
                Just show me
              </button>
            </div>
          ) : (
            <div key="step">
              {answer && right && (
                <p className={`play__verdict ${answer.right ? 'play__verdict--right' : 'play__verdict--wrong'}`}>
                  <span className="play__mark" aria-hidden="true">
                    {answer.right ? <CheckIcon width={13} height={13} strokeWidth={3.5} /> : <CloseIcon width={13} height={13} strokeWidth={3.5} />}
                  </span>
                  <span>
                    <strong>{answer.right ? 'Right.' : 'Not this time.'}</strong> <InlineCode text={answer.why} />
                    {!answer.right && (
                      <>
                        {' '}
                        The answer is: <InlineCode text={right.text} />.
                      </>
                    )}
                  </span>
                </p>
              )}
              <p className="play__say">
                <InlineCode text={step.say} />
              </p>
            </div>
          )}
        </div>
      </div>

      <details className="play__all">
        <summary>All steps in words</summary>
        <ol>
          {playText(play).map((text, index) => (
            <li key={index}>
              <InlineCode text={text} />
            </li>
          ))}
        </ol>
      </details>
    </figure>
  );
}

function Thing({ thing, changed }: { thing: PlayThing; changed?: boolean }) {
  return (
    <span className={`play-thing play-thing--${thing.tone} ${changed ? 'is-changed' : ''}`}>
      {thing.text}
      {thing.word && <span className="play-thing__word"> {thing.word}</span>}
    </span>
  );
}
