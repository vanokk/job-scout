import {
  ArgumentsHost,
  BadRequestException,
  Body,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UseFilters,
} from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { AuthService } from './auth.service';
import { AuthError } from './auth.errors';

const SESSION_COOKIE = 'job_scout_session';
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const EmailSchema = z.string().trim().email().max(254);
const PasswordSchema = z.string().min(8).max(128);
const RegisterSchema = z.object({ email: EmailSchema, password: PasswordSchema }).strict();
const TokenSchema = z.object({ token: z.string().min(40).max(100) }).strict();
const ResetSchema = TokenSchema.extend({ password: PasswordSchema }).strict();

@Catch(AuthError)
class AuthExceptionFilter implements ExceptionFilter<AuthError> {
  catch(exception: AuthError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status = exception.code === 'invalid_token' ? 400 : 401;
    response.status(status).json({ statusCode: status, message: exception.code });
  }
}

@ApiTags('auth')
@Controller('auth')
@UseFilters(AuthExceptionFilter)
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @HttpCode(202)
  @ApiOperation({ summary: 'Register and send a local verification email' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string', format: 'email' },
        password: { type: 'string', minLength: 8, maxLength: 128 },
      },
      additionalProperties: false,
    },
  })
  @ApiResponse({
    status: 202,
    description: 'A verification message was queued when registration is available.',
  })
  register(@Body() input: unknown): Promise<{ message: string }> {
    const body = parse(RegisterSchema, input);
    return this.auth.register(body.email, body.password);
  }

  @Post('verify-email')
  @HttpCode(200)
  @ApiOperation({ summary: 'Consume a one-time email verification token' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['token'],
      properties: { token: { type: 'string' } },
      additionalProperties: false,
    },
  })
  @ApiResponse({ status: 200, description: 'Email verified.' })
  verifyEmail(@Req() request: Request): Promise<{ message: string }> {
    return this.auth.verifyEmail(parse(TokenSchema, request.body).token);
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
        password: { type: 'string', minLength: 8, maxLength: 128 },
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
  ): Promise<{ user: { id: string; email: string } }> {
    const body = parse(RegisterSchema, input);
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
    const body = parse(z.object({ email: EmailSchema }).strict(), input);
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
        password: { type: 'string', minLength: 8, maxLength: 128 },
      },
      additionalProperties: false,
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Password changed; previous sessions and reset tokens are revoked.',
  })
  resetPassword(@Body() input: unknown): Promise<{ message: string }> {
    const body = parse(ResetSchema, input);
    return this.auth.resetPassword(body.token, body.password);
  }

  @Get('session')
  @HttpCode(200)
  @ApiCookieAuth('session')
  @ApiOperation({ summary: 'Return the user for a valid, unrevoked session cookie' })
  @ApiResponse({ status: 200, description: 'Current user.' })
  getSession(@Req() request: Request): Promise<{ id: string; email: string }> {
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

function readSessionToken(request: Request): string | undefined {
  const cookie = request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  return cookie?.slice(SESSION_COOKIE.length + 1);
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
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
  };
}
