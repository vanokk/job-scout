import { HealthResponseSchema } from '@job-scout/shared';
import type { HealthResponse } from '@job-scout/shared';
import { Controller, Get, Header } from '@nestjs/common';

@Controller()
export class HealthController {
  @Get('health')
  @Header('Cache-Control', 'no-store')
  getHealth(): HealthResponse {
    return HealthResponseSchema.parse({ status: 'ok' });
  }
}
