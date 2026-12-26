import React, { useCallback, useEffect, useState } from 'react';
import { AppRoute, TopBar } from './client/components/TopBar.tsx';
import { DashboardView } from './client/views/DashboardView.tsx';
import { ExplorerView } from './client/views/ExplorerView.tsx';
import { WorkbenchView } from './client/views/WorkbenchView.tsx';
import { BookletView } from './client/views/BookletView.tsx';
import { SettingsView } from './client/views/SettingsView.tsx';
import { api } from './client/lib/api.ts';
import { TimeScopeProvider } from './client/components/TimeScope.tsx';
import { Toast } from './client/components/ui/Toast.tsx';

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
    if (!toast || toast.tone === 'error') return;
    const t = setTimeout(() => setToast(null), 6000);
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
        notify('Set a ListenBrainz username in Settings, or load the 30-day sample, to sync.', 'info');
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
      notify(err instanceof Error ? err.message : 'Sync failed. The cause is unknown; your saved plays are unchanged.', 'error');
    }
  };

  return (
    <TimeScopeProvider refreshToken={refreshToken}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-accent focus:text-accent-ink focus:text-[13px]"
      >
        Skip to content
      </a>
      <div
        className={`min-h-dvh flex flex-col lg:flex-row bg-bg text-ink ${
          activeRoute === 'workbench' ? 'lg:h-dvh lg:overflow-hidden' : ''
        }`}
      >
        <TopBar
          activeRoute={activeRoute}
          onNavigate={navigate}
          onQuickSync={handleQuickSync}
          isSyncing={isSyncing}
        />

        <div
          className={`min-w-0 flex-1 flex flex-col ${
            activeRoute === 'workbench' ? 'lg:min-h-0 lg:overflow-hidden' : ''
          }`}
        >
          <div key={activeRoute} className="nc-view-enter flex-1 flex flex-col min-w-0 min-h-0">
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
                onDataChanged={() => setRefreshToken((n) => n + 1)}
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
          </div>
        </div>

        {toast && <Toast message={toast.message} tone={toast.tone} onDismiss={() => setToast(null)} />}
      </div>
    </TimeScopeProvider>
  );
}

export default App;
