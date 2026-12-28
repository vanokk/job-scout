import { z } from 'zod';

import { ScanJobSchema } from './scan-job';
import { SearchProfileSchema } from './search-profile';

export const SCAN_ERROR_CODES = [
  'scan_expired',
  'scan_attempts_exhausted',
  'scan_lease_expired',
  'source_timeout',
  'source_error',
  'source_disabled',
  'source_handler_unavailable',
  'invalid_rss',
  'vacancy_identity_conflict',
  'invalid_scan_snapshot',
] as const;

export const ScanErrorCodeSchema = z.enum(SCAN_ERROR_CODES);
export type ScanErrorCode = z.infer<typeof ScanErrorCodeSchema>;

const VacancyResultSchema = z.strictObject({
  id: SearchProfileSchema.shape.id,
  title: z.string(),
  url: z.url({ protocol: /^https?$/ }),
  company: z.string().nullable(),
  source: z.string(),
  publishedAt: z.iso.datetime().nullable(),
  status: z.enum(['new', 'interesting', 'applied', 'rejected', 'archived']),
});

export const SearchResultsSchema = z.strictObject({
  isFixtureMode: z.boolean(),
  latestScan: ScanJobSchema.extend({
    matchedCount: z.int().nonnegative(),
    errorCode: ScanErrorCodeSchema.nullable(),
  }).nullable(),
  vacancies: z.array(VacancyResultSchema),
});

export type SearchResults = z.infer<typeof SearchResultsSchema>;
export type VacancyResult = z.infer<typeof VacancyResultSchema>;
