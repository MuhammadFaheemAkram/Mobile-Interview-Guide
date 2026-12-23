import { lazy, useState, type ComponentType } from 'react';

/**
 * A page, or a heavy part of one, in a file of its own that loads when first shown. `preload` fetches it ahead of time, and one
 * that is already here renders at once, with no empty moment in between.
 */
export function splitPage<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | null = null;
  const fetchPage = () => load().then((component) => (loaded = component));
  const Lazy = lazy(() => fetchPage().then((component) => ({ default: component }))) as unknown as ComponentType<Props>;

  function SplitPage(props: Props) {
    // Decided once: changing it later would throw away what the reader did on the page.
    const [Page] = useState<ComponentType<Props>>(() => loaded ?? Lazy);
    return <Page {...props} />;
  }
  return Object.assign(SplitPage, { preload: fetchPage });
}
