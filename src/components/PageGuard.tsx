import { Component, type ReactNode } from 'react';
import { primaryButton } from './ui';

/** Catches a page that can't load, mostly because the reader is offline, so the header and the way back stay. */
export class PageGuard extends Component<{ path: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(before: { path: string }) {
    if (this.state.failed && before.path !== this.props.path) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mx-auto max-w-xl px-6 py-24 text-center" role="alert">
        <h1 className="text-3xl font-semibold text-slate-900 dark:text-slate-100">This page could not load.</h1>
        <p className="mt-3 text-slate-600 dark:text-slate-400">If you are offline, open it again once you are connected. Pages you have opened before still work.</p>
        <button type="button" className={`${primaryButton} mt-8`} onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }
}
