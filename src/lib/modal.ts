import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

// A ring shows where the focus is only to readers who use the keyboard.
let byKey = false;
window.addEventListener('keydown', () => (byKey = true), true);
window.addEventListener('pointerdown', () => (byKey = false), true);

// Without `preventScroll` the page behind would move. TypeScript doesn't know `focusVisible` yet.
const focus = (element: HTMLElement | null) => element?.focus({ preventScroll: true, focusVisible: byKey } as FocusOptions);

/**
 * A window over the page: the focus goes inside, Escape closes it, and then the focus is back where it was. App makes the page
 * behind it `inert`, so Tab and a screen reader stay inside.
 */
export function useModal(open: boolean, onClose: () => void, first: RefObject<HTMLElement | null>) {
  const close = useRef(onClose);
  const opener = useRef<Element | null>(null);

  // At once, still inside the tap that opened it: a moment later an iPhone shows no keyboard for the search.
  useLayoutEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    focus(first.current);
  }, [open, first]);

  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close.current();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener.current instanceof HTMLElement) focus(opener.current);
    };
  }, [open]);
}
