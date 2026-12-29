import { SearchResultsQuerySchema } from '@job-scout/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';

import { searchResultsKey } from '../../lib/search-results-query-key';
import { fetchSearchResults } from './search-results-client';

export function useSearchResults(userId: string, isSessionVerified: boolean) {
  const searchParams = useSearchParams();
  const parsed = SearchResultsQuerySchema.safeParse({
    page: searchParams.get('page') ?? undefined,
    status: searchParams.get('status') ?? undefined,
    source: searchParams.get('source') ?? undefined,
  });
  const query = parsed.data ?? { page: 1 };

  const results = useQuery({
    queryKey: [...searchResultsKey(userId), query],
    queryFn: ({ signal }) => fetchSearchResults(userId, query, signal),
    enabled: isSessionVerified,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) => (state.data?.hasActiveScans ? 5000 : false),
    retry: false,
  });
  return { query, results };
}
