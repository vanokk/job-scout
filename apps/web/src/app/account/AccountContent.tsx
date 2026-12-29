'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';

import { AccountSession } from '../../features/auth/components/AccountSession';
import { SearchProfileSettings } from '../../features/search-profile/components/SearchProfileSettings';
import { SearchResults } from '../../features/search-results/SearchResults';

import { useSearchResults } from '../../features/search-results/useSearchResults';

export function AccountContent() {
  return (
    <AccountSession>
      {(userId, onSessionChanged, isVerified) => (
        <AccountSearch
          key={userId}
          userId={userId}
          onSessionChanged={onSessionChanged}
          isSessionVerified={isVerified}
        />
      )}
    </AccountSession>
  );
}

function AccountSearch({
  userId,
  onSessionChanged,
  isSessionVerified,
}: {
  userId: string;
  onSessionChanged: () => void;
  isSessionVerified: boolean;
}) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <AccountSearchContent {...{ userId, onSessionChanged, isSessionVerified }} />
    </QueryClientProvider>
  );
}

function AccountSearchContent({
  userId,
  onSessionChanged,
  isSessionVerified,
}: {
  userId: string;
  onSessionChanged: () => void;
  isSessionVerified: boolean;
}) {
  const state = useSearchResults(userId, isSessionVerified);
  return (
    <>
      <SearchProfileSettings
        userId={userId}
        onSessionChanged={onSessionChanged}
        isSessionVerified={isSessionVerified}
        hasActiveScans={state.results.data?.hasActiveScans === true}
      />
      <SearchResults
        userId={userId}
        onSessionChanged={onSessionChanged}
        isSessionVerified={isSessionVerified}
        state={state}
      />
    </>
  );
}
