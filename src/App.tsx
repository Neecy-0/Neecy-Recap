import React, { useCallback, useEffect, useState } from 'react';
import { AppRoute, TopBar } from './client/components/TopBar.tsx';
import { DashboardView } from './client/views/DashboardView.tsx';
import { ExplorerView } from './client/views/ExplorerView.tsx';
import { WorkbenchView } from './client/views/WorkbenchView.tsx';
import { BookletView } from './client/views/BookletView.tsx';
import { SettingsView } from './client/views/SettingsView.tsx';
import { api } from './client/lib/api.ts';

function parseLocation(): { route: AppRoute; workspaceId: string | null } {
  const p = window.location.pathname;
  if (p.startsWith('/explorer')) return { route: 'explorer', workspaceId: null };
  if (p.startsWith('/booklet')) return { route: 'booklet', workspaceId: null };
  if (p.startsWith('/settings')) return { route: 'settings', workspaceId: null };
  if (p.startsWith('/workbench')) {
    const parts = p.split('/').filter(Boolean);
    return { route: 'workbench', workspaceId: parts[1] || null };
  }
  return { route: 'dashboard', workspaceId: null };
}

export function App() {
  const initial = parseLocation();
  const [activeRoute, setActiveRoute] = useState<AppRoute>(initial.route);
  const [workspaceId, setWorkspaceId] = useState<string | null>(initial.workspaceId);
  const [refreshToken, setRefreshToken] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'error' } | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(() => {
    return (localStorage.getItem('neecap_theme') as 'light' | 'dark' | 'system') || 'system';
  });

  useEffect(() => {
    const root = document.documentElement;
    const isDark =
      theme === 'dark' ||
      (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('neecap_theme', theme);

    if (theme === 'system') {
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      const listener = (e: MediaQueryListEvent) => {
        if (e.matches) {
          root.classList.add('dark');
        } else {
          root.classList.remove('dark');
        }
      };
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    }
  }, [theme]);

  const notify = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4800);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseLocation();
      setActiveRoute(parsed.route);
      setWorkspaceId(parsed.workspaceId);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((route: AppRoute, path?: string) => {
    const targetPath = path || `/${route}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setActiveRoute(route);
    if (route === 'workbench') {
      const parts = targetPath.split('/').filter(Boolean);
      setWorkspaceId(parts[1] || null);
    }
  }, []);

  const handleQuickSync = async () => {
    setIsSyncing(true);
    try {
      const { settings } = await api.getSettings();
      if (!settings.listenbrainzUsername) {
        setIsSyncing(false);
        notify('Set a ListenBrainz username in Settings (or load Sample Archive) to sync.', 'info');
        navigate('settings', '/settings');
        return;
      }

      const { job } = await api.syncListenBrainz(settings.listenbrainzUsername, { mode: 'smart' });
      const timer = setInterval(async () => {
        try {
          const { job: latest } = await api.getJob(job.id);
          if (latest.status === 'completed' || latest.status === 'failed') {
            clearInterval(timer);
            setIsSyncing(false);
            notify(latest.message, latest.status === 'failed' ? 'error' : 'info');
            setRefreshToken((n) => n + 1);
          }
        } catch {
          clearInterval(timer);
          setIsSyncing(false);
        }
      }, 800);
    } catch (err) {
      setIsSyncing(false);
      notify(err instanceof Error ? err.message : 'Sync failed', 'error');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FCF1D0] dark:bg-[#121212] text-[#111111] dark:text-[#E1DCC9] transition-colors">
      <TopBar
        activeRoute={activeRoute}
        onNavigate={navigate}
        onQuickSync={handleQuickSync}
        isSyncing={isSyncing}
      />

      {activeRoute === 'dashboard' && (
        <DashboardView
          refreshToken={refreshToken}
          onNavigate={navigate}
          onDataLoaded={() => setRefreshToken((n) => n + 1)}
          onNotify={notify}
        />
      )}

      {activeRoute === 'explorer' && (
        <ExplorerView
          refreshToken={refreshToken}
          onNavigate={navigate}
          onNotify={notify}
        />
      )}

      {activeRoute === 'workbench' && (
        <WorkbenchView
          workspaceIdFromUrl={workspaceId}
          refreshToken={refreshToken}
          onNavigateWorkspace={(id) => {
            const p = id ? `/workbench/${id}` : '/workbench';
            if (window.location.pathname !== p) {
              window.history.pushState({}, '', p);
            }
            setWorkspaceId(id);
          }}
          onNotify={notify}
        />
      )}

      {activeRoute === 'booklet' && (
        <BookletView
          refreshToken={refreshToken}
          onNavigate={navigate}
          onNotify={notify}
        />
      )}

      {activeRoute === 'settings' && (
        <SettingsView
          theme={theme}
          setTheme={setTheme}
          onDataChanged={() => setRefreshToken((n) => n + 1)}
          onNotify={notify}
        />
      )}

      {/* Non-blocking contextual notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 z-50 max-w-md px-4 py-3 text-xs border-[1.5px] shadow-sm flex items-center justify-between gap-4 ${
            toast.tone === 'error'
              ? 'bg-[#FFFFFF] dark:bg-[#1A1A18] border-[#DC2626] dark:border-[#F87171] text-[#DC2626] dark:text-[#F87171]'
              : 'bg-[#FFE8A3] dark:bg-[#3D3519] border-[#111111] dark:border-[#FFE8A3] text-[#111111] dark:text-[#FFE8A3]'
          }`}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="font-mono text-[11px] underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
