/** Runs and checks a Python exercise. The browser and `npm run check:exercises` use the same code. */
import type { PyodideAPI } from 'pyodide';
import type { PythonExercise } from '../content/exercises.ts';
import type { CheckResult, RunResult } from './result.ts';

type RunExercise = (code: string, tests: string) => Promise<string>;

/** `harness` is the text of harness.py, which each side reads in its own way. */
export function preparePython(python: PyodideAPI, harness: string): RunExercise {
  const space = python.toPy({ __name__: 'harness' }) as { get: (name: string) => RunExercise };
  python.runPython(harness, { globals: space as never });
  return space.get('run_exercise');
}

export async function runPython(run: RunExercise, exercise: PythonExercise, code: string): Promise<RunResult> {
  const result = JSON.parse(await run(code, JSON.stringify(exercise.tests))) as RunResult;
  const wrong = result.checks.filter((check: CheckResult) => !check.ok).length;
  if (wrong) result.note = `${result.checks.length - wrong} of ${result.checks.length} tests pass.`;
  return result;
}
