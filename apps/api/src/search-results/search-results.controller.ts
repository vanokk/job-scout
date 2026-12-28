import { ConflictException, Controller, Get, Req, Res, UseFilters } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SEARCH_PROFILE_OWNER_HEADER } from '@job-scout/shared';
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
  @ApiOperation({ summary: 'Read recent vacancies and the current scan for the signed-in user' })
  get(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    const token = readSessionToken(request);
    if (!token) throw new AuthError('session_expired');
    return this.auth.withSession(token, (user, connection) => {
      if (request.headers[SEARCH_PROFILE_OWNER_HEADER] !== user.id) {
        throw new ConflictException('session_changed');
      }
      return this.results.read(connection, user.id);
    });
  }
}
