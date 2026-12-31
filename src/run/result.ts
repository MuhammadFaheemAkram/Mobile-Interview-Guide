/** What a run of the reader's code came to. */
import type { Rows } from '../content/exercises.ts';

export interface RunError {
  message: string;
  /** Line in the reader's code, from 1. */
  line?: number;
  hint?: string;
}

/** The same code on other rows, or one call of the reader's function. */
export interface CheckResult {
  name: string;
  ok: boolean;
  /** Python: the call. */
  call?: string;
  got?: string;
  want?: string;
  /** Python: what the code printed during this call. */
  printed?: string;
  gotRows?: Rows;
  wantRows?: Rows;
  error?: RunError;
}

export interface RunResult {
  /** Everything is right. */
  solved: boolean;
  error?: RunError;
  /** One plain sentence about what doesn't fit yet. */
  note?: string;
  /** SQL: what the reader's code returned for the rows on the page. */
  table?: Rows;
  /** Rows left out of `table`, because nobody reads a thousand. */
  more?: number;
  /** SQL: the code ran but returned nothing to look at. */
  changed?: number;
  /** Python: what the code printed. */
  printed?: string;
  checks: CheckResult[];
}
