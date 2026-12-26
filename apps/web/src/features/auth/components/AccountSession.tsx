'use client';

import { useRouter } from 'next/navigation';
import { useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';

import { LogoutButton } from './LogoutButton';
import { fetchAuthSession, subscribeToAuthSessionChanges } from '../auth-client';
import { authButtonClass } from '../auth-styles';

type Session = 'checking' | 'unavailable' | { email: string };

export function AccountSession() {
  const router = useRouter();
  const [session, setSession] = useState<Session>('checking');
  const [attempt, setAttempt] = useState(0);

  useLayoutEffect(() => {
    let request: AbortController | undefined;

    async function checkSession() {
      if (document.hidden) return;
      const { signal } = (request = new AbortController());
      try {
        const user = await fetchAuthSession(signal);
        if (signal.aborted) return;
        if (user) setSession({ email: user.email });
        else router.replace('/login');
      } catch {
        if (!signal.aborted) setSession('unavailable');
      }
    }

    function clearSession() {
      request?.abort();
      // Remove the email before the browser can snapshot this document for Back.
      flushSync(() => setSession('checking'));
    }

    function refreshSession() {
      clearSession();
      void checkSession();
    }

    function handlePageShow(event: PageTransitionEvent) {
      if (event.persisted) refreshSession();
    }

    const unsubscribe = subscribeToAuthSessionChanges(refreshSession);
    document.addEventListener('visibilitychange', refreshSession);
    window.addEventListener('focus', refreshSession);
    window.addEventListener('pagehide', clearSession);
    window.addEventListener('pageshow', handlePageShow);
    void checkSession();

    return () => {
      request?.abort();
      unsubscribe();
      document.removeEventListener('visibilitychange', refreshSession);
      window.removeEventListener('focus', refreshSession);
      window.removeEventListener('pagehide', clearSession);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [router, attempt]);

  if (session === 'checking') {
    return <p role="status">Проверяем сессию…</p>;
  }
  if (session === 'unavailable') {
    return (
      <>
        <p role="alert">Сейчас проверить сессию не удалось.</p>
        <button
          type="button"
          className={authButtonClass}
          onClick={() => {
            setSession('checking');
            setAttempt((current) => current + 1);
          }}
        >
          Повторить попытку
        </button>
      </>
    );
  }

  return (
    <>
      <p className="break-all text-slate-700">{session.email}</p>
      <LogoutButton />
    </>
  );
}
