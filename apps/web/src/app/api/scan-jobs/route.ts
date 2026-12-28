import { SCAN_IDEMPOTENCY_HEADER } from '@job-scout/shared';
import type { NextRequest } from 'next/server';

import { proxyProfileApi } from '../../../lib/profile-api.server';

export function POST(request: NextRequest): Promise<Response> {
  return proxyProfileApi(request, '/scan-jobs', 'scan_jobs_unavailable', [SCAN_IDEMPOTENCY_HEADER]);
}
