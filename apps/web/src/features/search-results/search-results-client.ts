import { SEARCH_PROFILE_OWNER_HEADER, SearchResultsSchema } from '@job-scout/shared';

import { ProfileSessionChanged } from '../search-profile/search-profile-client';

export function searchResultsKey(userId: string) {
  return ['search-results', userId] as const;
}

export async function fetchSearchResults(userId: string, signal: AbortSignal) {
  const response = await fetch('/api/search-results', {
    headers: { [SEARCH_PROFILE_OWNER_HEADER]: userId },
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (response.status === 401 || response.status === 409) throw new ProfileSessionChanged();
  if (!response.ok) throw new Error('Search results API unavailable');
  return SearchResultsSchema.parse(await response.json());
}
