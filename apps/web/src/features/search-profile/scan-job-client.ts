import {
  SCAN_IDEMPOTENCY_HEADER,
  SEARCH_PROFILE_OWNER_HEADER,
  StartScanResponseSchema,
} from '@job-scout/shared';

import { ProfileSessionChanged } from './search-profile-client';

export async function startScanJob(
  userId: string,
  profileId: string,
  key: string,
  signal: AbortSignal,
) {
  const response = await fetch('/api/scan-jobs', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [SEARCH_PROFILE_OWNER_HEADER]: userId,
      [SCAN_IDEMPOTENCY_HEADER]: key,
    },
    body: JSON.stringify({ searchProfileId: profileId }),
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (response.status === 401) throw new ProfileSessionChanged();
  if (response.status === 404) return 'profile_unavailable';
  if (response.status === 429) return 'rate_limited';
  if (response.status === 409) {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && 'message' in body) {
      if (body.message === 'session_changed') throw new ProfileSessionChanged();
      if (body.message === 'scan_sources_unavailable') return 'sources_unavailable';
      if (body.message === 'idempotency_key_conflict') return 'key_conflict';
    }
  }
  if (!response.ok) throw new Error('Scan job API unavailable');
  StartScanResponseSchema.parse(await response.json());
  return 'started';
}
