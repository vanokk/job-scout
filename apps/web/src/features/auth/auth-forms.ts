import {
  AUTH_FULL_NAME_MAX_LENGTH,
  AUTH_PASSWORD_MAX_LENGTH,
  AUTH_PASSWORD_MIN_LENGTH,
  AuthEmailSchema,
  AuthFullNameSchema,
  AuthPasswordSchema,
  AuthTokenSchema,
} from '@job-scout/shared';
import type { InputHTMLAttributes } from 'react';

export type AuthFieldName = 'fullName' | 'email' | 'password' | 'confirmPassword' | 'token';
type AuthField = {
  name: AuthFieldName;
  label: string;
  type: 'text' | 'email' | 'password';
  autoComplete: InputHTMLAttributes<HTMLInputElement>['autoComplete'];
  hint?: string;
};

const fullName: AuthField = {
  name: 'fullName',
  label: 'Полное имя',
  type: 'text',
  autoComplete: 'name',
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
const confirmPassword: AuthField = {
  name: 'confirmPassword',
  label: 'Подтверждение пароля',
  type: 'password',
  autoComplete: 'new-password',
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
  showResetInbox?: boolean;
  successLink?: { href: string; label: string };
};

const loginLink = { href: '/login', label: 'Войти' };
const resetRequestLink = { href: '/password-reset', label: 'Сбросить пароль' };
const resetLink = { href: '/password-reset/confirm', label: 'Уже есть код сброса' };

export const authForms: Record<AuthFormAction, AuthFormConfig> = {
  register: {
    title: 'Регистрация',
    submit: 'Зарегистрироваться',
    fields: [fullName, email, newPassword, confirmPassword],
    links: [loginLink],
  },
  login: {
    title: 'Вход',
    submit: 'Войти',
    fields: [email, password],
    links: [{ href: '/register', label: 'Создать аккаунт' }, resetRequestLink],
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
    showResetInbox: true,
    successLink: loginLink,
  },
};

export type AuthFormAction =
  'register' | 'login' | 'password-reset/request' | 'password-reset/confirm';

export function validateAuthField(
  name: AuthFieldName,
  value: string,
  password?: string,
): string | undefined {
  if (name === 'fullName' && !AuthFullNameSchema.safeParse(value).success)
    return `Введите полное имя длиной до ${AUTH_FULL_NAME_MAX_LENGTH} символов.`;
  if (name === 'confirmPassword' && value !== password) return 'Пароли не совпадают.';
  if (name === 'email' && !AuthEmailSchema.safeParse(value).success)
    return 'Введите корректный email.';
  if (name === 'token' && !AuthTokenSchema.safeParse(value).success)
    return 'Вставьте код из письма целиком.';
  if (name === 'password' && !AuthPasswordSchema.safeParse(value).success) {
    return `Введите пароль длиной от ${AUTH_PASSWORD_MIN_LENGTH} до ${AUTH_PASSWORD_MAX_LENGTH} символов.`;
  }
}
