import { SearchProfileSnapshotSchema } from '@job-scout/shared';
import { expect, test } from 'vitest';

import { createSearchProfileSnapshot } from '../../../../apps/api/src/search-profile/search-profile-snapshot';

const original = {
  version: 1,
  criteria: { role: 'Backend', requiredTechnologies: ['C++'], excludedKeywords: ['Senior'] },
  sources: ['dou', 'djinni'],
  globalExclusions: { excludedCompanies: [] },
};

test('creates a frozen value independent of the stored profile and compatible with JSON', () => {
  const profile = {
    id: '42',
    criteria: { role: 'Backend', requiredTechnologies: ['C++'], excludedKeywords: ['Senior'] },
    enabledSources: ['dou', 'djinni'],
  };
  const snapshot = createSearchProfileSnapshot(profile);
  profile.criteria.role = 'Frontend';
  profile.criteria.requiredTechnologies.push('JavaScript');
  profile.criteria.excludedKeywords.length = 0;
  profile.enabledSources.pop();
  expect(snapshot).toEqual(original);
  expect(Object.isFrozen(snapshot)).toBe(true);
  expect(Object.isFrozen(snapshot.criteria.requiredTechnologies)).toBe(true);
  expect(Object.isFrozen(snapshot.sources)).toBe(true);
  expect(Object.isFrozen(snapshot.globalExclusions.excludedCompanies)).toBe(true);
  expect(SearchProfileSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)))).toEqual(original);
  expect(SearchProfileSnapshotSchema.safeParse({ ...snapshot, version: 2 }).success).toBe(false);
});
