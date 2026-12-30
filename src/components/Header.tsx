import { useEffect, useRef, useState } from 'react';
import { findPath, paths, platformGroups, platforms } from '../content';
import { Link } from '../lib/router';
import { setFontSize, setTheme, useFontSize, useMyPath, usePlan, useTheme, type FontSize } from '../lib/storage';
import { SITE_NAME } from '../site';
import { ChecklistIcon, ChevronDown, LogoMark, MenuIcon, MoonIcon, PathIcon, SearchIcon, SunIcon, TextSizeIcon } from './Icons';

interface HeaderProps {
  platformId?: string;
  onMenu?: () => void;
  onSearch: () => void;
}

const SIZES: { id: FontSize; label: string }[] = [
  { id: 'sm', label: 'Small' },
  { id: 'md', label: 'Medium' },
  { id: 'lg', label: 'Large' },
  { id: 'xl', label: 'Extra large' },
];

/** A menu that a click outside or Escape closes. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return { open, setOpen, ref };
}

/** How many tracks fit in the bar on every screen from tablets up. */
const ALWAYS_IN_BAR = 5;
/** The next ones move from the menu to the bar when there is room. Tailwind needs whole class names. */
const WITH_ROOM = [
  { bar: 'hidden lg:block', menu: 'lg:hidden', more: 'hidden lg:inline' },
  { bar: 'hidden xl:block', menu: 'xl:hidden', more: 'hidden xl:inline' },
];
const IN_BAR = ALWAYS_IN_BAR + WITH_ROOM.length;
/** While the open track is one from the menu, its name needs the room of the last ones in the bar. */
const TIGHT = [WITH_ROOM[1], { bar: 'hidden', menu: '', more: 'hidden' }];

const placeOf = (id?: string) => platforms.findIndex((platform) => platform.id === id);
const roomRules = (platformId?: string) => (placeOf(platformId) >= IN_BAR ? TIGHT : WITH_ROOM);

/** The tracks that don't fit in the bar. Shows the name of the open one. */
function MoreTracks({ platformId }: { platformId?: string }) {
  const { open, setOpen, ref } = useMenu();
  if (platforms.length <= ALWAYS_IN_BAR) return null;
  const roomFor = (id: string) => roomRules(platformId)[placeOf(id) - ALWAYS_IN_BAR];
  const current = platforms.slice(ALWAYS_IN_BAR).find((platform) => platform.id === platformId);
  const room = current && roomFor(current.id);

  return (
    <div className="relative hidden shrink-0 md:block" ref={ref}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={current ? `${current.name}, more tracks` : 'More tracks'}
        onClick={() => setOpen((value) => !value)}
        className="guide-track-nav-link flex items-center gap-0.5 whitespace-nowrap rounded-lg px-1 text-[13px] font-semibold tracking-tight transition-colors lg:text-sm lg:tracking-normal xl:px-2"
      >
        {current && <span className={`guide-track-nav-link is-active max-w-[10.75rem] truncate rounded-lg px-1.5 py-1.5 xl:max-w-none xl:px-2 ${room?.menu ?? ''}`}>{current.name}</span>}
        <span className={`py-1.5 ${current ? (room?.more ?? 'hidden') : ''}`}>More</span>
        <ChevronDown width={16} height={16} className={`shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-50 max-h-[calc(100vh-5rem)] w-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
          {platformGroups.map((group) => {
            const items = group.platforms.filter((platform) => platforms.indexOf(platform) >= ALWAYS_IN_BAR);
            if (!items.length) return null;
            return (
              <div key={group.name} className={items.length === 1 ? (roomFor(items[0].id)?.menu ?? '') : ''}>
                <p className="px-2.5 pb-1 pt-2 text-xs font-bold text-slate-500 dark:text-slate-400">{group.name}</p>
                {items.map((platform) => (
                  <Link
                    key={platform.id}
                    to={`/${platform.id}`}
                    onClick={() => setOpen(false)}
                    aria-current={platform.id === platformId ? 'page' : undefined}
                    className={`flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 text-sm font-semibold ${
                      platform.id === platformId
                        ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: platform.accent }} aria-hidden="true" />
                    {platform.name}
                  </Link>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TextSizeMenu() {
  const size = useFontSize();
  const { open, setOpen, ref } = useMenu();

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        className="icon-button"
        aria-label="Text size"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <TextSizeIcon />
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-50 w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
          <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Text size</p>
          {SIZES.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                setFontSize(option.id);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm font-semibold ${
                size === option.id
                  ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
                  : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              {option.label}
              <span
                className="font-bold"
                style={{ fontSize: { sm: 12, md: 14, lg: 16, xl: 18 }[option.id] }}
                aria-hidden="true"
              >
                Aa
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Header({ platformId, onMenu, onSearch }: HeaderProps) {
  const theme = useTheme();
  const plan = usePlan();
  const path = findPath(useMyPath()?.slug);
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  return (
    <header className="guide-header sticky top-0 z-40 h-[var(--header-h)] border-b border-slate-200/80 backdrop-blur-md dark:border-slate-800/80">
      <div className="mx-auto flex h-full max-w-[90rem] items-center gap-2 px-3 sm:px-5">
        {onMenu && (
          <button type="button" className="icon-button lg:hidden" aria-label="Open navigation" onClick={onMenu}>
            <MenuIcon />
          </button>
        )}
        <Link to="/" aria-label={SITE_NAME} className="flex shrink-0 items-center gap-2.5 rounded-lg pr-2 font-extrabold md:pr-0 lg:pr-2 tracking-tight text-slate-900 dark:text-white">
          <LogoMark />
          <span className="hidden sm:inline md:hidden xl:inline">{SITE_NAME}</span>
        </Link>

        <nav className="hidden min-w-0 items-center gap-px overflow-x-auto lg:gap-0.5 [scrollbar-width:none] md:flex xl:ml-4 xl:gap-1" aria-label="Tracks">
          {platforms.slice(0, IN_BAR).map((platform, index) => (
            <Link
              key={platform.id}
              to={`/${platform.id}`}
              className={`guide-track-nav-link shrink-0 whitespace-nowrap rounded-lg px-1 py-1.5 text-[13px] font-semibold tracking-tight lg:px-1.5 lg:text-sm lg:tracking-normal xl:px-2 2xl:px-2.5 transition-colors ${platform.id === platformId ? 'is-active' : ''} ${roomRules(platformId)[index - ALWAYS_IN_BAR]?.bar ?? ''}`}
            >
              {platform.name}
            </Link>
          ))}
        </nav>
        <MoreTracks platformId={platformId} />

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {paths.length > 0 && (
            <Link
              to={path ? `/paths/${path.slug}` : '/paths'}
              aria-label={path ? 'My career path' : 'Career paths'}
              className={`guide-header-plan ${onMenu ? 'hidden lg:inline-flex' : 'inline-flex'} h-10 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-sm font-bold`}
            >
              <PathIcon width={18} height={18} />
              <span className="max-[419px]:hidden md:max-xl:hidden">{path ? 'My path' : 'Paths'}</span>
            </Link>
          )}
          <Link
            to="/plan"
            className="guide-header-plan inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-sm font-bold"
          >
            <ChecklistIcon width={18} height={18} />
            <span className="max-[359px]:sr-only md:max-lg:sr-only">{plan ? 'My plan' : 'Plan'}</span>
          </Link>
          <button
            type="button"
            onClick={onSearch}
            className="flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-500 hover:border-slate-300 hover:text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:border-slate-600 dark:hover:text-slate-200 sm:w-40 md:w-auto lg:w-32 xl:w-44 2xl:w-56"
            aria-label="Search"
          >
            <SearchIcon width={18} height={18} />
            <span className="hidden sm:inline md:hidden lg:inline">Search</span>
            <kbd className="ml-auto hidden rounded-md border border-slate-200 px-1.5 font-sans text-[11px] font-semibold text-slate-400 dark:border-slate-700 sm:inline md:hidden xl:inline">
              {isMac ? '⌘K' : 'Ctrl K'}
            </kbd>
          </button>
          <TextSizeMenu />
          <button
            type="button"
            className="icon-button"
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </div>
    </header>
  );
}
