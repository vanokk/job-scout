import type { NextRequest } from 'next/server';

import { proxyProfileApi } from '../../../lib/profile-api.server';

export function GET(request: NextRequest): Promise<Response> {
  return proxyProfileApi(
    request,
    `/search-results${request.nextUrl.search}`,
    'search_results_unavailable',
  );
}
