import { useState } from 'react';
import { QuickRound } from '../components/QuickRound';
import { usePageMeta } from '../lib/meta';
import { useFollowedTracks } from '../lib/today';
import { pageText } from '../site';

/** Five minutes of quick questions from the tracks the reader follows. */
export function MixPage() {
  usePageMeta('/today', pageText.today.title, pageText.today.description);
  // Taken once: answering a question can change the order of the tracks, and must not start a new round.
  const [source] = useState({ mix: useFollowedTracks() });
  return <QuickRound source={source} />;
}
