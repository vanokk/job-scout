'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';

import { DeleteAccount } from './DeleteAccount';
import { LogoutButton } from './LogoutButton';
import { fetchAuthSession, subscribeToAuthSessionChanges } from '../auth-client';
import { authButtonClass } from '../auth-styles';

type Session = {
  status: 'checking' | 'unavailable' | 'verified';
  user?: { id: string; email: string };
};

export function AccountSession({
  children,
}: {
  children: (userId: string, recheckSession: () => void, isVerified: boolean) => ReactNode;
}) {
  const router = useRouter();
  const [session, setSession] = useState<Session>({ status: 'checking' });
  const [attempt, setAttempt] = useState(0);

  const recheckSession = useCallback((keepDraft = false) => {
    setSession((current) => ({ status: 'checking', user: keepDraft ? current.user : undefined }));
    setAttempt((current) => current + 1);
  }, []);

  useLayoutEffect(() => {
    let request: AbortController | undefined;

    async function checkSession() {
      if (document.hidden) return;
      const { signal } = (request = new AbortController());
      try {
        const user = await fetchAuthSession(signal);
        if (signal.aborted) return;
        if (user) setSession({ status: 'verified', user });
        else {
          setSession({ status: 'checking' });
          router.replace('/login');
        }
      } catch {
        if (!signal.aborted) setSession((current) => ({ ...current, status: 'unavailable' }));
      }
    }

    function hideSession(keepDraft: boolean) {
      request?.abort();
      // Remove private UI before the browser can snapshot this document for Back.
      flushSync(() =>
        setSession((current) => ({
          status: 'checking',
          user: keepDraft ? current.user : undefined,
        })),
      );
    }

    function refreshSession() {
      hideSession(true);
      void checkSession();
    }

    function forgetSession() {
      hideSession(false);
    }

    // A login in another tab can refresh the same account. Owner keys reset state on a switch.
    const unsubscribe = subscribeToAuthSessionChanges(refreshSession);
    function handlePageShow(event: PageTransitionEvent) {
      if (event.persisted) refreshSession();
    }

    document.addEventListener('visibilitychange', refreshSession);
    window.addEventListener('focus', refreshSession);
    window.addEventListener('pagehide', forgetSession);
    window.addEventListener('pageshow', handlePageShow);
    void checkSession();

    return () => {
      request?.abort();
      unsubscribe();
      document.removeEventListener('visibilitychange', refreshSession);
      window.removeEventListener('focus', refreshSession);
      window.removeEventListener('pagehide', forgetSession);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [router, attempt]);

  return (
    <>
      {session.status === 'checking' && <p role="status">Проверяем сессию…</p>}
      {session.status === 'unavailable' && (
        <>
          <p role="alert">Сейчас проверить сессию не удалось.</p>
          <button type="button" className={authButtonClass} onClick={() => recheckSession(true)}>
            Повторить попытку
          </button>
        </>
      )}
      {session.user && session.status === 'verified' && (
        <>
          <p className="break-all text-slate-700">{session.user.email}</p>
          <LogoutButton />
        </>
      )}
      {session.user && children(session.user.id, recheckSession, session.status === 'verified')}
      {session.user && (
        <DeleteAccount
          key={`delete-account-${session.user.id}`}
          isVerified={session.status === 'verified'}
          user={session.user}
          onSessionChanged={recheckSession}
        />
      )}
    </>
  );
}
