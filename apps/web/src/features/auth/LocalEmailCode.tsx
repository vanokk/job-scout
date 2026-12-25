'use client';

import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { AuthRequestError, authErrorMessage, postAuth, readString } from './auth-client';
import { validateAuthField } from './auth-forms';
import { authButtonClass, authInputClass } from './auth-styles';
import { useAuthFormReady } from './useAuthFormReady';

export function LocalEmailCode({
  kind,
  onCode,
}: {
  kind: 'verification' | 'reset';
  onCode: (code: string) => void;
}) {
  const id = useId();
  const ready = useAuthFormReady();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string>();
  const [status, setStatus] = useState<{ text: string; isError: boolean }>();
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const invalidEmail = validateAuthField('email', email);
    setFieldError(invalidEmail);
    setStatus(undefined);
    if (invalidEmail) {
      event.currentTarget.querySelector('input')?.focus();
      return;
    }

    setPending(true);
    try {
      const result = await postAuth('local-email', { email: email.trim(), kind });
      const code = readString(result, 'token');
      if (!code) throw new Error('Missing local code');
      onCode(code);
      setStatus({ text: 'Код вставлен в форму.', isError: false });
    } catch (error) {
      const text =
        error instanceof AuthRequestError && error.status === 404
          ? 'Нет письма по этому адресу или локальная почта выключена.'
          : authErrorMessage(error);
      setStatus({ text, isError: true });
    } finally {
      setPending(false);
    }
  }

  return (
    <details className="rounded-lg border border-slate-200 p-3">
      <summary className="cursor-pointer font-medium">Локальная тестовая почта</summary>
      <form className="mt-3 space-y-2" method="post" noValidate onSubmit={handleSubmit}>
        <label htmlFor={id} className="block text-sm font-medium">
          Email получателя
        </label>
        <input
          id={id}
          name="email"
          type="email"
          autoComplete="email"
          required
          disabled={!ready}
          className={authInputClass}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setFieldError(undefined);
          }}
          aria-invalid={Boolean(fieldError)}
          aria-describedby={fieldError ? `${id}-error` : undefined}
        />
        {fieldError && (
          <p id={`${id}-error`} role="alert" className="text-sm text-red-800">
            {fieldError}
          </p>
        )}
        <button type="submit" className={authButtonClass} disabled={!ready} aria-disabled={pending}>
          {pending ? 'Загрузка…' : 'Вставить код из письма'}
        </button>
        {status && (
          <p role={status.isError ? 'alert' : 'status'} className="text-sm">
            {status.text}
          </p>
        )}
      </form>
    </details>
  );
}
