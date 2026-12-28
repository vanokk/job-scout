import { fetchApi } from '../../lib/api.server';

export { sessionCookieHeader } from '../../lib/api.server';

export function fetchAuthApi(action: string, init?: RequestInit): Promise<Response> {
  return fetchApi(`/auth/${action}`, init);
}
