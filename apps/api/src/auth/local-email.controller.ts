import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  NotFoundException,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { AuthEmailSchema, LOCAL_INBOX_KEY_HEADER } from '@job-scout/shared';
import { z } from 'zod';

import { AuthExceptionFilter } from './auth-exception.filter';
import { isLoopbackHttpOrigin, matchesLocalInboxKey } from './auth-request-policy';
import { AuthRequestGuard } from './auth-request.guard';
import { LocalEmailAdapter, PASSWORD_RESET_SUBJECT } from './local-email.adapter';

const InboxRequestSchema = z.strictObject({
  email: AuthEmailSchema,
  kind: z.literal('reset'),
});

@ApiExcludeController()
@Controller('auth/local-email')
@UseFilters(AuthExceptionFilter)
@UseGuards(AuthRequestGuard)
export class LocalEmailController {
  constructor(private readonly email: LocalEmailAdapter) {}

  @Post()
  @HttpCode(200)
  readCode(
    @Body() input: unknown,
    @Headers(LOCAL_INBOX_KEY_HEADER) key: unknown,
  ): { token: string } {
    if (
      process.env.NODE_ENV !== 'development' ||
      process.env.AUTH_LOCAL_INBOX !== 'true' ||
      !isLoopbackHttpOrigin(process.env.AUTH_ALLOWED_ORIGIN) ||
      !matchesLocalInboxKey(key, process.env.AUTH_LOCAL_INBOX_KEY)
    ) {
      throw new NotFoundException();
    }

    const result = InboxRequestSchema.safeParse(input);
    if (!result.success) throw new BadRequestException('Invalid request body');

    const { email } = result.data;
    const message = this.email.takeLatest(email.toLowerCase(), PASSWORD_RESET_SUBJECT);
    if (!message) throw new NotFoundException();
    return { token: message.token };
  }
}
