import { VacancyIdSchema } from '@job-scout/shared';
import type { NextRequest } from 'next/server';

import { proxyProfileApi } from '../../../../../lib/profile-api.server';

export async function PATCH(
  request: NextRequest,
  { params }: RouteContext<'/api/search-results/[vacancyId]/tracking'>,
): Promise<Response> {
  const { vacancyId } = await params;
  if (!VacancyIdSchema.safeParse(vacancyId).success) {
    return Response.json(
      { message: 'invalid_vacancy_tracking' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return proxyProfileApi(
    request,
    `/search-results/${vacancyId}/tracking`,
    'vacancy_tracking_unavailable',
  );
}
