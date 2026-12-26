'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';

import { authErrorMessage, postAuth } from '../auth-client';
import { authButtonClass } from '../auth-styles';
import { useAuthFormReady } from '../useAuthFormReady';

export function LogoutButton() {
  const ready = useAuthFormReady();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function handleLogout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(undefined);
    setPending(true);
    try {
      await postAuth('logout');
      window.location.replace('/login');
    } catch (error) {
      setError(authErrorMessage(error));
      setPending(false);
    }
  }

  return (
    <form method="post" onSubmit={handleLogout} className="space-y-2">
      <button type="submit" disabled={!ready} aria-disabled={pending} className={authButtonClass}>
        {pending ? 'Выход…' : 'Выйти'}
      </button>
      {error && (
        <p role="alert" className="text-sm text-red-800">
          {error}
        </p>
      )}
    </form>
  );
}
