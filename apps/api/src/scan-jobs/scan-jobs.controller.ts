import {
  BadRequestException,
  ConflictException,
  Controller,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
  Body,
  UnsupportedMediaTypeException,
  UseFilters,
} from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  SCAN_IDEMPOTENCY_HEADER,
  SEARCH_PROFILE_OWNER_HEADER,
  ScanIdempotencyKeySchema,
  StartScanSchema,
} from '@job-scout/shared';
import type { NextFunction, Request, Response } from 'express';

import { AuthService } from '../auth/auth.service';
import { AuthError } from '../auth/auth.errors';
import { AuthExceptionFilter } from '../auth/auth-exception.filter';
import { assertAllowedAuthOrigin } from '../auth/auth-request.guard';
import { readSessionToken } from '../auth/session-cookie';
import { retryLockConflict } from '../database/retry-transaction';
import { SCAN_INTERVAL_SECONDS, ScanJobInsertConflict, ScanJobsService } from './scan-jobs.service';

export function noStoreScanResponse(_request: Request, response: Response, next: NextFunction) {
  response.setHeader('Cache-Control', 'no-store');
  next();
}

@ApiTags('scan-jobs')
@ApiCookieAuth('session')
@ApiHeader({ name: SEARCH_PROFILE_OWNER_HEADER, required: true })
@ApiHeader({ name: SCAN_IDEMPOTENCY_HEADER, required: true, description: 'UUID v4' })
@Controller('scan-jobs')
@UseFilters(AuthExceptionFilter)
export class ScanJobsController {
  constructor(
    private readonly auth: AuthService,
    private readonly jobs: ScanJobsService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Start a scan from a saved search profile' })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['searchProfileId'],
      properties: { searchProfileId: { type: 'string', pattern: '^[1-9]\\d{0,19}$' } },
    },
  })
  async start(@Req() request: Request, @Body() input: unknown, @Res() response: Response) {
    assertAllowedAuthOrigin(request.headers.origin);
    if (!request.is('application/json')) throw new UnsupportedMediaTypeException('json_required');
    const body = StartScanSchema.safeParse(input);
    if (!body.success) throw new BadRequestException('invalid_scan_request');
    const key = ScanIdempotencyKeySchema.safeParse(request.headers[SCAN_IDEMPOTENCY_HEADER]);
    if (!key.success) throw new BadRequestException('invalid_idempotency_key');
    const token = readSessionToken(request);
    if (!token) throw new AuthError('session_expired');

    const start = () =>
      retryLockConflict(() =>
        this.auth.withSession(token, (user, connection) => {
          if (request.headers[SEARCH_PROFILE_OWNER_HEADER] !== user.id) {
            throw new ConflictException('session_changed');
          }
          return this.jobs.start(
            connection,
            user.id,
            body.data.searchProfileId,
            Buffer.from(key.data.replaceAll('-', ''), 'hex'),
          );
        }),
      );
    try {
      const { job, created } = await start().catch((error: unknown) => {
        // withSession rolls back before the winning row is read in a fresh transaction.
        if (error instanceof ScanJobInsertConflict) return start();
        throw error;
      });
      response.status(created ? HttpStatus.CREATED : HttpStatus.OK).json({ job });
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS) {
        response.setHeader('Retry-After', SCAN_INTERVAL_SECONDS);
      }
      throw error;
    }
  }
}
