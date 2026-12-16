import React, { useState } from 'react';
import { LogIn, LogOut, RefreshCw } from 'lucide-react';
import type { User } from 'firebase/auth';

export type AppRoute = 'dashboard' | 'explorer' | 'workbench' | 'booklet' | 'settings';

interface TopBarProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute, path?: string) => void;
  onQuickSync: () => void;
  isSyncing: boolean;
  user: User | null;
  authReady: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeRoute,
  onNavigate,
  onQuickSync,
  isSyncing,
  user,
  authReady,
  onSignIn,
  onSignOut,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const navItems: { id: AppRoute; label: string; href: string }[] = [
    { id: 'dashboard', label: 'Dashboard', href: '/dashboard' },
    { id: 'explorer', label: 'Data Explorer', href: '/explorer' },
    { id: 'workbench', label: 'Workbench', href: '/workbench' },
    { id: 'booklet', label: 'Booklet', href: '/booklet' },
    { id: 'settings', label: 'Settings', href: '/settings' },
  ];

  const isWorkbench = activeRoute === 'workbench';
  const shortName = user?.displayName?.split(' ')[0] || user?.email?.split('@')[0] || 'Account';

  return (
    <header
      className={
        isWorkbench
          ? 'fixed top-1.5 right-3 z-40 pointer-events-none'
          : 'sticky top-0 z-30 bg-[#FFFFFF] dark:bg-[#1A1A18] border-b-[1.5px] border-[#DDDCD5] dark:border-[#333330] transition-colors'
      }
    >
      <div
        className={
          isWorkbench
            ? 'pointer-events-auto bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#111111] dark:border-[#E1DCC9] shadow-sm px-2.5 h-8 flex items-center gap-2 transition-colors'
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
            className={`font-display font-extrabold text-[#111111] dark:text-[#E1DCC9] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#111111] dark:focus-visible:outline-[#FFE8A3] ${
              isWorkbench ? 'text-xs tracking-[-0.03em]' : 'text-[1.15rem] tracking-[-0.04em]'
            }`}
          >
            NEECAP.
          </a>

          {isWorkbench && (
            <span className="hidden md:block h-3.5 w-px bg-[#DDDCD5] dark:bg-[#333330] shrink-0" aria-hidden="true" />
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
                      ? `py-1 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111] dark:focus-visible:outline-[#FFE8A3] ${
                          active
                            ? 'text-[#111111] dark:text-[#E1DCC9] font-bold underline underline-offset-4'
                            : 'text-[#5C5C58] dark:text-[#A1A19A] font-medium hover:text-[#111111] dark:hover:text-[#E1DCC9]'
                        }`
                      : `h-full inline-flex items-center border-b-2 px-0.5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111] dark:focus-visible:outline-[#FFE8A3] ${
                          active
                            ? 'border-[#111111] dark:border-[#FFE8A3] text-[#111111] dark:text-[#E1DCC9] font-bold'
                            : 'border-transparent text-[#5C5C58] dark:text-[#A1A19A] font-medium hover:text-[#111111] dark:hover:text-[#E1DCC9]'
                        }`
                  }
                >
                  {isWorkbench ? compactLabel : item.label}
                </a>
              );
            })}
          </nav>
        </div>

        {/* Zone 3: Primary Actions */}
        <div className={`flex items-center shrink-0 ${isWorkbench ? 'gap-1.5' : 'gap-2.5'}`}>
          {authReady && !user && (
            <button
              type="button"
              onClick={onSignIn}
              title="Sign in with Google"
              aria-label="Sign in with Google"
              className={
                isWorkbench
                  ? 'inline-flex items-center justify-center p-1 text-[11px] font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] hover:border-[#111111] dark:hover:border-[#FFE8A3] transition-colors whitespace-nowrap shrink-0 cursor-pointer'
                  : 'inline-flex items-center gap-1.5 px-3 py-[7px] text-[0.72rem] font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] hover:border-[#111111] dark:hover:border-[#FFE8A3] transition-colors whitespace-nowrap shrink-0 cursor-pointer'
              }
            >
              <LogIn className="w-3 h-3" strokeWidth={2.2} aria-hidden="true" />
              {!isWorkbench && <span>Sign In</span>}
            </button>
          )}

          {authReady && user && (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => onNavigate('settings', '/settings')}
                title={user.email || shortName}
                className={
                  isWorkbench
                    ? 'inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] hover:border-[#111111] dark:hover:border-[#FFE8A3] whitespace-nowrap shrink-0 cursor-pointer'
                    : 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-[6px] text-[0.72rem] font-mono font-semibold text-[#111111] dark:text-[#E1DCC9] bg-[#F5F4EF] dark:bg-[#181816] border border-[#DDDCD5] dark:border-[#333330] hover:border-[#111111] dark:hover:border-[#FFE8A3] whitespace-nowrap shrink-0 cursor-pointer'
                }
              >
                <span className="max-w-[100px] truncate">{shortName}</span>
              </button>
              {!isWorkbench && (
                <button
                  type="button"
                  onClick={onSignOut}
                  title="Sign out"
                  aria-label="Sign out"
                  className="inline-flex items-center justify-center p-[7px] text-[#5C5C58] dark:text-[#A1A19A] hover:text-[#111111] dark:hover:text-[#E1DCC9] border border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#181816] transition-colors shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3 h-3" strokeWidth={2.2} aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onQuickSync}
            disabled={isSyncing}
            title={isSyncing ? 'Syncing' : 'Sync Now'}
            aria-label={isSyncing ? 'Syncing' : 'Sync Now'}
            className={
              isWorkbench
                ? 'inline-flex items-center justify-center p-1 text-[11px] font-mono font-bold text-[#111111] dark:text-[#FFE8A3] bg-[#FFE8A3] dark:bg-[#3D3519] border border-[#111111] dark:border-[#FFE8A3] hover:bg-[#111111] hover:text-[#FFE8A3] dark:hover:bg-[#FFE8A3] dark:hover:text-[#111111] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111] dark:focus-visible:outline-[#FFE8A3]'
                : 'inline-flex items-center gap-2 px-4 py-[7px] text-[0.72rem] font-mono font-bold tracking-[0.02em] text-[#111111] dark:text-[#FFE8A3] bg-[#FFE8A3] dark:bg-[#3D3519] border-[1.5px] border-[#111111] dark:border-[#FFE8A3] hover:bg-[#111111] hover:text-[#FFE8A3] dark:hover:bg-[#FFE8A3] dark:hover:text-[#111111] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111] dark:focus-visible:outline-[#FFE8A3]'
            }
          >
            <RefreshCw
              className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`}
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
            className={`md:hidden font-medium border border-[#DDDCD5] dark:border-[#333330] text-[#111111] dark:text-[#E1DCC9] whitespace-nowrap shrink-0 ${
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
              ? 'md:hidden pointer-events-auto mt-1 bg-[#FFFFFF] dark:bg-[#1A1A18] border-[1.5px] border-[#111111] dark:border-[#E1DCC9] shadow-sm px-3 py-2 flex flex-col gap-1.5 min-w-[160px]'
              : 'md:hidden border-t border-[#DDDCD5] dark:border-[#333330] bg-[#FFFFFF] dark:bg-[#1A1A18] px-4 py-2 flex flex-wrap gap-4'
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
                  active
                    ? 'font-bold text-[#111111] dark:text-[#E1DCC9] underline underline-offset-4'
                    : 'text-[#5C5C58] dark:text-[#A1A19A]'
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
