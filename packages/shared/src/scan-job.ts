import { z } from 'zod';

import { SearchProfileSchema } from './search-profile';

export const SCAN_IDEMPOTENCY_HEADER = 'idempotency-key';
export const ScanIdempotencyKeySchema = z.uuidv4();
const ScanProfileIdSchema = SearchProfileSchema.shape.id.refine(
  (id) => id.length < 20 || id <= '18446744073709551615',
);
export const StartScanSchema = z.strictObject({ searchProfileId: ScanProfileIdSchema });

export const ScanJobSchema = z.strictObject({
  id: SearchProfileSchema.shape.id,
  status: z.enum(['queued', 'running', 'completed', 'partial_failed', 'failed']),
});

export const StartScanResponseSchema = z.strictObject({ job: ScanJobSchema });
export type ScanJob = z.infer<typeof ScanJobSchema>;
