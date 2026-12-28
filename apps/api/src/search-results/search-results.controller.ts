import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Param,
  Patch,
  Req,
  Res,
  UnsupportedMediaTypeException,
  UseFilters,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  SEARCH_PROFILE_OWNER_HEADER,
  SearchResultsQuerySchema,
  VACANCY_NOTE_MAX_LENGTH,
  VacancyIdSchema,
  VacancyStatusSchema,
  VacancyTrackingUpdateSchema,
} from '@job-scout/shared';
import type { Request, Response } from 'express';
import type { PoolConnection } from 'mysql2/promise';

import { AuthError } from '../auth/auth.errors';
import { AuthExceptionFilter } from '../auth/auth-exception.filter';
import { assertAllowedAuthOrigin } from '../auth/auth-request.guard';
import { AuthService } from '../auth/auth.service';
import { readSessionToken } from '../auth/session-cookie';
import { retryLockConflict } from '../database/retry-transaction';
import { SearchResultsService } from './search-results.service';

@ApiTags('search-results')
@ApiCookieAuth('session')
@ApiHeader({ name: SEARCH_PROFILE_OWNER_HEADER, required: true })
@Controller('search-results')
@UseFilters(AuthExceptionFilter)
export class SearchResultsController {
  constructor(
    private readonly auth: AuthService,
    private readonly results: SearchResultsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Read a page of vacancies and the current scan for the signed-in user' })
  @ApiQuery({ name: 'page', type: Number, required: false })
  @ApiQuery({ name: 'status', type: String, required: false })
  @ApiQuery({ name: 'source', type: String, required: false })
  get(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    return this.withOwner(request, (connection, userId) => {
      const query = SearchResultsQuerySchema.safeParse(request.query);
      if (!query.success) throw new BadRequestException('invalid_search_results_query');
      return this.results.read(connection, userId, query.data);
    });
  }

  @Patch(':vacancyId/tracking')
  @ApiOperation({ summary: 'Update the status or note of a personal vacancy' })
  @ApiBody({
    schema: {
      type: 'object',
      minProperties: 1,
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: VacancyStatusSchema.options },
        note: { type: 'string', nullable: true, maxLength: VACANCY_NOTE_MAX_LENGTH },
      },
    },
  })
  patchTracking(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('vacancyId') rawId: string,
    @Body() input: unknown,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    assertAllowedAuthOrigin(request.headers.origin);
    if (!request.is('application/json')) throw new UnsupportedMediaTypeException('json_required');
    const vacancyId = VacancyIdSchema.safeParse(rawId);
    const update = VacancyTrackingUpdateSchema.safeParse(input);
    if (!vacancyId.success || !update.success) {
      throw new BadRequestException('invalid_vacancy_tracking');
    }

    return retryLockConflict(() =>
      this.withOwner(request, (connection, userId) =>
        this.results.updateTracking(connection, userId, vacancyId.data, update.data),
      ),
    );
  }

  private withOwner<T>(
    request: Request,
    operation: (connection: PoolConnection, userId: string) => Promise<T>,
  ) {
    const token = readSessionToken(request);
    if (!token) throw new AuthError('session_expired');
    return this.auth.withSession(token, (user, connection) => {
      if (request.headers[SEARCH_PROFILE_OWNER_HEADER] !== user.id) {
        throw new ConflictException('session_changed');
      }
      return operation(connection, user.id);
    });
  }
}
