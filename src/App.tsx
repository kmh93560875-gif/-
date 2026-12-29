import { useCallback, useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import type { AuthStatus } from './types';
import { apiFetch, clearAuthMemory, setAuthMemory } from './utils/api';
import { LoginView } from './components/LoginView';
import { ExplorerWorkspace } from './components/ExplorerWorkspace';
import { useTheme } from './hooks/useTheme';

const EMPTY_AUTH: AuthStatus = {
  authenticated: false,
  username: null,
  totpEnabled: false,
  passwordChangedFromDefault: true,
  lockoutRemainingSeconds: 0,
  failedAttempts: 0,
};

export default function App() {
  const [auth, setAuth] = useState<AuthStatus>(EMPTY_AUTH);
  const [checking, setChecking] = useState(true);
  const { theme, toggleTheme } = useTheme();

  const checkStatus = useCallback(async () => {
    try {
      const res = await apiFetch<AuthStatus>('/api/auth/status');
      if (res.authenticated && res.mediaTicket) {
        setAuthMemory(undefined, res.mediaTicket);
      } else if (!res.authenticated) {
        clearAuthMemory();
      }
      setAuth(res);
    } catch {
      setAuth(EMPTY_AUTH);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  const handleLogout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout error
    }
    clearAuthMemory();
    setAuth(EMPTY_AUTH);
  }, []);

  if (checking) {
    return (
      <div className="min-h-dvh bg-[#09090B] text-white flex flex-col items-center justify-center gap-3">
        <div className="h-10 w-10 rounded-xl border border-white/15 bg-white/5 flex items-center justify-center">
          <Lock className="h-4 w-4 text-[#3B82F6]" />
        </div>
        <div className="font-display text-xs tracking-wider text-zinc-400">
          MY PRIVATE CLOUD
        </div>
      </div>
    );
  }

  if (!auth.authenticated) {
    return <LoginView initialStatus={auth} onLoginSuccess={setAuth} />;
  }

  return (
    <ExplorerWorkspace
      auth={auth}
      theme={theme}
      onToggleTheme={toggleTheme}
      onAuthUpdated={(patch) => setAuth((prev) => ({ ...prev, ...patch }))}
      onLogout={handleLogout}
    />
  );
}
