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

const VacancyStatusSchema = z.enum(['new', 'interesting', 'applied', 'rejected', 'archived']);
const SourceCodeSchema = z.string().min(1).max(32);

export const SEARCH_RESULTS_PAGE_SIZE = 50;

export const SearchResultsQuerySchema = z.strictObject({
  page: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.int().max(Math.floor(Number.MAX_SAFE_INTEGER / SEARCH_RESULTS_PAGE_SIZE)))
    .optional()
    .transform((page) => page ?? 1),
  status: VacancyStatusSchema.optional(),
  source: SourceCodeSchema.optional(),
});

export type SearchResultsQuery = z.infer<typeof SearchResultsQuerySchema>;

const VacancyResultSchema = z.strictObject({
  id: SearchProfileSchema.shape.id,
  title: z.string(),
  url: z.url({ protocol: /^https?$/ }),
  company: z.string().nullable(),
  source: z.string(),
  publishedAt: z.iso.datetime().nullable(),
  status: VacancyStatusSchema,
});

export const SearchResultsSchema = z.strictObject({
  isFixtureMode: z.boolean(),
  latestScan: ScanJobSchema.extend({
    matchedCount: z.int().nonnegative(),
    errorCode: ScanErrorCodeSchema.nullable(),
  }).nullable(),
  vacancies: z.array(VacancyResultSchema),
  hasNextPage: z.boolean(),
  sources: z.array(z.strictObject({ code: SourceCodeSchema, name: z.string() })),
});

export type SearchResults = z.infer<typeof SearchResultsSchema>;
export type VacancyResult = z.infer<typeof VacancyResultSchema>;
