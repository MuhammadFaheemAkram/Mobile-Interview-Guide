import type { ReactNode } from 'react';

/** The phone on the home page. What it shows is the child, so another screen can take its place. */
export function PhoneShowcase({ label, island, notes, children }: { label: string; island: ReactNode; notes: [first: ReactNode, second: ReactNode]; children: ReactNode }) {
  return (
    <div className="practice-showcase" role="img" aria-label={label}>
      <div className="preview-halo" />
      <div className="phone-shell">
        <div className="phone-screen">
          <div className="phone-status">
            <span>9:41</span>
            <span className="phone-island">{island}</span>
            <span className="phone-signal"><i /><i /><i /><i /></span>
          </div>
          {children}
          <div className="phone-bottom-line" />
        </div>
        <div className="preview-float preview-float--first">{notes[0]}</div>
        <div className="preview-float preview-float--second">{notes[1]}</div>
      </div>
    </div>
  );
}

/** The main career path with its first two stages finished. Titles and counts are the ones on the path's page. */
const STAGES: [title: string, state: string, status: 'done' | 'current' | 'open'][] = [
  ['See what you already have', 'Finished', 'done'],
  ['The Python you need', 'Finished', 'done'],
  ['A small service of your own', '3 of 9 done', 'current'],
  ['Call a model and write a good prompt', '10 topics', 'open'],
  ['Typed output, tools and MCP', '6 topics', 'open'],
];

export function PathPreview() {
  return (
    <PhoneShowcase
      label="A career path on a phone: from mobile to AI engineer, with two of eleven stages finished and the third one started."
      island="Career path"
      notes={[
        <>
          <span className="preview-float-icon">✦</span>
          <span><strong>Skip what you know</strong><small>Your mobile years count</small></span>
        </>,
        <>
          <span className="preview-float-icon preview-float-icon--green">✓</span>
          <span><strong>Build as you go</strong><small>One project, stage by stage</small></span>
        </>,
      ]}
    >
      <div className="phone-progress">
        {Array.from({ length: 11 }, (_, index) => <span key={index} className={index < 2 ? 'is-filled' : ''} />)}
      </div>
      <div className="phone-question-meta"><span>Your career path</span><span>Stage 3 of 11</span></div>
      <p className="phone-question">From mobile to AI engineer</p>
      <ol className="phone-stages">
        {STAGES.map(([title, state, status], index) => (
          <li key={title} className={`phone-stage phone-stage--${status}`}>
            <span className="phone-stage-mark">{status === 'done' ? '✓' : index + 1}</span>
            <span><strong>{title}</strong><small>{state}</small></span>
          </li>
        ))}
      </ol>
    </PhoneShowcase>
  );
}
