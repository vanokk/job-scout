'use client';

import { LOCAL_INBOX_KEY_HEADER } from '@job-scout/shared';
import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { AuthRequestError, authErrorMessage, postAuth, readString } from '../auth-client';
import { validateAuthField } from '../auth-forms';
import { authButtonClass, authInputClass } from '../auth-styles';
import { useAuthFormReady } from '../useAuthFormReady';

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
  const [keyError, setKeyError] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError: boolean }>();
  const [pending, setPending] = useState(false);
  const keyInputRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const keyInput = keyInputRef.current;
    if (pending || !keyInput) return;
    const key = keyInput.value.trim();
    const invalidEmail = validateAuthField('email', email);
    setFieldError(invalidEmail);
    setKeyError(!key);
    setStatus(undefined);
    if (invalidEmail) {
      event.currentTarget.querySelector<HTMLInputElement>('input[name="email"]')?.focus();
      return;
    }
    if (!key) {
      keyInput.focus();
      return;
    }

    setPending(true);
    keyInput.value = '';
    try {
      const result = await postAuth(
        'local-email',
        { email: email.trim(), kind },
        { [LOCAL_INBOX_KEY_HEADER]: key },
      );
      const code = readString(result, 'token');
      if (!code) throw new Error('Missing local code');
      onCode(code);
      setStatus({ text: 'Код вставлен в форму.', isError: false });
    } catch (error) {
      const text =
        error instanceof AuthRequestError && error.status === 404
          ? 'Письмо недоступно. Проверьте адрес, ключ и настройки локальной почты.'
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
        <label htmlFor={`${id}-key`} className="block text-sm font-medium">
          Ключ локальной почты
        </label>
        <input
          ref={keyInputRef}
          id={`${id}-key`}
          type="password"
          autoComplete="off"
          required
          disabled={!ready}
          className={authInputClass}
          onChange={() => setKeyError(false)}
          aria-invalid={keyError}
          aria-describedby={keyError ? `${id}-key-error` : undefined}
        />
        {keyError && (
          <p id={`${id}-key-error`} role="alert" className="text-sm text-red-800">
            Введите ключ локальной почты.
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
