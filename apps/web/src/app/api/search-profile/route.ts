import { SEARCH_PROFILE_OWNER_HEADER } from '@job-scout/shared';
import type { NextRequest } from 'next/server';

import { fetchApi, sessionCookieHeader } from '../../../lib/api.server';

export function GET(request: NextRequest): Promise<Response> {
  return proxySearchProfile(request);
}

export function PUT(request: NextRequest): Promise<Response> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    return Promise.resolve(jsonError(415, 'json_required'));
  }
  return proxySearchProfile(request);
}

async function proxySearchProfile(request: NextRequest): Promise<Response> {
  const headers = new Headers(sessionCookieHeader(request.cookies.get('job_scout_session')?.value));
  const owner = request.headers.get(SEARCH_PROFILE_OWNER_HEADER);
  if (owner !== null) headers.set(SEARCH_PROFILE_OWNER_HEADER, owner);

  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers };
  if (request.method === 'PUT') {
    const origin = request.headers.get('origin');
    if (origin !== null) headers.set('origin', origin);
    headers.set('content-type', 'application/json');
    init.body = request.body;
    init.duplex = 'half';
  }

  try {
    const upstream = await fetchApi('/search-profile', init);
    const outgoing = new Headers({ 'Cache-Control': 'no-store' });
    const contentType = upstream.headers.get('content-type');
    if (contentType) outgoing.set('content-type', contentType);
    return new Response(upstream.body, { status: upstream.status, headers: outgoing });
  } catch {
    return jsonError(503, 'search_profile_unavailable');
  }
}

function jsonError(status: number, message: string): Response {
  return Response.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });
}
