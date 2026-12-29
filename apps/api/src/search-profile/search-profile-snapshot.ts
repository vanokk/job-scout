import { SearchProfileSnapshotSchema } from '@job-scout/shared';
import type { SearchProfile, SearchProfileSnapshot } from '@job-scout/shared';

import { BOTH_FIXTURES_MODE, DOU_FIXTURE_MODE } from '../rss/rss-mode';
import type { FixtureMode } from '../rss/rss-mode';

export function createSearchProfileSnapshot(
  profile: SearchProfile,
  mode?: FixtureMode,
): SearchProfileSnapshot {
  return SearchProfileSnapshotSchema.parse({
    ...(mode
      ? { version: mode === BOTH_FIXTURES_MODE ? 4 : mode === DOU_FIXTURE_MODE ? 2 : 3, mode }
      : { version: 1 }),
    criteria: profile.criteria,
    sources: profile.enabledSources,
    globalExclusions: { excludedCompanies: [] },
  });
}
