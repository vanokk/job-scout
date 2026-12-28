import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { SEARCH_PROFILE_OWNER_HEADER, SearchResultsQuerySchema } from '@job-scout/shared';
import type { Request, Response } from 'express';

import { AuthError } from '../auth/auth.errors';
import { AuthExceptionFilter } from '../auth/auth-exception.filter';
import { AuthService } from '../auth/auth.service';
import { readSessionToken } from '../auth/session-cookie';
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
    const token = readSessionToken(request);
    if (!token) throw new AuthError('session_expired');
    return this.auth.withSession(token, (user, connection) => {
      if (request.headers[SEARCH_PROFILE_OWNER_HEADER] !== user.id) {
        throw new ConflictException('session_changed');
      }
      const query = SearchResultsQuerySchema.safeParse(request.query);
      if (!query.success) throw new BadRequestException('invalid_search_results_query');
      return this.results.read(connection, user.id, query.data);
    });
  }
}
