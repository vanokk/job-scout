import { Catch, HttpException, HttpStatus } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';

import { AuthError } from './auth.errors';

const authErrorStatus = {
  email_unavailable: HttpStatus.CONFLICT,
  invalid_credentials: HttpStatus.UNAUTHORIZED,
  invalid_token: HttpStatus.BAD_REQUEST,
  session_changed: HttpStatus.CONFLICT,
  session_expired: HttpStatus.UNAUTHORIZED,
};

// The default Nest 12.7.6 filter can misclassify built-in HTTP exceptions as 500.
@Catch(AuthError, HttpException)
export class AuthExceptionFilter implements ExceptionFilter<AuthError | HttpException> {
  catch(exception: AuthError | HttpException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof AuthError) {
      const status = authErrorStatus[exception.code];
      response.status(status).json({ statusCode: status, message: exception.code });
      return;
    }

    const status = exception.getStatus();
    const body = exception.getResponse();
    response
      .status(status)
      .json(typeof body === 'string' ? { statusCode: status, message: body } : body);
  }
}
