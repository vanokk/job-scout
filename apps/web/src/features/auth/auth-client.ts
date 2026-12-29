import { AuthUserSchema } from '@job-scout/shared';

type AuthAction =
  | 'register'
  | 'login'
  | 'password-reset/request'
  | 'password-reset/confirm'
  | 'logout'
  | 'delete-account'
  | 'local-email';

const sessionChangeKey = 'job-scout-session';
const recentSessionChangeLimit = 32;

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
  const recentIds: string[] = [];
  const channel = openAuthSessionChannel();

  function handleChange(id: unknown) {
    if (typeof id !== 'string' || recentIds.includes(id)) return;
    recentIds.push(id);
    if (recentIds.length > recentSessionChangeLimit) recentIds.shift();
    refreshSession();
  }

  channel?.addEventListener('message', (event: MessageEvent<unknown>) => handleChange(event.data));

  function handleStorage(event: StorageEvent) {
    if (event.key === sessionChangeKey) handleChange(event.newValue);
  }

  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener('storage', handleStorage);
    channel?.close();
  };
}

function notifyAuthSessionChange() {
  const id = crypto.getRandomValues(new Uint32Array(2)).join('-');
  const channel = openAuthSessionChannel();
  if (channel) {
    try {
      channel.postMessage(id);
    } catch {
      // Storage can still deliver the notification if posting to the channel fails.
    } finally {
      channel.close();
    }
  }

  try {
    // Either transport can deliver the same marker without sending session data.
    window.localStorage.setItem(sessionChangeKey, id);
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
  if (!response.ok) {
    const result: unknown = response.status === 204 ? undefined : await response.json();
    throw new AuthRequestError(response.status, readString(result, 'message') ?? '');
  }
  const signedIn = action === 'login' || action === 'register';
  if (
    signedIn ||
    action === 'delete-account' ||
    action === 'logout' ||
    action === 'password-reset/confirm'
  ) {
    notifyAuthSessionChange();
  }
  if (signedIn || response.status === 204) return;
  try {
    return await response.json();
  } catch (error) {
    if (action === 'password-reset/confirm') return { message: 'Пароль изменён.' };
    throw error;
  }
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
    if (error.code === 'email_unavailable') return 'Этот email уже занят. Укажите другой адрес.';
    if (error.code === 'invalid_credentials') return 'Проверьте email и пароль.';
    if (error.code === 'invalid_token')
      return 'Проверьте код и пароль. Код мог истечь или уже быть использован.';
    if (error.status === 400) return 'Проверьте введённые данные.';
  }
  return 'Не удалось выполнить запрос. Попробуйте ещё раз.';
}
