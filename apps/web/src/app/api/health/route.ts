import { HealthResponseSchema } from '@job-scout/shared';

const API_TIMEOUT_MS = 3_000;
const headers = { 'Cache-Control': 'no-store' };

export async function GET(): Promise<Response> {
  try {
    const apiBaseUrl = process.env.API_BASE_URL ?? 'http://127.0.0.1:3001';
    const response = await fetch(`${apiBaseUrl}/health`, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    if (response.ok) {
      const body: unknown = await response.json();
      const result = HealthResponseSchema.safeParse(body);

      if (result.success) {
        return Response.json(result.data, { headers });
      }
    }
  } catch {
    // Network and JSON decoding failures use the same public response.
  }

  return new Response(null, { status: 503, headers });
}
