import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UnsupportedMediaTypeException,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AUTH_FULL_NAME_MAX_LENGTH,
  AUTH_PASSWORD_MAX_LENGTH,
  AUTH_PASSWORD_MIN_LENGTH,
  SEARCH_PROFILE_OWNER_HEADER,
  AuthCredentialsSchema,
  AuthDeleteAccountSchema,
  AuthEmailRequestSchema,
  AuthRegistrationSchema,
  AuthTokenAndPasswordSchema,
} from '@job-scout/shared';
import type { Request, Response } from 'express';
import type { z } from 'zod';

import { AuthService } from './auth.service';
import type { AuthUser } from './auth.service';
import { AuthError } from './auth.errors';
import { AuthExceptionFilter } from './auth-exception.filter';
import { AuthRequestGuard } from './auth-request.guard';

import { readSessionToken, SESSION_COOKIE } from './session-cookie';

const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const passwordProperty = {
  type: 'string',
  minLength: AUTH_PASSWORD_MIN_LENGTH,
  maxLength: AUTH_PASSWORD_MAX_LENGTH,
};

@ApiTags('auth')
@Controller('auth')
@UseFilters(AuthExceptionFilter)
@UseGuards(AuthRequestGuard)
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @HttpCode(201)
  @ApiOperation({ summary: 'Create an active account and server-side session' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fullName', 'email', 'password'],
      properties: {
        fullName: { type: 'string', minLength: 1, maxLength: AUTH_FULL_NAME_MAX_LENGTH },
        email: { type: 'string', format: 'email' },
        password: passwordProperty,
      },
      additionalProperties: false,
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Account created and the session token set in an HttpOnly cookie.',
  })
  @ApiResponse({ status: 409, description: 'Email is already in use.' })
  async register(
    @Body() input: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ user: AuthUser }> {
    const { fullName, email, password } = parse(AuthRegistrationSchema, input);
    const { user, sessionToken } = await this.auth.register(fullName, email, password);
    response.cookie(SESSION_COOKIE, sessionToken, cookieOptions());
    return { user };
  }

  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create a server-side session' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string', format: 'email' },
        password: passwordProperty,
      },
      additionalProperties: false,
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Session created; the opaque token is set in an HttpOnly cookie.',
  })
  login(
    @Body() input: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ user: AuthUser }> {
    const body = parse(AuthCredentialsSchema, input);
    return this.auth.login(body.email, body.password).then(({ user, sessionToken }) => {
      response.cookie(SESSION_COOKIE, sessionToken, cookieOptions());
      return { user };
    });
  }

  @Post('logout')
  @HttpCode(204)
  @ApiCookieAuth('session')
  @ApiOperation({ summary: 'Revoke the current server-side session' })
  @ApiResponse({ status: 204, description: 'Session revoked and cookie cleared.' })
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.auth.logout(readSessionToken(request));
    response.clearCookie(SESSION_COOKIE, cookieAttributes());
  }

  @Post('delete-account')
  @HttpCode(204)
  @ApiCookieAuth('session')
  @ApiHeader({ name: SEARCH_PROFILE_OWNER_HEADER, required: true })
  @ApiOperation({ summary: 'Permanently delete the signed-in account and its private data' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['password'],
      properties: { password: passwordProperty },
      additionalProperties: false,
    },
  })
  @ApiResponse({ status: 204, description: 'Account deleted and all its sessions invalidated.' })
  @ApiResponse({ status: 400, description: 'Invalid request body.' })
  @ApiResponse({ status: 401, description: 'Invalid credentials or an expired session.' })
  @ApiResponse({ status: 403, description: 'Origin is forbidden.' })
  @ApiResponse({ status: 409, description: 'The current account differs from the intended owner.' })
  @ApiResponse({ status: 415, description: 'JSON request body required.' })
  @ApiResponse({ status: 429, description: 'Too many attempts.' })
  deleteAccount(@Req() request: Request, @Body() input: unknown): Promise<void> {
    if (!request.is('application/json')) throw new UnsupportedMediaTypeException('json_required');
    const { password } = parse(AuthDeleteAccountSchema, input);
    const sessionToken = readSessionToken(request);
    if (!sessionToken) throw new AuthError('session_expired');
    return this.auth.deleteAccount(
      sessionToken,
      request.headers[SEARCH_PROFILE_OWNER_HEADER],
      password,
    );
  }

  @Post('password-reset/request')
  @HttpCode(202)
  @ApiOperation({ summary: 'Request a password reset email' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['email'],
      properties: { email: { type: 'string', format: 'email' } },
      additionalProperties: false,
    },
  })
  @ApiResponse({
    status: 202,
    description: 'A generic response that does not reveal whether the account exists.',
  })
  requestPasswordReset(@Body() input: unknown): Promise<{ message: string }> {
    const body = parse(AuthEmailRequestSchema, input);
    return this.auth.requestPasswordReset(body.email);
  }

  @Post('password-reset/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Consume a password reset token and revoke all sessions' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['token', 'password'],
      properties: {
        token: { type: 'string' },
        password: passwordProperty,
      },
      additionalProperties: false,
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Password changed; previous sessions and reset tokens are revoked.',
  })
  resetPassword(@Body() input: unknown): Promise<{ message: string }> {
    const body = parse(AuthTokenAndPasswordSchema, input);
    return this.auth.resetPassword(body.token, body.password);
  }

  @Get('session')
  @HttpCode(200)
  @ApiCookieAuth('session')
  @ApiOperation({ summary: 'Return the user for a valid, unrevoked session cookie' })
  @ApiResponse({ status: 200, description: 'Current user.' })
  getSession(@Req() request: Request): Promise<AuthUser> {
    const token = readSessionToken(request);
    if (!token) throw new AuthError('session_expired');
    return this.auth.getSession(token);
  }
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new BadRequestException('Invalid request body');
  return result.data;
}

function cookieOptions() {
  return {
    ...cookieAttributes(),
    maxAge: SESSION_MAX_AGE_MS,
  };
}

function cookieAttributes() {
  return {
    httpOnly: true,
    secure:
      process.env.NODE_ENV === 'production' ||
      process.env.AUTH_ALLOWED_ORIGIN?.startsWith('https:'),
    sameSite: 'lax' as const,
    path: '/',
  };
}
