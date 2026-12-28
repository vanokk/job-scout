import type { NextRequest } from 'next/server';

import { proxyProfileApi } from '../../../lib/profile-api.server';

export function GET(request: NextRequest): Promise<Response> {
  return proxyProfileApi(request, '/search-profile', 'search_profile_unavailable');
}

export function PUT(request: NextRequest): Promise<Response> {
  return proxyProfileApi(request, '/search-profile', 'search_profile_unavailable');
}
