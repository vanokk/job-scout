import { SearchResultsSchema } from '@job-scout/shared';
import { expect, test } from 'vitest';

const scan = { id: '10', status: 'partial_failed', matchedCount: 1, errorCode: 'source_timeout' };
const entry = { ...scan, createdAt: '2026-01-02T03:04:05.001Z', foundCount: 2, newCount: 0 };
const emptyResults = {
  isFixtureMode: false,
  latestScan: null,
  scanHistory: [],
  vacancies: [],
  hasNextPage: false,
  sources: [],
};

test('accepts empty results and a ten-entry scan history with the existing latest scan shape', () => {
  expect(SearchResultsSchema.parse(emptyResults)).toEqual(emptyResults);
  const results = {
    ...emptyResults,
    latestScan: scan,
    scanHistory: Array.from({ length: 10 }, (_, index) => ({ ...entry, id: String(10 - index) })),
  };
  expect(SearchResultsSchema.parse(results)).toEqual(results);
  expect(
    SearchResultsSchema.safeParse({ ...results, scanHistory: [...results.scanHistory, entry] })
      .success,
  ).toBe(false);
});

test.each([
  { createdAt: '2026-01-02 03:04:05' },
  { foundCount: -1 },
  { matchedCount: 1.5 },
  { newCount: '0' },
  { errorCode: 'database_password' },
  { errorMessage: 'Private details' },
])('rejects invalid or private scan history fields %j', (update) => {
  expect(
    SearchResultsSchema.safeParse({ ...emptyResults, scanHistory: [{ ...entry, ...update }] })
      .success,
  ).toBe(false);
});
