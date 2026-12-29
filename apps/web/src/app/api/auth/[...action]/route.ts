import { LOCAL_INBOX_KEY_HEADER, SEARCH_PROFILE_OWNER_HEADER } from '@job-scout/shared';
import type { NextRequest } from 'next/server';

import { fetchAuthApi, sessionCookieHeader } from '../../../../features/auth/auth-api.server';

const POST_ACTIONS = new Set([
  'register',
  'login',
  'logout',
  'delete-account',
  'password-reset/request',
  'password-reset/confirm',
  'local-email',
]);

type RouteContext = { params: Promise<{ action: string[] }> };

export async function GET(request: NextRequest, { params }: RouteContext): Promise<Response> {
  if ((await params).action.join('/') !== 'session') return jsonError(404, 'not_found');
  return proxyAuth(request, 'session');
}

export async function POST(request: NextRequest, { params }: RouteContext): Promise<Response> {
  const action = (await params).action.join('/');
  if (!POST_ACTIONS.has(action)) return jsonError(404, 'not_found');
  if (action === 'local-email' && process.env.NODE_ENV !== 'development') {
    return jsonError(404, 'not_found');
  }
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    return jsonError(415, 'json_required');
  }
  return proxyAuth(request, action);
}

async function proxyAuth(request: NextRequest, action: string): Promise<Response> {
  const headers = new Headers(sessionCookieHeader(request.cookies.get('job_scout_session')?.value));
  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers };
  if (request.method === 'POST') {
    headers.set('content-type', 'application/json');
    const origin = request.headers.get('origin');
    if (origin !== null) headers.set('origin', origin);
    if (action === 'delete-account') {
      const owner = request.headers.get(SEARCH_PROFILE_OWNER_HEADER);
      if (owner !== null) headers.set(SEARCH_PROFILE_OWNER_HEADER, owner);
    }
    if (action === 'local-email') {
      const key = request.headers.get(LOCAL_INBOX_KEY_HEADER);
      if (key !== null) headers.set(LOCAL_INBOX_KEY_HEADER, key);
    }
    init.body = request.body;
    init.duplex = 'half';
  }

  try {
    const upstream = await fetchAuthApi(action, init);
    const outgoing = new Headers({ 'Cache-Control': 'no-store' });
    for (const header of ['content-type', 'retry-after']) {
      const value = upstream.headers.get(header);
      if (value) outgoing.set(header, value);
    }
    for (const cookie of upstream.headers.getSetCookie()) outgoing.append('Set-Cookie', cookie);
    return new Response(upstream.body, { status: upstream.status, headers: outgoing });
  } catch {
    return jsonError(503, 'auth_unavailable');
  }
}

function jsonError(status: number, message: string): Response {
  return Response.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });
}
