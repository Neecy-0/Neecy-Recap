import React, { useState } from 'react';
import { RefreshCw } from 'lucide-react';

export type AppRoute = 'dashboard' | 'explorer' | 'workbench' | 'settings';

interface TopBarProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute, path?: string) => void;
  onQuickSync: () => void;
  isSyncing: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeRoute,
  onNavigate,
  onQuickSync,
  isSyncing,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems: { id: AppRoute; label: string; href: string }[] = [
    { id: 'dashboard', label: 'Dashboard', href: '/dashboard' },
    { id: 'explorer', label: 'Data Explorer', href: '/explorer' },
    { id: 'workbench', label: 'Workbench', href: '/workbench' },
    { id: 'settings', label: 'Settings', href: '/settings' },
  ];

  const isWorkbench = activeRoute === 'workbench';

  return (
    <header
      className={
        isWorkbench
          ? 'fixed top-1.5 right-3 z-40 pointer-events-none'
          : 'sticky top-0 z-30 bg-[#FFFFFF] border-b-[1.5px] border-[#DDDCD5]'
      }
    >
      <div
        className={
          isWorkbench
            ? 'pointer-events-auto bg-[#FFFFFF] border-[1.5px] border-[#111111] shadow-sm px-2.5 h-8 flex items-center gap-2'
            : 'max-w-[1600px] mx-auto px-4 md:px-8 h-[54px] flex items-center justify-between gap-8'
        }
      >
        <div className={`flex items-center h-full ${isWorkbench ? 'gap-2' : 'gap-9'}`}>
          {/* Zone 1: Single-element Brand Wordmark */}
          <a
            href="/dashboard"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('dashboard', '/dashboard');
            }}
            className={`font-display font-extrabold text-[#111111] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#111111] ${
              isWorkbench ? 'text-xs tracking-[-0.03em]' : 'text-[1.15rem] tracking-[-0.04em]'
            }`}
          >
            NEECAP.
          </a>

          {isWorkbench && (
            <span className="hidden md:block h-3.5 w-px bg-[#DDDCD5] shrink-0" aria-hidden="true" />
          )}

          {/* Zone 2: 4 Clean Single-Line Nav Links */}
          <nav
            aria-label="Primary Navigation"
            className={`hidden md:flex items-center h-full ${
              isWorkbench ? 'gap-2.5 text-[11px] font-medium' : 'gap-7 text-[0.8rem]'
            }`}
          >
            {navItems.map((item) => {
              const active = activeRoute === item.id;
              const compactLabel = item.id === 'explorer' ? 'Explore' : item.label;
              return (
                <a
                  key={item.id}
                  href={item.href}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate(item.id, item.href);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className={
                    isWorkbench
                      ? `py-1 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111] ${
                          active
                            ? 'text-[#111111] font-bold underline underline-offset-4'
                            : 'text-[#5C5C58] font-medium hover:text-[#111111]'
                        }`
                      : `h-full inline-flex items-center border-b-2 px-0.5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111] ${
                          active
                            ? 'border-[#111111] text-[#111111] font-bold'
                            : 'border-transparent text-[#5C5C58] font-medium hover:text-[#111111]'
                        }`
                  }
                >
                  {isWorkbench ? compactLabel : item.label}
                </a>
              );
            })}
          </nav>
        </div>

        {/* Zone 3: 1 Primary Action */}
        <div className={`flex items-center shrink-0 ${isWorkbench ? 'gap-1.5' : 'gap-3'}`}>
          <button
            type="button"
            onClick={onQuickSync}
            disabled={isSyncing}
            title={isSyncing ? 'Syncing' : 'Sync Now'}
            aria-label={isSyncing ? 'Syncing' : 'Sync Now'}
            className={
              isWorkbench
                ? 'inline-flex items-center justify-center p-1 text-[11px] font-mono font-bold text-[#111111] bg-[#FFE8A3] border border-[#111111] hover:bg-[#111111] hover:text-[#FFE8A3] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]'
                : 'inline-flex items-center gap-2 px-4 py-[7px] text-[0.72rem] font-mono font-bold tracking-[0.02em] text-[#111111] bg-[#FFE8A3] border-[1.5px] border-[#111111] hover:bg-[#111111] hover:text-[#FFE8A3] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]'
            }
          >
            <RefreshCw
              className={`${isWorkbench ? 'w-3 h-3' : 'w-3 h-3'} ${isSyncing ? 'animate-spin' : ''}`}
              strokeWidth={2.5}
              aria-hidden="true"
            />
            {!isWorkbench && <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>}
          </button>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-expanded={mobileMenuOpen}
            aria-label="Toggle navigation menu"
            className={`md:hidden font-medium border border-[#DDDCD5] text-[#111111] whitespace-nowrap shrink-0 ${
              isWorkbench ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1.5 text-xs'
            }`}
          >
            Menu
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <nav
          aria-label="Mobile Navigation"
          className={
            isWorkbench
              ? 'md:hidden pointer-events-auto mt-1 bg-[#FFFFFF] border-[1.5px] border-[#111111] shadow-sm px-3 py-2 flex flex-col gap-1.5 min-w-[160px]'
              : 'md:hidden border-t border-[#DDDCD5] bg-[#FFFFFF] px-4 py-2 flex flex-wrap gap-4'
          }
        >
          {navItems.map((item) => {
            const active = activeRoute === item.id;
            return (
              <a
                key={item.id}
                href={item.href}
                onClick={(e) => {
                  e.preventDefault();
                  setMobileMenuOpen(false);
                  onNavigate(item.id, item.href);
                }}
                className={`text-sm whitespace-nowrap shrink-0 ${
                  isWorkbench ? 'py-1 text-xs' : 'py-2'
                } ${
                  active ? 'font-bold text-[#111111] underline underline-offset-4' : 'text-[#5C5C58]'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>
      )}
    </header>
  );
};
