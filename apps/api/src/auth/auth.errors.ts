export type AuthErrorCode =
  | 'email_unavailable'
  | 'invalid_credentials'
  | 'invalid_token'
  | 'session_changed'
  | 'session_expired';

export class AuthError extends Error {
  constructor(readonly code: AuthErrorCode) {
    super(code);
    this.name = 'AuthError';
  }
}
