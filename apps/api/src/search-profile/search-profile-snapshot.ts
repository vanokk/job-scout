import { SearchProfileSnapshotSchema } from '@job-scout/shared';
import type { SearchProfile, SearchProfileSnapshot } from '@job-scout/shared';

export function createSearchProfileSnapshot(
  profile: SearchProfile,
  isFixture = false,
): SearchProfileSnapshot {
  return SearchProfileSnapshotSchema.parse({
    ...(isFixture ? { version: 2, mode: 'dou_fixture' } : { version: 1 }),
    criteria: profile.criteria,
    sources: profile.enabledSources,
    globalExclusions: { excludedCompanies: [] },
  });
}
