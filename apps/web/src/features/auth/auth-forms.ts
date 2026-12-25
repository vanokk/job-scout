import {
  AUTH_PASSWORD_MAX_LENGTH,
  AUTH_PASSWORD_MIN_LENGTH,
  AuthEmailSchema,
  AuthPasswordSchema,
  AuthTokenSchema,
} from '@job-scout/shared';
import type { InputHTMLAttributes } from 'react';

export type AuthFieldName = 'email' | 'password' | 'token';
type AuthField = {
  name: AuthFieldName;
  label: string;
  type: 'text' | 'email' | 'password';
  autoComplete: InputHTMLAttributes<HTMLInputElement>['autoComplete'];
  hint?: string;
};

const email: AuthField = { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' };
const password: AuthField = {
  name: 'password',
  label: 'Пароль',
  type: 'password',
  autoComplete: 'current-password',
};
const newPassword: AuthField = {
  ...password,
  autoComplete: 'new-password',
  hint: `От ${AUTH_PASSWORD_MIN_LENGTH} до ${AUTH_PASSWORD_MAX_LENGTH} символов.`,
};
const token: AuthField = {
  name: 'token',
  label: 'Код из письма',
  type: 'text',
  autoComplete: 'off',
};

type AuthFormConfig = {
  title: string;
  submit: string;
  fields: AuthField[];
  links: { href: string; label: string }[];
  inboxKind?: 'verification' | 'reset';
  successLink?: { href: string; label: string };
};

const loginLink = { href: '/login', label: 'Войти' };
const verificationLink = { href: '/verify-email', label: 'Подтвердить email' };
const resetRequestLink = { href: '/password-reset', label: 'Сбросить пароль' };
const resetLink = { href: '/password-reset/confirm', label: 'Уже есть код сброса' };

export const authForms: Record<AuthFormAction, AuthFormConfig> = {
  register: {
    title: 'Регистрация',
    submit: 'Зарегистрироваться',
    fields: [email, newPassword],
    links: [loginLink, verificationLink],
    successLink: verificationLink,
  },
  'verify-email': {
    title: 'Подтверждение email',
    submit: 'Подтвердить email',
    fields: [token, password],
    links: [loginLink, { href: '/register', label: 'Зарегистрироваться заново' }],
    inboxKind: 'verification',
    successLink: loginLink,
  },
  login: {
    title: 'Вход',
    submit: 'Войти',
    fields: [email, password],
    links: [{ href: '/register', label: 'Создать аккаунт' }, verificationLink, resetRequestLink],
  },
  'password-reset/request': {
    title: 'Сброс пароля',
    submit: 'Запросить код',
    fields: [email],
    links: [loginLink, resetLink],
    successLink: resetLink,
  },
  'password-reset/confirm': {
    title: 'Новый пароль',
    submit: 'Сохранить новый пароль',
    fields: [token, { ...newPassword, label: 'Новый пароль' }],
    links: [loginLink, { href: '/password-reset', label: 'Запросить новый код' }],
    inboxKind: 'reset',
    successLink: loginLink,
  },
};

export type AuthFormAction =
  'register' | 'verify-email' | 'login' | 'password-reset/request' | 'password-reset/confirm';

export function validateAuthField(name: AuthFieldName, value: string): string | undefined {
  if (name === 'email' && !AuthEmailSchema.safeParse(value).success)
    return 'Введите корректный email.';
  if (name === 'token' && !AuthTokenSchema.safeParse(value).success)
    return 'Вставьте код из письма целиком.';
  if (name === 'password' && !AuthPasswordSchema.safeParse(value).success) {
    return `Введите пароль длиной от ${AUTH_PASSWORD_MIN_LENGTH} до ${AUTH_PASSWORD_MAX_LENGTH} символов.`;
  }
}
