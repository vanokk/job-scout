import { AuthTokenSchema } from '@job-scout/shared';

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
