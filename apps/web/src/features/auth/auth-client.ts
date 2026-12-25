import { AuthUserSchema } from '@job-scout/shared';

type AuthAction =
  | 'register'
  | 'verify-email'
  | 'login'
  | 'password-reset/request'
  | 'password-reset/confirm'
  | 'logout'
  | 'local-email';

export class AuthRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export function openAuthSessionChannel(): BroadcastChannel | undefined {
  if (typeof BroadcastChannel !== 'undefined') return new BroadcastChannel('job-scout-session');
}

export async function fetchAuthSession(signal: AbortSignal) {
  const response = await fetch('/api/auth/session', {
    cache: 'no-store',
    credentials: 'same-origin',
    signal,
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Auth API unavailable');
  return AuthUserSchema.parse(await response.json());
}

export async function postAuth(
  action: AuthAction,
  data: Record<string, string> = {},
  headers?: Record<string, string>,
) {
  const response = await fetch(`/api/auth/${action}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(data),
  });
  const result: unknown = response.status === 204 ? undefined : await response.json();
  if (!response.ok) {
    throw new AuthRequestError(response.status, readString(result, 'message') ?? '');
  }
  if (action === 'login' || action === 'logout' || action === 'password-reset/confirm') {
    const channel = openAuthSessionChannel();
    channel?.postMessage(null);
    channel?.close();
  }
  return result;
}

export function readString(value: unknown, key: 'message' | 'token'): string | undefined {
  if (value === null || typeof value !== 'object') return;
  const field: unknown = Reflect.get(value, key);
  if (typeof field === 'string') return field;
}

export function authErrorMessage(error: unknown): string {
  if (error instanceof AuthRequestError) {
    if (error.status === 429) return 'Слишком много попыток. Попробуйте через минуту.';
    if (error.status === 403) return 'Запрос отклонён. Откройте JobScout по настроенному адресу.';
    if (error.code === 'invalid_credentials')
      return 'Проверьте email и пароль. Email должен быть подтверждён.';
    if (error.code === 'invalid_token')
      return 'Проверьте код и пароль. Код мог истечь или уже быть использован.';
    if (error.status === 400) return 'Проверьте введённые данные.';
  }
  return 'Не удалось выполнить запрос. Попробуйте ещё раз.';
}
