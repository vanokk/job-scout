'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { LocalEmailCode } from './LocalEmailCode';
import { AuthRequestError, authErrorMessage, postAuth, readString } from '../auth-client';
import { authForms, validateAuthField } from '../auth-forms';
import type { AuthFieldName, AuthFormAction } from '../auth-forms';
import { authButtonClass, authInputClass, authLinkClass } from '../auth-styles';
import { useAuthFormReady } from '../useAuthFormReady';

type FieldValues = Partial<Record<AuthFieldName, string>>;

export function AuthForm({
  action,
  showLocalEmail,
}: {
  action: AuthFormAction;
  showLocalEmail: boolean;
}) {
  const config = authForms[action];
  const ready = useAuthFormReady();
  const [values, setValues] = useState<Omit<FieldValues, 'confirmPassword'>>({});
  const [errors, setErrors] = useState<FieldValues>({});
  const [notice, setNotice] = useState<{ text: string; isError: boolean }>();
  const [pending, setPending] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  const successLink = notice && !notice.isError ? config.successLink : undefined;

  function setField(name: AuthFieldName, value: string) {
    setErrors((current) => ({ ...current, [name]: undefined }));
    if (name !== 'confirmPassword') setValues((current) => ({ ...current, [name]: value }));
  }

  function focusField(name: string) {
    requestAnimationFrame(() => {
      const input = formRef.current?.elements.namedItem(`auth-${name}`);
      if (input instanceof HTMLInputElement) input.focus();
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const formErrors: FieldValues = {};
    const data: Record<string, string> = {};
    for (const { name, type } of config.fields) {
      const rawValue =
        (name === 'confirmPassword' ? confirmPasswordRef.current?.value : values[name]) ?? '';
      const value = type === 'password' ? rawValue : rawValue.trim();
      if (name !== 'confirmPassword') data[name] = value;
      const error = validateAuthField(name, value, values.password);
      if (error) formErrors[name] = error;
    }

    setErrors(formErrors);
    setNotice(undefined);
    const [firstError] = Object.keys(formErrors);
    if (firstError) {
      focusField(firstError);
      return;
    }

    setPending(true);
    try {
      const result = await postAuth(action, data);
      setValues({});
      if (action === 'login' || action === 'register') {
        // A full navigation discards the router cache from before the session changed.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign('/account');
        return;
      }
      setNotice({ text: readString(result, 'message') ?? 'Готово.', isError: false });
    } catch (error) {
      if (
        action === 'password-reset/confirm' &&
        error instanceof AuthRequestError &&
        error.code === 'invalid_token'
      ) {
        setErrors({ token: 'Код недействителен, уже использован или истёк.' });
        focusField('token');
      } else {
        setNotice({ text: authErrorMessage(error), isError: true });
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <form ref={formRef} method="post" noValidate onSubmit={handleSubmit} className="space-y-4">
        {config.fields.map(({ name, label, type, autoComplete, hint }) => {
          const error = errors[name];
          const description = error ? `auth-${name}-error` : hint ? `auth-${name}-hint` : undefined;
          return (
            <div key={name} className="space-y-1">
              <label htmlFor={`auth-${name}`} className="block text-sm font-medium">
                {label}
              </label>
              <input
                ref={name === 'confirmPassword' ? confirmPasswordRef : undefined}
                id={`auth-${name}`}
                name={name === 'confirmPassword' ? undefined : name}
                type={type}
                autoComplete={autoComplete}
                autoCapitalize={name === 'fullName' ? 'words' : 'none'}
                spellCheck={false}
                required
                disabled={!ready}
                className={authInputClass}
                aria-invalid={Boolean(error)}
                aria-describedby={description}
                value={name === 'confirmPassword' ? undefined : (values[name] ?? '')}
                onChange={(event) => setField(name, event.target.value)}
              />
              {hint && (
                <p id={`auth-${name}-hint`} className="text-sm text-slate-600">
                  {hint}
                </p>
              )}
              {error && (
                <p id={`auth-${name}-error`} role="alert" className="text-sm text-red-800">
                  {error}
                </p>
              )}
            </div>
          );
        })}
        <button type="submit" className={authButtonClass} disabled={!ready} aria-disabled={pending}>
          {pending ? 'Отправка…' : config.submit}
        </button>
        {notice && (
          <div className={notice.isError ? 'text-sm text-red-800' : 'text-sm text-slate-800'}>
            <p role={notice.isError ? 'alert' : 'status'}>{notice.text}</p>
            {successLink && (
              <Link href={successLink.href} className={authLinkClass}>
                {successLink.label}
              </Link>
            )}
          </div>
        )}
      </form>
      {showLocalEmail && config.showResetInbox && (
        <LocalEmailCode
          onCode={(code) => {
            setField('token', code);
            focusField('token');
          }}
        />
      )}
      <nav aria-label="Действия с аккаунтом" className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {config.links
          .filter(({ href }) => href !== successLink?.href)
          .map(({ href, label }) => (
            <Link key={href} href={href} className={authLinkClass}>
              {label}
            </Link>
          ))}
      </nav>
    </>
  );
}
