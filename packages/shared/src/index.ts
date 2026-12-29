import { z } from 'zod';

export const HealthResponseSchema = z.strictObject({
  status: z.literal('ok'),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export {
  AUTH_FULL_NAME_MAX_LENGTH,
  AUTH_PASSWORD_MIN_LENGTH,
  AUTH_PASSWORD_MAX_LENGTH,
  LOCAL_INBOX_KEY_HEADER,
  AuthEmailSchema,
  AuthFullNameSchema,
  AuthPasswordSchema,
  AuthTokenSchema,
  AuthEmailRequestSchema,
  AuthCredentialsSchema,
  AuthRegistrationSchema,
  AuthTokenAndPasswordSchema,
  AuthDeleteAccountSchema,
  AuthUserSchema,
} from './auth';

export {
  SEARCH_PROFILE_OWNER_HEADER,
  SEARCH_ROLE_MAX_LENGTH,
  SEARCH_TERM_MAX_LENGTH,
  SEARCH_TERM_LIMIT,
  normalizeSearchText,
  SearchCriteriaSchema,
  SearchProfileResponseSchema,
  SearchProfileSchema,
  SearchProfileSnapshotSchema,
  SearchTermListSchema,
} from './search-profile';
export type { SearchCriteria, SearchProfile, SearchProfileSnapshot } from './search-profile';

export {
  SCAN_IDEMPOTENCY_HEADER,
  ScanIdempotencyKeySchema,
  StartScanSchema,
  StartScanResponseSchema,
} from './scan-job';
export type { ScanJob } from './scan-job';

export { normalizeVacancyUrl } from './normalize-vacancy-url';
export {
  SCAN_HISTORY_LIMIT,
  SEARCH_RESULTS_PAGE_SIZE,
  VACANCY_NOTE_MAX_LENGTH,
  ScanErrorCodeSchema,
  SearchResultsQuerySchema,
  SearchResultsSchema,
  VacancyIdSchema,
  VacancyStatusSchema,
  VacancyTrackingSchema,
  VacancyTrackingUpdateSchema,
} from './search-results';
export type {
  ScanErrorCode,
  ScanHistoryEntry,
  SearchResults,
  SearchResultsQuery,
  VacancyResult,
  VacancyStatus,
  VacancyTracking,
  VacancyTrackingUpdate,
} from './search-results';
