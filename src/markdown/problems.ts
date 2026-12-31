import { createContext } from 'react';

/** Addresses of the exercises that a page's own problems have, by their heading. Apart from the renderer, which loads later. */
export const ProblemLinks = createContext<ReadonlyMap<string, string>>(new Map());
