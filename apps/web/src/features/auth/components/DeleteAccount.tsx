import { AUTH_PASSWORD_MAX_LENGTH, SEARCH_PROFILE_OWNER_HEADER } from '@job-scout/shared';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { AuthRequestError, authErrorMessage, postAuth } from '../auth-client';
import { authInputClass } from '../auth-styles';

export function DeleteAccount({
  user,
  isVerified,
  onSessionChanged,
}: {
  isVerified: boolean;
  user: { id: string; email: string };
  onSessionChanged: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  if (!isVerified) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const password = new FormData(form).get('password');
    if (typeof password !== 'string' || !password) return;
    form.reset();
    setPending(true);
    setError(undefined);
    try {
      await postAuth('delete-account', { password }, { [SEARCH_PROFILE_OWNER_HEADER]: user.id });
      onSessionChanged();
    } catch (reason) {
      if (reason instanceof AuthRequestError && reason.status < 500) {
        if (reason.code === 'session_expired' || reason.status === 409) {
          onSessionChanged();
          return;
        }
        setError(
          reason.code === 'invalid_credentials'
            ? 'Неверный пароль. Проверьте его и попробуйте снова.'
            : authErrorMessage(reason),
        );
      } else {
        setError(
          'Не удалось подтвердить удаление. Обновите страницу, чтобы проверить состояние аккаунта.',
        );
      }
      setPending(false);
    }
  }

  return (
    <section aria-label="Удаление аккаунта" className="space-y-3 border-t border-slate-200 pt-5">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        disabled={pending}
        className="font-semibold text-red-800 underline underline-offset-2 focus-visible:outline-2"
        onClick={() => {
          setError(undefined);
          setOpen(!open);
        }}
      >
        Удалить аккаунт
      </button>
      {open && (
        <form method="post" className="space-y-3" onSubmit={submit}>
          <p className="break-words">
            Аккаунт <strong className="break-all">{user.email}</strong>, профили поиска, история,
            отклики и заметки будут удалены без возможности восстановления. Все сеансы завершатся.
          </p>
          <label className="block space-y-1">
            <span className="block">Текущий пароль</span>
            <input
              className={authInputClass}
              type="password"
              name="password"
              autoComplete="current-password"
              maxLength={AUTH_PASSWORD_MAX_LENGTH}
              required
              readOnly={pending}
              aria-describedby={error ? 'delete-account-error' : undefined}
            />
          </label>
          {error && (
            <p id="delete-account-error" role="alert" className="text-sm text-red-800">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={pending}
              className="rounded-lg border border-slate-400 px-4 py-2 focus-visible:outline-2"
              onClick={() => {
                setOpen(false);
                setError(undefined);
                trigger.current?.focus();
              }}
            >
              Отмена
            </button>
            <button
              disabled={pending}
              type="submit"
              className="rounded-lg bg-red-800 px-4 py-2 font-semibold text-white hover:bg-red-900 focus-visible:outline-2 disabled:opacity-60"
            >
              {pending ? 'Удаляем аккаунт…' : 'Удалить навсегда'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
