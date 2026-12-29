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

export const VACANCY_NOTE_MAX_LENGTH = 2000;
const MAX_UNSIGNED_BIGINT = '18446744073709551615';

export const VacancyStatusSchema = z.enum([
  'new',
  'interesting',
  'applied',
  'rejected',
  'archived',
]);
export const VacancyIdSchema = SearchProfileSchema.shape.id.refine(
  (id) => id.length < MAX_UNSIGNED_BIGINT.length || id <= MAX_UNSIGNED_BIGINT,
);
export const VacancyTrackingUpdateSchema = z
  .strictObject({
    status: VacancyStatusSchema.optional(),
    note: z
      .string()
      .refine((note) => note.length <= VACANCY_NOTE_MAX_LENGTH)
      .transform((note) => (note.trim() ? note : null))
      .nullable()
      .optional(),
  })
  .refine(({ status, note }) => status !== undefined || note !== undefined);

export const VacancyTrackingSchema = z.strictObject({
  id: VacancyIdSchema,
  status: VacancyStatusSchema,
  note: z.string().nullable(),
  appliedAt: z.iso.datetime().nullable(),
});

export type VacancyStatus = z.infer<typeof VacancyStatusSchema>;
export type VacancyTrackingUpdate = z.infer<typeof VacancyTrackingUpdateSchema>;
export type VacancyTracking = z.infer<typeof VacancyTrackingSchema>;

const SourceCodeSchema = z.string().min(1).max(32);

export const SEARCH_RESULTS_PAGE_SIZE = 50;
export const SCAN_HISTORY_LIMIT = 10;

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

const VacancyResultSchema = VacancyTrackingSchema.extend({
  title: z.string(),
  url: z.url({ protocol: /^https?$/ }),
  company: z.string().nullable(),
  source: z.string(),
  publishedAt: z.iso.datetime().nullable(),
});

const LatestScanSchema = ScanJobSchema.extend({
  matchedCount: z.int().nonnegative(),
  errorCode: ScanErrorCodeSchema.nullable(),
});

const ScanHistoryEntrySchema = LatestScanSchema.extend({
  createdAt: z.iso.datetime(),
  foundCount: z.int().nonnegative(),
  newCount: z.int().nonnegative(),
});

export const SearchResultsSchema = z.strictObject({
  isFixtureMode: z.boolean(),
  latestScan: LatestScanSchema.nullable(),
  scanHistory: z.array(ScanHistoryEntrySchema).max(SCAN_HISTORY_LIMIT),
  hasActiveScans: z.boolean(),
  vacancies: z.array(VacancyResultSchema),
  hasNextPage: z.boolean(),
  sources: z.array(z.strictObject({ code: SourceCodeSchema, name: z.string() })),
});

export type SearchResults = z.infer<typeof SearchResultsSchema>;
export type ScanHistoryEntry = z.infer<typeof ScanHistoryEntrySchema>;
export type VacancyResult = z.infer<typeof VacancyResultSchema>;
