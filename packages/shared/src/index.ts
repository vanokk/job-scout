import { z } from 'zod';

export const HealthResponseSchema = z.strictObject({
  status: z.literal('ok'),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export {
  AUTH_FULL_NAME_MAX_LENGTH,
  AUTH_PASSWORD_MIN_LENGTH,
  AUTH_PASSWORD_MAX_LENGTH,
  LOCAL_INBOX_KEY_HEADER,
  AuthEmailSchema,
  AuthFullNameSchema,
  AuthPasswordSchema,
  AuthTokenSchema,
  AuthEmailRequestSchema,
  AuthCredentialsSchema,
  AuthRegistrationSchema,
  AuthTokenAndPasswordSchema,
  AuthUserSchema,
} from './auth';
