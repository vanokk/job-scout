import { SEARCH_PROFILE_OWNER_HEADER, SearchProfileResponseSchema } from '@job-scout/shared';
import type { SearchCriteria, SearchProfile } from '@job-scout/shared';

import { SessionChanged } from '../../lib/session-changed';

export function fetchSearchProfile(userId: string, signal: AbortSignal) {
  return requestSearchProfile(userId, { signal });
}

export async function saveSearchProfile(
  userId: string,
  criteria: SearchCriteria,
  signal: AbortSignal,
): Promise<SearchProfile> {
  const profile = await requestSearchProfile(userId, {
    method: 'PUT',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(criteria),
  });
  if (profile === null) throw new Error('Empty search profile save response');
  return profile;
}

async function requestSearchProfile(
  userId: string,
  init: RequestInit,
): Promise<SearchProfile | null> {
  const headers = new Headers(init.headers);
  headers.set(SEARCH_PROFILE_OWNER_HEADER, userId);
  const response = await fetch('/api/search-profile', {
    ...init,
    headers,
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (response.status === 401 || response.status === 409) throw new SessionChanged();
  if (!response.ok) throw new Error('Search profile API unavailable');
  return SearchProfileResponseSchema.parse(await response.json()).profile;
}
