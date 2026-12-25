import { AuthTokenSchema, AuthUserSchema } from '@job-scout/shared';

const API_TIMEOUT_MS = 5_000;

export function sessionCookieHeader(value: string | undefined): Record<string, string> {
  const token = AuthTokenSchema.safeParse(value);
  return token.success ? { cookie: `job_scout_session=${token.data}` } : {};
}

export function fetchAuthApi(action: string, init?: RequestInit): Promise<Response> {
  const apiBase = process.env.API_BASE_URL ?? 'http://127.0.0.1:3001';
  return fetch(`${apiBase}/auth/${action}`, {
    ...init,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
}

export async function getAuthenticatedUser(sessionToken: string | undefined) {
  if (!AuthTokenSchema.safeParse(sessionToken).success) return null;
  const response = await fetchAuthApi('session', { headers: sessionCookieHeader(sessionToken) });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Auth API unavailable');
  const body: unknown = await response.json();
  return AuthUserSchema.parse(body);
}
