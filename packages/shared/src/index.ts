import { z } from 'zod';

export const HealthResponseSchema = z.strictObject({
  status: z.literal('ok'),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export {
  AUTH_PASSWORD_MIN_LENGTH,
  AUTH_PASSWORD_MAX_LENGTH,
  LOCAL_INBOX_KEY_HEADER,
  AuthEmailSchema,
  AuthPasswordSchema,
  AuthTokenSchema,
  AuthEmailRequestSchema,
  AuthCredentialsSchema,
  AuthTokenAndPasswordSchema,
  AuthUserSchema,
} from './auth';
