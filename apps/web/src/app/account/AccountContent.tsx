'use client';

import { AccountSession } from '../../features/auth/components/AccountSession';
import { SearchProfileSettings } from '../../features/search-profile/components/SearchProfileSettings';

export function AccountContent() {
  return (
    <AccountSession>
      {(userId, onSessionChanged, isVerified) => (
        <SearchProfileSettings
          key={userId}
          userId={userId}
          onSessionChanged={onSessionChanged}
          isSessionVerified={isVerified}
        />
      )}
    </AccountSession>
  );
}
