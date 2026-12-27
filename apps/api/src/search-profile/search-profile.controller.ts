import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Put,
  Req,
  UnsupportedMediaTypeException,
  UseFilters,
} from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  SEARCH_PROFILE_OWNER_HEADER,
  SEARCH_ROLE_MAX_LENGTH,
  SEARCH_TERM_LIMIT,
  SEARCH_TERM_MAX_LENGTH,
  SearchCriteriaSchema,
} from '@job-scout/shared';
import type { SearchProfile } from '@job-scout/shared';
import type { Request } from 'express';
import type { PoolConnection } from 'mysql2/promise';

import { AuthService } from '../auth/auth.service';
import { AuthError } from '../auth/auth.errors';
import { AuthExceptionFilter } from '../auth/auth-exception.filter';
import { assertAllowedAuthOrigin } from '../auth/auth-request.guard';
import { readSessionToken } from '../auth/session-cookie';
import { SearchProfileService } from './search-profile.service';

const termListProperty = {
  type: 'array' as const,
  maxItems: SEARCH_TERM_LIMIT,
  items: { type: 'string' as const, maxLength: SEARCH_TERM_MAX_LENGTH },
};

@ApiTags('search-profile')
@ApiCookieAuth('session')
@ApiHeader({ name: SEARCH_PROFILE_OWNER_HEADER, required: true })
@Controller('search-profile')
@UseFilters(AuthExceptionFilter)
export class SearchProfileController {
  constructor(
    private readonly auth: AuthService,
    private readonly profiles: SearchProfileService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read the active search profile of the signed-in user' })
  get(@Req() request: Request) {
    return this.withProfileOwner(request, (connection, userId) =>
      this.profiles.findActive(connection, userId),
    );
  }

  @Put()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Save the active search profile of the signed-in user' })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['role', 'requiredTechnologies', 'excludedKeywords'],
      properties: {
        role: { type: 'string', maxLength: SEARCH_ROLE_MAX_LENGTH },
        requiredTechnologies: termListProperty,
        excludedKeywords: termListProperty,
      },
    },
  })
  put(@Req() request: Request, @Body() input: unknown) {
    assertAllowedAuthOrigin(request.headers.origin);
    if (!request.is('application/json')) throw new UnsupportedMediaTypeException('json_required');
    const criteria = SearchCriteriaSchema.safeParse(input);
    if (!criteria.success) throw new BadRequestException('invalid_search_criteria');
    return this.withProfileOwner(request, (connection, userId) =>
      this.profiles.save(connection, userId, criteria.data),
    );
  }

  private async withProfileOwner<T extends SearchProfile | null>(
    request: Request,
    operation: (connection: PoolConnection, userId: string) => Promise<T>,
  ): Promise<{ profile: T }> {
    const token = readSessionToken(request);
    if (!token) throw new AuthError('session_expired');
    const profile = await this.auth.withSession(token, (user, connection) => {
      if (request.headers[SEARCH_PROFILE_OWNER_HEADER] !== user.id) {
        throw new ConflictException('session_changed');
      }
      return operation(connection, user.id);
    });
    return { profile };
  }
}
