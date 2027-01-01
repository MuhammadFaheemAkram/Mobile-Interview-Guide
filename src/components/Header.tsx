import { useCallback, useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { comparisons, findPath, findPlatform, paths } from '../content';
import { COMPARED } from '../content/compare';
import { allTracks, barName, hintOf, isMenu, navEntries, type NavEntry } from '../content/nav';
import type { Platform } from '../content/types';
import { Link, useRoute } from '../lib/router';
import { setFontSize, setTheme, useFontSize, useMyPath, usePlan, useTheme, type FontSize } from '../lib/storage';
import { SITE_NAME } from '../site';
import { ChecklistIcon, ChevronDown, ChevronRight, LogoMark, MenuIcon, MoonIcon, PathIcon, SearchIcon, SunIcon, TextSizeIcon } from './Icons';
import { TrackBadge } from './TrackBadge';

interface HeaderProps {
  platformId?: string;
  onMenu?: () => void;
  onSearch: () => void;
}

const SIZES: { id: FontSize; label: string; px: number }[] = [
  { id: 'sm', label: 'Small', px: 14 },
  { id: 'md', label: 'Medium', px: 17 },
  { id: 'lg', label: 'Large', px: 20 },
  { id: 'xl', label: 'Extra large', px: 23 },
];

/**
 * A button and the panel it opens. A click outside, Escape, opening a page or tabbing past the end
 * closes it. The arrow keys move through what is in the panel.
 */
function Dropdown({
  label,
  name,
  className,
  panelClass,
  wrapperClass = 'relative h-full',
  children,
}: {
  label: ReactNode;
  /** The button's name for screen readers, when its text isn't enough. */
  name?: string;
  className: string;
  panelClass: string;
  wrapperClass?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const { path } = useRoute();

  useEffect(() => setOpen(false), [path]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const items = useCallback(() => Array.from(panel.current?.querySelectorAll<HTMLElement>('a, button') ?? []), []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    if (!open) {
      setOpen(true);
      requestAnimationFrame(() => items()[0]?.focus());
      return;
    }
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    list[(at + step + list.length) % list.length]?.focus();
  };

  // Tabbing out of the panel closes it. A tap on empty space inside moves the focus nowhere, so it stays.
  const onBlur = (event: FocusEvent) => {
    if (event.relatedTarget && !wrapper.current?.contains(event.relatedTarget as Node)) setOpen(false);
  };

  return (
    <div className={wrapperClass} ref={wrapper} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={name}
        onPointerUp={(event) => {
          // Safari gives a button no focus when it is clicked, and then Escape and the arrow keys would do nothing.
          if (event.pointerType === 'mouse') button.current?.focus();
        }}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          className={`menu-panel menu-panel--drop absolute z-50 ${panelClass}`}
          onClick={(event) => {
            // The page a link points to may be the open one, which changes no address.
            if ((event.target as HTMLElement).closest('a')) setOpen(false);
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

const chevron = 'shrink-0 transition-transform [[aria-expanded=true]>&]:rotate-180';

function TrackItem({ platform, current }: { platform: Platform; current: boolean }) {
  return (
    <li>
      <Link to={`/${platform.id}`} aria-current={current ? 'page' : undefined} className="menu-item">
        <TrackBadge platform={platform} size="sm" />
        <span className="min-w-0">
          <span className="menu-item__name">{platform.name}</span>
          <span className="menu-item__hint">{hintOf(platform) ?? platform.tagline}</span>
        </span>
      </Link>
    </li>
  );
}

const comparesHere = (entry: NavEntry) => comparisons.length > 0 && entry.platforms.some((platform) => COMPARED.some(([id]) => id === platform.id));

function CompareLink() {
  return (
    <Link to="/compare" className="flex min-h-11 items-center justify-between gap-2 rounded-xl px-2.5 text-[0.9375rem] font-semibold text-brand-700 transition-colors hover:bg-slate-100 dark:text-brand-300 dark:hover:bg-slate-800">
      Compare all four platforms <ChevronRight width={16} height={16} />
    </Link>
  );
}

/** Laptop: every field in the bar. Mobile and Security open to their tracks. */
function TrackBar({ platformId }: { platformId?: string }) {
  return (
    <nav className="hidden h-full items-center xl:flex" aria-label="Tracks">
      {navEntries.map((entry) => {
        const active = entry.platforms.some((platform) => platform.id === platformId);
        if (!isMenu(entry)) {
          const [platform] = entry.platforms;
          return (
            <Link key={platform.id} to={`/${platform.id}`} className={`nav-link ${active ? 'is-active' : ''}`} aria-current={active ? 'true' : undefined}>
              {barName(platform)}
            </Link>
          );
        }
        return (
          <Dropdown
            key={entry.name}
            className={`nav-link ${active ? 'is-active' : ''}`}
            panelClass="left-0 top-[calc(100%-0.25rem)] w-[20rem] p-2"
            label={
              <>
                {entry.name} <ChevronDown width={16} height={16} className={chevron} />
              </>
            }
          >
            <ul>
              {entry.platforms.map((platform) => (
                <TrackItem key={platform.id} platform={platform} current={platform.id === platformId} />
              ))}
            </ul>
            {comparesHere(entry) && (
              <div className="mt-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                <CompareLink />
              </div>
            )}
          </Dropdown>
        );
      })}
    </nav>
  );
}

/**
 * Phone and tablet: one button with the open track's name, and every track under its group.
 * Below 1024 pixels the list stands at the edge of the page. Under its button it would run out of the window.
 */
function TrackPicker({ platformId }: { platformId?: string }) {
  const current = findPlatform(platformId);
  return (
    <Dropdown
      wrapperClass="flex h-full min-w-0 items-center lg:relative xl:hidden"
      className="nav-link min-w-0 !px-2"
      name={current ? `${current.name}, choose another track` : undefined}
      panelClass="inset-x-3 top-[calc(100%+0.25rem)] max-h-[calc(100dvh-var(--header-h)-1rem)] overflow-y-auto overscroll-contain p-2 sm:inset-x-6 sm:max-w-[37rem] sm:p-3 lg:inset-x-auto lg:left-0 lg:w-[37rem]"
      label={
        <>
          <span className="truncate">{current ? barName(current) : 'Tracks'}</span> <ChevronDown width={16} height={16} className={chevron} />
        </>
      }
    >
      <div className="gap-x-4 sm:columns-2">
        {allTracks.map((entry) => (
          <section key={entry.name} className="mb-3 break-inside-avoid" aria-label={entry.name}>
            <p className="label px-2.5 pb-1 pt-2">{entry.name}</p>
            <ul>
              {entry.platforms.map((platform) => (
                <TrackItem key={platform.id} platform={platform} current={platform.id === platformId} />
              ))}
            </ul>
            {comparesHere(entry) && <CompareLink />}
          </section>
        ))}
      </div>
      {paths.length > 0 && (
        <div className="border-t border-slate-200 pt-2 dark:border-slate-800">
          <Link to="/paths" className="flex min-h-11 items-center gap-2.5 rounded-xl px-2.5 text-[0.9375rem] font-semibold text-brand-700 transition-colors hover:bg-slate-100 dark:text-brand-300 dark:hover:bg-slate-800">
            <PathIcon width={18} height={18} /> Career paths
          </Link>
        </div>
      )}
    </Dropdown>
  );
}

/** Shows the page the reader would get: a moon on a light page, a sun on a dark one. */
function ThemeButton() {
  const dark = useTheme() === 'dark';
  const name = dark ? 'Switch to light' : 'Switch to dark';
  return (
    <button type="button" className="icon-button" aria-label={name} title={name} onClick={() => setTheme(dark ? 'light' : 'dark')}>
      {dark ? <SunIcon /> : <MoonIcon />}
    </button>
  );
}

function TextSizeMenu() {
  const size = useFontSize();
  return (
    <Dropdown wrapperClass="relative max-[300px]:hidden" className="icon-button" name="Text size" panelClass="right-0 top-[calc(100%+0.5rem)] w-[17rem] p-4" label={<TextSizeIcon />}>
      <p className="label" id="reading-size">
        Text size
      </p>
      <div className="mt-2 grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800" role="group" aria-labelledby="reading-size">
        {SIZES.map(({ id, label, px }) => (
          <button
            key={id}
            type="button"
            aria-pressed={size === id}
            aria-label={label}
            title={label}
            onClick={() => setFontSize(id)}
            className={`flex min-h-11 items-center justify-center rounded-lg font-serif font-semibold transition-colors ${
              size === id ? 'bg-panel text-slate-900 ring-1 ring-slate-300 dark:bg-slate-950 dark:text-slate-100 dark:ring-slate-600' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
            }`}
            style={{ fontSize: px }}
          >
            Aa
          </button>
        ))}
      </div>
    </Dropdown>
  );
}

export function Header({ platformId, onMenu, onSearch }: HeaderProps) {
  const plan = usePlan();
  const path = findPath(useMyPath()?.slug);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <header className="site-header">
      {/* At 200% zoom an iPhone has room for four buttons. The start and the plan are at the end of the page too. */}
      <div className="relative mx-auto flex h-full max-w-[90rem] items-center gap-1 px-2 sm:gap-2 sm:px-6">
        {onMenu && (
          <button type="button" className="icon-button lg:hidden" aria-label="Topics of this track" onClick={onMenu}>
            <MenuIcon />
          </button>
        )}
        <Link to="/" aria-label={`${SITE_NAME}, home`} className="flex h-11 shrink-0 items-center gap-2.5 rounded-xl px-1.5 max-[300px]:hidden text-[1.0625rem] font-semibold tracking-tight text-slate-900 dark:text-slate-100 xl:mr-3">
          <LogoMark />
          <span className={`whitespace-nowrap ${onMenu ? 'hidden md:inline' : 'hidden min-[416px]:inline'}`}>{SITE_NAME}</span>
        </Link>

        <TrackBar platformId={platformId} />
        <TrackPicker platformId={platformId} />

        <div className="ml-auto flex shrink-0 items-center sm:gap-1">
          {paths.length > 0 && (
            <Link to={path ? `/paths/${path.slug}` : '/paths'} className="header-link hidden sm:inline-flex">
              <PathIcon width={18} height={18} className="xl:max-2xl:hidden" />
              {path ? 'My Path' : 'Paths'}
            </Link>
          )}
          <Link to="/plan" aria-label={plan ? 'My Plan' : 'Plan'} className="header-link max-sm:w-11 max-sm:justify-center max-[415px]:w-10 max-sm:px-0 max-[300px]:hidden">
            <ChecklistIcon width={20} height={20} className="sm:h-[18px] sm:w-[18px] xl:max-2xl:hidden" />
            <span className="hidden sm:inline">{plan ? 'My Plan' : 'Plan'}</span>
          </Link>
          <button type="button" onClick={onSearch} aria-label="Search" className="icon-button 2xl:hidden">
            <SearchIcon />
          </button>
          <button
            type="button"
            onClick={onSearch}
            aria-label="Search"
            className="mx-2 hidden h-10 w-52 items-center gap-2 rounded-xl border border-slate-300 bg-panel px-3 text-[0.9375rem] text-slate-500 transition-colors hover:border-slate-400 dark:border-slate-700 dark:bg-panel-dark dark:text-slate-400 dark:hover:border-slate-600 2xl:flex"
          >
            <SearchIcon width={18} height={18} />
            Search
            <kbd className="ml-auto font-sans text-[0.8125rem]">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
          </button>
          <TextSizeMenu />
          <ThemeButton />
        </div>
      </div>
    </header>
  );
}
