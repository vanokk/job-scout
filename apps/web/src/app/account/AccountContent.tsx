'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';

import { AccountSession } from '../../features/auth/components/AccountSession';
import { SearchProfileSettings } from '../../features/search-profile/components/SearchProfileSettings';
import { SearchResults } from '../../features/search-results/SearchResults';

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
      <SearchProfileSettings
        userId={userId}
        onSessionChanged={onSessionChanged}
        isSessionVerified={isSessionVerified}
      />
      <SearchResults
        userId={userId}
        onSessionChanged={onSessionChanged}
        isSessionVerified={isSessionVerified}
      />
    </QueryClientProvider>
  );
}
