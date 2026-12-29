import { z } from 'zod';

export const AUTH_FULL_NAME_MAX_LENGTH = 120;
export const AUTH_PASSWORD_MIN_LENGTH = 8;
export const AUTH_PASSWORD_MAX_LENGTH = 128;
export const LOCAL_INBOX_KEY_HEADER = 'x-auth-local-inbox-key';
export const AuthEmailSchema = z.string().trim().email().max(254);
export const AuthFullNameSchema = z.string().trim().min(1).max(AUTH_FULL_NAME_MAX_LENGTH);
export const AuthPasswordSchema = z
  .string()
  .min(AUTH_PASSWORD_MIN_LENGTH)
  .max(AUTH_PASSWORD_MAX_LENGTH);
export const AuthTokenSchema = z
  .string()
  .length(43)
  .regex(/^[A-Za-z0-9_-]+$/);
export const AuthEmailRequestSchema = z.strictObject({ email: AuthEmailSchema });
export const AuthCredentialsSchema = AuthEmailRequestSchema.extend({
  password: AuthPasswordSchema,
});
export const AuthRegistrationSchema = AuthCredentialsSchema.extend({
  fullName: AuthFullNameSchema,
});
export const AuthTokenAndPasswordSchema = z.strictObject({
  token: AuthTokenSchema,
  password: AuthPasswordSchema,
});
export const AuthDeleteAccountSchema = z.strictObject({ password: AuthPasswordSchema });
export const AuthUserSchema = z.strictObject({ id: z.string(), email: AuthEmailSchema });
