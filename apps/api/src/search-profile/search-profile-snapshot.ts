import { SearchProfileSnapshotSchema } from '@job-scout/shared';
import type { SearchProfile, SearchProfileSnapshot } from '@job-scout/shared';

export function createSearchProfileSnapshot(profile: SearchProfile): SearchProfileSnapshot {
  return SearchProfileSnapshotSchema.parse({
    version: 1,
    criteria: profile.criteria,
    sources: profile.enabledSources,
    globalExclusions: { excludedCompanies: [] },
  });
}
