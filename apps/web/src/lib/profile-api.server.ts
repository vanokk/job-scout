import { SEARCH_PROFILE_OWNER_HEADER } from '@job-scout/shared';
import type { NextRequest } from 'next/server';

import { fetchApi, sessionCookieHeader } from './api.server';

export async function proxyProfileApi(
  request: NextRequest,
  path: string,
  unavailable: string,
  extraHeaders: string[] = [],
): Promise<Response> {
  const headers = new Headers(sessionCookieHeader(request.cookies.get('job_scout_session')?.value));
  for (const name of [SEARCH_PROFILE_OWNER_HEADER, ...extraHeaders]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers };
  if (request.method !== 'GET') {
    if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
      return jsonError(415, 'json_required');
    }
    const origin = request.headers.get('origin');
    if (origin !== null) headers.set('origin', origin);
    headers.set('content-type', 'application/json');
    init.body = request.body;
    init.duplex = 'half';
  }

  try {
    const upstream = await fetchApi(path, init);
    const outgoing = new Headers({ 'Cache-Control': 'no-store' });
    for (const name of ['content-type', 'retry-after']) {
      const value = upstream.headers.get(name);
      if (value !== null) outgoing.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: outgoing });
  } catch {
    return jsonError(503, unavailable);
  }
}

function jsonError(status: number, message: string): Response {
  return Response.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });
}
