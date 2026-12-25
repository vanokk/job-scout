import { AuthUserSchema } from '@job-scout/shared';

type AuthAction =
  | 'register'
  | 'verify-email'
  | 'login'
  | 'password-reset/request'
  | 'password-reset/confirm'
  | 'logout'
  | 'local-email';

const sessionChangeKey = 'job-scout-session';
const storageFallbackPrefix = 'storage:';

export class AuthRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function openAuthSessionChannel(): BroadcastChannel | undefined {
  if (typeof BroadcastChannel !== 'function') return;
  try {
    return new BroadcastChannel(sessionChangeKey);
  } catch {
    // The browser may restrict access to BroadcastChannel.
  }
}

export function subscribeToAuthSessionChanges(refreshSession: () => void): () => void {
  const channel = openAuthSessionChannel();
  channel?.addEventListener('message', refreshSession);

  function handleStorage(event: StorageEvent) {
    if (event.key !== sessionChangeKey || event.newValue === null) return;
    // When both windows have a channel, it already delivers the notification.
    if (!channel || event.newValue.startsWith(storageFallbackPrefix)) refreshSession();
  }

  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener('storage', handleStorage);
    channel?.close();
  };
}

function notifyAuthSessionChange() {
  const channel = openAuthSessionChannel();
  if (channel) {
    channel.postMessage(null);
    channel.close();
  }

  try {
    // Other windows may lack a channel. A changed marker notifies them without session data.
    const transport = channel ? 'broadcast:' : storageFallbackPrefix;
    window.localStorage.setItem(sessionChangeKey, `${transport}${Math.random()}`);
  } catch {
    // Storage can be blocked. Focus and visibility changes still revalidate the session.
  }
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
    notifyAuthSessionChange();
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
