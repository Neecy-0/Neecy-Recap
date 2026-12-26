import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  LayoutDashboard,
  Menu,
  PenTool,
  RefreshCw,
  Settings,
  SlidersHorizontal,
} from 'lucide-react';
import { BottomSheet } from './ui/BottomSheet.tsx';
import { getBrowserTimeZone } from '../lib/time.ts';

export type AppRoute = 'dashboard' | 'explorer' | 'workbench' | 'booklet' | 'settings';

interface TopBarProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute, path?: string) => void;
  onQuickSync: () => void;
  isSyncing: boolean;
}

interface NavItem {
  id: AppRoute;
  index: string;
  label: string;
  shortLabel: string;
  href: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', index: '01', label: 'Dashboard', shortLabel: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
  { id: 'explorer', index: '02', label: 'Data Explorer', shortLabel: 'Explorer', href: '/explorer', icon: SlidersHorizontal },
  { id: 'workbench', index: '03', label: 'Workbench', shortLabel: 'Workbench', href: '/workbench', icon: PenTool },
  { id: 'booklet', index: '04', label: 'Booklet', shortLabel: 'Booklet', href: '/booklet', icon: BookOpen },
  { id: 'settings', index: '05', label: 'Settings', shortLabel: 'Settings', href: '/settings', icon: Settings },
];

function readClock(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone,
    }).format(new Date());
  } catch {
    return '--:--:--';
  }
}

/**
 * Shell navigation: a vertical index rail on desktop (the publication's spine)
 * and a compact masthead with a menu sheet on small screens. On the Workbench
 * the rail narrows to a numbered dock so the canvas keeps the width.
 */
export const TopBar: React.FC<TopBarProps> = ({
  activeRoute,
  onNavigate,
  onQuickSync,
  isSyncing,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [clock, setClock] = useState('');
  const timeZone = getBrowserTimeZone();
  const compact = activeRoute === 'workbench';
  const activeItem = NAV_ITEMS.find((item) => item.id === activeRoute) || NAV_ITEMS[0];

  useEffect(() => {
    const update = () => setClock(readClock(timeZone));
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [timeZone]);

  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);

  const go = (item: NavItem) => {
    setMobileMenuOpen(false);
    onNavigate(item.id, item.href);
  };

  return (
    <>
      {/* ---------- Desktop / tablet landscape: index rail ---------- */}
      <aside
        aria-label="Archive index"
        className={`hidden lg:flex lg:flex-col sticky top-0 h-dvh shrink-0 bg-surface border-r border-border transition-[width] duration-300 ease-[var(--nc-ease-standard)] ${
          compact ? 'w-[72px]' : 'w-[220px]'
        }`}
      >
        <a
          href="/dashboard"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('dashboard', '/dashboard');
          }}
          title="Neecap Music — Dashboard"
          className="h-[76px] px-5 flex flex-col justify-center border-b border-border shrink-0"
        >
          {compact ? (
            <span className="font-display font-bold text-[20px] leading-none tracking-[-0.05em] text-ink">
              N<span className="text-signal">.</span>
            </span>
          ) : (
            <>
              <span className="font-display font-bold text-[22px] leading-none tracking-[-0.05em] text-ink">
                NEECAP<span className="inline-block w-[7px] h-[7px] ml-1 bg-signal align-baseline" aria-hidden="true" />
              </span>
              <span className="mt-1.5 font-mono text-[11px] leading-[14px] text-ink-muted">
                Listening archive
              </span>
            </>
          )}
        </a>

        <nav aria-label="Primary navigation" className="flex-1 py-4 flex flex-col">
          {NAV_ITEMS.map((item) => {
            const active = activeRoute === item.id;
            const Icon = item.icon;
            return (
              <a
                key={item.id}
                href={item.href}
                title={compact ? `${item.index} ${item.label}` : undefined}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(item.id, item.href);
                }}
                className={`relative flex items-center gap-2.5 h-12 shrink-0 ${
                  compact ? 'justify-center px-0' : 'px-5'
                } ${
                  active
                    ? 'text-ink bg-accent-soft'
                    : 'text-ink-muted hover:text-ink hover:bg-surface-muted'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute left-0 top-0 bottom-0 w-[3px] bg-accent origin-top transition-transform duration-200 ease-[var(--nc-ease-standard)] ${
                    active ? 'scale-y-100' : 'scale-y-0'
                  }`}
                />
                {compact ? (
                  <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
                ) : (
                  <>
                    <span
                      className={`font-mono text-[11px] leading-none tabular-nums w-4 shrink-0 ${
                        active ? 'text-accent font-semibold' : 'text-ink-muted'
                      }`}
                    >
                      {item.index}
                    </span>
                    <span
                      className={`font-display text-[15px] leading-none tracking-[-0.015em] whitespace-nowrap ${
                        active ? 'font-semibold' : 'font-medium'
                      }`}
                    >
                      {item.label}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`ml-auto w-[7px] h-[7px] bg-signal shrink-0 transition-opacity duration-200 ${
                        active ? 'opacity-100' : 'opacity-0'
                      }`}
                    />
                  </>
                )}
              </a>
            );
          })}
        </nav>

        <div
          className={`border-t border-border shrink-0 ${
            compact ? 'px-0 py-3 flex flex-col items-center gap-2' : 'px-5 py-4 space-y-3'
          }`}
        >
          {!compact && (
            <div>
              <div className="font-mono text-[15px] leading-none text-ink tabular-nums tracking-[-0.02em]">
                {clock || '--:--:--'}
              </div>
              <div className="mt-1.5 font-mono text-[11px] leading-[14px] text-ink-muted truncate">
                {timeZone}
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={onQuickSync}
            disabled={isSyncing}
            aria-label={isSyncing ? 'Syncing' : 'Sync now'}
            aria-busy={isSyncing || undefined}
            title={isSyncing ? 'Syncing' : 'Sync now'}
            className={`inline-flex items-center justify-center gap-2 rounded-[2px] border border-border-strong bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 cursor-pointer ${
              compact ? 'w-11 h-11' : 'w-full h-11 md:h-10 text-[13px] font-medium'
            }`}
          >
            <RefreshCw className={`w-4 h-4 shrink-0 ${isSyncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            {!compact && <span>{isSyncing ? 'Syncing…' : 'Sync now'}</span>}
          </button>
        </div>
      </aside>

      {/* ---------- Mobile / tablet portrait: compact masthead ---------- */}
      <header className="lg:hidden sticky top-0 z-40 h-[52px] shrink-0 bg-surface border-b border-border">
        <div className="h-full px-4 flex items-center justify-between gap-3">
          <a
            href="/dashboard"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('dashboard', '/dashboard');
            }}
            className="inline-flex items-baseline gap-2 min-w-0 rounded-[2px]"
          >
            <span className="font-display font-bold text-[19px] leading-none tracking-[-0.05em] text-ink whitespace-nowrap">
              NEECAP
            </span>
            <span className="font-mono text-[11px] leading-none text-ink-muted whitespace-nowrap truncate">
              {activeItem.index} / {activeItem.shortLabel}
            </span>
          </a>
          <div className="flex items-center gap-2 shrink-0">
            {isSyncing && <span className="w-2 h-2 bg-signal nc-pulse" aria-hidden="true" />}
            <button
              type="button"
              onClick={onQuickSync}
              disabled={isSyncing}
              aria-label={isSyncing ? 'Syncing' : 'Sync now'}
              className="inline-flex items-center justify-center w-11 h-11 rounded-[2px] border border-border-strong bg-surface text-ink hover:bg-surface-muted disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-expanded={mobileMenuOpen}
              aria-label="Open navigation menu"
              className="inline-flex items-center justify-center w-11 h-11 rounded-[2px] border border-border-strong bg-surface text-ink hover:bg-surface-muted cursor-pointer"
            >
              <Menu className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <BottomSheet open={mobileMenuOpen} title="Index" onClose={closeMobileMenu}>
        <nav aria-label="Mobile navigation" className="flex flex-col">
          {NAV_ITEMS.map((item) => {
            const active = activeRoute === item.id;
            const Icon = item.icon;
            return (
              <a
                key={item.id}
                href={item.href}
                onClick={(e) => {
                  e.preventDefault();
                  go(item);
                }}
                aria-current={active ? 'page' : undefined}
                className={`relative flex items-center gap-4 h-14 px-2 border-b border-border ${
                  active ? 'text-ink bg-accent-soft' : 'text-ink-muted hover:text-ink'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute left-0 top-0 bottom-0 w-[3px] bg-accent ${active ? 'opacity-100' : 'opacity-0'}`}
                />
                <span
                  className={`font-mono text-[11px] tabular-nums w-5 ${active ? 'text-accent font-semibold' : ''}`}
                >
                  {item.index}
                </span>
                <span className={`font-display text-[20px] leading-none tracking-[-0.02em] ${active ? 'font-semibold' : 'font-medium'}`}>
                  {item.label}
                </span>
                <Icon className="w-4 h-4 ml-auto shrink-0" aria-hidden="true" />
              </a>
            );
          })}
        </nav>
        <div className="flex items-center justify-between gap-3 pt-4 font-mono text-[11px] text-ink-muted">
          <span>Local time · {clock || '--:--:--'}</span>
          <span className="truncate">{timeZone}</span>
        </div>
      </BottomSheet>
    </>
  );
};
