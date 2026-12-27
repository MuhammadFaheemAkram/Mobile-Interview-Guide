import type { ReactNode } from 'react';

/** The phone on the home page. What it shows is the child, so another screen can take the place of the drill. */
export function PhoneShowcase({ label, notes, children }: { label: string; notes: [first: ReactNode, second: ReactNode]; children: ReactNode }) {
  return (
    <div className="practice-showcase" role="img" aria-label={label}>
      <div className="preview-halo" />
      <div className="phone-shell">
        <div className="phone-screen">
          <div className="phone-status">
            <span>9:41</span>
            <span className="phone-island"><span className="phone-timer-mark" /> Quick drill</span>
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

/** A drill question right after "Show the answer". The words are from content/system-design, Safe Retries, question 1. */
export function DrillPreview() {
  return (
    <PhoneShowcase
      label="The quick drill on a phone: a system design question about a payment request that timed out, the answer, and the buttons Missed, Almost and Got it."
      notes={[
        <>
          <span className="preview-float-icon">✦</span>
          <span><strong>Say it out loud</strong><small>90 seconds a question</small></span>
        </>,
        <>
          <span className="preview-float-icon preview-float-icon--green">✓</span>
          <span><strong>Misses come back</strong><small>Tomorrow, until you have it</small></span>
        </>,
      ]}
    >
      <div className="phone-progress">
        {Array.from({ length: 10 }, (_, index) => <span key={index} className={index < 4 ? 'is-filled' : ''} />)}
      </div>
      <div className="phone-question-meta"><span>System Design</span><span>Question 4 of 10</span></div>
      <p className="phone-question">A payment request timed out. What do you know, and what do you do?</p>
      <div className="phone-answer">
        <p>I know nothing about the payment. It may have never arrived, or it's done and the answer was lost.</p>
        <p>Then the app sends the same request again, with the same key and the same body.</p>
        <p>Either way there is one payment.</p>
      </div>
      <div className="phone-rate">
        <p>How close was your answer?</p>
        <div>
          <span className="phone-rate-missed">Missed</span>
          <span className="phone-rate-almost">Almost</span>
          <span className="phone-rate-got">Got it</span>
        </div>
      </div>
    </PhoneShowcase>
  );
}
