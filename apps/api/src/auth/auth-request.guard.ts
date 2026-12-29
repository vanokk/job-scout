import { ForbiddenException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { AuthEmailSchema, AuthTokenSchema } from '@job-scout/shared';
import type { Request, Response } from 'express';

import { AuthRateLimit, isAllowedAuthOrigin } from './auth-request-policy';
import { hashOpaqueToken } from './auth-crypto';
import { readSessionToken } from './session-cookie';

@Injectable()
export class AuthRequestGuard implements CanActivate {
  private readonly rateLimit = new AuthRateLimit();

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    response.setHeader('Cache-Control', 'no-store');
    if (request.method !== 'POST') return true;

    assertAllowedAuthOrigin(request.headers.origin);

    const action = context.getHandler().name;
    if (action === 'logout') return true;
    const address = request.ip ?? request.socket.remoteAddress ?? 'unknown';
    const retryAfter = this.rateLimit.retryAfter(
      address,
      action,
      action === 'deleteAccount'
        ? deletionRateLimitSubject(request)
        : rateLimitSubject(request.body),
      Date.now(),
    );
    if (retryAfter !== undefined) {
      response.setHeader('Retry-After', retryAfter);
      throw new HttpException('too_many_attempts', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}

export function assertAllowedAuthOrigin(origin: string | undefined): void {
  if (
    !isAllowedAuthOrigin(
      origin,
      process.env.AUTH_ALLOWED_ORIGIN,
      process.env.NODE_ENV === 'production',
    )
  ) {
    throw new ForbiddenException('origin_not_allowed');
  }
}

function deletionRateLimitSubject(request: Request): string {
  const sessionToken = AuthTokenSchema.safeParse(readSessionToken(request));
  if (!sessionToken.success) return 'invalid';
  return hashOpaqueToken(sessionToken.data).toString('hex');
}

function rateLimitSubject(body: unknown): string {
  if (typeof body !== 'object' || body === null) return 'invalid';
  const email = AuthEmailSchema.safeParse('email' in body ? body.email : undefined);
  if (email.success) return hashOpaqueToken(`email:${email.data.toLowerCase()}`).toString('hex');
  const token = AuthTokenSchema.safeParse('token' in body ? body.token : undefined);
  if (token.success) return hashOpaqueToken(`token:${token.data}`).toString('hex');
  return 'invalid';
}
