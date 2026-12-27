import { MAX_STARS } from '../lib/score';

const PATH = 'M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z';

/** Earned stars out of three. The count is in the name, so it never depends on color. */
export function Stars({ count, fresh = 0, size = 18, className = '' }: { count: number; /** How many of them are new, so they pop in. */ fresh?: number; size?: number; className?: string }) {
  return (
    <span role="img" aria-label={`${count} of ${MAX_STARS} stars`} className={`stars ${className}`}>
      {Array.from({ length: MAX_STARS }, (_, index) => (
        <svg
          key={index}
          viewBox="0 0 24 24"
          width={size}
          height={size}
          aria-hidden="true"
          className={index < count ? `star star--on ${index >= count - fresh ? 'star--new' : ''}` : 'star'}
          style={index >= count - fresh ? { animationDelay: `${(index - (count - fresh)) * 160 + 150}ms` } : undefined}
        >
          <path d={PATH} />
        </svg>
      ))}
    </span>
  );
}
