import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { AppRoute, TopBar } from './client/components/TopBar.tsx';
import { DashboardView } from './client/views/DashboardView.tsx';
import { ExplorerView } from './client/views/ExplorerView.tsx';
import { WorkbenchView } from './client/views/WorkbenchView.tsx';
import { BookletView } from './client/views/BookletView.tsx';
import { SettingsView } from './client/views/SettingsView.tsx';
import { api } from './client/lib/api.ts';
import { auth, signInWithGoogle, signOutUser } from './client/lib/firebase.ts';
import {
  ensureUserDocuments,
  fetchCloudSettings,
  saveCloudSettings,
} from './client/lib/firebaseSync.ts';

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

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const hydratedUidRef = useRef<string | null>(null);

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

  // Auth Readiness Gate
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser) {
        hydratedUidRef.current = null;
      }
    });
    return unsubscribe;
  }, []);

  // Bootstrap Firestore user docs and cloud preferences when verified user signs in
  useEffect(() => {
    if (!authReady || !user || !user.emailVerified) return;
    if (hydratedUidRef.current === user.uid) return;
    hydratedUidRef.current = user.uid;

    let active = true;
    (async () => {
      try {
        await ensureUserDocuments(user);
        const [cloudSettings, localRes] = await Promise.all([
          fetchCloudSettings(user.uid),
          api.getSettings().catch(() => null),
        ]);
        if (!active) return;

        if (cloudSettings) {
          setTheme(cloudSettings.theme);
          if (
            cloudSettings.listenbrainzUsername &&
            (!localRes || !localRes.settings.listenbrainzUsername)
          ) {
            await api.updateSettings({
              listenbrainzUsername: cloudSettings.listenbrainzUsername,
              autoEnrichOnSync: cloudSettings.autoEnrichOnSync,
            });
            setRefreshToken((n) => n + 1);
          }
        } else {
          await saveCloudSettings(user, {
            theme,
            listenbrainzUsername: localRes?.settings.listenbrainzUsername || '',
            autoEnrichOnSync: Boolean(localRes?.settings.autoEnrichOnSync),
          });
        }
      } catch (err) {
        if (active) {
          notify(
            err instanceof Error ? err.message : 'Failed to sync cloud profile',
            'error'
          );
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [authReady, user, notify]);

  // Debounced theme cloud sync (>= 1.2s) for signed-in verified user
  useEffect(() => {
    if (!authReady || !user || !user.emailVerified) return;
    const timer = setTimeout(async () => {
      try {
        const localRes = await api.getSettings().catch(() => null);
        await saveCloudSettings(user, {
          theme,
          listenbrainzUsername: localRes?.settings.listenbrainzUsername || '',
          autoEnrichOnSync: Boolean(localRes?.settings.autoEnrichOnSync),
        });
      } catch {
        // Handled via Settings / ErrorBoundary on explicit user actions
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [theme, authReady, user]);

  const handleSignIn = useCallback(async () => {
    try {
      const signedInUser = await signInWithGoogle();
      notify(`Signed in as ${signedInUser.displayName || signedInUser.email || 'Google user'}.`);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      notify(err instanceof Error ? err.message : 'Google sign-in failed', 'error');
    }
  }, [notify]);

  const handleSignOut = useCallback(async () => {
    try {
      await signOutUser();
      notify('Signed out of cloud account.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sign-out failed', 'error');
    }
  }, [notify]);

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
        user={user}
        authReady={authReady}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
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
          user={user}
          authReady={authReady}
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
          user={user}
          authReady={authReady}
          onSignIn={handleSignIn}
          onSignOut={handleSignOut}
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
