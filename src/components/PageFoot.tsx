import { checkedText } from '../content/checked';
import { aboutPage, reportLink } from '../lib/page';
import { useRoute } from '../lib/router';

/** The last line of every page: when it was checked, and what to do about a mistake. */
export function PageFoot() {
  const { segments, path, hash } = useRoute();
  const about = aboutPage(segments);
  return (
    <p className="page-foot">
      {about.checked && (
        <span>
          {checkedText(about.checked, Boolean(about.single))} {about.single && 'Versions and prices may have changed since.'}
        </span>
      )}
      <a href={reportLink(about, path, hash)} target="_blank" rel="noopener noreferrer" title="Opens GitHub in a new tab. You need a free account there.">
        Report a mistake
        <span className="sr-only"> on GitHub, opens a new tab</span>
      </a>
    </p>
  );
}
