import { SEARCH_PROFILE_OWNER_HEADER, SearchResultsSchema } from '@job-scout/shared';
import type { SearchResultsQuery } from '@job-scout/shared';

import { SessionChanged } from '../../lib/session-changed';

export function searchResultsParams({ page, status, source }: SearchResultsQuery) {
  const params = new URLSearchParams();
  if (page > 1) params.set('page', String(page));
  if (status) params.set('status', status);
  if (source) params.set('source', source);
  return params;
}

export async function fetchSearchResults(
  userId: string,
  query: SearchResultsQuery,
  signal: AbortSignal,
) {
  const params = searchResultsParams(query).toString();
  const url = params ? `/api/search-results?${params}` : '/api/search-results';
  const response = await fetch(url, {
    headers: { [SEARCH_PROFILE_OWNER_HEADER]: userId },
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (response.status === 401 || response.status === 409) throw new SessionChanged();
  if (!response.ok) throw new Error('Search results API unavailable');
  return SearchResultsSchema.parse(await response.json());
}
